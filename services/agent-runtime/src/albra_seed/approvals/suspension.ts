/**
 * Primitivas del coordinador de suspensión HITL (process-local).
 *
 * Espejo Node de `albra_seed/approvals/suspension.py`. Este módulo NO
 * expone endpoint HTTP ni autentica llamadores: la aplicación debe pasar
 * un principal obtenido de su mecanismo verificado de identidad y un
 * resultado de autorización computado por su capa de política. El estado
 * es process-local: NO es seguro para despliegues multi-worker ni para
 * recuperación tras reinicio (para eso está el coordinator SQLite).
 */

import { createHash } from "node:crypto";

import { SeedError, ValidationError } from "../core/errors.ts";

export class SuspendedExecutionError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("suspended_execution_error", message, details);
  }
}

export const SUSPENDED_EXECUTION_STATES = [
  "awaiting_approval",
  "approved",
  "rejected",
  "expired",
  "claimed",
] as const;

export type SuspendedExecutionState = (typeof SUSPENDED_EXECUTION_STATES)[number];

/** Binding inmutable de la llamada exacta que espera una decisión humana. */
export interface SuspendedExecution {
  approval_id: string;
  execution_id: string;
  correlation_id: string;
  tool_call_id: string;
  tool_name: string;
  arguments_sha256: string;
  principal_id: string;
  /** ISO 8601 con zona horaria (deadline absoluta). */
  deadline: string;
  state: SuspendedExecutionState;
  decided_by: string | null;
  decision_reason: string;
}

/** Hash JSON de los argumentos con orden de claves determinista y JSON estricto. */
export function canonical_arguments_sha256(args: Record<string, unknown>): string {
  const encoded = stable_stringify(args);
  return createHash("sha256").update(encoded).digest("hex");
}

/** JSON.stringify con claves ordenadas recursivamente; rechaza no-finitos. */
export function stable_stringify(value: unknown): string {
  return JSON.stringify(stable_value(value));
}

function stable_value(value: unknown): unknown {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ValidationError("los argumentos deben ser JSON estricto (sin NaN/Infinity)");
    }
    return value;
  }
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(stable_value);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = stable_value((value as Record<string, unknown>)[key]);
  }
  return out;
}

/**
 * Decisión y claims de resume atómicos in-process para llamadas bound.
 *
 * Es un bloque de construcción, NO un store durable ni una integración de
 * runtime completa. El llamador debe revalidar política vigente, estado
 * del firewall, permisos del principal y la llamada original inmediatamente
 * antes del dispatch.
 */
export class SuspendedExecutionCoordinator {
  private executions = new Map<string, SuspendedExecution>();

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
    if (this.executions.has(opts.approval_id)) {
      throw new SuspendedExecutionError("approval_id ya registrado");
    }
    this.executions.set(opts.approval_id, record);
    return { ...record };
  }

  get(approval_id: string): SuspendedExecution | null {
    const record = this.executions.get(approval_id);
    return record ? { ...record } : null;
  }

  /** Registra UNA decisión terminal; identidad/autorización se verifican upstream. */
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
    const current_time = opts.now ?? new Date();
    if (!(current_time instanceof Date) || Number.isNaN(current_time.getTime())) {
      throw new SuspendedExecutionError("now debe ser una fecha válida");
    }
    const record = this.executions.get(approval_id);
    if (record === undefined) {
      throw new SuspendedExecutionError("approval_id desconocido");
    }
    if (record.state !== "awaiting_approval") {
      return { ...record };
    }
    let updated: SuspendedExecution;
    if (current_time.getTime() >= new Date(record.deadline).getTime()) {
      updated = { ...record, state: "expired" };
    } else {
      updated = {
        ...record,
        state: opts.decision === "approve" ? "approved" : "rejected",
        decided_by: opts.authenticated_principal_id,
        decision_reason: opts.decision === "reject" ? (opts.reason ?? "") : "",
      };
    }
    this.executions.set(approval_id, updated);
    return { ...updated };
  }

  /** Claim atómico de una llamada aprobada y matcheada, UNA sola vez; el
   * dispatch aún requiere revalidación de política. */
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
    const current_time = opts.now ?? new Date();
    if (!(current_time instanceof Date) || Number.isNaN(current_time.getTime())) {
      throw new SuspendedExecutionError("now debe ser una fecha válida");
    }
    const record = this.executions.get(approval_id);
    if (record === undefined) {
      throw new SuspendedExecutionError("approval_id desconocido");
    }
    if (record.state !== "approved") {
      throw new SuspendedExecutionError("la ejecución no está aprobada y reanudable");
    }
    if (current_time.getTime() >= new Date(record.deadline).getTime()) {
      const expired: SuspendedExecution = { ...record, state: "expired" };
      this.executions.set(approval_id, expired);
      throw new SuspendedExecutionError("el deadline de la aprobación pasó");
    }
    const matches =
      record.execution_id === opts.execution_id &&
      record.correlation_id === opts.correlation_id &&
      record.tool_call_id === opts.tool_call_id &&
      record.tool_name === opts.tool_name &&
      record.principal_id === opts.principal_id &&
      record.arguments_sha256 === canonical_arguments_sha256(opts.arguments);
    if (!matches) {
      throw new SuspendedExecutionError("binding de reanudación no coincide");
    }
    const claimed: SuspendedExecution = { ...record, state: "claimed" };
    this.executions.set(approval_id, claimed);
    return { ...claimed };
  }
}
