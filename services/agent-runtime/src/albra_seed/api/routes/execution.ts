/**
 * Rutas de ejecución y aprobaciones (HITL) con fronteras default-deny.
 *
 * Espejo Node de `albra_seed/api/routes/execution.py`: POST /execution puede
 * ejecutar tools, así que exige perímetro de seguridad, principal Bearer
 * verificado, regla de política execution:run explícita y permiso RBAC
 * correspondiente. Sin perímetro o sin configuración de auth/RBAC se falla
 * cerrado. La frontera de errores jamás devuelve texto crudo de la excepción
 * (puede contener credenciales).
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { Principal } from "../../core/types.ts";
import { ContractViolationError } from "../../core/errors.ts";
import { has_permission } from "../../security/roles.ts";
import type { Runtime } from "../../runtime/runtime.ts";
import { Agent } from "../../runtime/agent.ts";
import { create_default_identity } from "../../core/identity.ts";
import { ContextManager } from "../../context/manager.ts";
import type { ApprovalEngine } from "../../approvals/engine.ts";
import type { ExecutionRunner } from "../../execution/runner.ts";
import type { PolicyEngine } from "../../policy/engine.ts";
import type { ActionFirewall } from "../../firewall/firewall.ts";
import type { Authenticator } from "../../security/auth.ts";
import {
  json_response,
  parse_bearer,
  read_json_body,
  send_error,
} from "../http_utils.ts";
import type { Router } from "../router.ts";
import type { RequestContext } from "../context.ts";
import {
  approval_decision_contract,
  execution_request_contract,
} from "../../contracts/schemas.ts";
import { execution_request_schema } from "../schemas.ts";

/** True si el Runtime tiene al menos una compuerta de seguridad registrada
 * (firewall O policy engine). Cuando AMBAS faltan, cualquier ejecución de
 * tool sería fail-open — lo que prohíbe el contrato DEFAULT-DENY. */
function runtime_has_security_perimeter(runtime: Runtime): boolean {
  const firewall = runtime.try_get_component("firewall");
  const policy = runtime.try_get_component("policy_engine");
  return firewall !== null || policy !== null;
}

/** Mapa SeedError -> status HTTP del envelope congelado (igual que server.ts). */
function seed_error_status(code: string): number {
  switch (code) {
    case "validation_error":
    case "contract_violation":
    case "invalid_json":
    case "empty_body":
    case "payload_too_large":
      return 422;
    case "not_found":
      return 404;
    case "permission_denied":
    case "firewall_denied":
      return 403;
    case "rate_limited":
      return 429;
    case "approval_required":
      return 202;
    case "kill_switch_active":
      return 403;
    default:
      return 500;
  }
}

function handle_error(res: ServerResponse, error: unknown): void {
  const code = (error as { code?: string }).code;
  if (typeof code === "string" && code.length > 0) {
    send_error(
      res,
      seed_error_status(code),
      code,
      error instanceof Error ? error.message : String(error),
      (error as { details?: Record<string, unknown> }).details,
    );
    return;
  }
  send_error(res, 500, "internal_error", error instanceof Error ? error.message : String(error));
}

/** Autenticación fail-closed (patrón Node del server.ts). Devuelve principal
 * o YA respondió error. Espejo local de `verified_principal` del Python. */
