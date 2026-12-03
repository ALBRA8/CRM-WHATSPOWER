/**
 * ProposalGenerator — convierte observaciones en LearningProposal
 * (espejo de learning/proposal.py).
 *
 * El generador es el *sensor* del pipeline de Universal Learning. Lee de
 * los subsistemas existentes (feedback, memoria de decisiones, trazas de
 * ejecución) y sintetiza `LearningProposal` cuando los patrones lo
 * justifican. El `LearningManager` es el *actor* que guía cada propuesta
 * por su ciclo HITL.
 *
 * Este módulo SOLO produce instancias `LearningProposal` — NO las
 * persiste. El llamador decide si alimentarlas a un LearningManager. Eso
 * mantiene el generador trivialmente testeable.
 *
 * Reglas de diseño (CRÍTICAS):
 *   * SIN entrenamiento ML — el generador usa reglas simples de
 *     agregación.
 *   * SIN auto-modificación de código — las propuestas son registros
 *     inertes.
 *   * CorrelationTracker se reutiliza best-effort.
 *
 * Adaptación honesta al modelo Node: la ExecutionTrace node no lleva una
 * lista de `warnings` separada (sólo pasos con error), así que la señal
 * EXPERIENCE opera sobre errores de pasos; las warnings del original no
 * tienen equivalente y se consideran vacías.
 */

import { correlation } from "../context/correlation.ts";
import type { ExecutionTrace } from "../execution/trace.ts";
import type { FeedbackManager } from "../feedback/manager.ts";
import type { FeedbackRecord } from "../feedback/types.ts";
import type { DecisionMemory } from "../memory/decision_store.ts";
import type { DecisionRecord } from "../memory/decisions.ts";
import {
  LEARNING_TARGET_COMPONENTS,
  new_learning_proposal,
  type LearningProposal,
  type LearningSignal,
} from "./types.ts";

/** Palabras clave que, presentes en un DecisionRecord.outcome, indican que
 * el outcome no cumplió la expectativa. Match en minúsculas. */
const OUTCOME_NEGATIVE_KEYWORDS: readonly string[] = [
  "fail",
  "failed",
  "wrong",
  "incorrect",
  "error",
  "rejected",
  "rollback",
  "mismatch",
  "timeout",
  "exception",
];

type FeedbackLike = FeedbackRecord;

function infer_target_component(rec: FeedbackLike): string {
  /** Prioridad:
   *   1. rec.metadata["target_component"] si es un valor conocido.
   *   2. rec.skill_id → "skill".
   *   3. rec.metadata["target"] si es un valor conocido.
   *   4. "other".
   */
  const md = rec.metadata ?? {};
  if (typeof md === "object" && md !== null) {
    const explicit = (md as Record<string, unknown>)["target_component"];
    if (typeof explicit === "string" && LEARNING_TARGET_COMPONENTS.has(explicit)) {
      return explicit;
    }
    const target = (md as Record<string, unknown>)["target"];
    if (typeof target === "string" && LEARNING_TARGET_COMPONENTS.has(target)) {
      return target;
    }
  }
  if (rec.skill_id) return "skill";
  return "other";
}

function safe_correlation(): { execution_id: string | null; correlation_id: string | null } {
  /** (execution_id, correlation_id) del contexto actual. Best-effort:
   * devuelve nulls si el tracker no tiene scope. */
  try {
    const frame = correlation.current();
    if (frame === null) return { execution_id: null, correlation_id: null };
    return { execution_id: frame.execution_id, correlation_id: frame.correlation_id };
  } catch {
    return { execution_id: null, correlation_id: null };
  }
}

