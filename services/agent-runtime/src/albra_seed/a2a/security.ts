/**
 * Filtro de seguridad A2A — pipeline de enforcement completo.
 *
 * Espejo Node de `albra_seed/a2a/security.py`. El filtro JAMÁS bypasea el
 * stack de seguridad existente. Es un orquestador delgado que hace pasar la
 * A2ATask por el pipeline estándar:
 *
 *   AUTHENTICATE → AUTHORIZE (firewall) → POLICY → HITL (si aplica)
 *
 * Cada paso es LAZY: si el runtime no tiene el componente registrado, el
 * paso se SALTA (modo CORE_ONLY). Es decir:
 *
 *   * Sin autenticador → principal anónimo → permitido (espejo del
 *     NoopAuthenticator de Python, que acepta todo como anónimo; el
 *     firewall/policy siguen siendo default-deny, así que anonimato nunca
 *     implica capacidad).
 *   * Autenticador real + token inválido → denegado.
 *   * Sin firewall registrado → paso saltado.
 *   * ActionFirewall en DEFAULT-DENY → acciones desconocidas denegadas.
 *   * PolicyEngine que devuelve REQUIRE_HITL → decisión con approval_id;
 *     la tarea NO se ejecuta hasta que la aprobación se conceda.
 *
 * El filtro produce una `A2ASecurityDecision` con el resultado. NO ejecuta
 * la tarea él mismo — ese es el trabajo de A2AServer.
 *
 * Dos métodos públicos:
 *   * evaluate(task, {token}) — pipeline completo para message/send
 *     (incluye el flujo HITL/aprobación).
 *   * evaluate_action(action, {task_id, token, target}) — el mismo
 *     pipeline AUTHENTICATE → FIREWALL → POLICY para tasks/get y
 *     tasks/cancel (REQUIRE_HITL se trata como deny: no hay cuerpo de
 *     tarea que aprobar).
 *
 * El token NUNCA se loguea, ni se guarda en metadata, ni aparece en
 * evidence/audit. Sólo el `principal` resuelto (su `subject`) llega al
 * audit vía record_audit.
 */

import { new_id } from "../core/types.ts";
import type { PolicyDecision, Principal, RunContext } from "../core/types.ts";
import type { Authenticator } from "../security/auth.ts";
import type { HandoffRiskLevel } from "../handoff/contract.ts";
import { utc_now } from "../handoff/contract.ts";
import type { A2AAutonomyLevel } from "./card.ts";
import { A2A_AUTONOMY_LEVELS } from "./card.ts";
import type { A2ATask } from "./contract.ts";
import { task_objective } from "./contract.ts";
import { resolve_component } from "./observers.ts";
import type { A2ARuntimeLike } from "./observers.ts";

// Nombres canónicos de componentes del Runtime (espejo de los COMPONENT_*
// de runtime.py; el Runtime Node registra por nombre de string).
const COMPONENT_FIREWALL = "firewall";
const COMPONENT_POLICY_ENGINE = "policy_engine";
const COMPONENT_APPROVAL_ENGINE = "approval_engine";
const COMPONENT_AUTHENTICATOR = "authenticator";

// Acciones canónicas para las evaluaciones de firewall / policy.
export const A2A_RECEIVE_ACTION = "a2a.task.receive";
export const A2A_GET_STATUS_ACTION = "a2a.tasks.get";
export const A2A_CANCEL_ACTION = "a2a.tasks.cancel";

/**
 * Autenticador noop local (espejo del NoopAuthenticator de Python):
 * acepta todo como principal anónimo. Se define aquí (en vez de usar el
 * NoopAuthenticator de security/auth.ts, que niega todo) porque el
 * birth contract del modo CORE_ONLY exige que el flujo A2A completo
 * funcione sin autenticador real; el firewall/policy siguen siendo
 * default-deny, así que el anonimato no otorga capacidad.
 */
export class A2ANoopAuthenticator implements Authenticator {
  readonly name = "a2a_noop";
  readonly kind = "noop" as const;

  async verify(_token: string | null): Promise<Principal | null> {
    return { subject: "anonymous", roles: [], org_id: null };
  }
}

