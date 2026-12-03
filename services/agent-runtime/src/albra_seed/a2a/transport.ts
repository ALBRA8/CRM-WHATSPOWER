/**
 * Capa de transporte A2A.
 *
 * Espejo Node de `albra_seed/a2a/transport.py`. Los transportes mueven
 * objetos A2ATask entre un `A2AClient` y un `A2AServer`. Dos
 * implementaciones:
 *
 *   * `InProcessTransport` — siempre disponible; enruta las llamadas
 *     directamente a un `A2AServer` registrado vía lookup por endpoint.
 *     Usado en modo CORE_ONLY y en tests unitarios.
 *
 *   * `HTTPTransport` — habla JSON-RPC 2.0 sobre HTTP con `fetch` nativo
 *     de Node (sin dependencias opcionales; en Python el equivalente usa
 *     httpx importado perezosamente).
 *
 * Ambas exponen la misma API asíncrona para poder intercambiarse sin tocar
 * el A2AClient.
 */

import type { AgentCard } from "./card.ts";
import type { A2ATask, A2ATaskStatus } from "./contract.ts";
import {
  artifact_to_wire,
  make_jsonrpc_request,
  message_to_wire,
  task_status_to_wire,
  task_to_wire,
  wire_to_agent_card,
  wire_to_artifact,
  wire_to_message,
  wire_to_task,
  WIRE_STATE_REVERSE,
} from "./wire.ts";
import { create_a2a_task_status } from "./contract.ts";
import { utc_now } from "../handoff/contract.ts";

/** Forma estructural que el transporte espera de un servidor en-proceso. */
export interface A2AServerLike {
  receive(task: A2ATask, opts?: { token?: string | null }): Promise<A2ATask>;
  get_status(task_id: string, opts?: { token?: string | null }): Promise<A2ATaskStatus | null>;
  cancel(task_id: string, opts?: { token?: string | null }): Promise<A2ATask | null>;
}

/** Transporte A2A abstracto (todos los métodos async). */
export abstract class A2ATransport {
  /** Envía una tarea al agente remoto en `target_url`. Devuelve la tarea
   * actualizada (con el estado fijado por el receptor). */
  abstract send(
    target_url: string,
    task: A2ATask,
    opts?: { token?: string | null },
  ): Promise<A2ATask>;

  /** Consulta el estado de una tarea previamente enviada. */
  abstract get_status(
    target_url: string,
    task_id: string,
    opts?: { token?: string | null },
  ): Promise<A2ATaskStatus | null>;

  /** Cancela una tarea previamente enviada. Devuelve la tarea final
   * (CANCELED) o null si no existe. */
  abstract cancel(
    target_url: string,
    task_id: string,
    opts?: { token?: string | null },
  ): Promise<A2ATask | null>;

  /** Health probe opcional. Default: true (espejo de la base Python). */
  async health(_target_url: string): Promise<boolean> {
    return true;
  }
}

// ---------------------------------------------------------------------
// Transporte en-proceso
// ---------------------------------------------------------------------

/** Enruta las llamadas A2A directamente a un servidor en-proceso. */
export class InProcessTransport extends A2ATransport {
  private _servers = new Map<string, A2AServerLike>();

  /** Registra un A2AServer bajo `endpoint`. */
  register(endpoint: string, server: A2AServerLike): void {
    this._servers.set(endpoint, server);
  }

  unregister(endpoint: string): boolean {
    return this._servers.delete(endpoint);
  }

  has_endpoint(endpoint: string): boolean {
    return this._servers.has(endpoint);
  }

  override async send(
    target_url: string,
    task: A2ATask,
    opts: { token?: string | null } = {},
  ): Promise<A2ATask> {
    const server = this._servers.get(target_url);
    if (server === undefined) {
      // Imita el comportamiento HTTP: un endpoint inexistente produce una
      // tarea FAILED con un error de transporte en metadata.
      task.state = "failed";
      task.metadata.transport_error = `unknown endpoint: ${target_url}`;
      return task;
    }
    return await server.receive(task, { token: opts.token ?? null });
  }

  override async get_status(
    target_url: string,
    task_id: string,
    opts: { token?: string | null } = {},
  ): Promise<A2ATaskStatus | null> {
    const server = this._servers.get(target_url);
    if (server === undefined) return null;
    return await server.get_status(task_id, { token: opts.token ?? null });
  }

  override async cancel(
    target_url: string,
    task_id: string,
    opts: { token?: string | null } = {},
  ): Promise<A2ATask | null> {
    const server = this._servers.get(target_url);
    if (server === undefined) return null;
    return await server.cancel(task_id, { token: opts.token ?? null });
  }

  override async health(target_url: string): Promise<boolean> {
    return this._servers.has(target_url);
  }
}

// ---------------------------------------------------------------------
// Transporte HTTP (JSON-RPC 2.0 con fetch nativo)
// ---------------------------------------------------------------------

/** Transporte A2A por HTTP que implementa el wire format JSON-RPC de A2A 1.0. */
export class HTTPTransport extends A2ATransport {
  private readonly _timeout_seconds: number;
  private _closed = false;

  constructor(opts: { timeout?: number } = {}) {
    super();
    // En Python httpx es una dependencia OPCIONAL (lazy import →
    // NotImplementedError si falta). En Node el cliente HTTP es builtin,
    // así que la construcción siempre funciona (equivalente CORE_ONLY).
    this._timeout_seconds = opts.timeout ?? 30.0;
  }

