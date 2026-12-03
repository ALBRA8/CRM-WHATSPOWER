/**
 * Tests unitarios del subpaquete MCP.
 *
 * Espejo Node de `tests/unit/test_mcp.py`.
 */

import { describe, expect, it } from "vitest";

import {
  InMemoryMCPClient,
  InMemoryMCPServer,
  MCPInvocationError,
  MCPRegistry,
  MCPValidator,
  new_mcp_request,
} from "../../src/albra_seed/mcp/index.ts";

// -------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function make_server_with_caps(): InMemoryMCPServer {
  const server = new InMemoryMCPServer("test-server");

  const echo = (args: Record<string, unknown>) => ({ echoed: args["message"] });

  const slow_add = async (args: Record<string, unknown>) => {
    await sleep(10);
    return { sum: (args["a"] as number ?? 0) + (args["b"] as number ?? 0) };
  };

  server.register_capability("echo", echo, {
    description: "echoes the input message",
    tags: ["utility"],
  });
  server.register_capability("add", slow_add, {
    description: "adds two ints",
    is_async: true,
  });
  return server;
}

// -------------------------------------------------------------------
// 1. El servidor registra capacidades
// -------------------------------------------------------------------

describe("MCP server", () => {
  it("registra capacidades", () => {
    const server = make_server_with_caps();
    const caps = server.list_capabilities();
    const names = caps.map((c) => c.name);
    expect(names).toContain("echo");
    expect(names).toContain("add");

    const echo_cap = server.get_capability("echo");
    expect(echo_cap).toMatchObject({ name: "echo", version: "1.0.0" });
    expect(echo_cap?.description).toBe("echoes the input message");
    expect(echo_cap?.tags).toContain("utility");
  });

  it("timeout del servidor vía campo de la solicitud", async () => {
    const server = new InMemoryMCPServer("timeout-test");

    const slow_handler = async () => {
      await sleep(500);
      return { ok: true };
    };

    server.register_capability("slow", slow_handler, { is_async: true });
    const req = new_mcp_request({
      capability: "slow",
      arguments: {},
      timeout_seconds: 0.05,
    });
    const resp = await server.handle_request(req);
    expect(resp.success).toBe(false);
    expect(resp.error).not.toBeNull();
  });
});

// -------------------------------------------------------------------
// 2/3. El cliente descubre y llama capacidades
// -------------------------------------------------------------------

describe("MCP client", () => {
  it("descubre capacidades", async () => {
    const server = make_server_with_caps();
    const client = new InMemoryMCPClient();

    const connected = await client.connect(server);
    expect(connected).toBe(true);
    expect(client.is_connected).toBe(true);

    const caps = await client.discover();
    const names = caps.map((c) => c.name).sort();
    expect(names).toEqual(["add", "echo"]);
  });

  it("llama capacidades", async () => {
    const server = make_server_with_caps();
    const client = new InMemoryMCPClient();
    await client.connect(server);

    const result = await client.call("echo", { message: "hello" });
    expect(result).toEqual({ echoed: "hello" });

    // Capacidad desconocida: call_raw devuelve respuesta no exitosa sin lanzar.
    const raw = await client.call_raw("does-not-exist", {});
    expect(raw.success).toBe(false);
    expect(raw.error).not.toBeNull();

    // Y call() lanza MCPInvocationError para capacidades desconocidas.
    await expect(client.call("does-not-exist", {})).rejects.toThrow(MCPInvocationError);
  });

  it("queda desconectado tras disconnect()", async () => {
    const server = make_server_with_caps();
    const client = new InMemoryMCPClient();
    await client.connect(server);
    expect(client.is_connected).toBe(true);
    client.disconnect();
    expect(client.is_connected).toBe(false);
    expect(await client.health_check()).toBe(false);
  });
});

// -------------------------------------------------------------------
// 4. El registro graba las llamadas
// -------------------------------------------------------------------

describe("MCP registry", () => {
  it("graba registros de auditoría por llamada", async () => {
    const server = make_server_with_caps();
    const registry = new MCPRegistry();
    registry.register_server("primary", server);

    // La llamada auditada devuelve el MCPResponse y graba una entrada.
    const resp = await registry.call("primary", "add", { a: 2, b: 3 }, { timeout_seconds: 5 });
    expect(resp.success).toBe(true);
    expect(resp.result).toEqual({ sum: 5 });

    const records = registry.audit_records();
    expect(records.length).toBe(1);
    expect(records[0].server_name).toBe("primary");
    expect(records[0].capability).toBe("add");
    expect(records[0].success).toBe(true);
    expect(records[0].duration_ms).not.toBeNull();
    expect(records[0].duration_ms as number).toBeGreaterThan(0);

    // Servidor desconocido => respuesta no exitosa + entrada de auditoría.
    const resp2 = await registry.call("missing", "echo", {});
    expect(resp2.success).toBe(false);
    expect(registry.audit_records().length).toBe(2);
  });
});

// -------------------------------------------------------------------
// 5. El validador devuelve false para clientes inalcanzables
// -------------------------------------------------------------------

describe("MCP validator", () => {
  it("reporta falso para cliente inalcanzable", async () => {
    const validator = new MCPValidator();

    // Cliente desconectado -> no alcanzable.
    const client = new InMemoryMCPClient();
    const result = await validator.validate_client(client);
    expect(result.reachable).toBe(false);
    expect(result.ok).toBe(false);

    // Cliente conectado -> alcanzable y sano.
    const server = make_server_with_caps();
    await client.connect(server);
    const result_ok = await validator.validate_client(client);
    expect(result_ok.reachable).toBe(true);
    expect(result_ok.healthy).toBe(true);
    expect(result_ok.capabilities_seen).toContain("echo");

    // Validador del lado del servidor.
    const server_result = await validator.validate_server(server);
    expect(server_result.reachable).toBe(true);
    expect(server_result.healthy).toBe(true);
    expect(server_result.capabilities_seen.length).toBe(2);
  });
});
