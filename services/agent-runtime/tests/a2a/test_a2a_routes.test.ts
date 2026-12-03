/**
 * Tests de las rutas HTTP que exponen el A2AServer vía JSON-RPC A2A 1.0.
 *
 * Espejo Node de `tests/a2a/test_a2a_routes.py`. El Python usa
 * fastapi.TestClient contra create_app; el gemelo Node usa el handler
 * `create_a2a_http_handler` (espejo de api/routes/a2a.py) sobre un server
 * node:http real en puerto efímero con fetch. Verifica:
 *   * GET /.well-known/agent-card.json — descubrimiento
 *   * POST /a2a/v1/ — JSON-RPC (message/send, tasks/get, tasks/cancel)
 *   * Manejo de errores JSON-RPC y HTTP 400
 *   * Propagación del header Authorization al filtro de seguridad
 *   * build_a2a_server (helper de exposición)
 */

import { describe, expect, it } from "vitest";

import {
  A2AServer,
  build_a2a_server,
  create_a2a_http_handler,
  create_a2a_identity,
  create_a2a_task,
  a2a_message_from_text,
} from "../../src/albra_seed/a2a/index.ts";
import { HandoffManager } from "../../src/albra_seed/handoff/manager.ts";
import {
  FakeRuntime,
  inject_task,
  make_core_runtime,
  post_raw,
  send_rpc,
  start_http_server,
  wire_msg,
  type HttpTestServer,
} from "./helpers.ts";

// =====================================================================
// Helpers
// =====================================================================

function make_identity() {
  return create_a2a_identity({
    name: "routes-agent",
    version: "3.1.0",
    capabilities: ["a2a.task.receive"],
    skills: ["echo"],
    interfaces: ["text"],
    endpoint: "https://routes.example/a2a",
  });
}

interface RoutesStack {
  runtime: FakeRuntime;
  server: A2AServer;
  http: HttpTestServer;
}

async function make_app(server: A2AServer | null): Promise<HttpTestServer> {
  return await start_http_server(create_a2a_http_handler(server));
}

function make_server(runtime: FakeRuntime): A2AServer {
  return new A2AServer(runtime, {
    identity: make_identity(),
    handoff_manager: new HandoffManager(),
  });
}

// =====================================================================
// 1. Ruta well-known de descubrimiento
// =====================================================================

describe("GET /.well-known/agent-card.json", () => {
  it("devuelve el wire format con url y capabilities", async () => {
    const { runtime } = make_core_runtime();
    const http = await make_app(make_server(runtime));
    try {
      const r = await fetch(`${http.base_url}/.well-known/agent-card.json`);
      expect(r.status).toBe(200);
      const body = (await r.json()) as Record<string, unknown>;
      // Nombres de campo wire.
      expect(body.name).toBe("routes-agent");
      expect(body.url).toBe("https://routes.example/a2a");
      expect("endpoint" in body).toBe(false);
      const capabilities = body.capabilities as Record<string, unknown>;
      expect(typeof capabilities).toBe("object");
      expect("streaming" in capabilities).toBe(true);
      expect("securitySchemes" in body).toBe(true);
    } finally {
      await http.close();
    }
  });

  it("404 cuando no hay servidor configurado", async () => {
    const http = await make_app(null);
    try {
      const r = await fetch(`${http.base_url}/.well-known/agent-card.json`);
      expect(r.status).toBe(404);
    } finally {
      await http.close();
    }
  });
});

// =====================================================================
// 2-4. JSON-RPC: message/send, tasks/get, tasks/cancel
// =====================================================================

describe("POST /a2a/v1/ (JSON-RPC)", () => {
  it("message/send devuelve la tarea con estado completed", async () => {
    const { runtime } = make_core_runtime();
    const http = await make_app(make_server(runtime));
    try {
      const body = await send_rpc(
        http.base_url,
        "message/send",
        { message: wire_msg("hello") },
        "r1",
      );
      expect(body.status).toBe(200);
      expect(body.body.jsonrpc).toBe("2.0");
      expect(body.body.id).toBe("r1");
      expect("result" in body.body).toBe(true);
      const wire_task = body.body.result as Record<string, unknown>;
      expect("id" in wire_task).toBe(true);
      const status = wire_task.status as Record<string, unknown>;
      expect(status.state).toBe("completed");
    } finally {
      await http.close();
    }
  });

  it("tasks/get devuelve el estado de la tarea enviada", async () => {
    const { runtime } = make_core_runtime();
    const http = await make_app(make_server(runtime));
    try {
      // Primero envía una tarea para que exista.
      const send_body = await send_rpc(
        http.base_url,
        "message/send",
        { message: wire_msg("hi") },
        "r1",
      );
      const task_id = (send_body.body.result as Record<string, unknown>).id as string;
      // Ahora consulta su estado.
      const body = await send_rpc(http.base_url, "tasks/get", { id: task_id }, "r2");
      expect(body.body.jsonrpc).toBe("2.0");
      expect(body.body.id).toBe("r2");
      expect("result" in body.body).toBe(true);
      const result = body.body.result as Record<string, unknown>;
      expect(result.id).toBe(task_id);
      expect((result.status as Record<string, unknown>).state).toBe("completed");
    } finally {
      await http.close();
    }
  });

  it("tasks/cancel cancela una tarea inyectada no-terminal", async () => {
    const { runtime } = make_core_runtime();
    const server = make_server(runtime);
    // Inyecta una tarea WORKING directamente para que cancel pueda
    // transicionarla (las tareas ya terminales se devuelven sin cambios,
    // según el contrato del A2AServer).
    const working = create_a2a_task({
      task_id: "cancel-me",
      state: "working",
      message: a2a_message_from_text("in progress"),
    });
    inject_task(server, working);
    const http = await make_app(server);
    try {
      const body = await send_rpc(http.base_url, "tasks/cancel", { id: "cancel-me" }, "r2");
      expect(body.body.jsonrpc).toBe("2.0");
      expect(body.body.id).toBe("r2");
      expect("result" in body.body).toBe(true);
      const result = body.body.result as Record<string, unknown>;
      expect(result.id).toBe("cancel-me");
      expect((result.status as Record<string, unknown>).state).toBe("canceled");
    } finally {
      await http.close();
    }
  });
});

