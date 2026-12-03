/**
 * Tipos universales de Feedback (espejo de feedback/types.py).
 *
 * El feedback es la abstracción universal de la SEMILLA para la
 * *evaluación de outcomes*: cualquier subsistema (humano, evaluador
 * automático, monitor de sistema, otro agente) puede registrar que un
 * outcome observado coincidió / no coincidió con el esperado,
 * opcionalmente enlazado a un DecisionRecord y respaldado por evidencia.
 *
 * El enum FeedbackType es deliberadamente AGNÓSTICO de dominio. Sólo
 * captura la *clase* de feedback. Cualquier clasificación de dominio vive
 * en `metadata`.
 *
 * Este subpaquete es hermano de `evidence` y `audit`. NO es una
 * re-implementación de ninguno:
 *   * `Evidence`   = "lo que sabemos" (los hechos).
 *   * `AuditEntry` = "lo que pasó" (los eventos).
 *   * `Feedback`   = "qué tan bueno fue el outcome" (la evaluación).
 *
 * Los tres son complementarios; los registros de feedback pueden
 * *referenciar* evidence ids y entradas de auditoría, pero nunca los
 * reemplazan.
 */

import { new_id } from "../core/types.ts";

/**
 * Categorías de feedback agnósticas de dominio. Seis valores,
 * deliberadamente ortogonales. HUMAN_FEEDBACK / SYSTEM_FEEDBACK /
 * AUTOMATED_EVALUATION describen el *origen*; POSITIVE / NEGATIVE /
 * CORRECTION describen su *polaridad*. Los dos ejes son independientes.
 */
export type FeedbackType =
  | "positive"
  | "negative"
  | "correction"
  | "human_feedback"
  | "system_feedback"
  | "automated_evaluation";

export const FEEDBACK_TYPES: readonly FeedbackType[] = [
  "positive",
  "negative",
  "correction",
  "human_feedback",
  "system_feedback",
  "automated_evaluation",
] as const;

export interface FeedbackRecord {
  /** Prefijo `fb_` (nunca se confunde con ids `ev_` de evidence ni `aud_`
   * de audit). */
  feedback_id: string;
  execution_id: string | null;
  correlation_id: string | null;
  /** El agente al que aplica el feedback. */
  agent_id: string;
  task_id: string | null;
  context_id: string | null;
  /** Lo que el llamador esperaba (libre). */
  expected_outcome: unknown;
  /** Lo que realmente pasó (libre). */
  actual_outcome: unknown;
  /** Texto libre describiendo la evaluación. */
  evaluation: string;
  feedback_type: FeedbackType;
  /** Quién/qué generó el feedback. */
  source: string;
  /** human | system | automated | agent | external. */
  source_type: string;
  /** 0.0..1.0; default 0.0. */
  confidence: number;
  evidence_ids: string[];
  /** Enlace a un registro de Provenance (opcional). */
  provenance_id: string | null;
  /** Enlace a un DecisionRecord (opcional). */
  decision_id: string | null;
  /** Enlace a una Skill (opcional). */
  skill_id: string | null;
  timestamp: string;
  metadata: Record<string, unknown>;
}

export interface FeedbackRecordInit {
  feedback_id?: string;
  execution_id?: string | null;
  correlation_id?: string | null;
  agent_id: string;
  task_id?: string | null;
  context_id?: string | null;
  expected_outcome?: unknown;
  actual_outcome?: unknown;
  evaluation: string;
  feedback_type: FeedbackType;
  source: string;
  source_type: string;
  confidence?: number;
  evidence_ids?: string[];
  provenance_id?: string | null;
  decision_id?: string | null;
  skill_id?: string | null;
  metadata?: Record<string, unknown>;
}

export function new_feedback_record(init: FeedbackRecordInit): FeedbackRecord {
  return {
    feedback_id: init.feedback_id ?? new_id("fb"),
    execution_id: init.execution_id ?? null,
    correlation_id: init.correlation_id ?? null,
    agent_id: init.agent_id,
    task_id: init.task_id ?? null,
    context_id: init.context_id ?? null,
    expected_outcome: init.expected_outcome ?? null,
    actual_outcome: init.actual_outcome ?? null,
    evaluation: init.evaluation,
    feedback_type: init.feedback_type,
    source: init.source,
    source_type: init.source_type,
    confidence: clamp01(init.confidence ?? 0),
    evidence_ids: [...(init.evidence_ids ?? [])],
    provenance_id: init.provenance_id ?? null,
    decision_id: init.decision_id ?? null,
    skill_id: init.skill_id ?? null,
    timestamp: new Date().toISOString(),
    metadata: { ...(init.metadata ?? {}) },
  };
}

export function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

/** Copia profunda (las tiendas guardan copias propias). */
export function copy_feedback_record(r: FeedbackRecord): FeedbackRecord {
  return { ...r, evidence_ids: [...r.evidence_ids], metadata: { ...r.metadata } };
}
