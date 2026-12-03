/**
 * Evidence store — abstracto + SQLite + en memoria (espejo de evidence/store.py).
 *
 * Sin dependencias externas más allá de node:sqlite (equivalente del
 * sqlite3 de stdlib en el Python).
 */

import { mkdirSync } from "node:fs";
import path from "node:path";

import { StoreUnavailableError } from "../core/errors.ts";
import type { Evidence } from "./contract.ts";

/** Esquema espejo del _SCHEMA Python. */
const _SCHEMA = `
CREATE TABLE IF NOT EXISTS evidence_records (
    evidence_id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    source_type TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    content_json TEXT,
    content_ref TEXT,
    evidence_type TEXT NOT NULL,
    confidence REAL NOT NULL,
    provenance_json TEXT NOT NULL DEFAULT '[]',
    execution_id TEXT,
    integrity_hash TEXT,
    full_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ev_source ON evidence_records(source_type);
CREATE INDEX IF NOT EXISTS idx_ev_type ON evidence_records(evidence_type);
CREATE INDEX IF NOT EXISTS idx_ev_exec ON evidence_records(execution_id);
`;

/** Store abstracto de evidencia (ABC en el Python). */
export interface EvidenceStore {
  register(evidence: Evidence): Promise<string>;
  get(evidence_id: string): Promise<Evidence | null>;
  list_all(opts?: { limit?: number }): Promise<Evidence[]>;
  find_by_execution(execution_id: string): Promise<Evidence[]>;
  delete(evidence_id: string): Promise<boolean>;
}

/** Store de evidencia volátil. */
export class InMemoryEvidenceStore implements EvidenceStore {
  private _records = new Map<string, Evidence>();

  async register(evidence: Evidence): Promise<string> {
    this._records.set(evidence.evidence_id, evidence);
    return evidence.evidence_id;
  }

  async get(evidence_id: string): Promise<Evidence | null> {
    return this._records.get(evidence_id) ?? null;
  }

  async list_all(opts?: { limit?: number }): Promise<Evidence[]> {
    const limit = opts?.limit ?? 100;
    return [...this._records.values()].slice(0, limit);
  }

  async find_by_execution(execution_id: string): Promise<Evidence[]> {
    const out: Evidence[] = [];
    for (const e of this._records.values()) {
      if (e.execution_id === execution_id) out.push(e);
    }
    return out;
  }

  async delete(evidence_id: string): Promise<boolean> {
    return this._records.delete(evidence_id);
  }
}

/** node:sqlite resuelto vía process.getBuiltinModule (patrón del repo). */
type DatabaseSyncLike = {
  exec(sql: string): unknown;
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

interface EvidenceRow {
  evidence_id: string;
  full_json: string;
}

/** Store de evidencia durable con node:sqlite. */
export class SQLiteEvidenceStore implements EvidenceStore {
  private _db: DatabaseSyncLike;
  private readonly _db_path: string;

  constructor(db_path: string | null = ":memory:", db?: DatabaseSyncLike) {
    this._db_path = db_path === null ? ":memory:" : String(db_path);
    if (db) {
      this._db = db;
    } else {
      const sqlite = resolve_sqlite();
      if (!sqlite) {
        throw new StoreUnavailableError(
          "node:sqlite no disponible en esta build de Node (<22.5)",
        );
      }
      if (this._db_path !== ":memory:") {
        mkdirSync(path.dirname(path.resolve(this._db_path)), { recursive: true });
      }
      this._db = new sqlite.DatabaseSync(this._db_path);
    }
    this._db.exec(_SCHEMA);
  }

  private _row_to_evidence(row: EvidenceRow): Evidence {
    const parsed: unknown = JSON.parse(row.full_json);
    return parsed as Evidence;
  }

  async register(evidence: Evidence): Promise<string> {
    const full_json = JSON.stringify(evidence);
    this._db
      .prepare(
        `INSERT OR REPLACE INTO evidence_records
         (evidence_id, source, source_type, timestamp, content_json,
          content_ref, evidence_type, confidence, provenance_json,
          execution_id, integrity_hash, full_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        evidence.evidence_id,
        evidence.source,
        evidence.source_type,
        String(evidence.timestamp),
        JSON.stringify(evidence.content ?? null),
        evidence.content_ref,
        evidence.evidence_type,
        evidence.confidence,
        JSON.stringify(evidence.provenance ?? []),
        evidence.execution_id,
        evidence.integrity_hash,
        full_json,
      );
    return evidence.evidence_id;
  }

  async get(evidence_id: string): Promise<Evidence | null> {
    const row = this._db
      .prepare("SELECT evidence_id, full_json FROM evidence_records WHERE evidence_id = ?")
      .get(evidence_id) as EvidenceRow | undefined;
    return row ? this._row_to_evidence(row) : null;
  }

  async list_all(opts?: { limit?: number }): Promise<Evidence[]> {
    const limit = Math.trunc(opts?.limit ?? 100);
    const rows = this._db
      .prepare(
        "SELECT evidence_id, full_json FROM evidence_records ORDER BY timestamp DESC LIMIT ?",
      )
      .all(limit) as EvidenceRow[];
    return rows.map((r) => this._row_to_evidence(r));
  }

  async find_by_execution(execution_id: string): Promise<Evidence[]> {
    const rows = this._db
      .prepare(
        "SELECT evidence_id, full_json FROM evidence_records WHERE execution_id = ?",
      )
      .all(execution_id) as EvidenceRow[];
    return rows.map((r) => this._row_to_evidence(r));
  }

  async delete(evidence_id: string): Promise<boolean> {
    const existing = this._db
      .prepare("SELECT 1 FROM evidence_records WHERE evidence_id = ?")
      .get(evidence_id);
    if (existing === undefined) return false;
    this._db
      .prepare("DELETE FROM evidence_records WHERE evidence_id = ?")
      .run(evidence_id);
    return true;
  }

  /** Cierra la conexión SQLite (in-memory no la necesita). */
  close(): void {
    this._db.close();
  }
}

