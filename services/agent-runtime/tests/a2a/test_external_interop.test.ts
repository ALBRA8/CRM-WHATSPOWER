/**
 * Tests de interoperabilidad externa A2A.
 *
 * Espejo Node de `tests/a2a/test_external_interop.py`. Verifican que el
 * stack A2A de la semilla (HTTPTransport + A2AClient + A2AServer + rutas
 * HTTP) interoperan extremo a extremo con un agente NO-ALBRA conforme a
 * A2A 1.0 (fixture `remote_a2a_agent.ts`: JSON-RPC 2.0 crudo sobre
 * node:http, sin clases de la semilla en el lado remoto).
 *
 * Todos los round-trips JSON-RPC pasan por red REAL (server node:http en
 * puerto efímero + fetch nativo). Nada en-proceso.
 *
 * Topologías (espejo del Python):
 *   1. ALBRA → Remoto : A2AClient + HTTPTransport contra el fixture remoto.
 *   2. Remoto → ALBRA : fetch crudo (sin código de la semilla en el emisor)
 *     contra create_api_server con el a2a_server montado (runtime REAL).
 *   3. ALBRA → ALBRA  : dos servidores de la semilla hablándose por
 *     JSON-RPC vía HTTP.
 *
 * Adaptaciones documentadas (Python → Node):
 *   * httpx.ASGITransport / TestClient → server node:http efímero + fetch
 *     real (misma cadena: fetch → node:http → handler).
 *   * El Runtime Python registra un NoopAuthenticator que acepta
 *     anónimos; el Node registra DevTokenAuthenticator. Para conservar el
 *     camino SIN credenciales del Python, el helper registra un aceptador
 *     anónimo equivalente (y uno deny-all para authentication_failed).
 *   * Firewall/policy del Node son default-deny (invariante); el stack
 *     default del Python deja pasar el perímetro A2A. El helper instala
 *     reglas allow explícitas para `a2a.*` — desenlace observable igual.
 *   * `test_a2a_http_transport_works_without_httpx_installed` no aplica:
 *     fetch es builtin en Node, así que HTTPTransport es siempre
 *     construible (el equivalente del birth contract CORE_ONLY).
 *   * `isinstance(x, A2ATask/AgentCard)` → comprobación estructural (los
 *     modelos Node son objetos literales tipados, sin clases).
 *   * Los asserts de provenance/evidence del Python son tautológicos
 *     (`or True`); aquí audit es el check fuerte y evidence se verifica
 *     vía el alias canónico `evidence_collector` registrado sobre el
 *     EvidenceManager real.
 */

import { describe, expect, it } from "vitest";

import {
  A2AClient,
  HTTPTransport,
  a2a_message_from_text,
  build_a2a_server,
  create_a2a_identity,
  create_a2a_task,
  task_to_wire,
  wire_to_task,
} from "../../src/albra_seed/a2a/index.ts";
import type { A2AServer } from "../../src/albra_seed/a2a/index.ts";
import { start_api_server } from "../../src/albra_seed/api/server.ts";
import type { AuditLog } from "../../src/albra_seed/audit/normal.ts";
import type { EvidenceManager } from "../../src/albra_seed/evidence/manager.ts";
import { ActionFirewall } from "../../src/albra_seed/firewall/firewall.ts";
import { PolicyEngine } from "../../src/albra_seed/policy/engine.ts";
import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";
import type { Authenticator } from "../../src/albra_seed/security/auth.ts";
import { cleanup_runtime, make_runtime } from "../helpers.ts";
import { get_well_known, inject_task, post_raw, send_rpc, wire_msg } from "./helpers.ts";
import { build_remote_a2a_agent } from "./fixtures/remote_a2a_agent.ts";
import type { RemoteA2AAgent } from "./fixtures/remote_a2a_agent.ts";

// =====================================================================
// Helpers — runtime real + app ALBRA (espejo de _make_albra_app)
// =====================================================================

interface AlbraApp {
  runtime: Runtime;
  server: A2AServer;
  base_url: string;
  audit: AuditLog;
  evidence: EvidenceManager;
  stop: () => Promise<void>;
}

/** Autenticador anónimo (espejo del NoopAuthenticator default del Python). */
function anonymous_acceptor(): Authenticator {
  return {
    name: "test-anonymous-acceptor",
    kind: "noop",
    verify: async (_token: string | null) => ({ subject: "anonymous", roles: [], org_id: null }),
  };
}

