import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { make_runtime, start_test_server, cleanup_runtime, api_call, type TestServer } from "../helpers.ts";
import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";
import { PolicyEngine } from "../../src/albra_seed/policy/engine.ts";

let runtime: Runtime;
let server: TestServer;
const TOKEN = "test-token-XYZ";

beforeAll(async () => {
  runtime = await make_runtime({ dev_token: TOKEN });
  server = await start_test_server(runtime, { install_dev_rules: true });
});

afterAll(async () => {
  await server.stop();
  cleanup_runtime(runtime);
});

describe("Endpoints públicos", () => {
  it("GET /api/v1/health con snapshot completo", async () => {
    const { status, json } = await api_call(server.base_url, "GET", "/api/v1/health", { token: null });
    expect(status).toBe(200);
    expect(json["status"]).toBe("ok");
    expect(json["runtime_ready"]).toBe(true);
    expect(json["core_only"]).toBe(true);
    expect(json["phase"]).toBe("ready");
  });

  it("GET /api/v1/readiness", async () => {
    const { status, json } = await api_call(server.base_url, "GET", "/api/v1/readiness", { token: null });
    expect(status).toBe(200);
    expect(json["ready"]).toBe(true);
  });

  it("GET /api/v1/agent/info", async () => {
    const { json } = await api_call(server.base_url, "GET", "/api/v1/agent/info", { token: null });
    expect(json["seed_version"]).toBe("ALBRA_SEED_NODE_V1.0");
    expect(json["components"]).toContain("provider_router");
  });

  it("GET /api/v1/agent/capabilities", async () => {
    const { json } = await api_call(server.base_url, "GET", "/api/v1/agent/capabilities", { token: null });
    expect(json["capabilities"].length).toBeGreaterThanOrEqual(7);
  });

  it("404 con envelope D-013 para rutas desconocidas", async () => {
    const { status, json } = await api_call(server.base_url, "GET", "/no/existe", { token: null });
    expect(status).toBe(404);
    expect(json["error"]["code"]).toBe("not_found");
  });

  it("405 method_not_allowed", async () => {
    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/health", { token: null, body: {} });
    expect(status).toBe(405);
    expect(json["error"]["code"]).toBe("method_not_allowed");
  });

  it("echo del X-Request-Id", async () => {
    const { headers } = await api_call(server.base_url, "GET", "/api/v1/health", {
      token: null,
      headers: { "x-request-id": "req-123" },
    });
    expect(headers.get("x-request-id")).toBe("req-123");
  });
});

describe("Autenticación y autorización", () => {
  it("401 unauthorized sin bearer", async () => {
    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/execution", { token: null, body: { task: "x" } });
    expect(status).toBe(401);
    expect(json["error"]["code"]).toBe("unauthorized");
  });

  it("401 invalid_token con bearer incorrecto", async () => {
    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/execution", { token: "token-incorrecto", body: { task: "x" } });
    expect(status).toBe(401);
    expect(json["error"]["code"]).toBe("invalid_token");
  });

  it("403 unauthorized_scope sin permiso execution:run", async () => {
    // Revisor NO tiene execution:run -> la API debe denegar por scope.
    const reviewer_runtime = await make_runtime({ dev_token: "rev-token" });
    const { DevTokenAuthenticator } = await import("../../src/albra_seed/security/auth.ts");
    reviewer_runtime.register("authenticator", new DevTokenAuthenticator("rev-token", { roles: ["reviewer"], subject: "rev" }));
    const reviewer_server = await start_test_server(reviewer_runtime, { install_dev_rules: true });
    try {
      const { status, json } = await api_call(reviewer_server.base_url, "POST", "/api/v1/execution", {
        token: "rev-token",
        body: { task: "x" },
      });
      expect(status).toBe(403);
      expect(json["error"]["code"]).toBe("unauthorized_scope");
    } finally {
      await reviewer_server.stop();
      cleanup_runtime(reviewer_runtime);
    }
  });

  it("422 contract_violation con body inválido", async () => {
    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/execution", {
      token: TOKEN,
      body: { tarea: "campo incorrecto" },
    });
    expect(status).toBe(422);
    expect(json["error"]["code"]).toBe("contract_violation");
  });

  it("422 invalid_json con cuerpo roto", async () => {
    const response = await fetch(`${server.base_url}/api/v1/execution`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: "{no-es-json",
    });
    expect(response.status).toBe(422);
    const json = (await response.json()) as { error: { code: string } };
    expect(json.error.code).toBe("invalid_json");
  });
});

