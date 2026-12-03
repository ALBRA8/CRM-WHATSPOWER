/**
 * MCPRegistry — registro de servidores + clientes MCP con auditoría.
 *
 * Espejo Node de `albra_seed/mcp/registry.py`: punto único de coordinación
 * entre clientes y servidores MCP en una semilla corriendo. Las capas de
 * especialización registran servidores que exponen y clientes que consumen;
 * el registro ofrece una única entrada `call(server_name, capability, args)`
 * que graba una entrada de auditoría alrededor de cada llamada.
 */

import { MCPResponse, new_mcp_request, str_of, utc_now } from "./protocol.ts";
import { MCPClient } from "./client.ts";
import { MCPServer } from "./server.ts";
import { MCPValidator, ValidationResult } from "./validator.ts";

/** Sink de auditoría: callable asíncrono (entry: dict) -> None. */
export type AuditSink = (entry: Record<string, unknown>) => Promise<void>;

/** Entrada de auditoría de una llamada MCP (dataclass con to_dict). */
export class AuditRecord {
  readonly server_name: string;
  readonly capability: string;
  readonly request_id: string;
  readonly success: boolean;
  readonly error: string | null;
  readonly duration_ms: number | null;
  readonly timestamp: string;

  constructor(init: {
    server_name: string;
    capability: string;
    request_id: string;
    success: boolean;
    error: string | null;
    duration_ms: number | null;
    timestamp?: string;
  }) {
    this.server_name = init.server_name;
    this.capability = init.capability;
    this.request_id = init.request_id;
    this.success = init.success;
    this.error = init.error;
    this.duration_ms = init.duration_ms;
    this.timestamp = init.timestamp ?? utc_now();
  }

  /** Espejo de AuditRecord.to_dict (timestamp ya va en ISO-8601). */
  to_dict(): Record<string, unknown> {
    return {
      server_name: this.server_name,
      capability: this.capability,
      request_id: this.request_id,
      success: this.success,
      error: this.error,
      duration_ms: this.duration_ms,
      timestamp: this.timestamp,
    };
  }
}

/** Registro de servidores + clientes MCP nombrados con auditoría. */
export class MCPRegistry {
  private servers = new Map<string, MCPServer>();
  private clients = new Map<string, MCPClient>();
  private audit_sink: AuditSink | null;
  private records: AuditRecord[] = [];
  private validator = new MCPValidator();

  constructor(audit_sink: AuditSink | null = null) {
    this.audit_sink = audit_sink;
  }

  // -- registro -------------------------------------------------------
  register_server(name: string, server: MCPServer): void {
    if (!(server instanceof MCPServer)) {
      throw new TypeError("server must be an MCPServer instance");
    }
    this.servers.set(name, server);
  }

  register_client(name: string, client: MCPClient): void {
    if (!(client instanceof MCPClient)) {
      throw new TypeError("client must be an MCPClient instance");
    }
    this.clients.set(name, client);
  }

  unregister_server(name: string): boolean {
    return this.servers.delete(name);
  }

  unregister_client(name: string): boolean {
    return this.clients.delete(name);
  }

  get_server(name: string): MCPServer | null {
    return this.servers.get(name) ?? null;
  }

  get_client(name: string): MCPClient | null {
    return this.clients.get(name) ?? null;
  }

  list_servers(): string[] {
    return [...this.servers.keys()];
  }

  list_clients(): string[] {
    return [...this.clients.keys()];
  }

  // -- validación -----------------------------------------------------
  async validate_server(name: string): Promise<ValidationResult> {
    const srv = this.servers.get(name);
    if (srv === undefined) {
      return new ValidationResult({
        reachable: false,
        healthy: false,
        error: "not registered",
      });
    }
    return this.validator.validate_server(srv);
  }

  async validate_client(name: string): Promise<ValidationResult> {
    const cli = this.clients.get(name);
    if (cli === undefined) {
      return new ValidationResult({
        reachable: false,
        healthy: false,
        error: "not registered",
      });
    }
    return this.validator.validate_client(cli);
  }

  // -- llamada auditada -----------------------------------------------
  /**
   * Invoca `capability` en el servidor nombrado, grabando una entrada de
   * auditoría. Devuelve el MCPResponse crudo (no lanza en error).
   */
  async call(
    server_name: string,
    capability: string,
    args?: Record<string, unknown> | null,
    opts?: { timeout_seconds?: number | null },
  ): Promise<MCPResponse> {
    const srv = this.servers.get(server_name);
    if (srv === undefined) {
      const resp = MCPResponse.error_response(
        "no-server",
        `server not registered: ${server_name}`,
      );
      await this.record(
        new AuditRecord({
          server_name,
          capability,
          request_id: "no-server",
          success: false,
          error: "server not registered",
          duration_ms: null,
        }),
      );
      return resp;
    }
    const request = new_mcp_request({
      capability,
      arguments: args ?? {},
      timeout_seconds: opts?.timeout_seconds ?? null,
    });
    const started = performance.now();
    let resp: MCPResponse;
    try {
      resp = await srv.handle_request(request);
    } catch (exc) {
      resp = MCPResponse.error_response(
        request.request_id,
        `registry error: ${str_of(exc)}`,
      );
    }
    const duration_ms = performance.now() - started;
    // Espejo de `resp.duration_ms or round(duration_ms, 3)`.
    if (!resp.duration_ms) {
      resp.duration_ms = Math.round(duration_ms * 1000) / 1000;
    }
    await this.record(
      new AuditRecord({
        server_name,
        capability,
        request_id: request.request_id,
        success: resp.success,
        error: resp.error,
        duration_ms: resp.duration_ms,
      }),
    );
    return resp;
  }

  /**
   * Graba un registro y lo emite al sink. Los fallos de auditoría NUNCA
   * deben romper el camino de la llamada. (El asyncio.Lock de Python es
   * redundante aquí: el event loop de Node es single-threaded.)
   */
  private async record(record: AuditRecord): Promise<void> {
    this.records.push(record);
    if (this.audit_sink !== null) {
      try {
        await this.audit_sink(record.to_dict());
      } catch {
        /* auditoría nunca bloquea la llamada */
      }
    }
  }

  audit_records(): AuditRecord[] {
    return [...this.records];
  }
}
