/**
 * AutonomyManager — ambas compuertas: autonomía Y permiso.
 *
 * Regla (igual que la semilla Python):
 * - nivel < requerido                -> DENY (autonomía insuficiente)
 * - nivel OK pero permiso ausente    -> REQUIRE_HITL (requiere humano)
 * - nivel OK y permiso presente      -> ALLOW
 */

import { AutonomyMatrix, type ActionType, type Risk } from "./matrix.ts";
import { autonomy_level_name } from "./levels.ts";
import type { AutonomyProfile } from "./profile.ts";

export interface AutonomyDecision {
  allowed: boolean;
  require_hitl: boolean;
  reason: string;
}

export class AutonomyManager {
  readonly matrix: AutonomyMatrix;

  constructor(matrix?: AutonomyMatrix) {
    this.matrix = matrix ?? new AutonomyMatrix();
  }

  evaluate(
    profile: AutonomyProfile,
    permission: string,
    action_type: ActionType,
    risk: Risk = "low",
  ): AutonomyDecision {
    const required = this.matrix.required_level(action_type, risk);
    if (profile.level < required) {
      return {
        allowed: false,
        require_hitl: false,
        reason: `autonomía insuficiente: ${autonomy_level_name(profile.level)} < requerido ${autonomy_level_name(required)} (${action_type}/${risk})`,
      };
    }
    if (!profile.can(permission)) {
      return {
        allowed: false,
        require_hitl: true,
        reason: `nivel OK pero sin permiso ${permission}: requiere HITL`,
      };
    }
    return {
      allowed: true,
      require_hitl: false,
      reason: `autonomía ${autonomy_level_name(profile.level)} + permiso ${permission} OK`,
    };
  }
}