/** Firewall duck-typed (forma Node real: firewall/firewall.ts). */
interface FirewallLike {
  evaluate(input: {
    action: string;
    actor?: string;
    org_id?: string;
    metadata?: Record<string, unknown>;
  }): PolicyDecision;
}

/** PolicyEngine duck-typed (forma Node real: policy/engine.ts). */
interface PolicyEngineLike {
  evaluate(input: {
    action: string;
    principal: Principal | null;
    org_id?: string;
    metadata?: Record<string, unknown>;
  }): PolicyDecision;
}

/** ApprovalEngine duck-typed (forma Node real: approvals/engine.ts). */
interface ApprovalEngineLike {
  request(input: {
    action: string;
    actor: string;
    org_id?: string;
    reason: string;
    risk?: "low" | "medium" | "high";
    ttl_ms?: number;
  }): Promise<{ id?: string; approval_id?: string } | null>;
}

/** Resultado de una evaluación de seguridad A2A. */
export interface A2ASecurityDecision {
  allowed: boolean;
  reason: string;
  policy_decision: PolicyDecision | null;
  approval_id: string | null;
  principal: Principal | null;
  metadata: Record<string, unknown>;
}

/** Entrada para crear una A2ASecurityDecision con los defaults del modelo pydantic. */
export interface CreateA2ASecurityDecisionInput {
  allowed?: boolean;
  reason?: string;
  policy_decision?: PolicyDecision | null;
  approval_id?: string | null;
  principal?: Principal | null;
  metadata?: Record<string, unknown>;
}

/** Fábrica de A2ASecurityDecision (defaults espejo del modelo pydantic). */
export function create_a2a_security_decision(
  input: CreateA2ASecurityDecisionInput = {},
): A2ASecurityDecision {
  return {
    allowed: input.allowed ?? false,
    reason: input.reason ?? "",
    policy_decision: input.policy_decision ?? null,
    approval_id: input.approval_id ?? null,
    principal: input.principal ?? null,
    metadata: { ...(input.metadata ?? {}) },
  };
}

/**
 * RunContext extendido con la clasificación riesgo/autonomía (campos que el
 * RunContext de Python sí lleva y el de core/types.ts Node no expone).
 */
export type A2ARunContext = RunContext & {
  autonomy_level: A2AAutonomyLevel;
  risk_level: HandoffRiskLevel;
};

/** Parsea un nivel de autonomía numérico desde metadata (default L0_OBSERVE). */
function parse_autonomy_level(value: unknown): A2AAutonomyLevel {
  const index = Number(value);
  if (!Number.isInteger(index) || index < 0 || index >= A2A_AUTONOMY_LEVELS.length) {
    return "L0_OBSERVE";
  }
  return A2A_AUTONOMY_LEVELS[index];
}

/** Clasifica metadata.risk en un HandoffRiskLevel válido (default "unknown"). */
function classify_risk(metadata: Record<string, unknown>): HandoffRiskLevel {
  const risk_value = metadata.risk;
  if (typeof risk_value === "string") {
    return ["low", "medium", "high", "critical", "unknown"].includes(risk_value)
      ? (risk_value as HandoffRiskLevel)
      : "unknown";
  }
  return "unknown";
}

/**
 * Filtro de seguridad full-stack para tareas A2A entrantes.
 *
 * Se construye con el runtime para resolver LAZILAMENTE el firewall /
 * policy engine / approval engine / autenticador. Si alguno falta (modo
 * CORE_ONLY), el paso correspondiente se salta — el filtro NUNCA lanza
 * por un componente ausente.
 */
export class A2ASecurityFilter {
  private readonly _runtime: A2ARuntimeLike;

  constructor(runtime: A2ARuntimeLike) {
    this._runtime = runtime;
  }

