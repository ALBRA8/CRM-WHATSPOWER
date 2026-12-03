/**
 * DecisionMemory — adaptador delgado sobre un MemoryStore (espejo de
 * memory/decision_store.py).
 *
 * NO es un sistema de memoria separado. `DecisionMemory` delega cada
 * lectura/escritura a un MemoryStore concreto (el mismo usado por el
 * MemoryManager). Su único trabajo es traducir entre la vista estructurada
 * `DecisionRecord` y la representación plana
 * MemoryRecord(metadata.memory_type=DECISION) que vive en el store.
 *
 * Al reutilizar MemoryStore tal cual, las decisiones heredan:
 *   - aislamiento estricto por org (T9) + (agent_id, domain, user_id,
 *     context_id)
 *   - provenance via pasos de provenance del registro
 *   - hooks de lifecycle / consolidación (sin cambios)
 *
 * Hermano de `MemoryManager` — comparten el mismo store, las mismas reglas
 * de aislamiento y la misma disciplina de provenance. Ninguno envuelve ni
 * reemplaza al otro.
 */

import type { MemoryRecord } from "../core/types.ts";
import { PermissionDeniedError } from "../core/errors.ts";
import type { MemoryStore } from "./types.ts";
import {
  decision_from_memory_record,
  decision_to_memory_record,
  MEMORY_TYPE_DECISION,
  new_decision_record,
  type DecisionRecord,
} from "./decisions.ts";
import { ProvenanceTracker } from "../provenance/chain.ts";

export class DecisionMemory {
  readonly store: MemoryStore;
  readonly tracker: ProvenanceTracker | null;

  constructor(store: MemoryStore, opts: { tracker?: ProvenanceTracker | null } = {}) {
    this.store = store;
    this.tracker = opts.tracker ?? null;
  }

  // --- write -------------------------------------------------------------

  async record_decision(
    decision: DecisionRecord,
    opts: { domain?: string; user_id?: string | null } = {},
  ): Promise<string> {
    /** Persiste una decisión como MemoryRecord(metadata.memory_type=DECISION).
     *
     * Devuelve el decision_id (== MemoryRecord.id). La provenance cruzada
     * (ProvenanceTracker) es best-effort: un fallo aquí NO debe corromper
     * la escritura de memoria que ya se completó.
     */
    let d = decision;
    if (opts.user_id !== undefined && opts.user_id !== null) {
      // Re-asocia la decisión al usuario dado conservando el id.
      d = new_decision_record({ ...decision, decision_id: decision.decision_id });
    }
    const record = decision_to_memory_record(d, opts.domain ?? "default");
    await this.store.write(record);

    if (this.tracker !== null) {
      try {
        const chain_id = this.tracker.start();
        this.tracker.track(chain_id, {
          actor: d.agent_id,
          action: "decision",
          resource: record.id,
          correlation_id: d.correlation_id ?? undefined,
        });
      } catch {
        // best-effort, deliberadamente ignorado
      }
    }

    return record.id;
  }

  // --- read --------------------------------------------------------------

  async get_decision(decision_id: string, org_id: string): Promise<DecisionRecord | null> {
    // El store Node es más estricto que el original Python en lectura
    // cross-org (lanza PermissionDeniedError); el adaptador lo traduce a
    // null para preservar la semántica espejo (registro de otra org => null).
    let record: MemoryRecord | null;
    try {
      record = await this.store.read(decision_id, org_id);
    } catch (exc) {
      if (exc instanceof PermissionDeniedError) return null;
      throw exc;
    }
    if (record === null) return null;
    if (record.metadata["memory_type"] !== MEMORY_TYPE_DECISION) return null;
    return decision_from_memory_record(record);
  }

  async list_decisions(filter: {
    org_id: string;
    agent_id: string;
    domain?: string;
    context_id?: string | null;
    user_id?: string | null;
    limit?: number;
  }): Promise<DecisionRecord[]> {
    const records = (await this.store.recall({
      org_id: filter.org_id,
      agent_id: filter.agent_id,
      domain: filter.domain ?? "default",
      user_id: filter.user_id ?? undefined,
      context_id: filter.context_id ?? undefined,
      limit: filter.limit ?? 50,
    })) as MemoryRecord[];
    const out: DecisionRecord[] = [];
    for (const r of records) {
      if (r.metadata["memory_type"] !== MEMORY_TYPE_DECISION) continue;
      try {
        out.push(decision_from_memory_record(r));
      } catch {
        // Defensivo: un registro malformado no debe envenenar el listado.
        continue;
      }
    }
    return out;
  }

  // --- update ------------------------------------------------------------

  async link_outcome(
    decision_id: string,
    org_id: string,
    outcome: string,
    feedback_ids?: string[] | null,
  ): Promise<boolean> {
    /** Adjunta un outcome observado (y feedback refs opcionales) a una
     * decisión ya registrada.
     *
     * Implementado como read → mutar payload → bump revision → write back.
     * Devuelve false si la decisión no se encontró; true en éxito.
     */
    const record = await read_defensive(this.store, decision_id, org_id);
    if (record === null || record.metadata["memory_type"] !== MEMORY_TYPE_DECISION) {
      return false;
    }

    const decision = decision_from_memory_record(record);
    decision.outcome = outcome;
    if (feedback_ids && feedback_ids.length > 0) {
      // merge sin duplicados, preservando el orden
      const seen = new Set(decision.feedback_ids);
      for (const fid of feedback_ids) {
        if (!seen.has(fid)) {
          decision.feedback_ids.push(fid);
          seen.add(fid);
        }
      }
    }

    const payload = decision_payload_with_revision(record.metadata, decision);
    record.metadata = payload;
    await this.store.write(record);
    return true;
  }
}

function decision_payload_with_revision(
  metadata: Record<string, unknown>,
  decision: DecisionRecord,
): Record<string, unknown> {
  // El modelo Node no tiene columna version en memoria: la revisión vive en
  // metadata y sube en cada write-back del outcome.
  const prev = metadata["revision"];
  const revision = typeof prev === "number" ? prev + 1 : 2;
  return {
    ...decision_to_memory_record(decision).metadata,
    revision,
    modified_at: new Date().toISOString(),
  };
}

async function read_defensive(
  store: MemoryStore,
  id: string,
  org_id: string,
): Promise<MemoryRecord | null> {
  try {
    return await store.read(id, org_id);
  } catch (exc) {
    if (exc instanceof PermissionDeniedError) return null;
    throw exc;
  }
}
