/**
 * Feedback store — abstracto + InMemory + SQLite (espejo de
 * feedback/store.py).
 *
 * Mismo patrón que la tienda de evidence y la de provenance:
 *   * `FeedbackStore`          — interfaz.
 *   * `InMemoryFeedbackStore`  — respaldado en Map (default, tests, dev).
 *   * `SQLiteFeedbackStore`    — respaldado en node:sqlite (solo builtin).
 *
 * Métodos (espejo de la forma de EvidenceStore):
 *   * `write(record)     -> feedback_id`
 *   * `read(feedback_id) -> FeedbackRecord | null`
 *   * `query({agent_id, ...}) -> list[FeedbackRecord]`
 *   * `count() -> int`
 *
 * Las tiendas son append-mostly: `write` hace upsert por `feedback_id`
 * para que un llamador pueda corregir metadata en el sitio. Los campos de
 * evaluación / tipo / outcome NO se mutan tras la primera escritura en uso
 * normal (link_to_decision en FeedbackManager reescribe con decision_id
 * actualizado — el caso canónico de upsert).
 */

import { mkdirSync } from "node:fs";
import * as path from "node:path";

import { StoreUnavailableError } from "../core/errors.ts";
import {
  copy_feedback_record,
  type FeedbackRecord,
  type FeedbackType,
} from "./types.ts";

export interface FeedbackQueryFilter {
  agent_id?: string | null;
  execution_id?: string | null;
  feedback_type?: FeedbackType | null;
  limit?: number;
}

export interface FeedbackStore {
  write(record: FeedbackRecord): Promise<string>;
  read(feedback_id: string): Promise<FeedbackRecord | null>;
  query(filter?: FeedbackQueryFilter): Promise<FeedbackRecord[]>;
  count(): Promise<number>;
  close?(): Promise<void> | void;
}

export class InMemoryFeedbackStore implements FeedbackStore {
  private readonly records = new Map<string, FeedbackRecord>();

  async write(record: FeedbackRecord): Promise<string> {
    this.records.set(record.feedback_id, copy_feedback_record(record));
    return record.feedback_id;
  }

  async read(feedback_id: string): Promise<FeedbackRecord | null> {
    const rec = this.records.get(feedback_id);
    return rec ? copy_feedback_record(rec) : null;
  }

  async query(filter: FeedbackQueryFilter = {}): Promise<FeedbackRecord[]> {
    const out: FeedbackRecord[] = [];
    for (const rec of this.records.values()) {
      if (filter.agent_id !== undefined && filter.agent_id !== null && rec.agent_id !== filter.agent_id) {
        continue;
      }
      if (
        filter.execution_id !== undefined &&
        filter.execution_id !== null &&
        rec.execution_id !== filter.execution_id
      ) {
        continue;
      }
      if (
        filter.feedback_type !== undefined &&
        filter.feedback_type !== null &&
        rec.feedback_type !== filter.feedback_type
      ) {
        continue;
      }
      out.push(rec);
    }
    out.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    return out.slice(0, Math.max(0, filter.limit ?? 50)).map(copy_feedback_record);
  }

  async count(): Promise<number> {
    return this.records.size;
  }
}

// ---------------------------------------------------------------------
// SQLite (node:sqlite, resolución síncrona via process.getBuiltinModule)
// ---------------------------------------------------------------------

type DatabaseSyncLike = {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
  close(): void;
};

function resolve_sqlite(): { DatabaseSync: new (path: string) => DatabaseSyncLike } | null {
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
    .getBuiltinModule;
  if (typeof get !== "function") return null;
  const mod = get.call(process, "node:sqlite") as
    | { DatabaseSync: new (path: string) => DatabaseSyncLike }
    | undefined;
  return mod ?? null;
}

