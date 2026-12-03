/**
 * A2AClient — envía tareas A2A a agentes remotos vía un transporte.
 *
 * Espejo Node de `albra_seed/a2a/client.py`. El cliente es agnóstico del
 * transporte: pásele un `InProcessTransport` para modo CORE_ONLY o un
 * `HTTPTransport` para modo red. La misma API del cliente funciona con
 * cualquiera.
 */

import type { A2AMessage, A2ATask, A2ATaskStatus } from "./contract.ts";
import { a2a_message_from_text, create_a2a_task } from "./contract.ts";
import type { A2ATransport } from "./transport.ts";
import { new_id } from "../core/types.ts";
import { utc_now } from "../handoff/contract.ts";

/** Opciones del constructor de A2AClient (keyword-only en Python). */
export interface A2AClientOptions {
  token?: string | null;
  requester?: string;
}

/** Opciones de send_task (keyword-only en Python). */
export interface SendTaskOptions {
  message: string | A2AMessage;
  /** Deadline ISO-8601 (espejo del datetime | None de Python). */
  deadline?: string | null;
  metadata?: Record<string, unknown> | null;
  target?: string | null;
}

/** Opciones de send_with_timeout (keyword-only en Python). */
export interface SendWithTimeoutOptions {
  message: string | A2AMessage;
  timeout_seconds?: number;
  metadata?: Record<string, unknown> | null;
  target?: string | null;
}

/** Opciones compartidas de get_status / cancel (token opcional). */
export interface TokenOptions {
  /** Overridea el token default del cliente cuando se proporciona. */
  token?: string | null;
}

/** Cliente A2A — envía tareas a agentes remotos. */
export class A2AClient {
  private readonly _transport: A2ATransport;
  private readonly _token: string | null;
  private readonly _requester: string;

  constructor(transport: A2ATransport, opts: A2AClientOptions = {}) {
    this._transport = transport;
    this._token = opts.token ?? null;
    this._requester = opts.requester ?? "a2a-client";
  }

  get transport(): A2ATransport {
    return this._transport;
  }

  /** Envía una única tarea a `target_url`. Devuelve la tarea actualizada. */
  async send_task(target_url: string, opts: SendTaskOptions): Promise<A2ATask> {
    const msg =
      typeof opts.message === "string"
        ? a2a_message_from_text(opts.message)
        : opts.message;
    const task = create_a2a_task({
      task_id: new_id("task"),
      state: "submitted",
      message: msg,
      requester: this._requester,
      target: opts.target ?? target_url,
      deadline: opts.deadline ?? null,
      metadata: { ...(opts.metadata ?? {}) },
    });
    return await this._transport.send(target_url, task, { token: this._token });
  }

  /** Consulta el estado de una tarea previamente enviada.
   *
   * `token` overridea el default del cliente cuando se proporciona. El
   * token viaja en el header `Authorization` por HTTP; en-proceso se pasa
   * directamente al filtro de seguridad del servidor.
   */
  async get_status(
    target_url: string,
    task_id: string,
    opts: TokenOptions = {},
  ): Promise<A2ATaskStatus | null> {
    const effective_token = opts.token !== undefined ? opts.token : this._token;
    return await this._transport.get_status(target_url, task_id, {
      token: effective_token,
    });
  }

  /** Cancela una tarea previamente enviada.
   *
   * `token` overridea el default del cliente cuando se proporciona.
   */
  async cancel(
    target_url: string,
    task_id: string,
    opts: TokenOptions = {},
  ): Promise<A2ATask | null> {
    const effective_token = opts.token !== undefined ? opts.token : this._token;
    return await this._transport.cancel(target_url, task_id, {
      token: effective_token,
    });
  }

  /** Wrapper de conveniencia: envía con un timeout relativo. */
  async send_with_timeout(
    target_url: string,
    opts: SendWithTimeoutOptions,
  ): Promise<A2ATask> {
    const timeout_seconds = opts.timeout_seconds ?? 30.0;
    const deadline = new Date(Date.parse(utc_now()) + timeout_seconds * 1000).toISOString();
    return await this.send_task(target_url, {
      message: opts.message,
      deadline,
      metadata: opts.metadata,
      target: opts.target,
    });
  }
}
