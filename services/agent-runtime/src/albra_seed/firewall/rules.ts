/**
 * FirewallRule — reglas del ActionFirewall.
 *
 * Match por nombre de acción: exacto, prefijo con `*` final (p. ej.
 * "tool.echo.*"), o `*` global (SOLO para bootstraps de desarrollo).
 */

import type { PolicyVerdict } from "../core/types.ts";

export type FirewallVerdict = "allow" | "deny" | "require_hitl" | "dry_run";

export interface FirewallRule {
  id: string;
  /** Acción exacta, prefijo con * final, o "*" global. */
  action: string;
  verdict: FirewallVerdict;
  priority: number;
  description?: string;
}

/** ¿La regla aplica a la acción dada? (exacto > prefijo > global). */
export function rule_matches(rule: FirewallRule, action: string): boolean {
  if (rule.action === "*") return true;
  if (rule.action.endsWith("*")) {
    return action.startsWith(rule.action.slice(0, -1));
  }
  return rule.action === action;
}

/** Convierte un veredicto de firewall al PolicyVerdict universal. */
export function firewall_verdict_to_policy(v: FirewallVerdict): PolicyVerdict {
  switch (v) {
    case "allow":
      return "ALLOW";
    case "deny":
      return "DENY";
    case "require_hitl":
      return "REQUIRE_HITL";
    case "dry_run":
      return "DRY_RUN";
  }
}
