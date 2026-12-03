/**
 * Almacenamiento SQLite durable para ejecuciones suspendidas HITL bound.
 *
 * Espejo Node de `albra_seed/approvals/suspended_sqlite_store.py`.
 *
 * El store NO persiste credenciales ni argumentos crudos de tools. Un
 * claim se commitea ANTES del dispatch y JAMÁS se reclama automáticamente:
 * esto da intentos de dispatch at-most-once, no exactamente-once de
 * efectos externos. Si un worker muere alrededor de un efecto externo, el
 * outcome puede ser desconocido y requiere reconciliación (el outcome se
 * OBSERVA en `hitl_dispatch_outcomes`, nunca dispara reintentos).
 *
 * Transiciones con BEGIN IMMEDIATE y UPDATEs condicionales; los fallos de
 * storage fallan cerrados. Usar un filesystem local con locking de SQLite
 * — NO montar esta base en un filesystem de red no verificado.
 *
 * Divergencia documentada del original: Python usa `PRAGMA user_version`
 * para el schema_version; el gemelo Node usa una tabla meta (misma
 * garantía: versión de esquema desconocida -> falla cerrada), consistente
 * con el resto de stores del gemelo.
 */

import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

import { StoreUnavailableError } from "../core/errors.ts";
import {
  SuspendedExecutionError,
  canonical_arguments_sha256,
  type SuspendedExecution,
  type SuspendedExecutionState,
} from "./suspension.ts";
import { resolve_sqlite } from "../jobs/sqlite_queue.ts";

export const HITL_SUSPENDED_SCHEMA_VERSION = 1;

type DatabaseSyncLike = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
  close(): void;
};

export type DispatchOutcomeValue = "succeeded" | "failed" | "unknown";

/** Observación para operadores; JAMÁS se usa para reintentar dispatch automáticamente. */
export interface DispatchOutcome {
  approval_id: string;
  outcome: DispatchOutcomeValue;
  observed_at: string;
  detail: string;
}

interface SuspendedRow {
  approval_id: string;
  execution_id: string;
  correlation_id: string;
  tool_call_id: string;
  tool_name: string;
  arguments_sha256: string;
  principal_id: string;
  deadline: string;
  state: string;
  decided_by: string | null;
  decision_reason: string;
}

const SUSPENDED_STATES: ReadonlySet<string> = new Set([
  "awaiting_approval",
  "approved",
  "rejected",
  "expired",
  "claimed",
]);

function from_row(row: SuspendedRow): SuspendedExecution {
  return {
    approval_id: row.approval_id,
    execution_id: row.execution_id,
    correlation_id: row.correlation_id,
    tool_call_id: row.tool_call_id,
    tool_name: row.tool_name,
    arguments_sha256: row.arguments_sha256,
    principal_id: row.principal_id,
    deadline: row.deadline,
    state: row.state as SuspendedExecutionState,
    decided_by: row.decided_by,
    decision_reason: row.decision_reason,
  };
}

export interface SuspendedCoordinatorOptions {
  timeout_ms?: number;
  /** Inyectable para tests; en producción se abre desde database_path. */
  db?: DatabaseSyncLike;
}

export class SQLiteSuspendedExecutionCoordinator {
  readonly database_path: string;
  private db: DatabaseSyncLike;
  private owns_db: boolean;