/** Autenticador que deniega siempre (espejo del DenyAllAuthenticator). */
function deny_all_authenticator(): Authenticator {
  return {
    name: "deny-all",
    kind: "external",
    verify: async (_token: string | null) => null,
  };
}

/** Levanta un runtime REAL + A2AServer + servidor HTTP de la semilla. */
async function make_albra_app(
  opts: { name?: string; endpoint?: string; authenticator?: Authenticator } = {},
): Promise<AlbraApp> {
  const name = opts.name ?? "albra-test-agent";
  const endpoint = opts.endpoint ?? "http://albra-test";
  const runtime = await make_runtime();
  const audit = runtime.get_component<AuditLog>("audit_logger");
  const evidence = runtime.get_component<EvidenceManager>("evidence_manager");
  // Espejo del registro Python de COMPONENT_EVIDENCE_COLLECTOR: los
  // observers A2A resuelven el collector bajo el nombre canónico.
  runtime.register("evidence_collector", evidence);
  // Autenticador: aceptador anónimo por defecto (espejo del Python), o el
  // que el test suministre (deny-all para el caso authentication_failed).
  runtime.register("authenticator", opts.authenticator ?? anonymous_acceptor());
  // Firewall/policy Node son default-deny; se permiten las acciones del
  // perímetro A2A (equivalente al stack default del Python).
  runtime.get_component<ActionFirewall>("firewall").add_rule({
    id: "test.a2a.allow",
    action: "a2a.*",
    verdict: "allow",
    priority: 50,
    description: "test de interop: permite el perímetro A2A",
  });
  runtime.get_component<PolicyEngine>("policy_engine").add_rule({
    id: "test.a2a.allow",
    action: "a2a.*",
    effect: "allow",
    description: "test de interop: permite el perímetro A2A",
  });
  const identity = create_a2a_identity({
    name,
    endpoint,
    capabilities: ["a2a.task.receive"],
    skills: ["echo"],
    interfaces: ["text"],
  });
  const server = build_a2a_server(runtime, { identity, endpoint });
  const listening = await start_api_server(runtime, {
    a2a_server: server,
    port: 0,
    host: "127.0.0.1",
  });
  return {
    runtime,
    server,
    base_url: `http://127.0.0.1:${listening.port}`,
    audit,
    evidence,
    stop: async () => {
      await listening.stop();
      await runtime.shutdown();
      cleanup_runtime(runtime);
    },
  };
}

/** Última entrada del audit log (espejo de audit.all()[-1] del Python). */
function last_audit_entry(audit: AuditLog): AuditLog["entries"][number] {
  if (audit.entries.length === 0) throw new Error("audit log vacío");
  return audit.entries[audit.entries.length - 1];
}

// =====================================================================
// 1. Cliente ALBRA → fixture remoto (interop lado emisor)
// =====================================================================