async function authenticate(
  runtime: Runtime,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Principal | null> {
  const authenticator = runtime.try_get_component<Authenticator>("authenticator");
  const production =
    runtime.config.environment === "production" ||
    process.env["RENDER"] !== undefined ||
    process.env["DYNO"] !== undefined;
  const fail_closed =
    !authenticator ||
    authenticator.kind === "noop" ||
    (production && authenticator.kind === "dev");
  if (fail_closed) {
    send_error(
      res,
      503,
      "service_unavailable",
      "sin autenticador real configurado: endpoints autenticados denegados (fail-closed)",
    );
    return null;
  }
  const token = parse_bearer(req);
  if (!token) {
    send_error(res, 401, "unauthorized", "falta token Bearer");
    return null;
  }
  const principal = await authenticator.verify(token);
  if (!principal) {
    send_error(res, 401, "invalid_token", "token inválido o expirado");
    return null;
  }
  return principal;
}

function require_permission(
  res: ServerResponse,
  principal: Principal,
  permission: string,
): boolean {
  if (!has_permission(principal, permission)) {
    send_error(res, 403, "unauthorized_scope", `sin permiso ${permission}`);
    return false;
  }
  return true;
}

/** Registra las rutas de ejecución + aprobaciones sobre el router. */
export function register_execution_routes(router: Router, ctx: RequestContext): void {
  const runtime = ctx.runtime;

  // ---------------------------------------------------------- POST /execution
  router.post("/api/v1/execution", async (req, res) => {
    try {
      // Contrato Node histórico (task/org_id) con alias Python (input/...).
      // Un cuerpo que no encaja en NINGUNO de los dos => contract_violation.
      const raw = (await read_json_body(req)) as Record<string, unknown>;
      let body: { task: string; org_id?: string | null; parent_execution_id?: string | null };
      if (typeof raw["task"] === "string") {
        body = execution_request_contract.parse(raw);
      } else {
        let parsed_input: string;
        try {
          parsed_input = execution_request_schema.parse(raw).input;
        } catch {
          throw new ContractViolationError(
            "cuerpo inválido para execution.request: se requiere 'task' (o 'input')",
          );
        }
        body = execution_request_contract.parse({ ...raw, task: parsed_input });
      }

      // SECURITY CONTRACT (BLOQ 2): sin perímetro de seguridad, la superficie
      // HTTP no ejecuta nada (evita puerta abierta para tools).
      if (!runtime_has_security_perimeter(runtime)) {
        send_error(
          res,
          503,
          "service_unavailable",
          "execution endpoint requires a security perimeter (firewall or policy engine) configured on the Runtime. Register one before exposing /execution over HTTP.",
        );
        return;
      }

      const principal = await authenticate(runtime, req, res);
      if (principal === null) return;
      if (!require_permission(res, principal, "execution:run")) return;

      const execution_agent = new Agent(create_default_identity(runtime.config.agent_name), runtime);
      const runner = runtime.get_component<ExecutionRunner>("execution_runner");

      // Firewall: acción externa de API — default deny sin regla.
      const firewall = runtime.get_component<ActionFirewall>("firewall");
      const verdict = firewall.evaluate({
        action: "api.execution.run",
        actor: principal.subject,
        org_id: body.org_id ?? principal.org_id ?? "",
      });
      if (verdict.verdict === "DENY") {
        send_error(res, 403, "firewall_denied", `acción denegada por firewall: ${verdict.reason}`);
        return;
      }

      const dry_run = verdict.verdict === "DRY_RUN";
      if (dry_run) {
        json_response(res, 200, {
          dry_run: true,
          would_execute: { task: body.task, org_id: body.org_id ?? null },
          verdict: "simulated_no_side_effect",
        });
        return;
      }

      // Policy: si pide HITL, crear aprobación y responder 202.
      const policy = runtime.get_component<PolicyEngine>("policy_engine");
      const policy_decision = policy.evaluate({
        action: "api.execution.run",
        principal,
        org_id: body.org_id ?? principal.org_id ?? "",
      });
      if (policy_decision.verdict === "REQUIRE_HITL") {
        const engine = runtime.get_component<ApprovalEngine>("approval_engine");
        const approval = await engine.request({
          action: "api.execution.run",
          actor: principal.subject,
          org_id: body.org_id ?? principal.org_id ?? "",
          reason: "la política exige aprobación humana para esta ejecución",
          risk: "medium",
        });
        json_response(res, 202, {
          approval_required: true,
          approval_id: approval.id,
          storage_scope: engine.store.storage_scope,
        });
        return;
      }
      if (policy_decision.verdict === "DENY") {
        send_error(res, 403, "unauthorized_scope", `política denegada: ${policy_decision.reason}`);
        return;
      }

      const context_manager = runtime.get_component<ContextManager>("context_manager");
      const exec_ctx = context_manager.create_context(body.task, {
        org_id: body.org_id ?? principal.org_id ?? "",
        agent_id: runtime.config.agent_name,
        parent_execution_id: body.parent_execution_id ?? null,
      });
      const response = await runner.run(execution_agent, exec_ctx);
      // Caché de la traza para GET /execution/{id} (espejo ctx.store_trace).
      ctx.store_trace(response.execution_id, {
        execution_id: response.execution_id,
        correlation_id: response.correlation_id,
        requested_by: principal.subject,
        metadata: response.metadata ?? {},
      });
      json_response(res, 200, {
        execution_id: response.execution_id,
        correlation_id: response.correlation_id,
        content: response.content,
        metadata: response.metadata,
      });
    } catch (error) {
      handle_error(res, error);
    }
  });

  // ---------------------------------------------------- GET /execution/:id
  router.get("/api/v1/execution/:id", async (req, res, params) => {
    const principal = await authenticate(runtime, req, res);
    if (principal === null) return;
    if (!require_permission(res, principal, "execution:read")) return;
    try {
      const execution_id = params["id"] ?? "";
      const runner = runtime.get_component<ExecutionRunner>("execution_runner");
      const trace = runner.get_trace(execution_id);
      if (trace) {
        const owner = trace.principal_subject;
        const can_read_any = has_permission(principal, "execution:read:any");
        if (
          !can_read_any &&
          owner !== null &&
          owner !== `agent:${principal.subject}` &&
          owner !== principal.subject
        ) {
          send_error(res, 403, "forbidden", "traza de otra owner (owner-scoped)");
          return;
        }
        json_response(res, 200, {
          ...trace.to_summary(),
          org_id: trace.org_id,
          principal_subject: trace.principal_subject,
          steps: trace.steps,
        });
        return;
      }
      // Fallback: traza cacheada por el POST de esta instancia (espejo Python).
      const cached = ctx.get_trace(execution_id);
      if (cached) {
        const owner = cached["requested_by"];
        if (owner !== principal.subject && !has_permission(principal, "execution:read:any")) {
          send_error(res, 403, "forbidden", "traza de otra owner (owner-scoped)");
          return;
        }
        json_response(res, 200, {
          execution_id,
          found: true,
          trace: (cached["trace"] as unknown[]) ?? [],
          metadata: ctx.redacted(cached["metadata"] ?? {}),
        });
        return;
      }
      send_error(res, 404, "not_found", "traza de ejecución no encontrada");
    } catch (error) {
      handle_error(res, error);
    }
  });

  // ---------------------------------------------------------- approvals
  router.get("/api/v1/approvals/pending", async (req, res) => {
    const principal = await authenticate(runtime, req, res);
    if (principal === null) return;
    if (!require_permission(res, principal, "approval:list")) return;
    const engine = runtime.get_component<ApprovalEngine>("approval_engine");
    const org_filter = principal.org_id ?? undefined;
    const approvals = await engine.pending(org_filter);
    json_response(res, 200, { storage_scope: engine.store.storage_scope, approvals });
  });

  router.post("/api/v1/approvals/:id/decision", async (req, res, params) => {
    const principal = await authenticate(runtime, req, res);
    if (principal === null) return;
    if (!require_permission(res, principal, "approval:decide")) return;
    try {
      const body = approval_decision_contract.parse(await read_json_body(req));
      const engine = runtime.get_component<ApprovalEngine>("approval_engine");
      const request = await engine.decide(params["id"] ?? "", body);
      json_response(res, 200, request);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "not_found") {
        send_error(res, 404, "not_found", error instanceof Error ? error.message : "no encontrada");
        return;
      }
      if (code === "validation_error") {
        send_error(res, 409, "already_decided", error instanceof Error ? error.message : "ya decidida");
        return;
      }
      handle_error(res, error);
    }
  });

  // Reanudación explícita de una aprobación (espejo de /approvals/:id/resume
  // del Python: reanuda la llamada exacta persistida; jamás re-ejecuta
  // razonamiento del modelo). Sin capacidad de reanudación registrada en el
  // agente, la ruta falla 404 de forma honesta.
  router.post("/api/v1/approvals/:id/resume", async (req, res, params) => {
    const principal = await authenticate(runtime, req, res);
    if (principal === null) return;
    if (!require_permission(res, principal, "approval:resume")) return;
    const engine = runtime.get_component<ApprovalEngine>("approval_engine");
    const request = await engine.get(params["id"] ?? "");
    if (request === null) {
      send_error(res, 404, "not_found", "approval not found");
      return;
    }
    // El runtime Node no registra agentes con resume_approved_approval aún:
    // sin agente original registrado, espejo el 404 del Python.
    const agent_ref = (request as { context_ref?: Record<string, unknown> }).context_ref?.["agent_id"];
    const agent = typeof agent_ref === "string" ? ctx.get_agent(agent_ref) : null;
    if (agent === null || typeof (agent as { resume_approved_approval?: unknown }).resume_approved_approval !== "function") {
      send_error(res, 404, "not_found", "original agent is not registered");
      return;
    }
    const result = await (agent as unknown as {
      resume_approved_approval: (id: string, opts: { resumed_by: string }) => Promise<unknown>;
    }).resume_approved_approval(params["id"] ?? "", { resumed_by: principal.subject });
    json_response(res, 200, {
      approval_id: params["id"],
      status: "completed",
      resumed_by: principal.subject,
      tool_result: ctx.redacted(result),
    });
  });
}
