/**
 * MCPServer — expone capacidades del agente a clientes MCP externos.
 *
 * Espejo Node de `albra_seed/mcp/server.py`. InMemoryMCPServer mantiene todo
 * en proceso; las capas de especialización pueden enchufar un transporte
 * JSON-RPC/HTTP real sin tocar el cliente ni el registro.
 */

import type { MCPCapability, MCPRequest } from "./protocol.ts";
import {
  ERR_INTERNAL_ERROR,
  ERR_METHOD_NOT_FOUND,
  ERR_TIMEOUT,
  MCPResponse,
  new_mcp_capability,
  str_of,
  utc_now,
} from "./protocol.ts";

/**
 * Handler de capacidad: callable síncrono o asíncrono (devuelve Any o
 * Promise<Any>; ambos se esperan de forma transparente).
 */
export type CapabilityHandler = (args: Record<string, unknown>) => unknown;

/** Opciones keyword-only de register_capability (espejo de server.py). */
export interface RegisterCapabilityOptions {
  description?: string;
  version?: string;
  input_schema?: Record<string, unknown> | null;
  output_schema?: Record<string, unknown> | null;
  is_async?: boolean;
  tags?: string[] | null;
}

/** Registro interno de una capacidad (capability + handler + fecha). */
interface Registration {
  capability: MCPCapability;
  handler: CapabilityHandler;
  registered_at: string;
}

/**
 * Servidor MCP abstracto. Las capacidades se registran como pares
 * (nombre, handler); el servidor despacha envelopes MCPRequest entrantes.
 */
export abstract class MCPServer {
  abstract server_id: string;

  abstract register_capability(
    name: string,
    handler: CapabilityHandler,
    opts?: RegisterCapabilityOptions,
  ): MCPCapability;
  abstract unregister_capability(name: string): boolean;
  abstract list_capabilities(): MCPCapability[];
  abstract handle_request(request: MCPRequest): Promise<MCPResponse>;
  abstract health(): Promise<boolean>;
}

/** Espejo de asyncio.TimeoutError: centinela interno del tope temporal. */
class MCPTaskTimeout extends Error {
  constructor() {
    super("mcp task timeout");
    this.name = "MCPTaskTimeout";
  }
}

/** True si el valor es awaitable (espejo de inspect.isawaitable). */
function is_thenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}

/** Espera una promesa con tope temporal (espejo de asyncio.wait_for). */
async function await_with_timeout(
  promise: PromiseLike<unknown>,
  timeout_seconds: number,
): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout_promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MCPTaskTimeout()), timeout_seconds * 1000);
  });
  try {
    return await Promise.race([promise, timeout_promise]);
  } finally {
    clearTimeout(timer);
    // El promise perdedor nunca queda con rechazo sin manejar.
    void Promise.resolve(promise).catch(() => undefined);
  }
}

/**
 * MCPServer en proceso. Handlers síncronos o asíncronos, ambos esperados de
 * forma transparente. Capacidades desconocidas devuelven ERR_METHOD_NOT_FOUND.
 */
export class InMemoryMCPServer extends MCPServer {
  server_id: string;
  private caps = new Map<string, Registration>();

  constructor(server_id = "inmemory-mcp") {
    super();
    this.server_id = server_id;
  }

  // -- registro -----------------------------------------------------
  register_capability(
    name: string,
    handler: CapabilityHandler,
    opts: RegisterCapabilityOptions = {},
  ): MCPCapability {
    if (typeof handler !== "function") {
      throw new TypeError("handler must be callable");
    }
    const cap = new_mcp_capability({
      name,
      description: opts.description ?? "",
      version: opts.version ?? "1.0.0",
      input_schema: opts.input_schema ?? null,
      output_schema: opts.output_schema ?? null,
      is_async: opts.is_async ?? false,
      tags: opts.tags ?? null,
    });
    this.caps.set(name, { capability: cap, handler, registered_at: utc_now() });
    return cap;
  }

  unregister_capability(name: string): boolean {
    return this.caps.delete(name);
  }

  list_capabilities(): MCPCapability[] {
    return [...this.caps.values()].map((reg) => reg.capability);
  }

  get_capability(name: string): MCPCapability | null {
    return this.caps.get(name)?.capability ?? null;
  }

  // -- despacho -----------------------------------------------------
  async handle_request(request: MCPRequest): Promise<MCPResponse> {
    const reg = this.caps.get(request.capability);
    if (reg === undefined) {
      return MCPResponse.error_response(
        request.request_id,
        `capability not found: ${request.capability}`,
        { error_code: ERR_METHOD_NOT_FOUND },
      );
    }
    let result: unknown;
    try {
      const out = reg.handler(request.arguments);
      if (is_thenable(out)) {
        result =
          request.timeout_seconds !== null
            ? await await_with_timeout(out, request.timeout_seconds)
            : await out;
      } else {
        result = out;
      }
    } catch (exc) {
      if (exc instanceof MCPTaskTimeout) {
        return MCPResponse.error_response(
          request.request_id,
          `capability timed out: ${request.capability}`,
          { error_code: ERR_TIMEOUT },
        );
      }
      return MCPResponse.error_response(
        request.request_id,
        `capability error: ${str_of(exc)}`,
        { error_code: ERR_INTERNAL_ERROR },
      );
    }
    return MCPResponse.ok(request.request_id, result);
  }

  async health(): Promise<boolean> {
    return true;
  }
}