  constructor(database_path: string, opts?: SuspendedCoordinatorOptions) {
    this.database_path = database_path;
    if (database_path === ":memory:") {
      throw new SuspendedExecutionError(
        "el coordinador durable requiere una base SQLite respaldada por archivo",
      );
    }
    if (opts?.db) {
      this.db = opts.db;
      this.owns_db = false;
    } else {
      const sqlite = resolve_sqlite();
      if (!sqlite) {
        throw new StoreUnavailableError(
          "node:sqlite no disponible en esta build de Node (<22.5)",
        );
      }
      mkdirSync(path.dirname(path.resolve(database_path)), { recursive: true });
      this.db = new sqlite.DatabaseSync(database_path);
      this.db.exec("PRAGMA journal_mode=WAL");
      this.db.exec("PRAGMA synchronous=FULL");
      try {
        chmodSync(database_path, 0o600); // best-effort; Windows ignora chmod POSIX
      } catch {
        /* no fatal */
      }
      this.owns_db = true;
    }
    this.db.exec("PRAGMA foreign_keys=ON");
    this.db.exec("PRAGMA busy_timeout=5000");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // La tabla meta existe ANTES de consultar la versión (fail-closed).
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS hitl_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
      `);
      const version_row = this.db
        .prepare("SELECT value FROM hitl_meta WHERE key = 'schema_version'")
        .get() as { value: string } | undefined;
      if (version_row === undefined) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS hitl_suspended_executions (
              approval_id TEXT PRIMARY KEY,
              execution_id TEXT NOT NULL,
              correlation_id TEXT NOT NULL,
              tool_call_id TEXT NOT NULL,
              tool_name TEXT NOT NULL,
              arguments_sha256 TEXT NOT NULL,
              principal_id TEXT NOT NULL,
              deadline TEXT NOT NULL,
              state TEXT NOT NULL CHECK (state IN (
                  'awaiting_approval', 'approved', 'rejected',
                  'expired', 'claimed'
              )),
              decided_by TEXT,
              decision_reason TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_hitl_state_deadline
              ON hitl_suspended_executions(state, deadline);
          CREATE TABLE IF NOT EXISTS hitl_dispatch_outcomes (
              approval_id TEXT PRIMARY KEY
                  REFERENCES hitl_suspended_executions(approval_id),
              outcome TEXT NOT NULL CHECK (outcome IN (
                  'succeeded', 'failed', 'unknown'
              )),
              detail TEXT NOT NULL DEFAULT '',
              observed_at TEXT NOT NULL
          );
        `);
        this.db
          .prepare("INSERT INTO hitl_meta (key, value) VALUES ('schema_version', ?)")
          .run(String(HITL_SUSPENDED_SCHEMA_VERSION));
      } else if (Number(version_row.value) !== HITL_SUSPENDED_SCHEMA_VERSION) {
        throw new SuspendedExecutionError("versión de esquema HITL no soportada");
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (error instanceof SuspendedExecutionError) throw error;
      throw new SuspendedExecutionError("falló la inicialización del storage HITL durable", {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Transacción con BEGIN IMMEDIATE (semántica multi-proceso del mismo host). */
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

  // ------------------------------------------------------------------
  // Lectura
  // ------------------------------------------------------------------
  get(approval_id: string): SuspendedExecution | null {
    const row = this.db
      .prepare("SELECT * FROM hitl_suspended_executions WHERE approval_id = ?")
      .get(approval_id) as SuspendedRow | undefined;
    return row ? from_row(row) : null;
  }

  list_pending(): SuspendedExecution[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM hitl_suspended_executions WHERE state = 'awaiting_approval' ORDER BY deadline",
      )
      .all() as SuspendedRow[];
    return rows.map(from_row);
  }

  // ------------------------------------------------------------------
  // Registro
  // ------------------------------------------------------------------
  register(opts: {
    approval_id: string;
    execution_id: string;
    correlation_id: string;
    tool_call_id: string;
    tool_name: string;
    arguments: Record<string, unknown>;
    principal_id: string;
    deadline: Date;
  }): SuspendedExecution {
    const required = [
      opts.approval_id,
      opts.execution_id,
      opts.correlation_id,
      opts.tool_call_id,
      opts.tool_name,
      opts.principal_id,
    ];
    if (required.some((v) => typeof v !== "string" || v.trim() === "")) {
      throw new SuspendedExecutionError("falta binding requerido de la ejecución");
    }
    if (!(opts.deadline instanceof Date) || Number.isNaN(opts.deadline.getTime())) {
      throw new SuspendedExecutionError("el deadline debe ser una fecha válida");
    }
    const now = new Date().toISOString();
    const record: SuspendedExecution = {
      approval_id: opts.approval_id,
      execution_id: opts.execution_id,
      correlation_id: opts.correlation_id,
      tool_call_id: opts.tool_call_id,
      tool_name: opts.tool_name,
      arguments_sha256: canonical_arguments_sha256(opts.arguments),
      principal_id: opts.principal_id,
      deadline: opts.deadline.toISOString(),
      state: "awaiting_approval",
      decided_by: null,
      decision_reason: "",
    };
    try {
      this.tx(() => {
        this.db
          .prepare(
            `INSERT INTO hitl_suspended_executions
             (approval_id, execution_id, correlation_id, tool_call_id,
              tool_name, arguments_sha256, principal_id, deadline,
              state, decided_by, decision_reason, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', ?, ?)`,
          )
          .run(
            record.approval_id,
            record.execution_id,
            record.correlation_id,
            record.tool_call_id,
            record.tool_name,
            record.arguments_sha256,
            record.principal_id,
            record.deadline,
            record.state,
            now,
            now,
          );
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("UNIQUE")) {
        throw new SuspendedExecutionError("approval_id ya registrado");
      }
      throw new SuspendedExecutionError("falló la escritura del storage HITL durable", {
        cause: message,
      });
    }
    return record;
  }

  // ------------------------------------------------------------------
  // Decisión
  // ------------------------------------------------------------------
  decide(
    approval_id: string,
    opts: {
      decision: string;
      authenticated_principal_id: string | null;
      authorized: boolean;
      now?: Date | null;
      reason?: string;
    },
  ): SuspendedExecution {
    if (opts.decision !== "approve" && opts.decision !== "reject") {
      throw new SuspendedExecutionError("la decisión debe ser approve o reject");
    }
    if (!opts.authorized || !opts.authenticated_principal_id) {
      throw new SuspendedExecutionError("se requiere permiso de aprobación autenticado");
    }
    const current = opts.now ?? new Date();
    if (!(current instanceof Date) || Number.isNaN(current.getTime())) {
      throw new SuspendedExecutionError("now debe ser una fecha válida");
    }
    return this.tx(() => {
      const row = this.db
        .prepare("SELECT * FROM hitl_suspended_executions WHERE approval_id = ?")
        .get(approval_id) as SuspendedRow | undefined;
      if (row === undefined) {
        throw new SuspendedExecutionError("approval_id desconocido");
      }
      if (row.state !== "awaiting_approval") {
        return from_row(row); // decisión ya tomada: idempotente
      }
      const deadline_passed = current.getTime() >= new Date(row.deadline).getTime();
      const next_state = deadline_passed
        ? "expired"
        : opts.decision === "approve"
          ? "approved"
          : "rejected";
      const decided_by = deadline_passed ? null : opts.authenticated_principal_id;
      const decision_reason = deadline_passed
        ? "deadline_passed"
        : opts.decision === "reject"
          ? (opts.reason ?? "")
          : "";
      const result = this.db
        .prepare(
          `UPDATE hitl_suspended_executions
           SET state = ?, decided_by = ?, decision_reason = ?, updated_at = ?
           WHERE approval_id = ? AND state = 'awaiting_approval'`,
        )
        .run(
          next_state,
          decided_by,
          decision_reason,
          current.toISOString(),
          approval_id,
        );
      if (Number(result.changes) !== 1) {
        throw new SuspendedExecutionError("la decisión HITL atómica perdió la carrera");
      }
      const updated = this.db
        .prepare("SELECT * FROM hitl_suspended_executions WHERE approval_id = ?")
        .get(approval_id) as SuspendedRow;
      return from_row(updated);
    });
  }

  private expire_if_due(approval_id: string, now: Date): void {
    this.tx(() => {
      this.db
        .prepare(
          `UPDATE hitl_suspended_executions
           SET state = 'expired', decision_reason = 'deadline_passed', updated_at = ?
           WHERE approval_id = ? AND state = 'awaiting_approval' AND deadline <= ?`,
        )
        .run(now.toISOString(), approval_id, now.toISOString());
    });
  }

  // ------------------------------------------------------------------
  // Espera (observa decisiones de otros workers sin depender de eventos locales)
  // ------------------------------------------------------------------
  async wait_for_decision(
    approval_id: string,
    opts?: { timeout_ms?: number | null; poll_interval_ms?: number },
  ): Promise<SuspendedExecution> {
    const poll_interval_ms = opts?.poll_interval_ms ?? 250;
    const timeout_ms = opts?.timeout_ms ?? null;
    if (poll_interval_ms <= 0 || (timeout_ms !== null && timeout_ms < 0)) {
      throw new SuspendedExecutionError("timeout no negativo y poll_interval positivo");
    }
    const started = Date.now();
    for (;;) {
      let record = this.get(approval_id);
      if (record === null) {
        throw new SuspendedExecutionError("approval_id desconocido");
      }
      const now = new Date();
      if (record.state === "awaiting_approval" && now.getTime() >= new Date(record.deadline).getTime()) {
        this.expire_if_due(approval_id, now);
        record = this.get(approval_id);
        if (record === null) {
          throw new SuspendedExecutionError("el registro HITL desapareció");
        }
      }
      if (record.state !== "awaiting_approval") {
        return record;
      }
      if (timeout_ms !== null && Date.now() - started >= timeout_ms) {
        throw new SuspendedExecutionError("timeout esperando la decisión HITL");
      }
      await new Promise((resolve) => setTimeout(resolve, poll_interval_ms));
    }
  }

  // ------------------------------------------------------------------
  // Claim de resume
  // ------------------------------------------------------------------
  claim_resume(
    approval_id: string,
    opts: {
      execution_id: string;
      correlation_id: string;
      tool_call_id: string;
      tool_name: string;
      arguments: Record<string, unknown>;
      principal_id: string;
      now?: Date | null;
    },
  ): SuspendedExecution {
    const current = opts.now ?? new Date();
    if (!(current instanceof Date) || Number.isNaN(current.getTime())) {
      throw new SuspendedExecutionError("now debe ser una fecha válida");
    }
    return this.tx(() => {
      const row = this.db
        .prepare("SELECT * FROM hitl_suspended_executions WHERE approval_id = ?")
        .get(approval_id) as SuspendedRow | undefined;
      if (row === undefined) {
        throw new SuspendedExecutionError("approval_id desconocido");
      }
      if (row.state !== "approved") {
        throw new SuspendedExecutionError("la ejecución no está aprobada y reanudable");
      }
      if (current.getTime() >= new Date(row.deadline).getTime()) {
        this.db
          .prepare(
            `UPDATE hitl_suspended_executions
             SET state = 'expired', decision_reason = 'deadline_passed', updated_at = ?
             WHERE approval_id = ? AND state = 'approved'`,
          )
          .run(current.toISOString(), approval_id);
        throw new SuspendedExecutionError("el deadline de la aprobación pasó");
      }
      const matches =
        row.execution_id === opts.execution_id &&
        row.correlation_id === opts.correlation_id &&
        row.tool_call_id === opts.tool_call_id &&
        row.tool_name === opts.tool_name &&
        row.principal_id === opts.principal_id &&
        row.arguments_sha256 === canonical_arguments_sha256(opts.arguments);
      if (!matches) {
        throw new SuspendedExecutionError("binding de reanudación no coincide");
      }
      const result = this.db
        .prepare(
          `UPDATE hitl_suspended_executions
           SET state = 'claimed', updated_at = ?
           WHERE approval_id = ? AND state = 'approved'`,
        )
        .run(current.toISOString(), approval_id);
      if (Number(result.changes) !== 1) {
        throw new SuspendedExecutionError("el claim de resume perdió la carrera");
      }
      const updated = this.db
        .prepare("SELECT * FROM hitl_suspended_executions WHERE approval_id = ?")
        .get(approval_id) as SuspendedRow;
      if (updated.state !== "claimed") {
        throw new SuspendedExecutionError("el claim HITL no pudo verificarse");
      }
      return from_row(updated);
    });
  }

  // ------------------------------------------------------------------
  // Outcomes de dispatch (observación; nunca reintentos automáticos)
  // ------------------------------------------------------------------
  record_dispatch_outcome(
    approval_id: string,
    opts: { outcome: DispatchOutcomeValue; detail?: string; observed_at?: Date | null },
  ): DispatchOutcome {
    const valid: DispatchOutcomeValue[] = ["succeeded", "failed", "unknown"];
    if (!valid.includes(opts.outcome)) {
      throw new SuspendedExecutionError("outcome de dispatch inválido");
    }
    const observed_at = (opts.observed_at ?? new Date()).toISOString();
    try {
      return this.tx(() => {
        const row = this.db
          .prepare("SELECT state FROM hitl_suspended_executions WHERE approval_id = ?")
          .get(approval_id) as { state: string } | undefined;
        if (row === undefined) {
          throw new SuspendedExecutionError("approval_id desconocido");
        }
        if (row.state !== "claimed") {
          throw new SuspendedExecutionError("el outcome de dispatch requiere un claim durable");
        }
        this.db
          .prepare("INSERT INTO hitl_dispatch_outcomes (approval_id, outcome, detail, observed_at) VALUES (?, ?, ?, ?)")
          .run(approval_id, opts.outcome, opts.detail ?? "", observed_at);
        return {
          approval_id,
          outcome: opts.outcome,
          observed_at,
          detail: opts.detail ?? "",
        };
      });
    } catch (error) {
      if (error instanceof SuspendedExecutionError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("UNIQUE")) {
        // Mismo outcome registrado dos veces: idempotente si coincide.
        const existing = this.get_dispatch_outcome(approval_id);
        if (
          existing &&
          existing.outcome === opts.outcome &&
          existing.detail === (opts.detail ?? "")
        ) {
          return existing;
        }
        throw new SuspendedExecutionError("el outcome de dispatch ya fue registrado");
      }
      throw new SuspendedExecutionError("falló la escritura del outcome de dispatch", {
        cause: message,
      });
    }
  }

  get_dispatch_outcome(approval_id: string): DispatchOutcome | null {
    const row = this.db
      .prepare("SELECT * FROM hitl_dispatch_outcomes WHERE approval_id = ?")
      .get(approval_id) as
      | { approval_id: string; outcome: DispatchOutcomeValue; detail: string; observed_at: string }
      | undefined;
    if (row === undefined) return null;
    return {
      approval_id: row.approval_id,
      outcome: row.outcome,
      observed_at: row.observed_at,
      detail: row.detail,
    };
  }

  close(): void {
    if (this.owns_db) this.db.close();
  }
}
