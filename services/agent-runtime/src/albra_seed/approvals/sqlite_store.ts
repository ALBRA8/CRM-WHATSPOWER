/**
 * SQLiteApprovalStore — HITL durable con node:sqlite.
 *
 * - Tabla approvals + tabla meta con schema_version (bloquea versiones de
 *   esquema desconocidas en vez de adivinar).
 * - Ledger de dispatch durable `approval_dispatch` (espejo del original
 *   Python): prepare_dispatch / claim_dispatch / complete_dispatch /
 *   fail_dispatch con BEGIN IMMEDIATE y UPDATEs condicionales — el claim
 *   es one-shot entre procesos del mismo host y un outcome incierto
 *   ('uncertain') JAMÁS es reintentable automáticamente.
 * - El archivo de base de datos recibe chmod 0600 (best-effort; en Windows
 *   el chmod POSIX se ignora silenciosamente, documentado).
 * - Seguro para múltiples procesos en el mismo host (SQLite file locking).
 */

import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { StoreUnavailableError, ValidationError } from "../core/errors.ts";
import type { ApprovalRequest, ApprovalStatus } from "../core/types.ts";
import type { ApprovalStore } from "./types.ts";

export const APPROVAL_SCHEMA_VERSION = 1;

type DatabaseSyncLike = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
  close(): void;
};

interface ApprovalRow {
  id: string;
  org_id: string;
  action: string;
  actor: string;
  risk: string;
  reason: string;
  status: string;
  created_at: string;
  expires_at: string;
  call_id: string | null;
  evidence: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
}

interface DispatchRow {
  call_id: string;
  approval_id: string;
  state: "ready" | "claimed" | "completed" | "uncertain";
  claim_token: string | null;
  result_json: string | null;
  error: string | null;
}

function resolve_sqlite(): { DatabaseSync: new (path: string) => DatabaseSyncLike } | null {
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
    .getBuiltinModule;
  if (typeof get !== "function") return null;
  const mod = get.call(process, "node:sqlite") as
    | { DatabaseSync: new (path: string) => DatabaseSyncLike }
    | undefined;
  return mod ?? null;
}

function row_to_request(row: ApprovalRow): ApprovalRequest {
  return {
    id: row.id,
    org_id: row.org_id,
    action: row.action,
    actor: row.actor,
    risk: row.risk as ApprovalRequest["risk"],
    reason: row.reason,
    status: row.status as ApprovalRequest["status"],
    created_at: row.created_at,
    expires_at: row.expires_at,
    call_id: row.call_id,
    evidence: safe_json(row.evidence),
    decided_by: row.decided_by,
    decided_at: row.decided_at,
    decision_reason: row.decision_reason,
  };
}

