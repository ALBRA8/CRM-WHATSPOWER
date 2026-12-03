/**
 * Tests del perímetro de seguridad A2A — verifica que el pipeline completo
 * de enforcement custodia TODA operación A2A entrante (message/send,
 * tasks/get, tasks/cancel).
 *
 * Espejo Node de `tests/a2a/test_a2a_security_perimeter.py`. El Python
 * recorre httpx → ASGI → FastAPI → ruta → A2AServer → A2ASecurityFilter;
 * aquí cada llamada recorre fetch → node:http → create_a2a_http_handler →
 * A2AServer → A2ASecurityFilter (server real en puerto efímero, sin red
 * externa). El sender es un fetch crudo, sin código A2A, para probar que
 * el perímetro se enforcea en el lado receptor.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  A2AServer,
  create_a2a_http_handler,
  create_a2a_identity,
  create_a2a_task,
  a2a_message_from_text,
} from "../../src/albra_seed/a2a/index.ts";
import { ActionFirewall } from "../../src/albra_seed/firewall/firewall.ts";
import type { FirewallRule } from "../../src/albra_seed/firewall/rules.ts";
import { KillSwitch } from "../../src/albra_seed/firewall/kill_switch.ts";
import { RateLimiter } from "../../src/albra_seed/firewall/rate_limit.ts";
import { AuditLog } from "../../src/albra_seed/audit/normal.ts";
import { HandoffManager } from "../../src/albra_seed/handoff/manager.ts";
import { PolicyEngine } from "../../src/albra_seed/policy/engine.ts";
import type { PolicyRule } from "../../src/albra_seed/policy/rules.ts";
import {
  BAD_TOKEN,
  FakeRuntime,
  PRINCIPAL,
  StaticTokenAuthenticator,
  VALID_TOKEN,
  inject_task,
  make_core_runtime,
  send_rpc,
  send_task_via_http,
  start_http_server,
  type HttpTestServer,
} from "./helpers.ts";

// =====================================================================
// Helpers — runtime + handler HTTP (espejo de _make_albra_app)
// =====================================================================

interface PerimeterStack {
  runtime: FakeRuntime;
  server: A2AServer;
  http: HttpTestServer;
  audit: AuditLog;
}

async function make_perimeter_app(opts: {
  authenticator?: unknown;
  firewall?: ActionFirewall;
  policy_engine?: PolicyEngine;
} = {}): Promise<PerimeterStack> {
  const { runtime, components } = make_core_runtime();
  if (opts.authenticator !== undefined) runtime.register("authenticator", opts.authenticator);
  if (opts.firewall !== undefined) runtime.register("firewall", opts.firewall);
  if (opts.policy_engine !== undefined) runtime.register("policy_engine", opts.policy_engine);
  const identity = create_a2a_identity({ name: "perimeter-agent", endpoint: "http://perim-test" });
  const server = new A2AServer(runtime, {
    identity,
    handoff_manager: new HandoffManager(),
  });
  const http = await start_http_server(create_a2a_http_handler(server));
  return { runtime, server, http, audit: components.audit };
}

const deny_tasks_get: FirewallRule = {
  id: "deny-tasks-get",
  action: "a2a.tasks.get",
  verdict: "deny",
  priority: 100,
};

const allow_all: FirewallRule = {
  id: "allow-all",
  action: "*",
  verdict: "allow",
  priority: 10,
};

const deny_cancel_rule: PolicyRule = {
  id: "deny-cancel",
  action: "a2a.tasks.cancel",
  effect: "deny",
};

const allow_receive_rule: PolicyRule = {
  id: "allow-receive",
  action: "a2a.task.receive",
  effect: "allow",
};

// =====================================================================
// 1-2. tasks/get y tasks/cancel — sin autorización se DENIEGAN
// =====================================================================

describe("Perímetro: denegaciones sin autorización", () => {
  it("tasks/get con token inválido → error JSON-RPC -32602 y denegación auditada", async () => {
    const app = await make_perimeter_app({
      authenticator: new StaticTokenAuthenticator(VALID_TOKEN, PRINCIPAL),
    });
    try {
      // Primero envía una tarea (con el token VÁLIDO) para que exista.
      const task_id = await send_task_via_http(app.http.base_url, "seed-task");
      // Consulta su estado con un token INVÁLIDO → debe denegarse.
      const r = await send_rpc(app.http.base_url, "tasks/get", { id: task_id }, 2, BAD_TOKEN);
      expect(r.status).toBe(200);
      // Respuesta de error JSON-RPC (el servidor devolvió None a la ruta).
      expect("error" in r.body).toBe(true);
      expect((r.body.error as Record<string, unknown>).code).toBe(-32602);
      // El audit log registra la denegación (security_reason capturado).
      const denied_entries = app.audit.entries.filter(
        (e) => (e.details?.result as string | undefined) === "denied",
      );
      expect(
        denied_entries.some(
          (e) =>
            (e.details?.metadata as Record<string, unknown> | undefined)?.denied_action ===
              "a2a.tasks.get" ||
            String(e.details?.error ?? "").includes("tasks.get") ||
            String((e.details?.metadata as Record<string, unknown>)?.security_reason ?? "").includes(
              "tasks.get",
            ),
        ),
      ).toBe(true);
    } finally {
      await app.http.close();
    }
  });

  it("tasks/cancel con token inválido → error JSON-RPC y denegación auditada", async () => {
    const app = await make_perimeter_app({
      authenticator: new StaticTokenAuthenticator(VALID_TOKEN, PRINCIPAL),
    });
    try {
      const task_id = await send_task_via_http(app.http.base_url, "cancel-target");
      const r = await send_rpc(app.http.base_url, "tasks/cancel", { id: task_id }, 2, BAD_TOKEN);
      expect(r.status).toBe(200);
      expect("error" in r.body).toBe(true);
      const denied_entries = app.audit.entries.filter(
        (e) => (e.details?.result as string | undefined) === "denied",
      );
      expect(
        denied_entries.some(
          (e) =>
            (e.details?.metadata as Record<string, unknown> | undefined)?.denied_action ===
              "a2a.tasks.cancel" ||
            String(e.details?.error ?? "").includes("tasks.cancel"),
        ),
      ).toBe(true);
    } finally {
      await app.http.close();
    }
  });
});

// =====================================================================
// 3-4. Con token válido se permite
// =====================================================================

describe("Perímetro: operaciones con token válido", () => {
  it("tasks/get con token válido devuelve el estado", async () => {
    const app = await make_perimeter_app({
      authenticator: new StaticTokenAuthenticator(VALID_TOKEN, PRINCIPAL),
    });
    try {
      const task_id = await send_task_via_http(app.http.base_url, "status-target");
      const r = await send_rpc(app.http.base_url, "tasks/get", { id: task_id }, 2, VALID_TOKEN);
      expect(r.status).toBe(200);
      expect(r.body.jsonrpc).toBe("2.0");
      expect("result" in r.body).toBe(true);
      const result = r.body.result as Record<string, unknown>;
      expect(result.id).toBe(task_id);
      const status = result.status as Record<string, unknown>;
      expect(status.state).toBe("completed");
    } finally {
      await app.http.close();
    }
  });

  it("tasks/cancel con token válido cancela la tarea", async () => {
    const app = await make_perimeter_app({
      authenticator: new StaticTokenAuthenticator(VALID_TOKEN, PRINCIPAL),
    });
    try {
      // Inyecta una tarea no-terminal para que cancel pueda transicionarla
      // (las tareas completadas son terminales y cancel las devuelve sin
      // cambios según el contrato del A2AServer).
      const working = create_a2a_task({
        task_id: "cancel-valid-target",
        state: "working",
        message: a2a_message_from_text("in-progress"),
      });
      inject_task(app.server, working);
      const r = await send_rpc(
        app.http.base_url,
        "tasks/cancel",
        { id: "cancel-valid-target" },
        1,
        VALID_TOKEN,
      );
      expect(r.status).toBe(200);
      expect("result" in r.body).toBe(true);
      const result = r.body.result as Record<string, unknown>;
      expect(result.id).toBe("cancel-valid-target");
      const status = result.status as Record<string, unknown>;
      expect(status.state).toBe("canceled");
    } finally {
      await app.http.close();
    }
  });
});

// =====================================================================
// 5-8. Firewall / policy / kill switch / rate limit bloquean tasks/*
// =====================================================================

describe("Perímetro: firewall, policy, kill switch y rate limit", () => {
  it("una regla de firewall que DENIEGA a2a.tasks.get bloquea la operación", async () => {
    const app = await make_perimeter_app({
      authenticator: new StaticTokenAuthenticator(VALID_TOKEN, PRINCIPAL),
      firewall: new ActionFirewall({ rules: [deny_tasks_get] }),
    });
    try {
      const task_id = await send_task_via_http(app.http.base_url, "firewall-target");
      const r = await send_rpc(app.http.base_url, "tasks/get", { id: task_id }, 2, VALID_TOKEN);
      expect(r.status).toBe(200);
      expect("error" in r.body).toBe(true);
      // El audit registra la denegación con razón del firewall.
      const denied = app.audit.entries.filter(
        (e) => (e.details?.result as string | undefined) === "denied",
      );
      expect(denied.some((e) => String(e.details?.error ?? "").includes("firewall_denied"))).toBe(
        true,
      );
    } finally {
      await app.http.close();
    }
  });

  it("una regla de política que DENIEGA a2a.tasks.cancel bloquea la operación", async () => {
    const policy_engine = new PolicyEngine();
    policy_engine.add_rule(deny_cancel_rule);
    policy_engine.add_rule(allow_receive_rule);
    const app = await make_perimeter_app({
      authenticator: new StaticTokenAuthenticator(VALID_TOKEN, PRINCIPAL),
      firewall: new ActionFirewall({ rules: [allow_all] }),
      policy_engine,
    });
    try {
      const task_id = await send_task_via_http(app.http.base_url, "policy-cancel-target");
      const r = await send_rpc(app.http.base_url, "tasks/cancel", { id: task_id }, 2, VALID_TOKEN);
      expect(r.status).toBe(200);
      expect("error" in r.body).toBe(true);
      const denied = app.audit.entries.filter(
        (e) => (e.details?.result as string | undefined) === "denied",
      );
      expect(denied.some((e) => String(e.details?.error ?? "").includes("policy_denied"))).toBe(
        true,
      );
    } finally {
      await app.http.close();
    }
  });

  it("un kill switch activo bloquea tasks/get (y toda acción)", async () => {
    const kill_switch = new KillSwitch();
    kill_switch.activate("perimeter-test-kill");
    const app = await make_perimeter_app({
      authenticator: new StaticTokenAuthenticator(VALID_TOKEN, PRINCIPAL),
      firewall: new ActionFirewall({ rules: [allow_all], kill_switch }),
    });
    try {
      const task_id = await send_task_via_http(app.http.base_url, "kill-switch-target");
      // El kill switch sigue activo durante la llamada tasks/get.
      expect(kill_switch.active).toBe(true);
      const r = await send_rpc(app.http.base_url, "tasks/get", { id: task_id }, 2, VALID_TOKEN);
      expect(r.status).toBe(200);
      expect("error" in r.body).toBe(true);
      const denied = app.audit.entries.filter(
        (e) => (e.details?.result as string | undefined) === "denied",
      );
      expect(
        denied.some((e) => {
          const error = String(e.details?.error ?? "");
          return error.includes("kill_switch_active") || error.includes("kill_switch");
        }),
      ).toBe(true);
    } finally {
      await app.http.close();
    }
  });

  it("un rate limiter con la ventana agotada deniega tasks/get", async () => {
    // Espejo del bucket inicialmente vacío del Python: la ventana (60s)
    // arranca durante el message/send; el segundo consumo (tasks/get) cae
    // fuera del límite de 1 → rate_limited → DENY.
    const rate_limiter = new RateLimiter(1, 60000);
    const app = await make_perimeter_app({
      authenticator: new StaticTokenAuthenticator(VALID_TOKEN, PRINCIPAL),
      firewall: new ActionFirewall({ rules: [allow_all], rate_limiter }),
    });
    try {
      const task_id = await send_task_via_http(app.http.base_url, "rate-limit-target");
      const r = await send_rpc(app.http.base_url, "tasks/get", { id: task_id }, 2, VALID_TOKEN);
      expect(r.status).toBe(200);
      expect("error" in r.body).toBe(true);
      const denied = app.audit.entries.filter(
        (e) => (e.details?.result as string | undefined) === "denied",
      );
      expect(denied.some((e) => String(e.details?.error ?? "").includes("rate_limited"))).toBe(
        true,
      );
    } finally {
      await app.http.close();
    }
  });
});

// =====================================================================
// 9. El token JAMÁS aparece en logs / evidence / audit / metadata
// =====================================================================

describe("Perímetro: el token nunca se filtra", () => {
  let app: PerimeterStack;

  beforeAll(async () => {
    const policy_engine = new PolicyEngine();
    policy_engine.add_rule({ id: "allow-all", action: "*", effect: "allow" });
    app = await make_perimeter_app({
      authenticator: new StaticTokenAuthenticator(VALID_TOKEN, PRINCIPAL),
      firewall: new ActionFirewall({ rules: [allow_all] }),
      policy_engine,
    });
  });

  afterAll(async () => {
    if (app) await app.http.close();
  });

  it("el token no aparece en audit / evidence / metadata de tareas", async () => {
    const task_id = await send_task_via_http(app.http.base_url, "leak-check");
    // Round-trip tasks/get — ejercita también el camino get_status.
    const r = await send_rpc(app.http.base_url, "tasks/get", { id: task_id }, 2, VALID_TOKEN);
    expect(r.status).toBe(200);
    expect("result" in r.body).toBe(true);

    // ---- 1. Entradas del audit log ---------------------------------
    // (El Python revisa además los logs structlog; el gemelo Node no usa
    // structlog — la cobertura equivalente son las entradas del audit.)
    for (const entry of app.audit.entries) {
      expect(JSON.stringify(entry)).not.toContain(VALID_TOKEN);
    }

    // ---- 2. Registros de evidencia ---------------------------------
    const all_evidence = app.runtime.get_component<{ list(): unknown[] }>(
      "evidence_collector",
    )?.list();
    expect((all_evidence ?? []).length).toBeGreaterThan(0);
    for (const evidence of all_evidence ?? []) {
      expect(JSON.stringify(evidence)).not.toContain(VALID_TOKEN);
    }

    // ---- 3. Metadata de tareas almacenadas en el server -------------
    for (const task of app.server.list_tasks()) {
      expect(JSON.stringify(task.metadata)).not.toContain(VALID_TOKEN);
    }

    // ---- 4. Sanity: la identidad del principal SÍ queda registrada --
    const audit_actors = new Set(
      app.audit.entries.filter((e) => e.actor).map((e) => e.actor),
    );
    expect(
      audit_actors.has(PRINCIPAL.subject) || audit_actors.has("anonymous"),
    ).toBe(true);
    expect(audit_actors.has(VALID_TOKEN)).toBe(false);
  });
});