  // -----------------------------------------------------------------
  // API pública
  // -----------------------------------------------------------------
  async evaluate(
    task: A2ATask,
    opts: { token?: string | null } = {},
  ): Promise<A2ASecurityDecision> {
    // 1. AUTHENTICATE
    const principal = await this._authenticate(opts.token ?? null);
    if (principal === null) {
      return create_a2a_security_decision({
        allowed: false,
        reason: "authentication_failed",
        principal: null,
      });
    }

    // 2. Construye el RunContext UNA vez para que firewall y policy vean
    //    la misma clasificación de riesgo/autonomía.
    const ctx = this._build_run_context(task, principal);

    // 3. FIREWALL + POLICY (compartido con evaluate_action).
    const decision = await this._evaluate_common({
      action: A2A_RECEIVE_ACTION,
      principal,
      ctx,
    });

    // 4. Si la política exigió HITL, solicita la aprobación usando el
    //    cuerpo de la tarea (el approval engine necesita un requester).
    if (
      !decision.allowed &&
      decision.reason === "require_hitl" &&
      decision.policy_decision?.verdict === "REQUIRE_HITL"
    ) {
      decision.approval_id = await this._request_approval(task, ctx);
    }
    return decision;
  }

  async evaluate_action(
    action: string,
    opts: { task_id?: string | null; token?: string | null; target?: string | null } = {},
  ): Promise<A2ASecurityDecision> {
    // 1. AUTHENTICATE
    const principal = await this._authenticate(opts.token ?? null);
    if (principal === null) {
      return create_a2a_security_decision({
        allowed: false,
        reason: "authentication_failed",
        principal: null,
      });
    }

    // 2. RunContext mínimo (no hay cuerpo de tarea para riesgo/autonomía).
    const ctx = this._build_action_context({
      task_id: opts.task_id ?? null,
      target: opts.target ?? null,
      principal,
    });

    // 3. FIREWALL + POLICY (compartido con evaluate).
    return await this._evaluate_common({ action, principal, ctx });
  }

  // -----------------------------------------------------------------
  // Pipeline compartido (firewall + policy). evaluate() y
  // evaluate_action() pasan por aquí: la lógica existe una sola vez.
  // -----------------------------------------------------------------
  private async _evaluate_common(opts: {
    action: string;
    principal: Principal;
    ctx: A2ARunContext;
  }): Promise<A2ASecurityDecision> {
    const { action, principal, ctx } = opts;
    // Metadatos del contexto compartidos con firewall/policy para que las
    // reglas (y el audit) correlacionen la evaluación con la ejecución.
    const eval_metadata: Record<string, unknown> = {
      execution_id: ctx.execution_id,
      correlation_id: ctx.correlation_id,
      parent_execution_id: ctx.parent_execution_id ?? null,
      agent_id: ctx.agent_id,
      task: ctx.task,
      autonomy_level: ctx.autonomy_level,
      risk_level: ctx.risk_level,
    };

    // ---- FIREWALL (lazy) ---------------------------------------
    const firewall = resolve_component<FirewallLike>(this._runtime, COMPONENT_FIREWALL);
    if (firewall !== null) {
      let verdict: PolicyDecision;
      try {
        verdict = firewall.evaluate({
          action,
          actor: principal.subject,
          org_id: principal.org_id ?? undefined,
          metadata: eval_metadata,
        });
      } catch (exc) {
        // Los fallos del firewall deniegan por defecto.
        return create_a2a_security_decision({
          allowed: false,
          reason: `firewall_error:${exc}`,
          principal,
        });
      }
      if (verdict.verdict !== "ALLOW") {
        // Veredictos no-ALLOW (incluye REQUIRE_HITL) se exponen como deny.
        return create_a2a_security_decision({
          allowed: false,
          reason: `firewall_denied:${verdict.reason}`,
          policy_decision: verdict,
          principal,
        });
      }
    }

    // ---- POLICY (lazy) -----------------------------------------
    const policy_engine = resolve_component<PolicyEngineLike>(
      this._runtime,
      COMPONENT_POLICY_ENGINE,
    );
    if (policy_engine !== null) {
      let verdict: PolicyDecision;
      try {
        verdict = policy_engine.evaluate({
          action,
          principal,
          org_id: principal.org_id ?? undefined,
          metadata: eval_metadata,
        });
      } catch (exc) {
        return create_a2a_security_decision({
          allowed: false,
          reason: `policy_error:${exc}`,
          principal,
        });
      }
      if (verdict.verdict === "DENY") {
        return create_a2a_security_decision({
          allowed: false,
          reason: "policy_denied",
          policy_decision: verdict,
          principal,
        });
      }
      if (verdict.verdict === "REQUIRE_HITL") {
        // El caller (evaluate) puede adjuntar approval_id si tiene cuerpo
        // de tarea; para evaluate_action REQUIRE_HITL es un deny.
        return create_a2a_security_decision({
          allowed: false,
          reason: "require_hitl",
          policy_decision: verdict,
          principal,
        });
      }
      // ALLOW / DRY_RUN → continúa.
    }

    // ---- TODOS LOS CHECKS PASARON ------------------------------
    return create_a2a_security_decision({
      allowed: true,
      reason: "allowed",
      principal,
    });
  }