describe("1. Cliente ALBRA → fixture remoto", () => {
  it("discover() obtiene la agent card well-known del remoto", async () => {
    const remote = await build_remote_a2a_agent();
    const transport = new HTTPTransport();
    try {
      const card = await transport.discover(remote.base_url);
      expect(card).not.toBeNull();
      // Comprobación estructural de AgentCard (espejo del isinstance Python).
      expect(card?.protocol_version).toBe("1.0");
      expect(card?.name).toBe("remote-agent");
      // El campo url del wire se propaga verbatim al endpoint de la card.
      expect(card?.endpoint).toBe("http://remote-test");
      // capabilities hace round-trip como lista (forma ALBRA interna).
      expect(Array.isArray(card?.capabilities)).toBe(true);
      // Skills deserializadas desde los campos camelCase del wire.
      expect(card?.skills.length).toBe(1);
      expect(card?.skills[0].id).toBe("echo");
      expect(card?.skills[0].input_modes).toEqual(["text"]);
      expect(card?.skills[0].output_modes).toEqual(["text"]);
      // Provider conserva organization.
      expect((card?.provider as Record<string, unknown>).organization).toBe("TestFixture");
    } finally {
      await transport.close();
      await remote.stop();
    }
  });

  it("send_task() completa contra message/send del remoto", async () => {
    const remote = await build_remote_a2a_agent();
    const transport = new HTTPTransport();
    const client = new A2AClient(transport, { requester: "albra-test" });
    try {
      const task = await client.send_task(`${remote.base_url}/`, { message: "hello-interop" });
      expect(task.state).toBe("completed");
      expect(task.task_id).toBeTruthy();
      // El artefacto lleva el eco del input con prefijo "remote:".
      expect(task.artifacts.length).toBe(1);
      expect(task.artifacts[0].name).toBe("result");
      expect(task.artifacts[0].parts[0].text).toBe("remote: hello-interop");
      // Metadata marcada por el fixture remoto.
      expect(task.metadata.remote_handled).toBe(true);
    } finally {
      await transport.close();
      await remote.stop();
    }
  });

  it("get_status() consulta tasks/get del remoto", async () => {
    const remote = await build_remote_a2a_agent();
    const transport = new HTTPTransport();
    const client = new A2AClient(transport, { requester: "albra-test" });
    try {
      const sent = await client.send_task(`${remote.base_url}/`, { message: "query-me" });
      const status = await client.get_status(`${remote.base_url}/`, sent.task_id);
      expect(status).not.toBeNull();
      expect(status?.task_id).toBe(sent.task_id);
      expect(status?.state).toBe("completed");
      // Los artifacts de la tarea original se conservan en la consulta.
      expect(status?.artifacts.length).toBe(1);
    } finally {
      await transport.close();
      await remote.stop();
    }
  });

  it("cancel() transiciona la tarea remota a canceled", async () => {
    const remote = await build_remote_a2a_agent();
    const transport = new HTTPTransport();
    const client = new A2AClient(transport, { requester: "albra-test" });
    try {
      const sent = await client.send_task(`${remote.base_url}/`, { message: "cancel-me" });
      const cancelled = await client.cancel(`${remote.base_url}/`, sent.task_id);
      expect(cancelled).not.toBeNull();
      expect(cancelled?.task_id).toBe(sent.task_id);
      expect(cancelled?.state).toBe("canceled");
    } finally {
      await transport.close();
      await remote.stop();
    }
  });
});

// =====================================================================
// 2. Cliente remoto → ALBRA (fetch crudo, sin código de la semilla)
// =====================================================================

describe("2. Cliente remoto → ALBRA", () => {
  it("GET /.well-known/agent-card.json devuelve la card wire de ALBRA", async () => {
    const app = await make_albra_app();
    try {
      const r = await get_well_known(app.base_url);
      expect(r.status).toBe(200);
      const wire = r.body;
      expect(wire.name).toBe("albra-test-agent");
      // El wire usa 'url' (no 'endpoint').
      expect(wire.url).toBe("http://albra-test");
      expect("endpoint" in wire).toBe(false);
      // capabilities es un objeto (spec A2A 1.0).
      const capabilities = wire.capabilities as Record<string, unknown>;
      expect(typeof capabilities).toBe("object");
      expect("streaming" in capabilities).toBe(true);
      expect("pushNotifications" in capabilities).toBe(true);
      expect("stateTransitionHistory" in capabilities).toBe(true);
      // securitySchemes presente (aunque vacío).
      expect("securitySchemes" in wire).toBe(true);
      // Skills en camelCase.
      const skills = wire.skills as Record<string, unknown>[];
      expect(skills.length).toBeGreaterThan(0);
      expect("inputModes" in skills[0]).toBe(true);
      expect("outputModes" in skills[0]).toBe(true);
    } finally {
      await app.stop();
    }
  });

  it("message/send crudo crea una tarea en ALBRA", async () => {
    const app = await make_albra_app();
    try {
      const r = await send_rpc(app.base_url, "message/send", { message: wire_msg("raw-hello") });
      expect(r.status).toBe(200);
      expect(r.body.jsonrpc).toBe("2.0");
      expect("result" in r.body).toBe(true);
      const wire_task = r.body.result as Record<string, unknown>;
      expect((wire_task.status as Record<string, unknown>).state).toBe("completed");
      expect(wire_task.id).toBeTruthy();
      // El handler por defecto produce al menos un artifact.
      expect((wire_task.artifacts as unknown[]).length).toBeGreaterThanOrEqual(1);
    } finally {
      await app.stop();
    }
  });

  it("tasks/get crudo devuelve el estado de una tarea previa", async () => {
    const app = await make_albra_app();
    try {
      // Primero crea una tarea.
      const r1 = await send_rpc(app.base_url, "message/send", { message: wire_msg("status-target") });
      const task_id = (r1.body.result as Record<string, unknown>).id as string;
      // Luego consulta su estado.
      const r2 = await send_rpc(app.base_url, "tasks/get", { id: task_id }, 2);
      expect(r2.status).toBe(200);
      expect(r2.body.jsonrpc).toBe("2.0");
      expect(r2.body.id).toBe(2);
      expect("result" in r2.body).toBe(true);
      const result = r2.body.result as Record<string, unknown>;
      expect(result.id).toBe(task_id);
      expect((result.status as Record<string, unknown>).state).toBe("completed");
    } finally {
      await app.stop();
    }
  });

  it("tasks/cancel crudo sobre tarea no-terminal → canceled", async () => {
    const app = await make_albra_app();
    try {
      // Inyecta una tarea WORKING para que cancel pueda transicionarla
      // (las terminales se devuelven sin cambios según el contrato).
      const working = create_a2a_task({
        task_id: "raw-cancel-target",
        state: "working",
        message: a2a_message_from_text("in-progress"),
      });
      inject_task(app.server, working);
      const r = await send_rpc(app.base_url, "tasks/cancel", { id: "raw-cancel-target" }, 1);
      expect(r.status).toBe(200);
      expect(r.body.jsonrpc).toBe("2.0");
      const result = r.body.result as Record<string, unknown>;
      expect(result.id).toBe("raw-cancel-target");
      expect((result.status as Record<string, unknown>).state).toBe("canceled");
    } finally {
      await app.stop();
    }
  });
});

