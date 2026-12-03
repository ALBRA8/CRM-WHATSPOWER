/**
 * PolicyEvaluator — evalúa un contexto de acción aislado contra un conjunto
 * de reglas.
 *
 * Espejo Node de `policy/evaluator.py`. El evaluador NO posee las reglas:
 * recibe un `PolicyRuleSet` + un `ActionContext` y devuelve una
 * `PolicyEvaluation` (decisión + regla que aplicó + razones). Esta separación
 * permite cambiar rule sets por tenant, testear con contextos sintéticos y
 * mantener fino al PolicyEngine (policy/engine.ts, que NO se toca aquí).
 *
 * Nota: los tipos `PolicyRule`/`PolicyRuleSet` de este módulo son el espejo
 * de `policy/rules.py` (risk_threshold, actor_pattern, prioridad, decisiones
 * allow/deny/require_hitl/dry_run). `policy/rules.ts` ya declara otra forma
 * (para el PolicyEngine compacto) y no se toca.
 */

import { new_id } from "../core/types.ts";

// Re-exportado desde capabilities/matrix.ts (espejo de RiskLevel de core/types.py).
import type { RiskLevel } from "../capabilities/matrix.ts";
export type { RiskLevel };

/** Espejo del enum AutonomyLevel de core/types.py (L0..L5). */
export type AutonomyLevel =
  | "L0_OBSERVE"
  | "L1_RECOMMEND"
  | "L2_EXECUTE_SAFE"
  | "L3_EXECUTE_EXTERNAL"
  | "L4_EXECUTE_SENSITIVE"
  | "L5_SELF_IMPROVE";

/** Espejo del enum PolicyDecision de core/types.py (valores en minúsculas). */
export type PolicyDecision = "allow" | "deny" | "require_hitl" | "dry_run" | "unknown";

function utc_now(): string {
  return new Date().toISOString();
}

// =====================================================================
// Reglas (espejo de policy/rules.py — necesarias por PolicyEvaluator)
// =====================================================================

/** Regla declarativa de política. Sin conocimiento de dominio. */
export interface PolicyRule {
  rule_id: string;
  name: string;
  description: string;
  /** Glob sobre el nombre de acción/tool (fnmatch case-sensitive). */
  action_pattern: string;
  /** Glob sobre la identidad del actor. */
  actor_pattern: string;
  /** Riesgo mínimo al que aplica la regla. */
  risk_threshold: RiskLevel;
  /** Autonomía mínima requerida (solo informativo; lo impone el AutonomyManager). */
  autonomy_required: AutonomyLevel;
  /** Permiso exigido (string); vacío = sin chequeo. */
  required_permission: string;
  decision: PolicyDecision;
  /** Mayor prioridad se evalúa primero. */
  priority: number;
  enabled: boolean;
  created_at: string;
  metadata: Record<string, unknown>;
}

export type PolicyRuleInput = Partial<PolicyRule>;

