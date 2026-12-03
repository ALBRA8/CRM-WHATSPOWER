/**
 * Tipos universales de Learning (espejo de learning/types.py).
 *
 * El mecanismo de *Universal Learning* de la SEMILLA es un **pipeline de
 * propuestas con HITL** — NO un entrenador ML. Convierte observaciones
 * (feedback, outcomes de decisiones, trazas de ejecución) en registros
 * `LearningProposal`, guía cada uno por el ciclo
 * `PROPOSED → REVIEW_REQUIRED → APPROVED → APPLIED` (o `REJECTED` /
 * `SUPERSEDED`), y hasta ahí llega. El sistema NUNCA auto-modifica código
 * ni skills; `apply()` sólo marca la propuesta como aplicada para que un
 * proceso humano/dev externo confirme que el cambio se hizo.
 *
 * Los dos enums (`LearningSignal`, `ProposalStatus`) son deliberadamente
 * agnósticos de dominio. `target_component` es uno de:
 *     "skill" | "memory" | "policy" | "tool" | "prompt" | "other"
 *
 * Este subpaquete es HERMANO de `feedback`, `memory.decisions`, `audit` y
 * `evidence`:
 *     * evidence  = "lo que sabemos"        (hechos)
 *     * audit     = "lo que pasó"           (eventos)
 *     * feedback  = "qué tan bueno fue el outcome"  (evaluación)
 *     * decision  = "qué elegimos y por qué"        (elección)
 *     * learning  = "qué deberíamos cambiar la próxima vez" (mejora)
 *
 * Los registros de learning pueden referenciar feedback_ids, decision_ids
 * y execution_ids, pero nunca los reemplazan. Prefijo de id: `learn_`.
 */

import { new_id } from "../core/types.ts";

/** Origen de la observación de learning (4 valores agnósticos de dominio). */
export type LearningSignal = "feedback" | "outcome" | "decision" | "experience";

export const LEARNING_SIGNALS: readonly LearningSignal[] = [
  "feedback",
  "outcome",
  "decision",
  "experience",
] as const;

/**
 * Ciclo de vida de una LearningProposal.
 *
 * Transiciones canónicas forzadas por LearningManager:
 *
 *     PROPOSED ─┬─> REVIEW_REQUIRED ─> APPROVED ─> APPLIED
 *               ├─> REJECTED
 *               └─> SUPERSEDED (por una propuesta más nueva)
 *
 * CRÍTICO: PROPOSED → APPLIED directo está PROHIBIDO. `apply()` sólo
 * procede con status == APPROVED — esa es la compuerta HITL. `apply()` NO
 * modifica código; sólo registra que un cambio externo fue aplicado.
 */
export type ProposalStatus =
  | "proposed"
  | "review_required"
  | "approved"
  | "rejected"
  | "applied"
  | "superseded";

export const PROPOSAL_STATUSES: readonly ProposalStatus[] = [
  "proposed",
  "review_required",
  "approved",
  "rejected",
  "applied",
  "superseded",
] as const;

/** Valores canónicos de target_component (set para validación). */
export const LEARNING_TARGET_COMPONENTS: ReadonlySet<string> = new Set([
  "skill",
  "memory",
  "policy",
  "tool",
  "prompt",
  "other",
]);

export interface LearningProposal {
  /** Prefijo `learn_` (nunca se confunde con ids `fb_`/`ev_`/`aud_`/`dec_`). */
  proposal_id: string;
  agent_id: string;
  signal_type: LearningSignal;
  source_feedback_ids: string[];
  source_decision_ids: string[];
  source_execution_ids: string[];
  /** Lo que se observó (texto libre). */
  observation: string;
  /** Descripción de la mejora propuesta. */
  proposed_change: string;
  /** Por qué se recomienda este cambio. */
  rationale: string;
  target_component: string;
  target_id: string | null;
  /** 0.0..1.0; default 0.0. */
  confidence: number;
  evidence_ids: string[];
  execution_id: string | null;
  correlation_id: string | null;
  status: ProposalStatus;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  applied_at: string | null;
  rejection_reason: string | null;
  metadata: Record<string, unknown>;
}

export interface LearningProposalInit {
  proposal_id?: string;
  agent_id: string;
  signal_type: LearningSignal;
  source_feedback_ids?: string[];
  source_decision_ids?: string[];
  source_execution_ids?: string[];
  observation: string;
  proposed_change: string;
  rationale: string;
  target_component?: string;
  target_id?: string | null;
  confidence?: number;
  evidence_ids?: string[];
  execution_id?: string | null;
  correlation_id?: string | null;
  status?: ProposalStatus;
  metadata?: Record<string, unknown>;
}

export function new_learning_proposal(init: LearningProposalInit): LearningProposal {
  return {
    proposal_id: init.proposal_id ?? new_id("learn"),
    agent_id: init.agent_id,
    signal_type: init.signal_type,
    source_feedback_ids: [...(init.source_feedback_ids ?? [])],
    source_decision_ids: [...(init.source_decision_ids ?? [])],
    source_execution_ids: [...(init.source_execution_ids ?? [])],
    observation: init.observation,
    proposed_change: init.proposed_change,
    rationale: init.rationale,
    target_component: init.target_component ?? "other",
    target_id: init.target_id ?? null,
    confidence: init.confidence ?? 0,
    evidence_ids: [...(init.evidence_ids ?? [])],
    execution_id: init.execution_id ?? null,
    correlation_id: init.correlation_id ?? null,
    status: init.status ?? "proposed",
    created_at: new Date().toISOString(),
    reviewed_at: null,
    reviewed_by: null,
    applied_at: null,
    rejection_reason: null,
    metadata: { ...(init.metadata ?? {}) },
  };
}

/** Copia profunda de una propuesta (las tiendas guardan copias propias). */
export function copy_learning_proposal(p: LearningProposal): LearningProposal {
  return {
    ...p,
    source_feedback_ids: [...p.source_feedback_ids],
    source_decision_ids: [...p.source_decision_ids],
    source_execution_ids: [...p.source_execution_ids],
    evidence_ids: [...p.evidence_ids],
    metadata: { ...p.metadata },
  };
}