function merge_unique(lists: (string[] | null | undefined)[]): string[] {
  /** Aplana lista-de-listas en una lista dedup de strings preservando el
   * orden de primera aparición. Los no-string se omiten. */
  const out: string[] = [];
  const seen = new Set<string>();
  for (const src of lists) {
    for (const item of src ?? []) {
      if (typeof item !== "string") continue;
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
  }
  return out;
}

function collect_evidence(records: { evidence_ids?: string[] | null }[]): string[] {
  return merge_unique(records.map((r) => r.evidence_ids ?? null));
}

function avg_confidence(records: { confidence?: number | null }[]): number {
  if (records.length === 0) return 0;
  let total = 0;
  let n = 0;
  for (const r of records) {
    const c = r.confidence;
    if (typeof c === "number" && Number.isFinite(c)) {
      total += c;
      n += 1;
    }
  }
  if (n === 0) return 0;
  return Math.max(0, Math.min(1, total / n));
}

function collect_decision_ids(records: { decision_id?: string | null }[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    const did = r.decision_id;
    if (did && !seen.has(did)) {
      seen.add(did);
      out.push(did);
    }
  }
  return out;
}

function collect_execution_ids(records: { execution_id?: string | null }[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    const eid = r.execution_id;
    if (eid && !seen.has(eid)) {
      seen.add(eid);
      out.push(eid);
    }
  }
  return out;
}

export class ProposalGenerator {
  /** Sintetiza LearningProposal desde observaciones existentes.
   *
   * Los tres puntos de entrada son async (leen de tiendas async). Cada uno
   * devuelve UNA propuesta o null si la condición disparadora no se cumplió.
   * El generador NUNCA persiste la propuesta — ese es trabajo del
   * LearningManager.
   */

  // ------------------------------------------------------------------
  // Señal 1: agregación de feedback
  // ------------------------------------------------------------------

  async from_feedback(input: {
    agent_id: string;
    feedback_ids: string[];
    feedback_manager: FeedbackManager;
  }): Promise<LearningProposal | null> {
    /** Produce una propuesta cuando >= 3 registros de feedback del mismo
     * FeedbackType apuntan al mismo target_component. Devuelve null en
     * caso contrario. */
    const { agent_id, feedback_ids, feedback_manager } = input;
    if (feedback_ids.length < 3) return null;

    const records: FeedbackLike[] = [];
    for (const fid of feedback_ids) {
      const rec = await feedback_manager.get(fid);
      if (rec !== null) records.push(rec);
    }
    if (records.length < 3) return null;

    // Agrupa por (feedback_type, target_component) — elige el grupo
    // dominante. Tie-break por orden de primera aparición.
    const groups = new Map<string, FeedbackLike[]>();
    for (const r of records) {
      const key = `${r.feedback_type}|${infer_target_component(r)}`;
      const bucket = groups.get(key);
      if (bucket) bucket.push(r);
      else groups.set(key, [r]);
    }
    let dominant_key = "";
    let dominant: FeedbackLike[] = [];
    let best_len = 0;
    for (const [key, bucket] of groups) {
      if (bucket.length > best_len) {
        best_len = bucket.length;
        dominant_key = key;
        dominant = bucket;
      }
    }
    if (dominant.length < 3) return null;

    const [fb_type_str, target_component] = dominant_key.split("|");
    const snippets = dominant.map((r) => r.evaluation ?? "");
    const observation =
      `${dominant.length} ${fb_type_str} feedback records targeting ` +
      `'${target_component}': ${snippets.join(" | ").slice(0, 500)}`;
    const proposed_change =
      `Review and revise ${target_component} behaviour based on ` +
      `${dominant.length} ${fb_type_str} feedback signals.`;
    const rationale =
      "Repeated feedback of the same type against the same target " +
      "is a strong indicator of a systematic issue rather than a " +
      "one-off error.";

    let { execution_id: exec_id, correlation_id: corr_id } = safe_correlation();
    if (exec_id === null) {
      const exec_ids = collect_execution_ids(dominant);
      if (exec_ids.length > 0) exec_id = exec_ids[0];
    }
    if (corr_id === null) {
      corr_id = dominant.map((r) => r.correlation_id ?? null).find((c) => c !== null) ?? null;
    }

    const target_id = dominant.find((r) => r.skill_id !== null)?.skill_id ?? null;

    return new_learning_proposal({
      agent_id,
      signal_type: "feedback" satisfies LearningSignal,
      source_feedback_ids: dominant.map((r) => r.feedback_id),
      source_decision_ids: collect_decision_ids(dominant),
      source_execution_ids: collect_execution_ids(dominant),
      observation,
      proposed_change,
      rationale,
      target_component,
      target_id,
      confidence: avg_confidence(dominant),
      evidence_ids: collect_evidence(dominant),
      execution_id: exec_id,
      correlation_id: corr_id,
    });
  }

  // ------------------------------------------------------------------
  // Señal 2: mismatch de outcome de decisión
  // ------------------------------------------------------------------

  async from_decision_outcome(input: {
    agent_id: string;
    decision_id: string;
    org_id: string;
    decision_memory: DecisionMemory;
    feedback_manager: FeedbackManager;
  }): Promise<LearningProposal | null> {
    /** Produce una propuesta cuando el outcome observado de una decisión
     * no coincide con lo esperado.
     *
     * Hay mismatch cuando CUALQUIERA de:
     *   * decision.outcome contiene una keyword negativa
     *     (fail/wrong/error/...).
     *   * Un FeedbackRecord enlazado tiene tipo NEGATIVE o CORRECTION.
     *   * Un FeedbackRecord enlazado tiene expected_outcome !=
     *     actual_outcome.
     */
    const { agent_id, decision_id, org_id, decision_memory, feedback_manager } = input;
    const decision = await decision_memory.get_decision(decision_id, org_id);
    if (decision === null) return null;

    // Recoge el feedback enlazado (best-effort).
    const linked_feedback: FeedbackLike[] = [];
    for (const fid of decision.feedback_ids ?? []) {
      const rec = await feedback_manager.get(fid);
      if (rec !== null) linked_feedback.push(rec);
    }

    const outcome_text = (decision.outcome ?? "").toLowerCase();
    const outcome_negative = OUTCOME_NEGATIVE_KEYWORDS.some((kw) => outcome_text.includes(kw));

    const feedback_negative = linked_feedback.some(
      (r) => r.feedback_type === "negative" || r.feedback_type === "correction",
    );
    const outcome_mismatch = linked_feedback.some(
      (r) =>
        r.expected_outcome !== null &&
        r.expected_outcome !== undefined &&
        r.expected_outcome !== r.actual_outcome,
    );

    if (!(outcome_negative || feedback_negative || outcome_mismatch)) return null;

    let observation: string;
    if (outcome_negative) {
      observation =
        `Decision ${decision.decision_id} outcome '${decision.outcome}' ` +
        "indicates the chosen option did not produce the expected result.";
    } else if (feedback_negative) {
      observation =
        `Decision ${decision.decision_id} received negative/correction ` +
        "feedback after execution.";
    } else {
      observation =
        `Decision ${decision.decision_id} has feedback where expected ` +
        "outcome does not match actual outcome.";
    }

    const proposed_change =
      `Update the policy/skill that produced decision ` +
      `'${decision.decision_taken}' so this class of decision avoids ` +
      "the observed failure mode.";
    const rationale =
      "Decision outcome evaluation revealed a gap between expected and " +
      "actual results — a proposal is warranted.";
    const target_component = decision.evidence_ids.length === 0 ? "skill" : "policy";

    return new_learning_proposal({
      agent_id,
      signal_type: "outcome" satisfies LearningSignal,
      source_decision_ids: [decision_id],
      source_feedback_ids: linked_feedback.map((r) => r.feedback_id),
      source_execution_ids: decision.execution_id ? [decision.execution_id] : [],
      observation,
      proposed_change,
      rationale,
      target_component,
      target_id: null,
      confidence: Math.max(decision.confidence, avg_confidence(linked_feedback)),
      evidence_ids: collect_evidence([...linked_feedback, decision]),
      execution_id: decision.execution_id,
      correlation_id: decision.correlation_id,
    });
  }

  // ------------------------------------------------------------------
  // Señal 3: errores de la traza de ejecución
  // ------------------------------------------------------------------

  async from_execution_trace(input: {
    agent_id: string;
    execution_id: string;
    trace: ExecutionTrace;
    feedback_manager: FeedbackManager;
  }): Promise<LearningProposal | null> {
    /** Produce una propuesta cuando una traza de ejecución contiene
     * errores. Devuelve null si la traza está limpia.
     *
     * (La traza Node no lleva warnings separadas — ver encabezado.) */
    const { agent_id, execution_id, trace, feedback_manager } = input;
    const errors = trace.steps
      .filter((s) => s.error !== null)
      .map((s) => `${s.error?.code ?? "error"}: ${s.error?.message ?? ""}`);
    if (errors.length === 0) return null;

    // Feedback ya enlazado a esta ejecución (best-effort).
    let linked: FeedbackLike[] = [];
    try {
      linked = await feedback_manager.query({ agent_id, execution_id, limit: 50 });
    } catch {
      linked = [];
    }

    const observation =
      `Execution ${execution_id} produced ${errors.length} error(s): ` +
      errors.join("; ").slice(0, 500);

    const proposed_change =
      "Add a recovery strategy or refine the execution path so this " +
      "class of error/warning is avoided or handled gracefully.";
    const rationale =
      "Execution traces with errors or warnings are direct signals " +
      "that the underlying skill/tool/policy needs improvement.";

    const trace_evidence: string[] = [];
    const all_evidence = merge_unique([
      trace_evidence,
      ...linked.map((r) => r.evidence_ids ?? null),
    ]);

    return new_learning_proposal({
      agent_id,
      signal_type: "experience" satisfies LearningSignal,
      source_feedback_ids: linked.map((r) => r.feedback_id),
      source_decision_ids: [],
      source_execution_ids: [execution_id],
      observation,
      proposed_change,
      rationale,
      target_component: "tool",
      target_id: null,
      confidence: Math.max(0.5, avg_confidence(linked)),
      evidence_ids: all_evidence,
      execution_id,
      correlation_id: trace.correlation_id,
    });
  }
}

export type { DecisionRecord };