  // -----------------------------------------------------------------
  // Helpers internos
  // -----------------------------------------------------------------

  private _headers(token: string | null): Record<string, string> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  /** POSTea un envelope JSON-RPC y devuelve el dict de respuesta parseado. */
  private async _post_jsonrpc(
    target_url: string,
    rpc: Record<string, unknown>,
    opts: { token?: string | null } = {},
  ): Promise<Record<string, unknown>> {
    const resp = await fetch(target_url, {
      method: "POST",
      headers: this._headers(opts.token ?? null),
      body: JSON.stringify(rpc),
      signal: AbortSignal.timeout(this._timeout_seconds * 1000),
    });
    if (!resp.ok) {
      // Espejo de resp.raise_for_status().
      throw new Error(`http status ${resp.status} for ${target_url}`);
    }
    return (await resp.json()) as Record<string, unknown>;
  }

  // -----------------------------------------------------------------
  // Implementación de A2ATransport
  // -----------------------------------------------------------------

  override async send(
    target_url: string,
    task: A2ATask,
    opts: { token?: string | null } = {},
  ): Promise<A2ATask> {
    /** POSTea JSON-RPC message/send a `target_url`.
     *
     * Ante una respuesta de error JSON-RPC devuelve la tarea original
     * marcada FAILED con el payload de error en `task.metadata["error"]`.
     */
    const wire_msg = task.message ? message_to_wire(task.message) : {};
    const rpc = make_jsonrpc_request(
      "message/send",
      { message: wire_msg, metadata: { ...(task.metadata ?? {}) } },
      task.task_id,
    );
    const rpc_resp = await this._post_jsonrpc(target_url, rpc, opts);
    if (rpc_resp.error !== undefined) {
      return {
        ...task,
        state: "failed",
        metadata: { ...(task.metadata ?? {}), error: rpc_resp.error },
      };
    }
    const result = (rpc_resp.result as Record<string, unknown> | undefined) ?? {};
    return wire_to_task(result);
  }

  override async get_status(
    target_url: string,
    task_id: string,
    opts: { token?: string | null } = {},
  ): Promise<A2ATaskStatus | null> {
    /** POSTea JSON-RPC tasks/get y devuelve un A2ATaskStatus. */
    const rpc = make_jsonrpc_request("tasks/get", { id: task_id }, task_id);
    const rpc_resp = await this._post_jsonrpc(target_url, rpc, opts);
    if (rpc_resp.error !== undefined) return null;
    const wire_task = (rpc_resp.result as Record<string, unknown> | undefined) ?? {};
    if (Object.keys(wire_task).length === 0) return null;
    const status_block =
      (wire_task.status as Record<string, unknown> | undefined) ?? {};
    const state_str =
      (status_block.state as string | undefined) ?? "submitted";
    const state = WIRE_STATE_REVERSE[state_str] ?? "submitted";
    const msg_data = (status_block.message as Record<string, unknown> | undefined) ||
      (wire_task.message as Record<string, unknown> | undefined);
    const message = msg_data ? wire_to_message(msg_data) : null;
    const artifacts_wire = (wire_task.artifacts as Record<string, unknown>[] | undefined) ?? [];
    return create_a2a_task_status({
      task_id: String((wire_task.id as string | undefined) || task_id),
      state,
      message,
      artifacts: artifacts_wire.map((a) => wire_to_artifact(a)),
      updated_at: utc_now(),
    });
  }

  override async cancel(
    target_url: string,
    task_id: string,
    opts: { token?: string | null } = {},
  ): Promise<A2ATask | null> {
    /** POSTea JSON-RPC tasks/cancel y devuelve la tarea cancelada. */
    const rpc = make_jsonrpc_request("tasks/cancel", { id: task_id }, task_id);
    const rpc_resp = await this._post_jsonrpc(target_url, rpc, opts);
    if (rpc_resp.error !== undefined) return null;
    const wire_task = (rpc_resp.result as Record<string, unknown> | undefined) ?? {};
    if (Object.keys(wire_task).length === 0) return null;
    return wire_to_task(wire_task);
  }

  // -----------------------------------------------------------------
  // Descubrimiento (no forma parte del ABC A2ATransport — extensión HTTP)
  // -----------------------------------------------------------------

  /** GET `{target_url}/.well-known/agent-card.json` → AgentCard (o null). */
  async discover(target_url: string): Promise<AgentCard | null> {
    const url = `${target_url.replace(/\/+$/, "")}/.well-known/agent-card.json`;
    let resp: Response;
    try {
      resp = await fetch(url, {
        signal: AbortSignal.timeout(this._timeout_seconds * 1000),
      });
    } catch {
      return null;
    }
    if (resp.status !== 200) return null;
    try {
      return wire_to_agent_card((await resp.json()) as Record<string, unknown>);
    } catch {
      return null;
    }
  }

  /** Verifica que el cliente HTTP sigue vivo (no cerrado). */
  override async health(_target_url: string): Promise<boolean> {
    return !this._closed;
  }

  /** Cierra el cliente (libera keep-alive). */
  async close(): Promise<void> {
    this._closed = true;
  }
}