const FEEDBACK_SCHEMA = `
CREATE TABLE IF NOT EXISTS feedback_records (
    feedback_id    TEXT PRIMARY KEY,
    agent_id       TEXT NOT NULL,
    execution_id   TEXT,
    correlation_id TEXT,
    task_id        TEXT,
    context_id     TEXT,
    feedback_type  TEXT NOT NULL,
    source         TEXT NOT NULL,
    source_type    TEXT NOT NULL,
    evaluation     TEXT NOT NULL,
    confidence     REAL NOT NULL DEFAULT 0.0,
    evidence_ids   TEXT NOT NULL DEFAULT '[]',
    provenance_id  TEXT,
    decision_id    TEXT,
    skill_id       TEXT,
    expected_json  TEXT,
    actual_json    TEXT,
    timestamp      TEXT NOT NULL,
    metadata_json  TEXT NOT NULL DEFAULT '{}',
    full_json      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fb_agent  ON feedback_records(agent_id);
CREATE INDEX IF NOT EXISTS idx_fb_exec   ON feedback_records(execution_id);
CREATE INDEX IF NOT EXISTS idx_fb_type   ON feedback_records(feedback_type);
CREATE INDEX IF NOT EXISTS idx_fb_corr   ON feedback_records(correlation_id);
`;

export class SQLiteFeedbackStore implements FeedbackStore {
  private readonly db: DatabaseSyncLike;

  constructor(db_path: string = ":memory:", db?: DatabaseSyncLike) {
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
    this.db.exec(FEEDBACK_SCHEMA);
  }

  async write(record: FeedbackRecord): Promise<string> {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO feedback_records
         (feedback_id, agent_id, execution_id, correlation_id, task_id,
          context_id, feedback_type, source, source_type, evaluation,
          confidence, evidence_ids, provenance_id, decision_id, skill_id,
          expected_json, actual_json, timestamp, metadata_json, full_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        record.feedback_id,
        record.agent_id,
        record.execution_id,
        record.correlation_id,
        record.task_id,
        record.context_id,
        record.feedback_type,
        record.source,
        record.source_type,
        record.evaluation,
        record.confidence,
        JSON.stringify(record.evidence_ids),
        record.provenance_id,
        record.decision_id,
        record.skill_id,
        record.expected_outcome === undefined || record.expected_outcome === null
          ? null
          : JSON.stringify(record.expected_outcome),
        record.actual_outcome === undefined || record.actual_outcome === null
          ? null
          : JSON.stringify(record.actual_outcome),
        record.timestamp,
        JSON.stringify(record.metadata ?? {}),
        JSON.stringify(record),
      );
    return record.feedback_id;
  }

  private row_to_record(row: unknown): FeedbackRecord | null {
    const rec = row as { full_json?: string } | undefined;
    if (!rec || typeof rec.full_json !== "string") return null;
    try {
      return JSON.parse(rec.full_json) as FeedbackRecord;
    } catch {
      return null;
    }
  }

  async read(feedback_id: string): Promise<FeedbackRecord | null> {
    const row = this.db
      .prepare("SELECT * FROM feedback_records WHERE feedback_id = ?")
      .get(feedback_id);
    return this.row_to_record(row);
  }

  async query(filter: FeedbackQueryFilter = {}): Promise<FeedbackRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.agent_id !== undefined && filter.agent_id !== null) {
      clauses.push("agent_id = ?");
      params.push(filter.agent_id);
    }
    if (filter.execution_id !== undefined && filter.execution_id !== null) {
      clauses.push("execution_id = ?");
      params.push(filter.execution_id);
    }
    if (filter.feedback_type !== undefined && filter.feedback_type !== null) {
      clauses.push("feedback_type = ?");
      params.push(filter.feedback_type);
    }
    const where = clauses.length > 0 ? clauses.join(" AND ") : "1=1";
    params.push(Math.max(0, filter.limit ?? 50));
    const rows = this.db
      .prepare(
        `SELECT * FROM feedback_records WHERE ${where} ORDER BY timestamp DESC LIMIT ?`,
      )
      .all(...params);
    const out: FeedbackRecord[] = [];
    for (const r of rows) {
      const p = this.row_to_record(r);
      if (p !== null) out.push(p);
    }
    return out;
  }

  async count(): Promise<number> {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM feedback_records").get() as
      | { n: number | bigint }
      | undefined;
    return row ? Number(row.n) : 0;
  }

  close(): void {
    this.db.close();
  }
}