// =====================================================================
// 3. ALBRA → ALBRA vía HTTP real (dos agentes de la semilla)
// =====================================================================

describe("3. ALBRA → ALBRA vía HTTP", () => {
  it("dos agentes de la semilla intercambian una tarea por JSON-RPC", async () => {
    const agent_a = await make_albra_app({ name: "albra-a", endpoint: "http://albra-a" });
    const agent_b = await make_albra_app({ name: "albra-b", endpoint: "http://albra-b" });
    try {
      // El HTTPTransport del agente A apunta al endpoint /a2a/v1/ de B.
      const transport = new HTTPTransport();
      const client = new A2AClient(transport, { requester: "albra-a" });
      const task = await client.send_task(`${agent_b.base_url}/a2a/v1/`, {
        message: "a-to-b-via-http",
      });
      await transport.close();
      expect(task.state).toBe("completed");
      expect(task.message).not.toBeNull();
      // El handler por defecto de ALBRA hace eco del objetivo como
      // artifact cuyo data lleva el input bajo 'echo'.
      expect(task.artifacts.length).toBeGreaterThanOrEqual(1);
      const art = task.artifacts[0];
      let echo_text = "";
      for (const part of art.parts) {
        if (part.type === "text") {
          echo_text += String(part.text ?? "");
        } else if (part.type === "data" && typeof part.data === "object" && part.data !== null) {
          echo_text += String((part.data as Record<string, unknown>).echo ?? "");
        }
      }
      expect(echo_text).toContain("a-to-b-via-http");
    } finally {
      await agent_a.stop();
      await agent_b.stop();
    }
  });
});

// =====================================================================
// 4. Propagación de seguridad en ambas direcciones
// =====================================================================

