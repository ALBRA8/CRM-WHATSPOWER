/**
 * HandoffManager — inicia y recibe handoffs entre agentes.
 *
 * Espejo Node de `albra_seed/handoff/manager.py`.
 *
 * El manager:
 *   * enruta un `HandoffRequest` al handler registrado para `target`;
 *   * aplica el deadline vía `HandoffTimeout`;
 *   * registra evidencia en una `HandoffEvidenceChain`;
 *   * registra cada handoff en un sink de auditoría (opcional).
 *
 * El manager NO conoce otros mecanismos de transporte — siempre llama al
 * handler en-proceso registrado vía `AgentRegistry`. Las capas de
 * especialización pueden envolver este manager con un transporte de red
 * sin tocar los tipos contract / evidence / timeout.
 */

import { BaseComponent } from "../core/base.ts";
import { ValidationError } from "../core/errors.ts";
import { new_id } from "../core/types.ts";
import type { HandoffRequest, HandoffResponse } from "./contract.ts";
import { create_handoff_response, handoff_response_failure, utc_now } from "./contract.ts";
import { HandoffEvidenceChain } from "./evidence.ts";
import type { HandoffHandler } from "./registry.ts";
import { AgentRegistry } from "./registry.ts";
import { HandoffTimeout } from "./timeout.ts";

/** Sink de auditoría: función asíncrona (dict) -> None. */
export type AuditSink = (entry: Record<string, unknown>) => Promise<void> | void;

/** Handoff en vuelo (estructura interna, espejo de `_ActiveHandoff`). */
interface ActiveHandoff {
  request: HandoffRequest;
  timeout: HandoffTimeout;
  started_at: string;
}

export interface HandoffManagerOptions {
  audit_sink?: AuditSink | null;
}

/** Señal interna del vencimiento del temporizador (análogo a asyncio.TimeoutError). */
class WaitTimeoutError extends Error {}

/**
 * Carrera de la promesa del handler contra un temporizador de `seconds`
 * (espejo de `asyncio.wait_for`; null = sin límite). Nota: en JS la promesa
 * perdedora no se cancela — su resultado tardío simplemente se ignora.
 */
async function wait_for<T>(promise: Promise<T>, seconds: number | null): Promise<T> {
  if (seconds === null) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new WaitTimeoutError()),
      Math.max(0, seconds * 1000),
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Coordina handoffs hacia otros agentes. */
export class HandoffManager extends BaseComponent {
  readonly name = "handoff_manager";
  readonly registry: AgentRegistry;
  readonly evidence_chain: HandoffEvidenceChain;
  private readonly _audit_sink: AuditSink | null;
  private _active = new Map<string, ActiveHandoff>();

  constructor(registry?: AgentRegistry, opts?: HandoffManagerOptions) {
    super();
    this.registry = registry ?? new AgentRegistry();
    this.evidence_chain = new HandoffEvidenceChain();
    this._audit_sink = opts?.audit_sink ?? null;
  }

  /** Entrega a otro agente. Devuelve la respuesta final. */
  async initiate(request: HandoffRequest): Promise<HandoffResponse> {
    if (!request.execution_id) {
      throw new ValidationError("execution_id is required");
    }
    if (request.requester === request.target) {
      return create_handoff_response({
        execution_id: request.execution_id,
        status: "rejected",
        errors: ["requester and target are the same agent"],
        responder: request.target,
      });
    }
    // Pre-vuelo: rechazar si ya venció.
    const timeout = new HandoffTimeout(request, this._audit_sink);
    if (timeout.is_expired()) {
      const resp = timeout.fire("handoff already expired before dispatch");
      await this._record_evidence(request, resp);
      await this._audit(request, resp, "initiate-expired");
      return resp;
    }

    const handler = this.registry.resolve_handler(request.target);
    if (handler === null) {
      const resp = create_handoff_response({
        execution_id: request.execution_id,
        status: "rejected",
        errors: [`target agent not available: ${request.target}`],
        responder: request.target,
      });
      await this._record_evidence(request, resp);
      await this._audit(request, resp, "initiate-rejected");
      return resp;
    }

    this._active.set(request.execution_id, {
      request,
      timeout,
      started_at: utc_now(),
    });
    let response: HandoffResponse;
    try {
      const remaining = timeout.remaining_seconds();
      response = await wait_for(handler(request), remaining);
    } catch (error) {
      if (error instanceof WaitTimeoutError) {
        response = timeout.fire();
        await timeout.maybe_audit();
      } else {
        response = handoff_response_failure(request.execution_id, {
          errors: [`handler raised: ${error}`],
          responder: request.target,
        });
      }
    } finally {
      this._active.delete(request.execution_id);
    }

    await this._record_evidence(request, response);
    await this._audit(request, response, "initiate-complete");
    return response;
  }

  /**
   * Recibe un handoff de otro agente y despacha a `handler`.
   *
   * Lo usa el runtime del agente receptor; aplica la misma semántica de
   * deadline + evidencia que `initiate`.
   */
  async receive(
    request: HandoffRequest,
    handler: HandoffHandler,
  ): Promise<HandoffResponse> {
    const timeout = new HandoffTimeout(request, this._audit_sink);
    if (timeout.is_expired()) {
      const resp = timeout.fire("handoff received after deadline");
      await this._record_evidence(request, resp);
      await this._audit(request, resp, "receive-expired");
      return resp;
    }
    let response: HandoffResponse;
    try {
      const remaining = timeout.remaining_seconds();
      response = await wait_for(handler(request), remaining);
    } catch (error) {
      if (error instanceof WaitTimeoutError) {
        response = timeout.fire();
        await timeout.maybe_audit();
      } else {
        response = handoff_response_failure(request.execution_id, {
          errors: [`handler raised: ${error}`],
          responder: request.target,
        });
      }
    }
    await this._record_evidence(request, response);
    await this._audit(request, response, "receive-complete");
    return response;
  }

  /** Ids de los handoffs actualmente en vuelo (introspección). */
  active_handoffs(): string[] {
    return [...this._active.keys()];
  }

  /** Anexa el outcome a la cadena de evidencia tamper-evident. */
  private async _record_evidence(
    request: HandoffRequest,
    response: HandoffResponse,
  ): Promise<void> {
    this.evidence_chain.append({
      evidence_id: new_id("h-ev"),
      request,
      response,
    });
  }

  /** Empuja la entrada de auditoría al sink (fallos silenciados, igual que en Python). */
  private async _audit(
    request: HandoffRequest,
    response: HandoffResponse,
    phase: string,
  ): Promise<void> {
    if (this._audit_sink === null) return;
    const entry = {
      phase,
      execution_id: request.execution_id,
      requester: request.requester,
      target: request.target,
      status: response.status,
      confidence: response.confidence,
      errors: [...response.errors],
      warnings: [...response.warnings],
      timestamp: utc_now(),
    };
    try {
      await this._audit_sink(entry);
    } catch {
      // Un fallo del sink de auditoría jamás rompe el handoff.
    }
  }
}
