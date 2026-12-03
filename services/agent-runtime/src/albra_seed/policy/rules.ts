/**
 * PolicyRule / PolicyRuleSet — reglas de política del PolicyEngine.
 * Distintas de las FirewallRule: la política trabaja con principals y
 * permisos; el firewall, con acciones y veredictos.
 */

export interface PolicyRule {
  id: string;
  /** Acción exacta o prefijo con `*` final. */
  action: string;
  effect: "allow" | "deny";
  /** Permiso RBAC exigido al principal para que el allow aplique. */
  permission?: string;
  /** Si true, un allow se convierte en REQUIRE_HITL. */
  hitl?: boolean;
  description?: string;
}

export interface PolicyRuleSet {
  name: string;
  rules: PolicyRule[];
}

export function create_rule_set(name: string, rules: PolicyRule[] = []): PolicyRuleSet {
  return { name, rules };
}

export function action_matches_rule(pattern: string, action: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith("*")) return action.startsWith(pattern.slice(0, -1));
  return pattern === action;
}