describe("4. Propagación de seguridad", () => {
  it("el stack de seguridad de ALBRA sigue cableado tras actuar como cliente", async () => {
    const remote = await build_remote_a2a_agent();
    const app = await make_albra_app();
    try {
      // 1. Outbound: ALBRA envía al fixture remoto.
      const out_transport = new HTTPTransport();
      const out_client = new A2AClient(out_transport, { requester: "albra-test" });
      const out_task = await out_client.send_task(`${remote.base_url}/`, { message: "outbound" });
      await out_transport.close();
      expect(out_task.state).toBe("completed");

      // Sin inbound todavía → audit vacío.
      expect(app.audit.entries.length).toBe(0);

      // 2. Inbound crudo → corre el filtro de seguridad y disparan
      //    audit + provenance + evidence.
      const r = await send_rpc(app.base_url, "message/send", { message: wire_msg("inbound-verify") });
      expect(r.status).toBe(200);
      expect(((r.body.result as Record<string, unknown>).status as Record<string, unknown>).state).toBe(
        "completed",
      );

      // El audit contiene el receive entrante.
      expect(app.audit.entries.length).toBeGreaterThanOrEqual(1);
      const last = last_audit_entry(app.audit);
      expect(last.action).toBe("a2a.task.receive");
      expect(last.details?.result).toBe("success");

      // El evidence manager registró al menos un item (alias canónico
      // registrado sobre el EvidenceManager real).
      expect(app.evidence.list().length).toBeGreaterThanOrEqual(1);
    } finally {
      await app.stop();
      await remote.stop();
    }
  });

  it("el inbound remoto atraviesa el filtro de seguridad (allow vs deny)", async () => {
    // Caso 1: aceptador anónimo (espejo del NoopAuthenticator) → allowed.
    const allowed = await make_albra_app();
    try {
      const r1 = await send_rpc(allowed.base_url, "message/send", { message: wire_msg("allowed-inbound") });
      expect(r1.status).toBe(200);
      expect(((r1.body.result as Record<string, unknown>).status as Record<string, unknown>).state).toBe(
        "completed",
      );
      // El audit registró el receive permitido.
      expect(allowed.audit.entries.length).toBeGreaterThanOrEqual(1);
      expect(last_audit_entry(allowed.audit).details?.result).toBe("success");
    } finally {
      await allowed.stop();
    }

    // Caso 2: deny-all → denegado con security_reason authentication_failed.
    const denied = await make_albra_app({ authenticator: deny_all_authenticator() });
    try {
      const r2 = await send_rpc(denied.base_url, "message/send", { message: wire_msg("denied-inbound") });
      expect(r2.status).toBe(200);
      const wire_task = r2.body.result as Record<string, unknown>;
      expect((wire_task.status as Record<string, unknown>).state).toBe("failed");
      expect((wire_task.metadata as Record<string, unknown>).security_reason).toBe("authentication_failed");
      // El audit registró la denegación.
      expect(denied.audit.entries.length).toBeGreaterThanOrEqual(1);
      expect(last_audit_entry(denied.audit).details?.result).toBe("denied");
    } finally {
      await denied.stop();
    }
  });
});

// =====================================================================
// 5. Compatibilidad de wire format (ambas direcciones)
// =====================================================================

describe("5. Compatibilidad de wire format", () => {
  it("ALBRA parsea el task dict del remoto y su propio wire hace round-trip", async () => {
    const remote = await build_remote_a2a_agent();
    const transport = new HTTPTransport();
    const client = new A2AClient(transport, { requester: "albra-test" });
    try {
      // Dirección 1: el remoto produce un wire task → ALBRA lo parsea.
      const sent = await client.send_task(`${remote.base_url}/`, { message: "wire-sym" });
      // Comprobación estructural de A2ATask (espejo del isinstance Python).
      expect(sent.task_id).toBeTruthy();
      expect(sent.state).toBe("completed");
      expect(sent.artifacts.length).toBe(1);
      expect(sent.artifacts[0].parts[0].text).toBe("remote: wire-sym");

      // Dirección 2: task_to_wire de ALBRA es JSON-serializable y su
      // parser JSON plano (el del remoto) lo acepta; ALBRA re-importa.
      const albra_task = create_a2a_task({
        task_id: "albra-wire-task",
        state: "submitted",
        message: a2a_message_from_text("albra-out"),
        metadata: { session_id: "sess-x", marker: "albra" },
      });
      const wire = task_to_wire(albra_task);
      // Round-trip por JSON (simulando el transporte HTTP).
      const wire_parsed = JSON.parse(JSON.stringify(wire)) as Record<string, unknown>;
      const restored = wire_to_task(wire_parsed);
      expect(restored.task_id).toBe("albra-wire-task");
      expect(restored.state).toBe("submitted");
      expect(restored.metadata.marker).toBe("albra");
      expect(restored.metadata.session_id).toBe("sess-x");
    } finally {
      await transport.close();
      await remote.stop();
    }
  });
});

// =====================================================================
// 6. Propagación de artefactos (ambas direcciones)
// =====================================================================

