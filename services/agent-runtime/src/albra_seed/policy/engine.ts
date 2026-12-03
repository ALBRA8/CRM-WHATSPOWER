/**
 * PolicyEngine — evaluación de políticas con principals.
 *
 * Orden: deny explícito > allow (con permiso y/o hitl) > default deny.
 * Los acciónes internas del loop ("agent.loop.*") están PERMITIDAS por
 * defecto para que el birth contract funcione sin reglas manuales; una regla
 * deny explícita las puede bloquear (default deny no es anónimo: es
 * "nada externo sin regla", las fases internas del loop son de la semilla).
 */

import type { PolicyDecision, Principal } from "../core/types.ts";
import { has_permission } from "../security/roles.ts";
import { BaseComponent } from "../core/base.ts";
import { action_matches_rule, type PolicyRule, type PolicyRuleSet } from "./rules.ts";

export interface PolicyEvaluateInput {
  action: string;
  principal: Principal | null;
  org_id?: string;
  metadata?: Record<string, unknown>;
}

export class PolicyEngine extends BaseComponent {
  readonly name = "policy_engine";
  private rule_set: PolicyRuleSet;

  constructor(rule_set?: PolicyRuleSet) {
    super();
    this.rule_set = rule_set ?? { name: "default", rules: [] };
  }

  add_rule(rule: PolicyRule): void {
    this.rule_set.rules.push(rule);
  }

  set_rule_set(rule_set: PolicyRuleSet): void {
    this.rule_set = rule_set;
  }

  list_rules(): PolicyRule[] {
    return [...this.rule_set.rules];
  }

  /** Acciones internas del loop: permitidas salvo deny explícito. */
  private is_internal_loop_action(action: string): boolean {
    return action.startsWith("agent.loop.");
  }

  evaluate(input: PolicyEvaluateInput): PolicyDecision {
    const rules = this.rule_set.rules.filter((r) =>
      action_matches_rule(r.action, input.action),
    );

    // 1. Deny explícito gana siempre.
    const deny = rules.find((r) => r.effect === "deny");
    if (deny) {
      return { verdict: "DENY", rule_id: deny.id, reason: `política deny (${deny.id})` };
    }

    // 2. Allow explícito: exige permiso si la regla lo declara.
    const allow = rules.find((r) => r.effect === "allow");
    if (allow) {
      if (allow.permission) {
        if (!input.principal || !has_permission(input.principal, allow.permission)) {
          return {
            verdict: "DENY",
            rule_id: allow.id,
            reason: `sin permiso ${allow.permission}`,
          };
        }
      }
      if (allow.hitl) {
        return {
          verdict: "REQUIRE_HITL",
          rule_id: allow.id,
          reason: `política exige HITL (${allow.id})`,
        };
      }
      return { verdict: "ALLOW", rule_id: allow.id, reason: `política allow (${allow.id})` };
    }

    // 3. Sin regla: interno del loop permitido; externo default deny.
    if (this.is_internal_loop_action(input.action)) {
      return {
        verdict: "ALLOW",
        rule_id: null,
        reason: "acción interna del loop de la semilla",
      };
    }
    return {
      verdict: "DENY",
      rule_id: null,
      reason: "sin regla de política: default deny",
    };
  }

  async health(): Promise<import("../core/types.ts").ComponentHealth> {
    // Sondeo real: una acción externa sin regla debe ser DENY.
    const probe = this.evaluate({ action: "health.policy.probe", principal: null });
    return {
      healthy: probe.verdict === "DENY",
      implementation_status: "IMPLEMENTED",
    };
  }
}
