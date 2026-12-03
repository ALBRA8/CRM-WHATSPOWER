/**
 * SQLiteJobQueue — JobQueue durable con node:sqlite (solo stdlib).
 *
 * Espejo Node de `albra_seed/jobs/sqlite_queue.py`. Dos tablas:
 *
 *   - jobs            — estado completo del job (una fila por job, JSON)
 *   - job_queue_order — orden FIFO para dequeue (una fila por enqueue)
 *
 * `dequeue()` elimina la entrada de orden pero DEJA la fila de `jobs`
 * (el manager actualiza el status después). `count_pending()` junta
 * ambas tablas para no contar jobs ya dequeued.
 */

import path from "node:path";

import { mkdirSync } from "node:fs";

import { StoreUnavailableError } from "../core/errors.ts";
import { Job, type JobData, type JobStatus } from "./job.ts";
import type { JobQueue } from "./queue.ts";

type DatabaseSyncLike = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
  close(): void;
};

export function resolve_sqlite(): {
  DatabaseSync: new (path: string) => DatabaseSyncLike;
} | null {
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
    .getBuiltinModule;
  if (typeof get !== "function") return null;
  const mod = get.call(process, "node:sqlite") as
    | { DatabaseSync: new (path: string) => DatabaseSyncLike }
    | undefined;
  return mod ?? null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL,
    retries INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    last_attempt_at TEXT,
    result_json TEXT,
    error TEXT,
    execution_id TEXT,
    metadata_json TEXT,
    full_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_pending ON jobs(status, created_at);
CREATE TABLE IF NOT EXISTS job_queue_order (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL
);
`;

interface RawJobRow {
  full_json: string;
}

function row_to_job(row: RawJobRow): Job {
  return new Job(JSON.parse(row.full_json) as JobData);
}

export class SQLiteJobQueue implements JobQueue {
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
    this.db.exec(SCHEMA);
  }

  private assert_open(): void {
    if (this.closed) {
      throw new StoreUnavailableError("SQLiteJobQueue cerrada");
    }
  }

  enqueue(job: Job): void {
    this.assert_open();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO jobs
         (id, type, payload_json, status, retries, max_retries, created_at,
          started_at, finished_at, last_attempt_at, result_json, error,
          execution_id, metadata_json, full_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(...this.row_from_job(job));
    this.db.prepare("INSERT INTO job_queue_order (job_id) VALUES (?)").run(job.id);
  }

  dequeue(): Job | null {
    this.assert_open();
    const row = this.db
      .prepare(
        `SELECT j.full_json FROM jobs j
         JOIN job_queue_order q ON q.job_id = j.id
         WHERE j.status = ?
         ORDER BY q.seq ASC LIMIT 1`,
      )
      .get("pending") as RawJobRow | undefined;
    if (row === undefined) return null;
    const job = row_to_job(row);
    this.db.prepare("DELETE FROM job_queue_order WHERE job_id = ?").run(job.id);
    return job;
  }

  peek(): Job | null {
    this.assert_open();
    const row = this.db
      .prepare(
        `SELECT j.full_json FROM jobs j
         JOIN job_queue_order q ON q.job_id = j.id
         WHERE j.status = ?
         ORDER BY q.seq ASC LIMIT 1`,
      )
      .get("pending") as RawJobRow | undefined;
    return row ? row_to_job(row) : null;
  }

  update(job: Job): void {
    this.assert_open();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO jobs
         (id, type, payload_json, status, retries, max_retries, created_at,
          started_at, finished_at, last_attempt_at, result_json, error,
          execution_id, metadata_json, full_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(...this.row_from_job(job));
  }

  get(job_id: string): Job | null {
    this.assert_open();
    const row = this.db
      .prepare("SELECT full_json FROM jobs WHERE id = ?")
      .get(job_id) as RawJobRow | undefined;
    return row ? row_to_job(row) : null;
  }

  list(status?: JobStatus | null): Job[] {
    this.assert_open();
    const rows =
      status === undefined || status === null
        ? (this.db
            .prepare("SELECT full_json FROM jobs ORDER BY created_at ASC")
            .all() as RawJobRow[])
        : (this.db
            .prepare("SELECT full_json FROM jobs WHERE status = ? ORDER BY created_at ASC")
            .all(status) as RawJobRow[]);
    return rows.map(row_to_job);
  }

  remove(job_id: string): boolean {
    this.assert_open();
    const existed =
      this.db.prepare("SELECT 1 FROM jobs WHERE id = ?").get(job_id) !== undefined;
    this.db.prepare("DELETE FROM jobs WHERE id = ?").run(job_id);
    this.db.prepare("DELETE FROM job_queue_order WHERE job_id = ?").run(job_id);
    return existed;
  }

  count_pending(): number {
    this.assert_open();
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM job_queue_order q
         JOIN jobs j ON q.job_id = j.id
         WHERE j.status = ?`,
      )
      .get("pending") as { n: number | bigint };
    return Number(row.n);
  }

  close(): void {
    this.db.close();
    this.closed = true;
  }

  private row_from_job(job: Job): unknown[] {
    const data = job.to_dict();
    return [
      job.id,
      job.type,
      JSON.stringify(job.payload),
      job.status,
      job.retries,
      job.max_retries,
      job.created_at,
      job.started_at,
      job.finished_at,
      job.last_attempt_at,
      job.result === undefined || job.result === null
        ? null
        : JSON.stringify(job.result),
      job.error,
      job.execution_id,
      JSON.stringify(job.metadata),
      JSON.stringify(data),
    ];
  }
}