describe("6. Propagación de artefactos", () => {
  it("los artefactos del remoto llegan con el wire format preservado", async () => {
    const remote = await build_remote_a2a_agent();
    const transport = new HTTPTransport();
    const client = new A2AClient(transport, { requester: "albra-test" });
    try {
      // El mensaje outbound de ALBRA lleva una parte de texto; el remoto
      // responde con un artefacto que ALBRA parsea.
      const task = await client.send_task(`${remote.base_url}/`, {
        message: a2a_message_from_text("artifact-input"),
      });
      expect(task.artifacts.length).toBeGreaterThanOrEqual(1);
      const art = task.artifacts[0];
      // El wire preservó la estructura 'parts' con type + text.
      expect(art.parts.length).toBeGreaterThan(0);
      expect(art.parts[0].type).toBe("text");
      expect(art.parts[0].text).toBe("remote: artifact-input");
      // Los campos name + description del artefacto se propagaron.
      expect(art.name).toBe("result");
      expect(art.description).toBe("echoed response from remote agent");
    } finally {
      await transport.close();
      await remote.stop();
    }
  });

  it("los artefactos de ALBRA se serializan en la respuesta JSON-RPC", async () => {
    const app = await make_albra_app();
    try {
      const r = await send_rpc(app.base_url, "message/send", { message: wire_msg("art-out") });
      const wire_task = r.body.result as Record<string, unknown>;
      // El wire task trae 'artifacts' como lista de dicts.
      expect("artifacts" in wire_task).toBe(true);
      const artifacts = wire_task.artifacts as Record<string, unknown>[];
      expect(Array.isArray(artifacts)).toBe(true);
      expect(artifacts.length).toBeGreaterThanOrEqual(1);
      const art = artifacts[0];
      // El wire artifact usa el campo camelCase 'artifactId'.
      expect("artifactId" in art).toBe(true);
      expect("name" in art).toBe(true);
      expect("parts" in art).toBe(true);
      // El handler por defecto produce artefacto de texto o de datos.
      const parts = art.parts as Record<string, unknown>[];
      expect(Array.isArray(parts)).toBe(true);
      expect(["text", "data"]).toContain(parts[0].type);
    } finally {
      await app.stop();
    }
  });
});

// =====================================================================
// 7. Propagación del correlation id
// =====================================================================

describe("7. correlation_id a través de HTTP", () => {
  it("el correlation_id viaja en metadata y vuelve en la respuesta", async () => {
    const remote = await build_remote_a2a_agent();
    const transport = new HTTPTransport();
    const client = new A2AClient(transport, { requester: "albra-test" });
    try {
      const sent = await client.send_task(`${remote.base_url}/`, {
        message: "corr-test",
        metadata: { correlation_id: "corr-xyz-123" },
      });
      // El remoto guardó y devolvió la metadata.
      expect(sent.metadata.correlation_id).toBe("corr-xyz-123");
      expect(sent.metadata.remote_handled).toBe(true);
    } finally {
      await transport.close();
      await remote.stop();
    }
  });
});

// =====================================================================
// 8. Errores — JSON-RPC malformado / método desconocido
// =====================================================================

describe("8. Errores JSON-RPC", () => {
  it("body sin jsonrpc=2.0 → HTTP 400", async () => {
    const app = await make_albra_app();
    try {
      const r = await post_raw(app.base_url, { method: "message/send", params: {}, id: 1 });
      expect(r.status).toBe(400);
    } finally {
      await app.stop();
    }
  });

  it("método desconocido → error JSON-RPC -32601", async () => {
    const app = await make_albra_app();
    try {
      const r = await send_rpc(app.base_url, "foo/bar", {}, "r1");
      expect(r.status).toBe(200);
      expect(r.body.jsonrpc).toBe("2.0");
      expect(r.body.id).toBe("r1");
      expect("error" in r.body).toBe(true);
      expect((r.body.error as Record<string, unknown>).code).toBe(-32601);
      expect(String((r.body.error as Record<string, unknown>).message).toLowerCase()).toContain(
        "method not found",
      );
    } finally {
      await app.stop();
    }
  });
});

// =====================================================================
// 9. HTTPTransport sin dependencia HTTP opcional
// =====================================================================

describe("9. HTTPTransport sin dependencia opcional", () => {
  it("HTTPTransport siempre construible (fetch builtin, birth contract CORE_ONLY)", async () => {
    // Espejo adaptado del test Python: con httpx ausente el constructor
    // lanza NotImplementedError. En Node fetch es builtin, así que el
    // equivalente del birth contract es que la construcción NUNCA falla
    // y el transporte queda operativo sin dependencias externas.
    const transport = new HTTPTransport();
    expect(transport).toBeInstanceOf(HTTPTransport);
    expect(await transport.health("http://cualquiera")).toBe(true);
    await transport.close();
    expect(await transport.health("http://cualquiera")).toBe(false);
  });
});
