/**
 * MCPClient — consume capacidades de servidores MCP externos.
 *
 * Espejo Node de `albra_seed/mcp/client.py`. El cliente por defecto
 * InMemoryMCPClient se conecta en proceso a una instancia de MCPServer.
 * Transportes reales (HTTP/JSON-RPC, stdio) pueden sobrescribir connect,
 * discover, call y health_check.
 */

import type { MCPCapability, MCPRequest } from "./protocol.ts";
import { ERR_UNREACHABLE, MCPResponse, new_mcp_request } from "./protocol.ts";
import { MCPServer } from "./server.ts";

/** Cliente MCP abstracto. */
export abstract class MCPClient {
  abstract client_id: string;

  abstract connect(server_url: string | MCPServer): Promise<boolean>;
  abstract disconnect(): void;
  abstract discover(): Promise<MCPCapability[]>;
  abstract call(capability_name: string, args: Record<string, unknown>): Promise<unknown>;
  abstract health_check(): Promise<boolean>;
  abstract get is_connected(): boolean;
}

/** Lanzado cuando call() recibe una respuesta no exitosa. */
export class MCPInvocationError extends Error {
  readonly capability: string;
  readonly error_code: number | null;

  constructor(capability: string, message: string, error_code: number | null = null) {
    super(`MCP call '${capability}' failed [${error_code}]: ${message}`);
    this.name = "MCPInvocationError";
    this.capability = capability;
    this.error_code = error_code;
  }
}

/**
 * Cliente MCP en proceso. `server_url` se interpreta como:
 *
 * - una instancia de `MCPServer` — usada directamente (en proceso);
 * - el literal `"inmemory"` — el cliente arranca desconectado.
 *
 * Para transportes de red reales, heredar y sobrescribir `connect`.
 */
export class InMemoryMCPClient extends MCPClient {
  client_id: string;
  // Con guion bajo para no chocar con el getter público server_url.
  private _server: MCPServer | null;
  private _server_url: string | null;

  constructor(client_id = "inmemory-mcp-client") {
    super();
    this.client_id = client_id;
    this._server = null;
    this._server_url = null;
  }

  // -- ciclo de vida de conexión ------------------------------------
  async connect(server_url: string | MCPServer): Promise<boolean> {
    if (server_url instanceof MCPServer) {
      this._server = server_url;
      this._server_url = `inmemory://${server_url.server_id}`;
      return await server_url.health();
    }
    // Ganchos de transporte de red — por defecto false para URLs desconocidas.
    this._server = null;
    this._server_url = null;
    return false;
  }

  disconnect(): void {
    this._server = null;
    this._server_url = null;
  }

  get is_connected(): boolean {
    return this._server !== null;
  }

  get server_url(): string | null {
    return this._server_url;
  }

  // -- descubrimiento + llamada -------------------------------------
  async discover(): Promise<MCPCapability[]> {
    if (this._server === null) {
      return [];
    }
    return this._server.list_capabilities();
  }

  async call(capability_name: string, args: Record<string, unknown>): Promise<unknown> {
    const response = await this.call_raw(capability_name, args);
    if (!response.success) {
      throw new MCPInvocationError(
        capability_name,
        response.error ?? "unknown error",
        response.error_code,
      );
    }
    return response.result;
  }

  /** Devuelve el envelope MCPResponse completo (no lanza en error). */
  async call_raw(
    capability_name: string,
    args: Record<string, unknown>,
    opts?: { timeout_seconds?: number | null },
  ): Promise<MCPResponse> {
    if (this._server === null) {
      return MCPResponse.error_response(
        "no-connection",
        "client is not connected to any MCP server",
        { error_code: ERR_UNREACHABLE },
      );
    }
    const request: MCPRequest = new_mcp_request({
      capability: capability_name,
      arguments: args ?? {},
      requester: this.client_id,
      timeout_seconds: opts?.timeout_seconds ?? null,
    });
    return this._server.handle_request(request);
  }

  async health_check(): Promise<boolean> {
    if (this._server === null) {
      return false;
    }
    try {
      return await this._server.health();
    } catch {
      return false;
    }
  }
}