// =====================================================================
// 5. Manejo de errores JSON-RPC
// =====================================================================

describe("Errores JSON-RPC", () => {
  it("método desconocido → error -32601", async () => {
    const { runtime } = make_core_runtime();
    const http = await make_app(make_server(runtime));
    try {
      const body = await send_rpc(http.base_url, "foo/bar", {}, "r1");
      expect(body.body.jsonrpc).toBe("2.0");
      expect(body.body.id).toBe("r1");
      expect("error" in body.body).toBe(true);
      expect((body.body.error as Record<string, unknown>).code).toBe(-32601);
    } finally {
      await http.close();
    }
  });

  it("body sin jsonrpc=2.0 → HTTP 400", async () => {
    const { runtime } = make_core_runtime();
    const http = await make_app(make_server(runtime));
    try {
      const r = await post_raw(http.base_url, { method: "message/send", params: {}, id: 1 });
      expect(r.status).toBe(400);
    } finally {
      await http.close();
    }
  });

  it("tasks/get sin id → error -32602", async () => {
    const { runtime } = make_core_runtime();
    const http = await make_app(make_server(runtime));
    try {
      const body = await send_rpc(http.base_url, "tasks/get", {}, "r1");
      expect((body.body.error as Record<string, unknown>).code).toBe(-32602);
    } finally {
      await http.close();
    }
  });
});

// =====================================================================
// 6. Propagación del header Authorization al filtro de seguridad
// =====================================================================

describe("Propagación del header Authorization", () => {
  it("el token del header llega al autenticador del runtime", async () => {
    const { runtime } = make_core_runtime();
    // Autenticador que graba el último token recibido.
    const seen_tokens: Array<string | null> = [];
    runtime.register("authenticator", {
      verify: async (token: string | null) => {
        seen_tokens.push(token);
        // Principal anónimo (espejo del RecordingAuthenticator de Python).
        return { subject: "anon", roles: [], org_id: null };
      },
    });
    const http = await make_app(make_server(runtime));
    try {
      await send_rpc(
        http.base_url,
        "message/send",
        { message: wire_msg("hi") },
        "r1",
        "my-secret-token",
      );
      // El autenticador recibió el token del header Authorization.
      expect(seen_tokens).toContain("my-secret-token");
    } finally {
      await http.close();
    }
  });
});

// =====================================================================
// 7. Rutas no montadas cuando no hay servidor
// =====================================================================

describe("Rutas sin servidor", () => {
  it("POST /a2a/v1/ devuelve 404 cuando el server es null", async () => {
    const http = await make_app(null);
    try {
      const r = await post_raw(http.base_url, {
        jsonrpc: "2.0",
        method: "message/send",
        params: {},
        id: 1,
      });
      expect(r.status).toBe(404);
    } finally {
      await http.close();
    }
  });
});

// =====================================================================
// 8. Helper de exposición build_a2a_server
// =====================================================================

describe("build_a2a_server", () => {
  it("devuelve un A2AServer cableado con el atributo endpoint", async () => {
    const { runtime } = make_core_runtime();
    const identity = make_identity();
    const server = build_a2a_server(runtime, {
      identity,
      endpoint: "https://custom/a2a",
    });
    expect(server).toBeInstanceOf(A2AServer);
    expect(server.endpoint).toBe("https://custom/a2a");
    // El servidor puede producir una agent card.
    const card = server.get_agent_card();
    expect(card.name).toBe("routes-agent");
  });

  it("sin endpoint explícito cae al identity.endpoint", () => {
    const { runtime } = make_core_runtime();
    const server = build_a2a_server(runtime, { identity: make_identity() });
    expect(server.endpoint).toBe("https://routes.example/a2a");
  });
});
