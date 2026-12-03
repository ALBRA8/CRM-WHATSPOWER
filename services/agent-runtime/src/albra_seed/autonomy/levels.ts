/**
 * AutonomyLevel L0..L5 — lo que el agente PUEDE decidir por sí mismo.
 * (Autonomía ≠ permiso: nivel alto NO salta verificaciones de permisos.)
 */

export const AutonomyLevel = {
  L0_OBSERVE: 0,
  L1_ANSWER: 1,
  L2_EXECUTE_SAFE: 2,
  L3_EXECUTE_RISKY: 3,
  L4_DELEGATE: 4,
  L5_FULL: 5,
} as const;

export type AutonomyLevelName = keyof typeof AutonomyLevel;

export const AUTONOMY_LEVEL_NAMES: Record<number, string> = {
  0: "L0_OBSERVE",
  1: "L1_ANSWER",
  2: "L2_EXECUTE_SAFE",
  3: "L3_EXECUTE_RISKY",
  4: "L4_DELEGATE",
  5: "L5_FULL",
};

export function autonomy_level_name(level: number): string {
  return AUTONOMY_LEVEL_NAMES[level] ?? `L${level}_UNKNOWN`;
}
