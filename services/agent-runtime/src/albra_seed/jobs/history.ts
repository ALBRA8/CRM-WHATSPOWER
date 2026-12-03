/**
 * JobHistory — store durable de jobs completados para auditoría e inspección.
 *
 * Espejo Node de `albra_seed/jobs/history.py`. Las entradas del historial
 * son Jobs en estado terminal (SUCCEEDED / FAILED / CANCELLED / TIMEOUT).
 * El historial es append-only: se puede inspeccionar el pasado pero NO
 * mutarlo a través de esta interfaz.
 */

import path from "node:path";

import { mkdirSync } from "node:fs";

import { StoreUnavailableError } from "../core/errors.ts";
import { Job, type JobData, type JobStatus } from "./job.ts";
import { resolve_sqlite } from "./sqlite_queue.ts";

type DatabaseSyncLike = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
  close(): void;
};

const HISTORY_SCHEMA = `
CREATE TABLE IF NOT EXISTS job_history (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    retries INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    finished_at TEXT,
    error TEXT,
    result_json TEXT,
    full_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_status ON job_history(status);
CREATE INDEX IF NOT EXISTS idx_history_type ON job_history(type);
`;

interface RawJobRow {
  full_json: string;
}

export interface JobHistory {
  record(job: Job): void;
  get(job_id: string): Job | null;
  list(opts?: { status?: JobStatus | null; limit?: number }): Job[];
  count(opts?: { status?: JobStatus | null }): number;
  clear(): void;
}

/** Historial volátil en memoria. */
export class InMemoryJobHistory implements JobHistory {
  private records = new Map<string, Job>();

  record(job: Job): void {
    // Copia profunda barata: re-hidratar desde los datos serializables.
    this.records.set(job.id, Job.from_dict(job.to_dict()));
  }

  get(job_id: string): Job | null {
    const job = this.records.get(job_id);
    return job ? Job.from_dict(job.to_dict()) : null;
  }

  list(opts?: { status?: JobStatus | null; limit?: number }): Job[] {
    const limit = opts?.limit ?? 100;
    let records = [...this.records.values()];
    if (opts?.status) records = records.filter((r) => r.status === opts.status);
    records.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
    return records.slice(0, limit).map((r) => Job.from_dict(r.to_dict()));
  }

  count(opts?: { status?: JobStatus | null }): number {
    if (!opts?.status) return this.records.size;
    let n = 0;
    for (const r of this.records.values()) if (r.status === opts.status) n++;
    return n;
  }

  clear(): void {
    this.records.clear();
  }
}

/** Historial durable en SQLite (solo stdlib). */
export class SQLiteJobHistory implements JobHistory {
  private db: DatabaseSyncLike;
  private closed = false;

  constructor(db_path: string = ":memory:") {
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
    this.db.exec(HISTORY_SCHEMA);
  }

  private assert_open(): void {
    if (this.closed) {
      throw new StoreUnavailableError("SQLiteJobHistory cerrada");
    }
  }

  record(job: Job): void {
    this.assert_open();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO job_history
         (id, type, status, retries, created_at, finished_at, error, result_json, full_json)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        job.id,
        job.type,
        job.status,
        job.retries,
        job.created_at,
        job.finished_at,
        job.error,
        job.result === undefined || job.result === null
          ? null
          : JSON.stringify(job.result),
        JSON.stringify(job.to_dict() satisfies JobData),
      );
  }

  get(job_id: string): Job | null {
    this.assert_open();
    const row = this.db
      .prepare("SELECT full_json FROM job_history WHERE id = ?")
      .get(job_id) as RawJobRow | undefined;
    return row ? new Job(JSON.parse(row.full_json) as JobData) : null;
  }

  list(opts?: { status?: JobStatus | null; limit?: number }): Job[] {
    this.assert_open();
    const limit = opts?.limit ?? 100;
    const rows =
      opts?.status === undefined || opts?.status === null
        ? (this.db
            .prepare("SELECT full_json FROM job_history ORDER BY created_at DESC LIMIT ?")
            .all(limit) as RawJobRow[])
        : (this.db
            .prepare(
              "SELECT full_json FROM job_history WHERE status = ? ORDER BY created_at DESC LIMIT ?",
            )
            .all(opts.status, limit) as RawJobRow[]);
    return rows.map((r) => new Job(JSON.parse(r.full_json) as JobData));
  }

  count(opts?: { status?: JobStatus | null }): number {
    this.assert_open();
    const row =
      opts?.status === undefined || opts?.status === null
        ? (this.db.prepare("SELECT COUNT(*) AS n FROM job_history").get() as { n: number | bigint })
        : (this.db
            .prepare("SELECT COUNT(*) AS n FROM job_history WHERE status = ?")
            .get(opts.status) as { n: number | bigint });
    return Number(row.n);
  }

  clear(): void {
    this.assert_open();
    this.db.exec("DELETE FROM job_history");
  }

  close(): void {
    this.db.close();
    this.closed = true;
  }
}
