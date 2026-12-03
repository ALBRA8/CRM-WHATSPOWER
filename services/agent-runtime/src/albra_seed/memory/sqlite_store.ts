/**
 * SQLiteMemoryStore — store durable con node:sqlite (DatabaseSync).
 *
 * Invariantes T9/S4.4:
 * - La tabla declara org_id como PRIMERA columna tras el id, y el índice de
 *   aislamiento es (org_id, agent_id, domain, user_id, context_id).
 * - read/delete por id acotados por org: registro de otra org =>
 *   PermissionDeniedError; recall cross-org => 0 filas.
 * - Migración aditiva: una tabla legacy sin org_id recibe
 *   ALTER TABLE ADD COLUMN org_id DEFAULT '' — sin pérdida de datos.
 *
 * node:sqlite es importado DINÁMICAMENTE: en builds sin soporte el
 * constructor lanza StoreUnavailableError y el runtime puede degradar de
 * forma honesta (nunca silenciosa).
 */

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { StoreUnavailableError } from "../core/errors.ts";
import type { MemoryQuery, MemoryRecord, MemoryWriteInput } from "../core/types.ts";
import { assert_same_org, matches_query, score_record, type MemoryStore } from "./types.ts";

// Solo TIPOS: la importación type es borrada en runtime, por eso es segura
// incluso en builds sin node:sqlite.
type DatabaseSyncLike = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
  close(): void;
};

/**
 * Resuelve node:sqlite de forma SÍNCRONA via process.getBuiltinModule
 * (Node >= 22.3). Si no existe, devuelve undefined — el store lanza
 * StoreUnavailableError y el runtime degrada de forma honesta.
 */
function resolve_sqlite(): { DatabaseSync: new (path: string) => DatabaseSyncLike } | null {
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
    .getBuiltinModule;
  if (typeof get !== "function") return null;
  const mod = get.call(process, "node:sqlite") as
    | { DatabaseSync: new (path: string) => DatabaseSyncLike }
    | undefined;
  return mod ?? null;
}

interface MemoryRow {
  id: string;
  org_id: string;
  agent_id: string;
  domain: string;
  user_id: string;
  context_id: string;
  content: string;
  metadata: string;
  is_fact: number;
  confidence: number;
  provenance: string;
  created_at: string;
}

function safe_json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function row_to_record(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    org_id: row.org_id,
    agent_id: row.agent_id,
    domain: row.domain,
    user_id: row.user_id,
    context_id: row.context_id,
    content: row.content,
    metadata: (safe_json(row.metadata) ?? {}) as Record<string, unknown>,
    is_fact: row.is_fact === 1,
    confidence: row.confidence,
    provenance: (safe_json(row.provenance) ?? []) as MemoryRecord["provenance"],
    created_at: row.created_at,
  };
}

export class SQLiteMemoryStore implements MemoryStore {
  readonly info = { backend: "sqlite" as const, durable: true };
  private db: DatabaseSyncLike;

  constructor(db_path: string, db?: DatabaseSyncLike) {
    if (db) {
      this.db = db;
    } else {
      const sqlite = resolve_sqlite();
      if (!sqlite) {
        throw new StoreUnavailableError(
          "node:sqlite no disponible en esta build de Node (<22.5)",
        );
      }
      if (db_path !== ":memory:") {
        mkdirSync(path.dirname(path.resolve(db_path)), { recursive: true });
      }
      this.db = new sqlite.DatabaseSync(db_path);
    }
    this.migrate();
  }

