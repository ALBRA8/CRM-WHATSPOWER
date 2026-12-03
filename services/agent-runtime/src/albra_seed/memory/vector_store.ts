/**
 * Vector memory store — opcional, requiere un backend vectorial externo.
 *
 * Espejo Node de `memory/vector_store.py`. En Python el store hace un
 * lazy-import de chromadb y lanza ImportError con mensaje claro si no está
 * instalado; así la pila por defecto queda libre de dependencias.
 *
 * En Node NO se añaden dependencias npm y no existe un equivalente de
 * chromadb disponible, por lo que la construcción es fail-closed SIEMPRE
 * (StoreUnavailableError, espejo del ImportError). No se simulan similitudes
 * falsas: sin backend real no hay búsqueda semántica. Los llamadores deben
 * capturar el error y usar un store alternativo (InMemoryMemoryStore).
 */

import { StoreUnavailableError } from "../core/errors.ts";

/** Espejo del enum MemoryType de core/types.py. */
export type MemoryType =
  | "episodic"
  | "semantic"
  | "factual"
  | "procedural"
  | "working"
  | "decision";

/** Registro de memoria (campos usados por el store; espejo de core/base.py). */
export interface VectorMemoryRecord {
  record_id: string;
  agent_id: string;
  domain: string;
  user_id: string | null;
  context_id: string | null;
  org_id: string | null;
  memory_type: MemoryType;
  content: unknown;
  confidence: number;
  is_fact: boolean;
}

/** Función de embeddings opcional (espejo del parámetro embedding_fn). */
export type EmbeddingFn = (texts: string[]) => number[][];

/**
 * Superficie de colección que el backend vectorial (chromadb en Python)
 * proveería. Solo se usa si existe un backend real — nunca se finge.
 */
export interface VectorCollection {
  upsert(args: {
    ids: string[];
    documents: string[];
    metadatas: Record<string, unknown>[];
  }): void;
  get(args: { where: Record<string, unknown>; limit: number }): { ids?: string[] };
  query(args: {
    query_texts: string[];
    n_results: number;
    where: Record<string, unknown>;
  }): { ids?: string[][] };
  delete(args: { ids: string[] }): void;
}

/**
 * Espejo del ABC `MemoryStore` de core/base.py (write/read/query/delete/count;
 * `search` es una extensión del store vectorial en vector_store.py).
 */
export interface CoreMemoryStore {
  write(record: VectorMemoryRecord): Promise<string>;
  read(record_id: string): Promise<VectorMemoryRecord | null>;
  query(args: {
    agent_id: string;
    domain?: string;
    user_id?: string | null;
    context_id?: string | null;
    memory_type?: MemoryType | null;
    limit?: number;
    org_id?: string | null;
  }): Promise<VectorMemoryRecord[]>;
  delete(
    record_id: string,
    opts?: { by?: string | null; reason?: string | null },
  ): Promise<boolean>;
  count(args: { agent_id: string; domain?: string; org_id?: string | null }): Promise<number>;
}

export interface VectorMemoryStoreOptions {
  collection_name?: string;
  persist_path?: string | null;
  embedding_fn?: EmbeddingFn | null;
}

export class VectorMemoryStore implements CoreMemoryStore {
  private _collection: VectorCollection | null = null;
  private _records = new Map<string, VectorMemoryRecord>();

  constructor(opts: VectorMemoryStoreOptions = {}) {
    // Espejo del lazy-import de chromadb: sin backend vectorial disponible
    // en Node (cero dependencias npm), la construcción falla de forma
    // controlada. El stack por defecto queda libre de dependencias.
    throw new StoreUnavailableError(
      "VectorMemoryStore requiere un backend vectorial externo ('chromadb' en el gemelo Python). " +
        "Provee un backend equivalente o usa InMemoryMemoryStore.",
      {
        collection_name: opts.collection_name ?? "albra_memories",
        persist_path: opts.persist_path ?? null,
      },
    );
  }

  /** Fail-closed: sin backend real ninguna operación está disponible. */
  private _require_backend(): VectorCollection {
    if (this._collection === null) {
      throw new StoreUnavailableError(
        "VectorMemoryStore sin backend vectorial: operación no disponible",
        {},
      );
    }
    return this._collection;
  }

  async write(record: VectorMemoryRecord): Promise<string> {
    const collection = this._require_backend();
    const document =
      typeof record.content === "string" ? record.content : String(record.content);
    const meta: Record<string, unknown> = {
      agent_id: record.agent_id,
      domain: record.domain,
      user_id: record.user_id ?? "",
      context_id: record.context_id ?? "",
      org_id: record.org_id ?? "",
      memory_type: record.memory_type,
      confidence: Number(record.confidence),
      is_fact: record.is_fact ? 1 : 0,
    };
    collection.upsert({
      ids: [record.record_id],
      documents: [document],
      metadatas: [meta],
    });
    this._records.set(record.record_id, record);
    return record.record_id;
  }

  async read(record_id: string): Promise<VectorMemoryRecord | null> {
    return this._records.get(record_id) ?? null;
  }

  async query(args: {
    agent_id: string;
    domain?: string;
    user_id?: string | null;
    context_id?: string | null;
    memory_type?: MemoryType | null;
    limit?: number;
    org_id?: string | null;
  }): Promise<VectorMemoryRecord[]> {
    const collection = this._require_backend();
    // T9: bucket de organización en el filtro de metadata — los registros
    // legacy ("") y los org-scoped jamás se cruzan.
    const where: Record<string, unknown> = {
      agent_id: args.agent_id,
      domain: args.domain ?? "default",
      user_id: args.user_id ?? "",
      context_id: args.context_id ?? "",
      org_id: args.org_id ?? "",
    };
    if (args.memory_type !== undefined && args.memory_type !== null) {
      where.memory_type = args.memory_type;
    }
    const res = collection.get({ where, limit: Math.trunc(args.limit ?? 50) });
    const ids = res.ids ?? [];
    return ids
      .filter((id) => this._records.has(id))
      .map((id) => this._records.get(id)!);
  }

  async delete(
    record_id: string,
    _opts?: { by?: string | null; reason?: string | null },
  ): Promise<boolean> {
    if (!this._records.has(record_id)) return false;
    const collection = this._require_backend();
    collection.delete({ ids: [record_id] });
    this._records.delete(record_id);
    return true;
  }

  async count(args: { agent_id: string; domain?: string; org_id?: string | null }): Promise<number> {
    let total = 0;
    for (const record of this._records.values()) {
      if (
        record.agent_id === args.agent_id &&
        record.domain === (args.domain ?? "default") &&
        (record.org_id ?? "") === (args.org_id ?? "")
      ) {
        total += 1;
      }
    }
    return total;
  }

  async search(
    query: string,
    args: {
      agent_id: string;
      domain?: string;
      user_id?: string | null;
      context_id?: string | null;
      n_results?: number;
      org_id?: string | null;
    },
  ): Promise<VectorMemoryRecord[]> {
    const collection = this._require_backend();
    const where: Record<string, unknown> = {
      agent_id: args.agent_id,
      domain: args.domain ?? "default",
      user_id: args.user_id ?? "",
      context_id: args.context_id ?? "",
      org_id: args.org_id ?? "",
    };
    const res = collection.query({
      query_texts: [query],
      n_results: Math.trunc(args.n_results ?? 5),
      where,
    });
    const ids = (res.ids ?? [[]])[0] ?? [];
    return ids
      .filter((id) => this._records.has(id))
      .map((id) => this._records.get(id)!);
  }
}