const RISK_RANK: Record<RiskLevel, number> = {
  unknown: -1,
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

function risk_rank(level: RiskLevel): number {
  return RISK_RANK[level] ?? -1;
}

/**
 * Glob estilo fnmatch (case-sensitive): `*`, `?`, `[seq]`, `[!seq]`.
 * Espejo de fnmatch.fnmatchcase usado por rules.py.
 */
export function fnmatch_case(name: string, pattern: string): boolean {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "*") {
      out += ".*";
    } else if (ch === "?") {
      out += ".";
    } else if (ch === "[") {
      const close = pattern.indexOf("]", i + 1);
      if (close === -1) {
        out += "\\[";
        continue;
      }
      let body = pattern.slice(i + 1, close);
      const negated = body.startsWith("!");
      if (negated) body = body.slice(1);
      out += `[${negated ? "^" : ""}${body.replace(/[\\\]]/g, "\\$&")}]`;
      i = close;
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`).test(name);
}

export function matches_action(rule: PolicyRule, action_name: string): boolean {
  return fnmatch_case(action_name, rule.action_pattern);
}

export function matches_actor(rule: PolicyRule, actor_id: string): boolean {
  return fnmatch_case(actor_id, rule.actor_pattern);
}

/** ¿Aplica la regla a esta acción/actor/riesgo? (espejo de applies()). */
export function rule_applies(
  rule: PolicyRule,
  args: { action_name: string; actor_id: string; risk: RiskLevel },
): boolean {
  if (!rule.enabled) return false;
  if (!matches_action(rule, args.action_name)) return false;
  if (!matches_actor(rule, args.actor_id)) return false;
  if (risk_rank(args.risk) < risk_rank(rule.risk_threshold)) return false;
  return true;
}

/** Crea una regla aplicando los defaults de PolicyRule (rules.py). */
export function create_policy_rule(input: PolicyRuleInput = {}): PolicyRule {
  return {
    rule_id: input.rule_id ?? new_id("pol"),
    name: input.name ?? "",
    description: input.description ?? "",
    action_pattern: input.action_pattern ?? "*",
    actor_pattern: input.actor_pattern ?? "*",
    risk_threshold: input.risk_threshold ?? "low",
    autonomy_required: input.autonomy_required ?? "L0_OBSERVE",
    required_permission: input.required_permission ?? "",
    decision: input.decision ?? "deny",
    priority: input.priority ?? 0,
    enabled: input.enabled ?? true,
    created_at: input.created_at ?? utc_now(),
    metadata: { ...(input.metadata ?? {}) },
  };
}

/**
 * Conjunto ordenado de reglas. Gana la primera coincidencia
 * (prioridad desc, luego orden de inserción).
 */
export class PolicyRuleSet {
  private _rules: PolicyRule[] = [];
  private _insertion_order = new Map<string, number>();
  private _next_order = 0;

  add(rule: PolicyRule): void {
    if (!this._insertion_order.has(rule.rule_id)) {
      this._insertion_order.set(rule.rule_id, this._next_order);
      this._next_order += 1;
    }
    this._rules.push(rule);
    // Orden estable: prioridad desc, luego orden de inserción asc.
    this._rules.sort(
      (a, b) =>
        b.priority - a.priority ||
        (this._insertion_order.get(a.rule_id) ?? 0) - (this._insertion_order.get(b.rule_id) ?? 0),
    );
  }

  remove(rule_id: string): boolean {
    const index = this._rules.findIndex((r) => r.rule_id === rule_id);
    if (index === -1) return false;
    this._rules.splice(index, 1);
    this._insertion_order.delete(rule_id);
    return true;
  }

  list_rules(): PolicyRule[] {
    return [...this._rules];
  }

  first_match(args: { action_name: string; actor_id: string; risk: RiskLevel }): PolicyRule | null {
    for (const rule of this._rules) {
      // ya ordenadas por prioridad desc
      if (rule_applies(rule, args)) return rule;
    }
    return null;
  }
}

// =====================================================================
// ActionContext + PolicyEvaluation
// =====================================================================

/** Contexto normalizado para la evaluación de política (modelo pydantic). */
export interface ActionContext {
  action_name: string;
  actor_id: string;
  risk: RiskLevel;
  autonomy: AutonomyLevel;
  /** El llamador pre-chequea el permiso. */
  has_permission: boolean;
  is_external: boolean;
  is_dry_run_capable: boolean;
  metadata: Record<string, unknown>;
}

export type ActionContextInput = Partial<Omit<ActionContext, "action_name" | "actor_id">> & {
  action_name: string;
  actor_id: string;
};

/** Fábrica de ActionContext con los defaults del modelo pydantic. */
export function create_action_context(input: ActionContextInput): ActionContext {
  return {
    action_name: input.action_name,
    actor_id: input.actor_id,
    risk: input.risk ?? "unknown",
    autonomy: input.autonomy ?? "L0_OBSERVE",
    has_permission: input.has_permission ?? true,
    is_external: input.is_external ?? false,
    is_dry_run_capable: input.is_dry_run_capable ?? false,
    metadata: { ...(input.metadata ?? {}) },
  };
}

export interface PolicyEvaluationInput {
  evaluation_id?: string;
  decision?: PolicyDecision;
  matched_rule_id?: string | null;
  reasons?: string[];
  evaluated_at?: string;
  context?: ActionContext | null;
}

/** Resultado de una evaluación de política individual. */
export class PolicyEvaluation {
  evaluation_id: string;
  decision: PolicyDecision;
  matched_rule_id: string | null;
  reasons: string[];
  evaluated_at: string;
  context: ActionContext | null;

  constructor(init: PolicyEvaluationInput = {}) {
    this.evaluation_id = init.evaluation_id ?? new_id("poleval");
    this.decision = init.decision ?? "deny";
    this.matched_rule_id = init.matched_rule_id ?? null;
    this.reasons = [...(init.reasons ?? [])];
    this.evaluated_at = init.evaluated_at ?? utc_now();
    this.context = init.context ?? null;
  }

  allow(): this {
    this.decision = "allow";
    return this;
  }

  deny(reason: string): this {
    this.decision = "deny";
    if (reason && !this.reasons.includes(reason)) this.reasons.push(reason);
    return this;
  }

  require_hitl(reason: string): this {
    this.decision = "require_hitl";
    if (reason && !this.reasons.includes(reason)) this.reasons.push(reason);
    return this;
  }

  dry_run(reason: string): this {
    this.decision = "dry_run";
    if (reason && !this.reasons.includes(reason)) this.reasons.push(reason);
    return this;
  }
}

// =====================================================================
// PolicyEvaluator
// =====================================================================

/**
 * Evalúa un ActionContext contra un PolicyRuleSet.
 *
 * Algoritmo:
 *  1. Busca la primera regla que aplique (prioridad desc). Si no hay,
 *     DEFAULT-DENY.
 *  2. Si la regla exige `required_permission` y `has_permission` es false →
 *     ALLOW se degrada a DENY; REQUIRE_HITL se mantiene.
 *  3. Si la acción es externa Y no soporta dry-run Y la decisión es DRY_RUN →
 *     se escala a REQUIRE_HITL.
 *  4. Devuelve PolicyEvaluation.
 */
export class PolicyEvaluator {
  rule_set: PolicyRuleSet;

  constructor(rule_set?: PolicyRuleSet) {
    this.rule_set = rule_set ?? new PolicyRuleSet();
  }

  evaluate(ctx: ActionContext): PolicyEvaluation {
    const rule = this.rule_set.first_match({
      action_name: ctx.action_name,
      actor_id: ctx.actor_id,
      risk: ctx.risk,
    });
    if (rule === null) {
      return new PolicyEvaluation({
        decision: "deny",
        reasons: ["no_matching_policy_rule"],
        context: ctx,
      });
    }

    const evaluation = new PolicyEvaluation({
      decision: rule.decision,
      matched_rule_id: rule.rule_id,
      context: ctx,
    });

    // Compuerta de permiso: el permiso requerido debe estar presente.
    if (rule.required_permission && !ctx.has_permission) {
      if (rule.decision === "allow") {
        evaluation.decision = "deny";
        evaluation.reasons.push(`missing_permission:${rule.required_permission}`);
      } else {
        evaluation.reasons.push(`missing_permission:${rule.required_permission}`);
      }
    }

    // Compuerta de dry-run: una acción externa sin soporte de dry-run no
    // puede quedar en DRY_RUN — se escala a REQUIRE_HITL.
    if (
      evaluation.decision === "dry_run" &&
      ctx.is_external &&
      !ctx.is_dry_run_capable
    ) {
      evaluation.decision = "require_hitl";
      evaluation.reasons.push("external_action_not_dry_run_capable");
    }

    return evaluation;
  }
}
