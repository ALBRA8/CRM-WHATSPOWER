/**
 * MemoryManager — fachada del pilar de memoria.
 *
 * TODAS las escrituras pasan por MemoryIsolator.prepare() (validación D-014
 * en cada operación) y por MemoryProvenance (regla FACT unificada).
 */

import { randomUUID } from "node:crypto";

import type {
  MemoryQuery,
  MemoryRecord,
  MemoryWriteInput,
  ProvenanceStep,
} from "../core/types.ts";
import { MemoryIsolator } from "./isolator.ts";
import { MemoryProvenance, type MemoryEvidenceRef } from "./provenance.ts";
import type { MemoryStore, MemoryStoreInfo } from "./types.ts";

export interface MemoryStats {
  backend: string;
  durable: boolean;
  total: number;
  by_org: Record<string, number>;
}

export class MemoryManager {
  readonly store: MemoryStore;
  readonly info: MemoryStoreInfo;

  constructor(store: MemoryStore, info?: MemoryStoreInfo) {
    this.store = store;
    this.info = info ?? {
      backend: (store as unknown as { info?: MemoryStoreInfo }).info?.backend ?? "custom",
      durable: (store as unknown as { info?: MemoryStoreInfo }).info?.durable ?? false,
    };
  }

  /** Escritura validada: aislamiento + regla FACT + provenance. */
  async write(
    input: MemoryWriteInput,
    opts?: { evidence?: MemoryEvidenceRef; provenance?: ProvenanceStep[]; correlation_id?: string | null },
  ): Promise<MemoryRecord> {
    const prepared = MemoryIsolator.prepare(input);
    const with_evidence = MemoryProvenance.apply_evidence(prepared, opts?.evidence);
    const record: MemoryRecord = {
      id: randomUUID(),
      org_id: with_evidence.org_id ?? "",
      agent_id: with_evidence.agent_id,
      domain: with_evidence.domain,
      user_id: with_evidence.user_id,
      context_id: with_evidence.context_id,
      content: with_evidence.content,
      metadata: {
        ...(with_evidence.metadata ?? {}),
        ...(with_evidence.is_fact ? { source_type: opts?.evidence?.source_type ?? "unknown" } : {}),
      },
      is_fact: with_evidence.is_fact ?? false,
      confidence: with_evidence.confidence ?? 0.5,
      provenance: opts?.provenance ?? [],
      created_at: new Date().toISOString(),
    };
    return this.store.write(record);
  }

  async read(id: string, org_id: string): Promise<MemoryRecord | null> {
    return this.store.read(id, org_id);
  }

  async recall(query: MemoryQuery): Promise<MemoryRecord[]> {
    return this.store.recall(query);
  }

  async delete(id: string, org_id: string): Promise<boolean> {
    return this.store.delete(id, org_id);
  }

  async count(org_id?: string): Promise<number> {
    return this.store.count(org_id);
  }

  /** Limpieza org-scoped de memoria de trabajo. */
  async clear_context(org_id: string, domain: string): Promise<number> {
    return this.store.clear_domain(org_id, domain);
  }

  async stats(): Promise<MemoryStats> {
    const by_org: Record<string, number> = {};
    for (const record of await this.store.recall({ org_id: "", limit: 1 })) {
      void record; // placeholder para no romper tipado
    }
    // Conteo por org: el store puede tener muchas orgs; consultamos las
    // orgs vistas en los registros que podamos listar (fase 1: contadores).
    const total = await this.store.count();
    return {
      backend: this.info.backend,
      durable: this.info.durable,
      total,
      by_org,
    };
  }
}
