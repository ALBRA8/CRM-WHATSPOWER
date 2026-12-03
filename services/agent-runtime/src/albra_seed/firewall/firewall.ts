/**
 * ActionFirewall — DEFAULT DENY (principio 3 del README).
 *
 * Orden de evaluación (invariante):
 *   1. kill switch activo            -> DENY (kill_switch_active)
 *   2. cooldown activo               -> DENY (cooldown_active)
 *   3. rate limit excedido           -> DENY (rate_limited)
 *   4. primera regla por prioridad   -> ALLOW / REQUIRE_HITL / DRY_RUN / DENY
 *   5. sin regla que aplique         -> DENY (no_matching_rule)
 */

import type { PolicyDecision } from "../core/types.ts";
import { BaseComponent } from "../core/base.ts";
import {
  firewall_verdict_to_policy,
  rule_matches,
  type FirewallRule,
  type FirewallVerdict,
} from "./rules.ts";
import { RateLimiter } from "./rate_limit.ts";
import { CooldownManager } from "./cooldown.ts";
import { KillSwitch } from "./kill_switch.ts";

export interface FirewallEvaluateInput {
  action: string;
  actor?: string;
  org_id?: string;
  metadata?: Record<string, unknown>;
}

export interface ActionFirewallOptions {
  rules?: FirewallRule[];
  rate_limiter?: RateLimiter;
  cooldown?: CooldownManager;
  kill_switch?: KillSwitch;
}

export class ActionFirewall extends BaseComponent {
  readonly name = "firewall";
  readonly kill_switch: KillSwitch;
  readonly cooldown: CooldownManager;
  readonly rate_limiter: RateLimiter | null;
  private rules: FirewallRule[] = [];

  constructor(opts?: ActionFirewallOptions) {
    super();
    this.kill_switch = opts?.kill_switch ?? new KillSwitch();
    this.cooldown = opts?.cooldown ?? new CooldownManager();
    this.rate_limiter = opts?.rate_limiter ?? null;
    this.rules = [...(opts?.rules ?? [])];
  }

  add_rule(rule: FirewallRule): void {
    this.rules.push(rule);
  }

  list_rules(): FirewallRule[] {
    return [...this.rules];
  }

  /** Evaluación default-deny en orden invariante. */
  evaluate(input: FirewallEvaluateInput): PolicyDecision {
    // 1. Kill switch.
    if (this.kill_switch.active) {
      return {
        verdict: "DENY",
        rule_id: null,
        reason: `kill_switch_active: ${this.kill_switch.reason ?? "sin razón"}`,
      };
    }

    // 2. Cooldown por acción.
    if (this.cooldown.is_cooling(input.action)) {
      return {
        verdict: "DENY",
        rule_id: null,
        reason: `cooldown_active: ${this.cooldown.remaining_seconds(input.action)}s restantes`,
      };
    }

    // 3. Rate limit por organización (o actor o global).
    if (this.rate_limiter) {
      const key = input.org_id || input.actor || "global";
      const state = this.rate_limiter.consume(key);
      if (!state.allowed) {
        return {
          verdict: "DENY",
          rule_id: null,
          reason: `rate_limited: ventana reset en ${state.reset_at}`,
        };
      }
    }

    // 4. Reglas por prioridad descendente.
    const candidates = this.rules
      .filter((rule) => rule_matches(rule, input.action))
      .sort((a, b) => b.priority - a.priority);
    const matched = candidates[0];
    if (matched) {
      return {
        verdict: firewall_verdict_to_policy(matched.verdict as FirewallVerdict),
        rule_id: matched.id,
        reason: `regla ${matched.id} (${matched.verdict})`,
      };
    }

    // 5. Default deny.
    return {
      verdict: "DENY",
      rule_id: null,
      reason: "no_matching_rule: default deny",
    };
  }

  async health(): Promise<import("../core/types.ts").ComponentHealth> {
    // Sondeo real del MECANISMO: la evaluación debe producir un veredicto
    // válido y coherente con el kill switch (con reglas dev "*", ALLOW es
    // legítimo; la invariante default-deny la prueban los tests unitarios).
    const probe = this.evaluate({ action: "health.firewall.probe" });
    const valid = ["ALLOW", "DENY", "REQUIRE_HITL", "DRY_RUN"].includes(probe.verdict);
    const consistent = this.kill_switch.active ? probe.verdict === "DENY" : true;
    return {
      healthy: valid && consistent,
      implementation_status: "IMPLEMENTED",
      detail: this.kill_switch.active
        ? "kill switch ACTIVO: todo denegado"
        : `probe=${probe.verdict} (${probe.reason})`,
    };
  }
}
