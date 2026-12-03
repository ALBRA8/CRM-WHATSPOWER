/**
 * Learning store — abstracto + InMemory + SQLite (espejo de
 * learning/store.py).
 *
 * Mismo patrón que `feedback/store.ts`, la tienda de evidence y la de
 * provenance:
 *   * `LearningStore`          — interfaz.
 *   * `InMemoryLearningStore`  — respaldado en Map (default, tests, dev).
 *   * `SQLiteLearningStore`    — respaldado en node:sqlite (solo builtin).
 *
 * Métodos (espejo de las otras tiendas de la SEMILLA):
 *   * `write(proposal)  -> proposal_id`   (upsert por proposal_id)
 *   * `read(proposal_id) -> LearningProposal | null`
 *   * `query({agent_id, status, target_component, limit})`
 *   * `update(proposal_id, fields) -> bool`  (update parcial)
 *   * `count() -> int`
 *
 * `update` es la primitiva de update parcial que usa `LearningManager`
 * para transicionar estados. NO cambia `proposal_id` ni `created_at`.
 */

import { mkdirSync } from "node:fs";
import * as path from "node:path";

import { StoreUnavailableError } from "../core/errors.ts";
import {
  copy_learning_proposal,
  type LearningProposal,
  type ProposalStatus,
} from "./types.ts";

export interface LearningQueryFilter {
  agent_id?: string | null;
  status?: ProposalStatus | null;
  target_component?: string | null;
  limit?: number;
}

export interface LearningStore {
  write(proposal: LearningProposal): Promise<string>;
  read(proposal_id: string): Promise<LearningProposal | null>;
  query(filter?: LearningQueryFilter): Promise<LearningProposal[]>;
  /** Update parcial; jamás muta proposal_id/created_at. */
  update(proposal_id: string, fields: Record<string, unknown>): Promise<boolean>;
  count(): Promise<number>;
  close?(): Promise<void> | void;
}

const IMMUTABLE_FIELDS = new Set(["proposal_id", "created_at"]);

export class InMemoryLearningStore implements LearningStore {
  private readonly records = new Map<string, LearningProposal>();

  async write(proposal: LearningProposal): Promise<string> {
    this.records.set(proposal.proposal_id, copy_learning_proposal(proposal));
    return proposal.proposal_id;
  }

  async read(proposal_id: string): Promise<LearningProposal | null> {
    const rec = this.records.get(proposal_id);
    return rec ? copy_learning_proposal(rec) : null;
  }

  async query(filter: LearningQueryFilter = {}): Promise<LearningProposal[]> {
    const out: LearningProposal[] = [];
    for (const rec of this.records.values()) {
      if (filter.agent_id !== undefined && filter.agent_id !== null && rec.agent_id !== filter.agent_id) {
        continue;
      }
      if (filter.status !== undefined && filter.status !== null && rec.status !== filter.status) {
        continue;
      }
      if (
        filter.target_component !== undefined &&
        filter.target_component !== null &&
        rec.target_component !== filter.target_component
      ) {
        continue;
      }
      out.push(rec);
    }
    out.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return out.slice(0, Math.max(0, filter.limit ?? 50)).map(copy_learning_proposal);
  }