  // -----------------------------------------------------------------
  // Helpers internos
  // -----------------------------------------------------------------
  private async _authenticate(token: string | null): Promise<Principal | null> {
    /** Resuelve el principal vía el autenticador del runtime.
     *
     * El default es el autenticador noop anónimo (espejo de Python). Con un
     * autenticador real, `verify` devolviendo null → denegado. El token sólo
     * se pasa a `verify`; jamás se loguea ni se guarda.
     */
    const authenticator = resolve_component<Authenticator>(
      this._runtime,
      COMPONENT_AUTHENTICATOR,
    );
    const effective = authenticator ?? new A2ANoopAuthenticator();
    try {
      return await effective.verify(token);
    } catch {
      return null;
    }
  }

  private _build_run_context(task: A2ATask, principal: Principal): A2ARunContext {
    /** RunContext para la evaluación del policy engine. */
    const risk = classify_risk(task.metadata);
    const autonomy = parse_autonomy_level(task.metadata.autonomy_level);
    return {
      execution_id: task.task_id,
      correlation_id: task.correlation_id ?? new_id("corr"),
      parent_execution_id: task.parent_execution_id,
      org_id: principal.org_id ?? "",
      agent_id: task.target,
      task: task_objective(task) || "(a2a task)",
      inputs: {},
      outputs: {},
      created_at: utc_now(),
      autonomy_level: autonomy,
      risk_level: risk,
    };
  }

  private _build_action_context(opts: {
    task_id: string | null;
    target: string | null;
    principal: Principal;
  }): A2ARunContext {
    /** RunContext mínimo para un check de tasks/get / tasks/cancel.
     *
     * No hay cuerpo de tarea: se usa RiskLevel "unknown" y autonomía
     * L0_OBSERVE — los mismos defaults de _build_run_context cuando la
     * tarea no trae metadata. `execution_id` toma el task_id consultado
     * (o un id fresco) para que audit/provenance queden correlacionables.
     */
    return {
      execution_id: opts.task_id ?? new_id("exec"),
      correlation_id: new_id("corr"),
      parent_execution_id: null,
      org_id: opts.principal.org_id ?? "",
      agent_id: opts.target ?? "a2a-server",
      task: "(a2a action query)",
      inputs: {},
      outputs: {},
      created_at: utc_now(),
      autonomy_level: "L0_OBSERVE",
      risk_level: "unknown",
    };
  }

  private async _request_approval(
    task: A2ATask,
    ctx: A2ARunContext,
  ): Promise<string | null> {
    /** Crea una solicitud de aprobación PENDING y devuelve su id.
     *
     * Devuelve null cuando no hay approval engine registrado (la tarea
     * queda denegada en ese caso — el caller trata null como "sin
     * aprobación pendiente, deny").
     */
    const approval_engine = resolve_component<ApprovalEngineLike>(
      this._runtime,
      COMPONENT_APPROVAL_ENGINE,
    );
    if (approval_engine === null) return null;
    const risk = ["low", "medium", "high"].includes(ctx.risk_level)
      ? (ctx.risk_level as "low" | "medium" | "high")
      : undefined;
    try {
      const result = await approval_engine.request({
        action: A2A_RECEIVE_ACTION,
        actor: task.requester,
        org_id: ctx.org_id || undefined,
        reason: ctx.task,
        risk,
      });
      if (result === null) return null;
      return result.id ?? result.approval_id ?? null;
    } catch {
      return null;
    }
  }
}