describe("Ejecución vía API", () => {
  it("POST /api/v1/execution ejecuta el agente con dev token admin", async () => {
    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/execution", {
      token: TOKEN,
      body: { task: "hola por http", org_id: "org_api" },
    });
    expect(status).toBe(200);
    expect(json["content"]).toBe("[mock] hola por http");
    expect(json["execution_id"]).toBeTruthy();
    expect(json["metadata"]["provider"]).toBe("mock");
  });

  it("GET /api/v1/execution/:id devuelve la traza completa", async () => {
    const created = await api_call(server.base_url, "POST", "/api/v1/execution", {
      token: TOKEN,
      body: { task: "con traza" },
    });
    const execution_id = created.json["execution_id"] as string;
    const { status, json } = await api_call(server.base_url, "GET", `/api/v1/execution/${execution_id}`, { token: TOKEN });
    expect(status).toBe(200);
    expect(json["total_steps"]).toBe(10);
    expect(json["phases"].length).toBe(10);
  });

  it("GET /api/v1/execution/:id con id inexistente => 404", async () => {
    const { status } = await api_call(server.base_url, "GET", "/api/v1/execution/no-existe", { token: TOKEN });
    expect(status).toBe(404);
  });
});

describe("HITL vía API (202 + roundtrip de aprobaciones)", () => {
  it("policy con hitl:true => 202 approval_required + pending + decisión + 409", async () => {
    // Runtime dedicado con regla HITL para la ejecución API.
    const hitl_runtime = await make_runtime({ dev_token: "hitl-token" });
    (hitl_runtime.get_component("policy_engine") as PolicyEngine).add_rule({
      id: "hitl-exec", action: "api.execution.run", effect: "allow", permission: "execution:run", hitl: true,
    });
    const hitl_server = await start_test_server(hitl_runtime, { install_dev_rules: true });
    try {
      // 1. Ejecución -> 202 con approval_id.
      const first = await api_call(hitl_server.base_url, "POST", "/api/v1/execution", {
        token: "hitl-token",
        body: { task: "requiere humano" },
      });
      expect(first.status).toBe(202);
      expect(first.json["approval_required"]).toBe(true);
      expect(first.json["storage_scope"]).toBe("memory");
      const approval_id = first.json["approval_id"] as string;

      // 2. Pending list contiene la solicitud.
      const pending = await api_call(hitl_server.base_url, "GET", "/api/v1/approvals/pending", { token: "hitl-token" });
      expect(pending.status).toBe(200);
      expect(pending.json["approvals"].some((a: { id: string }) => a.id === approval_id)).toBe(true);

      // 3. Decisión aprobada -> 200 con status approved.
      const decision = await api_call(hitl_server.base_url, "POST", `/api/v1/approvals/${approval_id}/decision`, {
        token: "hitl-token",
        body: { decision: "approved", decided_by: "humano", reason: "ok" },
      });
      expect(decision.status).toBe(200);
      expect(decision.json["status"]).toBe("approved");

      // 4. Re-decidir => 409 already_decided.
      const again = await api_call(hitl_server.base_url, "POST", `/api/v1/approvals/${approval_id}/decision`, {
        token: "hitl-token",
        body: { decision: "rejected", decided_by: "otro" },
      });
      expect(again.status).toBe(409);
      expect(again.json["error"]["code"]).toBe("already_decided");
    } finally {
      await hitl_server.stop();
      cleanup_runtime(hitl_runtime);
    }
  });

  it("approval:decide requiere permiso (reviewer no puede decidir sin grant)", async () => {
    const reviewer_runtime = await make_runtime({ dev_token: "rev-token" });
    const { DevTokenAuthenticator } = await import("../../src/albra_seed/security/auth.ts");
    reviewer_runtime.register("authenticator", new DevTokenAuthenticator("rev-token", { roles: [], subject: "sin-roles" }));
    const reviewer_server = await start_test_server(reviewer_runtime, { install_dev_rules: true });
    try {
      const { status, json } = await api_call(reviewer_server.base_url, "GET", "/api/v1/approvals/pending", { token: "rev-token" });
      expect(status).toBe(403);
      expect(json["error"]["code"]).toBe("unauthorized_scope");
    } finally {
      await reviewer_server.stop();
      cleanup_runtime(reviewer_runtime);
    }
  });
});

describe("Fail-closed de producción", () => {
  it("producción sin autenticador real => 503 en endpoints autenticados", async () => {
    const prod_runtime = await make_runtime({ environment: "production", dev_token: "prod-token" });
    const prod_server = await start_test_server(prod_runtime, { install_dev_rules: true });
    try {
      // Público sigue funcionando.
      const health = await api_call(prod_server.base_url, "GET", "/api/v1/health", { token: null });
      expect(health.status).toBe(200);
      // Autenticado => 503 fail-closed.
      const authed = await api_call(prod_server.base_url, "POST", "/api/v1/execution", {
        token: "prod-token",
        body: { task: "x" },
      });
      expect(authed.status).toBe(503);
      expect(authed.json["error"]["code"]).toBe("service_unavailable");
    } finally {
      await prod_server.stop();
      cleanup_runtime(prod_runtime);
    }
  });
});

describe("Diagnósticos internos", () => {
  it("GET /internal/diagnostics con diagnostics:read", async () => {
    const { status, json } = await api_call(server.base_url, "GET", "/internal/diagnostics", { token: TOKEN });
    expect(status).toBe(200);
    expect(json["overall"]).toBe("HEALTHY");
    expect(json["checks"].length).toBe(10);
  });
});