  async update(proposal_id: string, fields: Record<string, unknown>): Promise<boolean> {
    const rec = this.records.get(proposal_id);
    if (rec === undefined) return false;
    for (const [k, v] of Object.entries(fields)) {
      if (IMMUTABLE_FIELDS.has(k)) continue; // inmutables — ignorados
      if (k in rec) {
        (rec as unknown as Record<string, unknown>)[k] = v;
      }
    }
    return true;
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

const LEARNING_SCHEMA = `
CREATE TABLE IF NOT EXISTS learning_proposals (
    proposal_id      TEXT PRIMARY KEY,
    agent_id         TEXT NOT NULL,
    signal_type      TEXT NOT NULL,
    target_component TEXT NOT NULL,
    target_id        TEXT,
    status           TEXT NOT NULL,
    confidence       REAL NOT NULL DEFAULT 0.0,
    execution_id     TEXT,
    correlation_id   TEXT,
    observation      TEXT NOT NULL,
    proposed_change  TEXT NOT NULL,
    rationale        TEXT NOT NULL,
    reviewed_by      TEXT,
    reviewed_at      TEXT,
    applied_at       TEXT,
    rejection_reason TEXT,
    source_feedback_ids   TEXT NOT NULL DEFAULT '[]',
    source_decision_ids   TEXT NOT NULL DEFAULT '[]',
    source_execution_ids  TEXT NOT NULL DEFAULT '[]',
    evidence_ids          TEXT NOT NULL DEFAULT '[]',
    created_at       TEXT NOT NULL,
    metadata_json    TEXT NOT NULL DEFAULT '{}',
    full_json        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lp_agent    ON learning_proposals(agent_id);
CREATE INDEX IF NOT EXISTS idx_lp_status   ON learning_proposals(status);
CREATE INDEX IF NOT EXISTS idx_lp_target  ON learning_proposals(target_component);
CREATE INDEX IF NOT EXISTS idx_lp_corr     ON learning_proposals(correlation_id);
`;

export class SQLiteLearningStore implements LearningStore {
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
    this.db.exec(LEARNING_SCHEMA);
  }

  async write(proposal: LearningProposal): Promise<string> {
    const full = JSON.stringify(proposal);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO learning_proposals
         (proposal_id, agent_id, signal_type, target_component, target_id,
          status, confidence, execution_id, correlation_id, observation,
          proposed_change, rationale, reviewed_by, reviewed_at, applied_at,
          rejection_reason, source_feedback_ids, source_decision_ids,
          source_execution_ids, evidence_ids, created_at, metadata_json,
          full_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        proposal.proposal_id,
        proposal.agent_id,
        proposal.signal_type,
        proposal.target_component,
        proposal.target_id,
        proposal.status,
        proposal.confidence,
        proposal.execution_id,
        proposal.correlation_id,
        proposal.observation,
        proposal.proposed_change,
        proposal.rationale,
        proposal.reviewed_by,
        proposal.reviewed_at,
        proposal.applied_at,
        proposal.rejection_reason,
        JSON.stringify(proposal.source_feedback_ids),
        JSON.stringify(proposal.source_decision_ids),
        JSON.stringify(proposal.source_execution_ids),
        JSON.stringify(proposal.evidence_ids),
        proposal.created_at,
        JSON.stringify(proposal.metadata ?? {}),
        full,
      );
    return proposal.proposal_id;
  }

  private row_to_proposal(row: unknown): LearningProposal | null {
    const rec = row as { full_json?: string } | undefined;
    if (!rec || typeof rec.full_json !== "string") return null;
    try {
      return JSON.parse(rec.full_json) as LearningProposal;
    } catch {
      return null;
    }
  }

  async read(proposal_id: string): Promise<LearningProposal | null> {
    const row = this.db
      .prepare("SELECT * FROM learning_proposals WHERE proposal_id = ?")
      .get(proposal_id);
    return this.row_to_proposal(row);
  }

  async query(filter: LearningQueryFilter = {}): Promise<LearningProposal[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.agent_id !== undefined && filter.agent_id !== null) {
      clauses.push("agent_id = ?");
      params.push(filter.agent_id);
    }
    if (filter.status !== undefined && filter.status !== null) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.target_component !== undefined && filter.target_component !== null) {
      clauses.push("target_component = ?");
      params.push(filter.target_component);
    }
    const where = clauses.length > 0 ? clauses.join(" AND ") : "1=1";
    params.push(Math.max(0, filter.limit ?? 50));
    const rows = this.db
      .prepare(
        `SELECT * FROM learning_proposals WHERE ${where} ORDER BY created_at DESC LIMIT ?`,
      )
      .all(...params);
    const out: LearningProposal[] = [];
    for (const r of rows) {
      const p = this.row_to_proposal(r);
      if (p !== null) out.push(p);
    }
    return out;
  }

  async update(proposal_id: string, fields: Record<string, unknown>): Promise<boolean> {
    if (Object.keys(fields).length === 0) {
      return (await this.read(proposal_id)) !== null;
    }
    // read-modify-write para que el `full_json` canónico quede sincronizado.
    const rec = await this.read(proposal_id);
    if (rec === null) return false;
    for (const [k, v] of Object.entries(fields)) {
      if (IMMUTABLE_FIELDS.has(k)) continue;
      if (k in rec) {
        (rec as unknown as Record<string, unknown>)[k] = v;
      }
    }
    await this.write(rec);
    return true;
  }

  async count(): Promise<number> {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM learning_proposals").get() as
      | { n: number | bigint }
      | undefined;
    return row ? Number(row.n) : 0;
  }

  close(): void {
    this.db.close();
  }
}
