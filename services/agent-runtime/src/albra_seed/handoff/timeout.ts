/**
 * Timeout de handoff — aplica el deadline adjunto a un `HandoffRequest`.
 *
 * Espejo Node de `albra_seed/handoff/timeout.py`.
 *
 * Al vencer, el manager devuelve una `HandoffResponse` con status=timeout
 * y registra una entrada de auditoría. Los chequeos de timeout son baratos
 * (comparación de timestamps), así que el manager puede consultar tanto
 * antes del dispatch (rechazar vencidos) como después (atrapar handlers
 * lentos).
 */

import type { HandoffRequest, HandoffResponse } from "./contract.ts";
import { handoff_is_expired, handoff_response_timeout, utc_now, utc_now_ms } from "./contract.ts";

/** Sink de auditoría para eventos de timeout (función asíncrona dict -> None). */
export type TimeoutAuditSink = (record: Record<string, unknown>) => Promise<void> | void;

/** Registro de auditoría de un timeout disparado. */
export interface TimeoutAuditRecord {
  execution_id: string;
  requester: string;
  target: string;
  /** Deadline en ISO-8601 o null si el request no tenía deadline. */
  deadline: string | null;
  fired_at: string;
  message: string;
}

/** Serializa el registro de auditoría (espejo de `TimeoutAuditRecord.to_dict`). */
export function timeout_audit_record_to_dict(
  record: TimeoutAuditRecord,
): Record<string, unknown> {
  return {
    execution_id: record.execution_id,
    requester: record.requester,
    target: record.target,
    deadline: record.deadline,
    fired_at: record.fired_at,
    message: record.message,
    status: "timeout",
  };
}

/** Aplica el deadline de un único handoff. */
export class HandoffTimeout {
  private readonly _request: HandoffRequest;
  private readonly _audit_sink: TimeoutAuditSink | null;
  private _fired = false;
  private _record: TimeoutAuditRecord | null = null;

  constructor(request: HandoffRequest, audit_sink?: TimeoutAuditSink | null) {
    this._request = request;
    this._audit_sink = audit_sink ?? null;
  }

  get request(): HandoffRequest {
    return this._request;
  }

  is_expired(now?: string | Date): boolean {
    return handoff_is_expired(this._request, now);
  }

  remaining_seconds(now?: string | Date): number | null {
    if (this._request.deadline === null) return null;
    const delta = (Date.parse(this._request.deadline) - utc_now_ms(now)) / 1000;
    return Math.max(0.0, delta);
  }

  /**
   * Devuelve una respuesta TIMEOUT y (opcionalmente) fija el registro de
   * auditoría. Idempotente: las llamadas posteriores reusan el registro.
   */
  fire(message?: string | null): HandoffResponse {
    if (!this._fired) {
      this._record = {
        execution_id: this._request.execution_id,
        requester: this._request.requester,
        target: this._request.target,
        deadline: this._request.deadline,
        fired_at: utc_now(),
        message: message || "handoff deadline exceeded",
      };
      this._fired = true;
    }
    return handoff_response_timeout(this._request.execution_id, {
      responder: this._request.target,
      message: this._record ? this._record.message : "timeout",
    });
  }

  get fired(): boolean {
    return this._fired;
  }

  get audit_record(): TimeoutAuditRecord | null {
    return this._record;
  }

  /**
   * Empuja el registro de auditoría al sink configurado (si existe y sólo
   * si el timeout ya fue disparado).
   */
  async maybe_audit(): Promise<void> {
    if (!this._fired || this._audit_sink === null || this._record === null) return;
    try {
      await this._audit_sink(timeout_audit_record_to_dict(this._record));
    } catch {
      // Un fallo de auditoría NUNCA debe romper el camino del handoff.
    }
  }
}