  /** Esquema + migración aditiva legacy. El índice se crea AL FINAL:
   *  sobre una tabla legacy sin org_id el índice fallaría. */
  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_records (
        id TEXT PRIMARY KEY,
        org_id TEXT NOT NULL DEFAULT '',
        agent_id TEXT NOT NULL DEFAULT '',
        domain TEXT NOT NULL DEFAULT '',
        user_id TEXT NOT NULL DEFAULT '',
        context_id TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}',
        is_fact INTEGER NOT NULL DEFAULT 0,
        confidence REAL NOT NULL DEFAULT 0,
        provenance TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
    `);
    // Migración aditiva: tabla legacy sin org_id (pre-S4.4).
    const cols = this.db.prepare("PRAGMA table_info(memory_records)").all() as {
      name: string;
    }[];
    const has_org = cols.some((c) => c.name === "org_id");
    if (!has_org) {
      this.db.exec(
        "ALTER TABLE memory_records ADD COLUMN org_id TEXT NOT NULL DEFAULT ''",
      );
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_memory_isolation
        ON memory_records (org_id, agent_id, domain, user_id, context_id);
    `);
  }

  async write(record: MemoryRecord): Promise<MemoryRecord> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO memory_records
         (id, org_id, agent_id, domain, user_id, context_id, content, metadata, is_fact, confidence, provenance, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.org_id,
        record.agent_id,
        record.domain,
        record.user_id,
        record.context_id,
        record.content,
        JSON.stringify(record.metadata),
        record.is_fact ? 1 : 0,
        record.confidence,
        JSON.stringify(record.provenance),
        record.created_at,
      );
    return record;
  }

  async read(id: string, org_id: string): Promise<MemoryRecord | null> {
    const row = this.db
      .prepare("SELECT * FROM memory_records WHERE id = ?")
      .get(id) as MemoryRow | undefined;
    if (!row) return null;
    assert_same_org(row.org_id, org_id, id);
    return row_to_record(row);
  }

  async recall(query: MemoryQuery): Promise<MemoryRecord[]> {
    // org_id SIEMPRE entra en el WHERE (aislamiento en SQL, no sólo en JS).
    const conditions = ["org_id = ?"];
    const params: unknown[] = [query.org_id];
    if (query.agent_id) {
      conditions.push("agent_id = ?");
      params.push(query.agent_id);
    }
    if (query.domain) {
      conditions.push("domain = ?");
      params.push(query.domain);
    }
    if (query.user_id) {
      conditions.push("user_id = ?");
      params.push(query.user_id);
    }
    if (query.context_id) {
      conditions.push("context_id = ?");
      params.push(query.context_id);
    }
    const rows = this.db
      .prepare(`SELECT * FROM memory_records WHERE ${conditions.join(" AND ")}`)
      .all(...params) as MemoryRow[];
    const records = rows.map(row_to_record);
    const scored = records
      .map((record) => ({ record, score: score_record(record, query.text ?? "") }))
      .filter((s) => !query.text || s.score > 0)
      .sort((a, b) => b.score - a.score || (a.record.created_at < b.record.created_at ? 1 : -1));
    return scored.slice(0, query.limit ?? 10).map((s) => s.record);
  }

  async delete(id: string, org_id: string): Promise<boolean> {
    const row = this.db
      .prepare("SELECT org_id FROM memory_records WHERE id = ?")
      .get(id) as { org_id: string } | undefined;
    if (!row) return false;
    assert_same_org(row.org_id, org_id, id);
    const result = this.db
      .prepare("DELETE FROM memory_records WHERE id = ? AND org_id = ?")
      .run(id, org_id);
    return Number(result.changes) > 0;
  }

  async count(org_id?: string): Promise<number> {
    if (org_id === undefined) {
      const row = this.db
        .prepare("SELECT COUNT(*) AS n FROM memory_records")
        .get() as { n: number };
      return Number(row.n);
    }
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM memory_records WHERE org_id = ?")
      .get(org_id) as { n: number };
    return Number(row.n);
  }

  async clear_domain(org_id: string, domain: string): Promise<number> {
    const result = this.db
      .prepare("DELETE FROM memory_records WHERE org_id = ? AND domain = ?")
      .run(org_id, domain);
    return Number(result.changes);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

/** Helper público para materializar records (usado por MemoryManager). */
export function build_record(input: MemoryWriteInput): MemoryRecord {
  return {
    id: randomUUID(),
    org_id: input.org_id ?? "",
    agent_id: input.agent_id,
    domain: input.domain,
    user_id: input.user_id,
    context_id: input.context_id,
    content: input.content,
    metadata: input.metadata ?? {},
    is_fact: false,
    confidence: input.confidence ?? 0.5,
    provenance: input.provenance ?? [],
    created_at: new Date().toISOString(),
  };
}
