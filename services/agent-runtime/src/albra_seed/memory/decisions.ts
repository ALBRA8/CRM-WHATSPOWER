/**
 * DecisionRecord — envoltorio estructurado alrededor de MemoryRecord
 * (espejo de memory/decisions.py).
 *
 * NO es un sistema de memoria separado. Un DecisionRecord se guarda como un
 * MemoryRecord con el marcador `memory_type=DECISION` en metadata; los
 * campos específicos de decisión (objective, options_considered,
 * decision_taken, reasoning, outcome, feedback_ids, ...) viven dentro del
 * dict `metadata` del MemoryRecord.
 *
 * La envoltura existe para que los llamadores piensen en términos de
 * decisión mientras el almacenamiento, el aislamiento, la provenance y el
 * ciclo de vida del MemoryStore siguen siendo la única fuente de verdad.
 *
 * Adaptación honesta al modelo Node: el MemoryRecord node lleva `content`
 * como string y el payload estructurado vive en `metadata`; el eje
 * memory_type se codifica como `metadata["memory_type"]="decision"` (el
 * modelo Node no tiene enum MemoryType). El aislamiento T9 añade `org_id`
 * como primera clave — obligatoria aquí.
 */

import { new_id } from "../core/types.ts";
import type { MemoryRecord } from "../core/types.ts";

/** Marcador canónico en metadata para registros de tipo decisión. */
export const MEMORY_TYPE_DECISION = "decision";

export interface DecisionRecordInit {
  decision_id?: string;
  org_id: string;
  agent_id: string;
  context_id?: string | null;
  objective: string;
  options_considered?: Record<string, unknown>[];
  decision_taken: string;
  reasoning?: string;
  evidence_ids?: string[];
  execution_id?: string | null;
  correlation_id?: string | null;
  /** Lo rellena después el feedback. */
  outcome?: string | null;
  /** Enlaces a FeedbackRecord. */
  feedback_ids?: string[];
  confidence?: number;
  timestamp?: string;
}

export interface DecisionRecord {
  decision_id: string;
  org_id: string;
  agent_id: string;
  context_id: string | null;
  objective: string;
  options_considered: Record<string, unknown>[];
  decision_taken: string;
  reasoning: string;
  evidence_ids: string[];
  execution_id: string | null;
  correlation_id: string | null;
  outcome: string | null;
  feedback_ids: string[];
  confidence: number;
  timestamp: string;
}

export function new_decision_record(init: DecisionRecordInit): DecisionRecord {
  return {
    decision_id: init.decision_id ?? new_id("dec"),
    org_id: init.org_id,
    agent_id: init.agent_id,
    context_id: init.context_id ?? null,
    objective: init.objective,
    options_considered: [...(init.options_considered ?? [])],
    decision_taken: init.decision_taken,
    reasoning: init.reasoning ?? "",
    evidence_ids: [...(init.evidence_ids ?? [])],
    execution_id: init.execution_id ?? null,
    correlation_id: init.correlation_id ?? null,
    outcome: init.outcome ?? null,
    feedback_ids: [...(init.feedback_ids ?? [])],
    confidence: init.confidence ?? 0,
    timestamp: init.timestamp ?? new Date().toISOString(),
  };
}

/**
 * Convierte a MemoryRecord para almacenar en un MemoryStore.
 *
 * `decision_id` se conserva como record id para que lecturas y escrituras
 * hagan round-trip por la misma clave. El payload estructurado completo
 * viaja en `metadata`; `content` lleva el resumen legible (decision_taken).
 */
export function decision_to_memory_record(d: DecisionRecord, domain = "default"): MemoryRecord {
  return {
    id: d.decision_id,
    org_id: d.org_id,
    agent_id: d.agent_id,
    domain,
    user_id: "",
    context_id: d.context_id ?? "",
    content: d.decision_taken,
    metadata: {
      memory_type: MEMORY_TYPE_DECISION,
      payload: decision_payload(d),
    },
    // Una decisión nunca nace como FACT: la promoción a FACT pasa por la
    // compuerta de evidencia, no por el registro de la decisión.
    is_fact: false,
    confidence: d.confidence,
    provenance: [],
    created_at: d.timestamp,
  };
}

function decision_payload(d: DecisionRecord): Record<string, unknown> {
  return {
    decision_id: d.decision_id,
    org_id: d.org_id,
    agent_id: d.agent_id,
    context_id: d.context_id,
    objective: d.objective,
    options_considered: d.options_considered,
    decision_taken: d.decision_taken,
    reasoning: d.reasoning,
    evidence_ids: d.evidence_ids,
    execution_id: d.execution_id,
    correlation_id: d.correlation_id,
    outcome: d.outcome,
    feedback_ids: d.feedback_ids,
    confidence: d.confidence,
    timestamp: d.timestamp,
  };
}

/**
 * Reconstruye un DecisionRecord desde un MemoryRecord almacenado.
 *
 * El metadata debe ser un dict con memory_type="decision" y payload que
 * respete el schema. Lanza TypeError si el registro no es una memoria de
 * tipo DECISION (defensivo — mantiene honestos a los llamadores).
 */
export function decision_from_memory_record(record: MemoryRecord): DecisionRecord {
  const memory_type = record.metadata["memory_type"];
  if (memory_type !== MEMORY_TYPE_DECISION) {
    throw new TypeError(
      `MemoryRecord no es una memoria DECISION (got ${String(memory_type)})`,
    );
  }
  const payload = record.metadata["payload"];
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("decision_from_memory_record exige metadata.payload como dict");
  }
  const rec = payload as Record<string, unknown>;
  // Conserva el record_id canónico de la capa de almacenamiento; si el
  // payload ya lo trae (camino normal), es un no-op.
  return new_decision_record({
    decision_id: record.id,
    org_id: typeof rec["org_id"] === "string" ? rec["org_id"] : record.org_id,
    agent_id: typeof rec["agent_id"] === "string" ? rec["agent_id"] : record.agent_id,
    context_id: typeof rec["context_id"] === "string" ? rec["context_id"] : null,
    objective: typeof rec["objective"] === "string" ? rec["objective"] : "",
    options_considered: Array.isArray(rec["options_considered"])
      ? (rec["options_considered"] as Record<string, unknown>[])
      : [],
    decision_taken: typeof rec["decision_taken"] === "string" ? rec["decision_taken"] : record.content,
    reasoning: typeof rec["reasoning"] === "string" ? rec["reasoning"] : "",
    evidence_ids: Array.isArray(rec["evidence_ids"])
      ? (rec["evidence_ids"] as unknown[]).filter((e): e is string => typeof e === "string")
      : [],
    execution_id: typeof rec["execution_id"] === "string" ? rec["execution_id"] : null,
    correlation_id: typeof rec["correlation_id"] === "string" ? rec["correlation_id"] : null,
    outcome: typeof rec["outcome"] === "string" ? rec["outcome"] : null,
    feedback_ids: Array.isArray(rec["feedback_ids"])
      ? (rec["feedback_ids"] as unknown[]).filter((f): f is string => typeof f === "string")
      : [],
    confidence: typeof rec["confidence"] === "number" ? rec["confidence"] : record.confidence,
    timestamp: typeof rec["timestamp"] === "string" ? rec["timestamp"] : record.created_at,
  });
}
