/**
 * FeedbackManager — fachada de alto nivel sobre un FeedbackStore (espejo
 * de feedback/manager.py).
 *
 * Espeja el rol de EvidenceManager (sobre EvidenceStore) y AuditLog (sobre
 * AuditStore): un punto de entrada único que:
 *
 *   * Auto-correlaciona registros via el frame de correlación actual
 *     (AsyncLocalStorage) cuando `execution_id` / `correlation_id` no se
 *     pasan explícitamente (mismo patrón que audit).
 *   * Adjunta provenance best-effort (try/catch — no fatal si el tracker
 *     falta o no está disponible). Esto mantiene el modo CORE_ONLY
 *     funcionando con cero dependencias.
 *   * Provee métodos de consulta y summary.
 *
 * Este manager es HERMANO de EvidenceManager — nunca comparten estado más
 * allá de lo que los llamadores cablean explícitamente (p. ej. evidence_ids
 * en un registro de feedback referencian ids producidos por un
 * EvidenceManager). Los ids de feedback llevan prefijo `fb_`, evidence
 * `ev_`, audit `aud_` — las tres tiendas son independientes.
 */

import { correlation } from "../context/correlation.ts";
import type { ProvenanceTracker } from "../provenance/chain.ts";
import { InMemoryFeedbackStore, type FeedbackQueryFilter, type FeedbackStore } from "./store.ts";
import {
  clamp01,
  copy_feedback_record,
  new_feedback_record,
  type FeedbackRecord,
  type FeedbackType,
} from "./types.ts";

export class FeedbackManager {
  store: FeedbackStore;
  private readonly provenance_tracker: ProvenanceTracker | null;

  constructor(store?: FeedbackStore | null, opts: { provenance_tracker?: ProvenanceTracker | null } = {}) {
    this.store = store ?? new InMemoryFeedbackStore();
    // ProvenanceTracker opcional — best-effort; ausente está OK.
    this.provenance_tracker = opts.provenance_tracker ?? null;
  }

  // ------------------------------------------------------------------
  // Registro
  // ------------------------------------------------------------------

  async record(input: {
    agent_id: string;
    feedback_type: FeedbackType;
    evaluation: string;
    source: string;
    source_type: string;
    expected?: unknown;
    actual?: unknown;
    execution_id?: string | null;
    correlation_id?: string | null;
    task_id?: string | null;
    context_id?: string | null;
    decision_id?: string | null;
    skill_id?: string | null;
    evidence_ids?: string[] | null;
    confidence?: number;
    metadata?: Record<string, unknown> | null;
  }): Promise<string> {
    /** Registra una entrada de feedback. Auto-correlaciona desde el
     * contexto si el llamador no pasó execution_id / correlation_id.
     * Adjunta provenance best-effort (se omite silenciosamente si el
     * tracker falta o falla). */
    let { execution_id, correlation_id } = input;
    // Auto-correlación desde el contexto (mismo patrón que AuditLog).
    if (execution_id === undefined || execution_id === null) {
      execution_id = correlation.current()?.execution_id ?? null;
    }
    if (correlation_id === undefined || correlation_id === null) {
      correlation_id = correlation.current_correlation_id();
    }

    const record = new_feedback_record({
      agent_id: input.agent_id,
      execution_id,
      correlation_id,
      task_id: input.task_id,
      context_id: input.context_id,
      expected_outcome: input.expected ?? null,
      actual_outcome: input.actual ?? null,
      evaluation: input.evaluation,
      feedback_type: input.feedback_type,
      source: input.source,
      source_type: input.source_type,
      confidence: clamp01(input.confidence ?? 0),
      evidence_ids: input.evidence_ids ?? [],
      decision_id: input.decision_id,
      skill_id: input.skill_id,
      metadata: input.metadata ?? {},
    });

    // Provenance best-effort — jamás falla la escritura del feedback.
    const provenance_id = this.attach_provenance(record);
    if (provenance_id !== null) record.provenance_id = provenance_id;

    await this.store.write(record);
    return record.feedback_id;
  }

  private attach_provenance(record: FeedbackRecord): string | null {
    /** Intenta registrar un paso de provenance para este feedback via el
     * tracker configurado. Devuelve el id de cadena, o null si no hay
     * tracker o la llamada falló. */
    const tracker = this.provenance_tracker;
    if (tracker === null) return null;
    try {
      const chain_id = tracker.start();
      tracker.track(chain_id, {
        actor: record.source,
        action: "feedback",
        resource: record.feedback_id,
        correlation_id: record.correlation_id ?? undefined,
      });
      return chain_id;
    } catch {
      // El attach de provenance nunca rompe el registro de feedback.
      return null;
    }
  }

  // ------------------------------------------------------------------
  // Recuperación
  // ------------------------------------------------------------------

  async get(feedback_id: string): Promise<FeedbackRecord | null> {
    return this.store.read(feedback_id);
  }

  async query(filter: FeedbackQueryFilter = {}): Promise<FeedbackRecord[]> {
    return this.store.query(filter);
  }

  async count(): Promise<number> {
    return this.store.count();
  }

  // ------------------------------------------------------------------
  // Enlace
  // ------------------------------------------------------------------

  async link_to_decision(feedback_id: string, decision_id: string): Promise<boolean> {
    /** Adjunta (o actualiza) el decision_id de un registro de feedback
     * existente. Devuelve true si el feedback existía y se actualizó. */
    const record = await this.store.read(feedback_id);
    if (record === null) return false;
    record.decision_id = decision_id;
    await this.store.write(copy_feedback_record(record));
    return true;
  }

  // ------------------------------------------------------------------
  // Summary
  // ------------------------------------------------------------------

  async summary(input: { agent_id: string }): Promise<Record<FeedbackType, number>> {
    /** Devuelve el conteo de registros por FeedbackType para el agente
     * dado. Los seis tipos están presentes en el resultado (cero para los
     * tipos sin registros) para que los llamadores iteren sin guardas. */
    const records = await this.store.query({ agent_id: input.agent_id, limit: 10_000_000 });
    const counts = Object.fromEntries(
      (["positive", "negative", "correction", "human_feedback", "system_feedback", "automated_evaluation"] as const).map(
        (t) => [t, 0],
      ),
    ) as Record<FeedbackType, number>;
    for (const rec of records) {
      counts[rec.feedback_type] = (counts[rec.feedback_type] ?? 0) + 1;
    }
    return counts;
  }
}
