/**
 * AutonomyMatrix — nivel mínimo requerido por (tipo de acción, riesgo).
 */

export type ActionType =
  | "observe"
  | "answer"
  | "tool_safe"
  | "tool_risky"
  | "external"
  | "delegate";

export type Risk = "low" | "medium" | "high";

const MATRIX: Record<ActionType, Record<Risk, number>> = {
  observe: { low: 0, medium: 0, high: 1 },
  answer: { low: 1, medium: 1, high: 2 },
  tool_safe: { low: 2, medium: 2, high: 3 },
  tool_risky: { low: 3, medium: 3, high: 4 },
  external: { low: 3, medium: 4, high: 5 },
  delegate: { low: 4, medium: 4, high: 5 },
};

export class AutonomyMatrix {
  /** Nivel mínimo requerido; desconocido => L5 (conservador). */
  required_level(action_type: ActionType, risk: Risk): number {
    return MATRIX[action_type]?.[risk] ?? 5;
  }

  summary(): Record<string, Record<string, number>> {
    return JSON.parse(JSON.stringify(MATRIX)) as Record<string, Record<string, number>>;
  }
}