function safe_json(text: string | null): ApprovalRequest["evidence"] {
  if (!text) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && "kind" in (parsed as object)) {
      return parsed as ApprovalRequest["evidence"];
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export class SQLiteApprovalStore implements ApprovalStore {
  readonly storage_scope = "sqlite" as const;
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
      if (db_path !== ":memory:") {
        try {
          chmodSync(db_path, 0o600); // best-effort
        } catch {
          /* Windows ignora chmod POSIX — documentado, no fatal */
        }
      }
    }
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS approvals_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        org_id TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        risk TEXT NOT NULL DEFAULT 'medium',
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        call_id TEXT,
        evidence TEXT,
        decided_by TEXT,
        decided_at TEXT,
        decision_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_status
        ON approvals (status, org_id);
      CREATE TABLE IF NOT EXISTS approval_dispatch (
        call_id TEXT PRIMARY KEY,
        approval_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('ready','claimed','completed','uncertain')),
        claim_token TEXT,
        result_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    // Migración aditiva: bases creadas antes del ledger no tienen call_id.
    const columns = this.db
      .prepare("PRAGMA table_info(approvals)")
      .all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === "call_id")) {
      this.db.exec("ALTER TABLE approvals ADD COLUMN call_id TEXT");
    }
    const meta = this.db
      .prepare("SELECT value FROM approvals_meta WHERE key = 'schema_version'")
      .get() as { value: string } | undefined;
    if (meta === undefined) {
      this.db
        .prepare("INSERT INTO approvals_meta (key, value) VALUES ('schema_version', ?)")
        .run(String(APPROVAL_SCHEMA_VERSION));
    } else if (Number(meta.value) > APPROVAL_SCHEMA_VERSION) {
      throw new ValidationError(
        `schema de aprobaciones versión ${meta.value} desconocida para esta build (${APPROVAL_SCHEMA_VERSION})`,
      );
    }
  }

  async save(request: ApprovalRequest): Promise<void> {
    await this.upsert(request);
  }

  async update(request: ApprovalRequest): Promise<void> {
    await this.upsert(request);
  }

  private upsert(request: ApprovalRequest): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO approvals
         (id, org_id, action, actor, risk, reason, status, created_at, expires_at, call_id, evidence, decided_by, decided_at, decision_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        request.id,
        request.org_id,
        request.action,
        request.actor,
        request.risk,
        request.reason,
        request.status,
        request.created_at,
        request.expires_at,
        request.call_id ?? null,
        request.evidence ? JSON.stringify(request.evidence) : null,
        request.decided_by ?? null,
        request.decided_at ?? null,
        request.decision_reason ?? null,
      );
  }

  async get(id: string): Promise<ApprovalRequest | null> {
    const row = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as
      | ApprovalRow
      | undefined;
    return row ? row_to_request(row) : null;
  }

  async list_by_status(status?: ApprovalStatus, org_id?: string): Promise<ApprovalRequest[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (status) {
      conditions.push("status = ?");
      params.push(status);
    }
    if (org_id) {
      conditions.push("org_id = ?");
      params.push(org_id);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM approvals ${where} ORDER BY created_at ASC`)
      .all(...params) as ApprovalRow[];
    return rows.map(row_to_request);
  }

  close(): Promise<void> {
    this.db.close();
    return Promise.resolve();
  }

  // ==================================================================
  // Ledger de dispatch durable (espejo del original Python)
  // ==================================================================

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Crea el slot único de dispatch, SOLO para una aprobación aprobada.
   * Devuelve false si la aprobación no está aprobada o el call ya tiene
   * slot (integridad PK). Lanza ValidationError si la aprobación está
   * atada a otro call_id.
   */
  prepare_dispatch(approval_id: string, call_id: string): boolean {
    if (!call_id) {
      throw new ValidationError("call_id debe ser no vacío");
    }
    const now = new Date().toISOString();
    try {
      return this.tx(() => {
        const row = this.db
          .prepare("SELECT status, call_id FROM approvals WHERE id = ?")
          .get(approval_id) as { status: string; call_id: string | null } | undefined;
        if (row === undefined || row.status !== "approved") {
          return false;
        }
        if (row.call_id && row.call_id !== call_id) {
          throw new ValidationError("la aprobación está atada a un call_id distinto");
        }
        this.db
          .prepare(
            "INSERT INTO approval_dispatch (call_id, approval_id, state, created_at, updated_at) VALUES (?, ?, 'ready', ?, ?)",
          )
          .run(call_id, approval_id, now, now);
        return true;
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("UNIQUE")) {
        return false; // slot ya creado — jamás duplicar
      }
      throw error;
    }
  }

  /** Claim atómico de un solo worker. Un claim nunca se vuelve reintentable en silencio. */
  claim_dispatch(call_id: string, claim_token: string): boolean {
    if (!claim_token) {
      throw new ValidationError("claim_token debe ser no vacío");
    }
    const now = new Date().toISOString();
    const result = this.db
      .prepare(
        "UPDATE approval_dispatch SET state='claimed', claim_token=?, updated_at=? WHERE call_id=? AND state='ready'",
      )
      .run(claim_token, now, call_id);
    return Number(result.changes) === 1;
  }

  /** Persiste el resultado exitoso; competidores con token vencido no completan. */
  complete_dispatch(call_id: string, claim_token: string, result: unknown): boolean {
    const encoded = JSON.stringify(result ?? null);
    const now = new Date().toISOString();
    const result_op = this.db
      .prepare(
        "UPDATE approval_dispatch SET state='completed', result_json=?, updated_at=? WHERE call_id=? AND state='claimed' AND claim_token=?",
      )
      .run(encoded, now, call_id, claim_token);
    return Number(result_op.changes) === 1;
  }

  /** Marca un dispatch reclamado como incierto; deliberadamente NO reintentable. */
  fail_dispatch(call_id: string, claim_token: string, error: string): boolean {
    const now = new Date().toISOString();
    const result_op = this.db
      .prepare(
        "UPDATE approval_dispatch SET state='uncertain', error=?, updated_at=? WHERE call_id=? AND state='claimed' AND claim_token=?",
      )
      .run(error, now, call_id, claim_token);
    return Number(result_op.changes) === 1;
  }

  /** Introspección del ledger (para doctor/operadores). */
  get_dispatch(call_id: string): DispatchRow | null {
    const row = this.db
      .prepare("SELECT call_id, approval_id, state, claim_token, result_json, error FROM approval_dispatch WHERE call_id = ?")
      .get(call_id) as DispatchRow | undefined;
    return row ?? null;
  }
}
