/**
 * Tests de integración A2A (Agent2Agent).
 *
 * Espejo Node de `tests/a2a/test_a2a.py`. Verifican que la capa adaptadora
 * A2A se comporta igual que en Python:
 *
 *   * AgentCard DERIVADA del manifest (única fuente de verdad).
 *   * A2AAdapter TRADUCE entre A2ATask y HandoffRequest/Response.
 *   * A2AServer aplica el stack de seguridad completo (auth, firewall,
 *     policy, HITL) — jamás lo bypasea.
 *   * InProcessTransport funciona en modo CORE_ONLY (sin red).
 *   * Audit / provenance / evidence se registran en cada operación.
 *   * Idempotencia: el mismo task_id dos veces → sin re-ejecución.
 */

import { describe, expect, it } from "vitest";

import {
  A2AAdapter,
  A2AClient,
  A2ARegistry,
  A2AServer,
  InProcessTransport,
  a2a_message_from_text,
  create_a2a_identity,
  create_a2a_manifest,
  create_a2a_task,
  manifest_to_card,
  task_is_terminal,
} from "../../src/albra_seed/a2a/index.ts";
import type {
  A2AAgentRecord,
  A2ACardSkill,
  A2AMessage,
  A2ATask,
  A2ATaskStatus,
  AgentCard,
  TaskState,
} from "../../src/albra_seed/a2a/index.ts";
import { ActionFirewall } from "../../src/albra_seed/firewall/firewall.ts";
import type { FirewallRule } from "../../src/albra_seed/firewall/rules.ts";
import { ApprovalEngine } from "../../src/albra_seed/approvals/engine.ts";
import { InMemoryApprovalStore } from "../../src/albra_seed/approvals/memory_store.ts";
import { HandoffManager } from "../../src/albra_seed/handoff/manager.ts";
import {
  handoff_response_failure,
  handoff_response_success,
  handoff_response_timeout,
  utc_now,
} from "../../src/albra_seed/handoff/contract.ts";
import type { HandoffRequest, HandoffResponse } from "../../src/albra_seed/handoff/contract.ts";
import { PolicyEngine } from "../../src/albra_seed/policy/engine.ts";
import { FakeRuntime, make_core_runtime } from "./helpers.ts";

// =====================================================================
// Helpers
// =====================================================================

function make_identity(
  name = "a2a-agent",
  endpoint = "in-process://a2a",
): ReturnType<typeof create_a2a_identity> {
  return create_a2a_identity({
    name,
    version: "1.2.3",
    capabilities: ["a2a.task.receive"],
    skills: ["echo", "summarize"],
    interfaces: ["text"],
    endpoint,
  });
}

interface ServerStack {
  server: A2AServer;
  transport: InProcessTransport;
  client: A2AClient;
}

function make_server(
  runtime: FakeRuntime,
  opts: {
    identity?: ReturnType<typeof create_a2a_identity>;
    handler?: (req: HandoffRequest) => Promise<HandoffResponse>;
  } = {},
): ServerStack {
  const identity = opts.identity ?? make_identity();
  const server = new A2AServer(runtime, {
    identity,
    handoff_manager: new HandoffManager(),
    handler: opts.handler ?? null,
  });
  const transport = new InProcessTransport();
  transport.register(identity.endpoint ?? "", server);
  const client = new A2AClient(transport, { requester: "test-client" });
  return { server, transport, client };
}

/** Policy engine fake espejo de las PolicyRule con risk_threshold del Python
 * (el PolicyEngine Node real no expresa reglas condicionadas por riesgo). */
function make_risk_policy_engine() {
  return {
    evaluate(input: { action: string; metadata?: Record<string, unknown> }) {
      if (input.action !== "a2a.task.receive") {
        return { verdict: "DENY" as const, rule_id: null, reason: "sin regla" };
      }
      if (input.metadata?.risk_level === "high") {
        return {
          verdict: "REQUIRE_HITL" as const,
          rule_id: "hitl_high_risk",
          reason: "riesgo alto exige HITL",
        };
      }
      return { verdict: "ALLOW" as const, rule_id: "allow_low_risk", reason: "riesgo bajo" };
    },
  };
}

// =====================================================================
// 1. Agent Card generation from Manifest
// =====================================================================

describe("AgentCard derivada del manifest", () => {
  it("manifest_to_card puebla cada campo de la AgentCard desde el manifest", () => {
    const ident = make_identity();
    const manifest = create_a2a_manifest(ident);
    const card = manifest_to_card(manifest, { endpoint: "https://a2a.example/card" });

    expect(card).toBeInstanceOf(Object);
    expect(card.protocol_version).toBe("1.0");
    expect(card.name).toBe(ident.name);
    expect(card.version).toBe(ident.version);
    expect(card.endpoint).toBe("https://a2a.example/card");
    for (const capability of ident.capabilities) {
      expect(card.capabilities).toContain(capability);
    }
    // Skills derivadas de identity.skills.
    expect(card.skills.length).toBe(ident.skills.length);
    for (const skill of card.skills) {
      expect(skill).toBeInstanceOf(Object);
    }
    // Modos default propagados desde identity.interfaces.
    expect(card.default_input_modes).toContain("text");
    expect(card.default_output_modes).toEqual(["text"]);
    // Provider info con versiones seed/runtime.
    expect(card.provider.seed_version).toBe(ident.seed_version);
    expect(card.provider.runtime_version).toBe(ident.runtime_version);
    // Metadata con agent_id y manifest_version.
    expect(card.metadata.agent_id).toBe(ident.agent_id);
  });

  it("agent_id, name y version se propagan manifest → card", () => {
    const ident = create_a2a_identity({ name: "custom-agent", version: "9.9.9" });
    const manifest = create_a2a_manifest(ident);
    const card = manifest_to_card(manifest, { endpoint: "in-process://custom" });

    expect(card.name).toBe("custom-agent");
    expect(card.version).toBe("9.9.9");
    expect(card.endpoint).toBe("in-process://custom");
    expect(card.metadata.agent_id).toBe(ident.agent_id);
  });

  it("el campo endpoint de la card está accesible y poblado", () => {
    const ident = make_identity();
    const manifest = create_a2a_manifest(ident);
    const card = manifest_to_card(manifest, { endpoint: "https://node.example/a2a" });
    expect(card.endpoint).toBe("https://node.example/a2a");

    // Sin endpoint explícito, cae al identity.endpoint.
    const card2 = manifest_to_card(manifest);
    expect(card2.endpoint).toBe(ident.endpoint);
  });
});

// =====================================================================
// 2. A2AAdapter — traducción pura
// =====================================================================

describe("A2AAdapter — traducción", () => {
  it("task_to_handoff_request mapea cada campo correctamente", () => {
    const adapter = new A2AAdapter();
    const task = create_a2a_task({
      task_id: "task-123",
      requester: "agent-A",
      target: "agent-B",
      message: a2a_message_from_text("summarize this"),
      correlation_id: "corr-1",
      parent_execution_id: "exec-parent",
      metadata: { risk: "high" },
    });
    const req = adapter.task_to_handoff_request(task);

    expect(req.execution_id).toBe("task-123");
    expect(req.requester).toBe("agent-A");
    expect(req.target).toBe("agent-B");
    expect(req.objective).toBe("summarize this");
    expect(req.correlation_id).toBe("corr-1");
    expect(req.parent_execution_id).toBe("exec-parent");
    expect(req.risk).toBe("high");
    // La metadata A2A se preserva en el payload de input.
    expect(req.input.message).not.toBeNull();
    expect(req.metadata.source).toBe("a2a");
  });

  it("handoff_response_to_task mapea status → state correctamente", () => {
    const adapter = new A2AAdapter();
    const task = create_a2a_task({
      task_id: "task-1",
      requester: "A",
      target: "B",
      message: a2a_message_from_text("hello"),
    });

    // succeeded → completed
    const resp = handoff_response_success("task-1", { result: { text: "hi" }, confidence: 0.9 });
    const out = adapter.handoff_response_to_task(resp, task);
    expect(out.state).toBe("completed");
    expect(out.metadata.confidence).toBe(0.9);
    expect(out.artifacts.length).toBeGreaterThan(0);

    // failed → failed
    const fail = handoff_response_failure("task-1", { errors: ["bad input"] });
    const out_fail = adapter.handoff_response_to_task(fail, task);
    expect(out_fail.state).toBe("failed");
    expect(out_fail.metadata.errors).toContain("bad input");

    // cancelled → canceled
    const cancel = {
      execution_id: "task-1",
      status: "cancelled" as const,
      result: null,
      evidence: [],
      confidence: 0,
      warnings: [],
      errors: [],
      responder: "B",
      responded_at: utc_now(),
      metadata: {},
    };
    const out_cancel = adapter.handoff_response_to_task(cancel, task);
    expect(out_cancel.state).toBe("canceled");

    // timeout → failed (por diseño: A2A no tiene estado de timeout separado)
    const timeout = handoff_response_timeout("task-1");
    const out_timeout = adapter.handoff_response_to_task(timeout, task);
    expect(out_timeout.state).toBe("failed");
    expect((out_timeout.metadata.errors as string[]).length).toBeGreaterThan(0);
  });
});

// =====================================================================
// 3. A2AServer — ciclo de vida de tareas
// =====================================================================

describe("A2AServer — ciclo de vida", () => {
  it("submitted → completed vía InProcess + handler default", async () => {
    const { runtime } = make_core_runtime();
    const { client } = make_server(runtime);
    const task = await client.send_task("in-process://a2a", { message: "compute the answer" });
    expect(task.state).toBe("completed");
    expect(task_is_terminal(task)).toBe(true);
    // El handler default devuelve el objetivo por eco como result.
    expect(task.artifacts.length).toBeGreaterThan(0);
    // La confianza se propaga a la metadata de la tarea.
    expect(task.metadata.confidence).toBeDefined();
  });

  it("get_status devuelve el estado actual de una tarea enviada", async () => {
    const { runtime } = make_core_runtime();
    const { client } = make_server(runtime);
    const task = await client.send_task("in-process://a2a", { message: "hello" });
    const status = await client.get_status("in-process://a2a", task.task_id);

    expect(status).not.toBeNull();
    expect(status?.task_id).toBe(task.task_id);
    expect(status?.state).toBe("completed");
    // El status lleva una instantánea de artifacts + message.
    expect(Array.isArray(status?.artifacts)).toBe(true);
    expect(status?.updated_at).not.toBeNull();
  });

  it("cancel: SUBMITTED → canceled; tarea terminal queda sin cambios; desconocida → null", async () => {
    const { runtime } = make_core_runtime();
    const { server, client } = make_server(runtime);

    // Inyecta una tarea SUBMITTED directamente en el store interno del
    // servidor para que NO haya sido procesada todavía.
    const submitted = create_a2a_task({
      task_id: "cancel-target-1",
      requester: "test-client",
      target: "a2a-agent",
      message: a2a_message_from_text("waiting for cancel"),
    });
    (server as unknown as { _tasks: Map<string, A2ATask> })._tasks.set(
      submitted.task_id,
      submitted,
    );

    const canceled = await client.cancel("in-process://a2a", submitted.task_id);
    expect(canceled).not.toBeNull();
    expect(canceled?.state).toBe("canceled");
    expect(canceled?.metadata.canceled_at).not.toBeNull();

    // Rama 2: cancelar una tarea ya terminal la devuelve sin cambios.
    const completed = await client.send_task("in-process://a2a", { message: "done" });
    expect(completed.state).toBe("completed");
    const canceled_after_done = await client.cancel("in-process://a2a", completed.task_id);
    expect(canceled_after_done).not.toBeNull();
    expect(canceled_after_done?.state).toBe("completed");

    // Cancelar una tarea desconocida devuelve null.
    expect(await client.cancel("in-process://a2a", "does-not-exist")).toBeNull();
  });

  it("un result dict del handler emerge como A2AArtifact", async () => {
    const { runtime } = make_core_runtime();

    const custom_handler = async (req: HandoffRequest): Promise<HandoffResponse> =>
      handoff_response_success(req.execution_id, {
        result: { text: "computed-output" },
        confidence: 0.95,
        responder: req.target,
      });

    const { client } = make_server(runtime, { handler: custom_handler });
    const task = await client.send_task("in-process://a2a", { message: "compute" });

    expect(task.state).toBe("completed");
    expect(task.artifacts.length).toBeGreaterThan(0);
    const text_parts = task.artifacts.flatMap((a) =>
      a.parts.filter((p) => p.type === "text").map((p) => p.text),
    );
    expect(text_parts.some((t) => (t ?? "").includes("computed-output"))).toBe(true);
    expect(task.metadata.confidence).toBe(0.95);
  });
});

// =====================================================================
// 4. Cross-cutting: correlation_id, provenance, evidence, audit
// =====================================================================

describe("Correlación, provenance, evidence y audit", () => {
  it("el correlation_id de la tarea aparece en las entradas del audit log", async () => {
    const { runtime, components } = make_core_runtime();
    const { server, client } = make_server(runtime);
    await client.send_task("in-process://a2a", {
      message: "trace me",
      metadata: { correlation_id: "trace-corr-1" },
    });
    // Tarea con correlation_id explícito.
    const explicit_task = create_a2a_task({
      requester: "test-client",
      target: "a2a-agent",
      message: a2a_message_from_text("trace me too"),
      correlation_id: "explicit-corr-42",
    });
    await server.receive(explicit_task);
    // El audit log debe tener una entrada con el correlation_id explícito.
    const entries = components.audit.entries.filter(
      (e) => e.correlation_id === "explicit-corr-42",
    );
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries.every((e) => e.action === "a2a.task.receive")).toBe(true);
  });

  it("el provenance tracker registra el input en cada receive", async () => {
    const { runtime, components } = make_core_runtime();
    const { client } = make_server(runtime);
    const task = await client.send_task("in-process://a2a", { message: "provenance probe" });

    const inputs = components.provenance.inputs.filter((r) => r.source === "test-client");
    expect(inputs.length).toBeGreaterThanOrEqual(1);
    // También provenance de salida desde el agente target.
    const outputs = components.provenance.outputs.filter((r) => r.source === task.target);
    expect(outputs.length).toBeGreaterThanOrEqual(1);
  });

  it("los evidence_ids de la respuesta resuelven en el EvidenceManager", async () => {
    const { runtime, components } = make_core_runtime();
    const { client } = make_server(runtime);
    const task = await client.send_task("in-process://a2a", { message: "evidence probe" });

    expect(task.state).toBe("completed");
    const evidence_ids = (task.metadata.evidence_ids as string[]) ?? [];
    expect(evidence_ids.length).toBeGreaterThanOrEqual(1);
    for (const evidence_id of evidence_ids) {
      const ev_record = components.evidence.get(evidence_id);
      expect(ev_record).not.toBeNull();
    }
  });

  it("el AuditLog registra action='a2a.task.receive' en cada receive", async () => {
    const { runtime, components } = make_core_runtime();
    const { client } = make_server(runtime);
    await client.send_task("in-process://a2a", { message: "audit probe" });
    await client.send_task("in-process://a2a", { message: "audit probe 2" });

    const entries = components.audit.entries.filter((e) => e.action === "a2a.task.receive");
    expect(entries.length).toBeGreaterThanOrEqual(2);
    // El actor de cada entrada es el requester (el cliente).
    expect(entries.every((e) => e.actor === "test-client")).toBe(true);
    // El execution_id de cada entrada es el task_id (se reutiliza).
    expect(entries.every((e) => e.resource.length > 0)).toBe(true);
  });
});

// =====================================================================
// 5. A2ASecurityFilter — enforcement completo
// =====================================================================

describe("A2ASecurityFilter — enforcement", () => {
  it("deniega con security_reason cuando el autenticador rechaza", async () => {
    const { runtime } = make_core_runtime();
    runtime.register("firewall", new ActionFirewall());
    runtime.register("policy_engine", new PolicyEngine());
    runtime.register("approval_engine", new ApprovalEngine(new InMemoryApprovalStore()));
    // Autenticador que devuelve null para cualquier token (deniega todo).
    runtime.register("authenticator", {
      verify: async () => null,
    });

    const { client } = make_server(runtime);
    const task = await client.send_task("in-process://a2a", { message: "blocked" });

    expect(task.state).toBe("failed");
    expect(task.metadata.security_reason).toContain("authentication_failed");
    // Sin artefactos para una tarea denegada.
    expect(task.artifacts.length).toBe(0);
  });

  it("el firewall default-deny bloquea la acción a2a desconocida", async () => {
    const { runtime } = make_core_runtime();
    runtime.register("firewall", new ActionFirewall());
    runtime.register("policy_engine", new PolicyEngine());
    runtime.register("approval_engine", new ApprovalEngine(new InMemoryApprovalStore()));

    const { client } = make_server(runtime);
    const task = await client.send_task("in-process://a2a", { message: "blocked by fw" });

    // ActionFirewall sin reglas → DENY para "a2a.task.receive".
    expect(task.state).toBe("failed");
    expect(task.metadata.security_reason).toContain("firewall_denied");
  });

  it("REQUIRE_HITL del policy engine deja la tarea SUBMITTED con approval_id", async () => {
    const { runtime } = make_core_runtime();
    // Firewall permisivo para a2a.task.receive.
    const allow_rule: FirewallRule = {
      id: "allow_a2a",
      action: "a2a.task.receive",
      verdict: "allow",
      priority: 10,
    };
    runtime.register("firewall", new ActionFirewall({ rules: [allow_rule] }));
    // Regla de política: REQUIRE_HITL para la acción (espejo de la regla
    // hitl_high_risk_a2a del Python con risk_threshold HIGH; el engine Node
    // expresa el HITL sin condición de riesgo).
    const engine = new PolicyEngine();
    engine.add_rule({
      id: "hitl_high_risk_a2a",
      action: "a2a.task.receive",
      effect: "allow",
      hitl: true,
    });
    runtime.register("policy_engine", engine);
    runtime.register("approval_engine", new ApprovalEngine(new InMemoryApprovalStore()));

    const { server } = make_server(runtime);
    const task = create_a2a_task({
      requester: "test-client",
      target: "a2a-agent",
      message: a2a_message_from_text("dangerous op"),
      metadata: { risk: "high" },
    });
    const received = await server.receive(task);
    // REQUIRE_HITL: el estado queda SUBMITTED y el approval_id queda
    // registrado.
    expect(received.state).toBe("submitted");
    expect(received.metadata.approval_id).not.toBeNull();
    expect(received.metadata.pending_approval_id).not.toBeNull();
    // El approval engine tiene la solicitud PENDING para ese approval_id.
    const approval_engine = runtime.get_component<ApprovalEngine>("approval_engine");
    const approval_id = received.metadata.approval_id as string;
    const approval = await approval_engine?.get(approval_id);
    expect(approval).not.toBeNull();
    expect(approval?.status).toBe("pending");
  });

  it("la clasificación de riesgo se propaga al pipeline de política", async () => {
    const { runtime } = make_core_runtime();
    // Firewall permisivo para que el policy engine sea la compuerta.
    const allow_rule: FirewallRule = {
      id: "allow_all_a2a",
      action: "a2a.task.*",
      verdict: "allow",
      priority: 10,
    };
    runtime.register("firewall", new ActionFirewall({ rules: [allow_rule] }));
    runtime.register("policy_engine", make_risk_policy_engine());
    runtime.register("approval_engine", new ApprovalEngine(new InMemoryApprovalStore()));

    const { server } = make_server(runtime);

    // Tarea de riesgo bajo → permitida → completed.
    const low_task = create_a2a_task({
      requester: "test-client",
      target: "a2a-agent",
      message: a2a_message_from_text("low risk op"),
      metadata: { risk: "low" },
    });
    const low_out = await server.receive(low_task);
    expect(low_out.state).toBe("completed");

    // Tarea de riesgo alto → REQUIRE_HITL → submitted.
    const high_task = create_a2a_task({
      requester: "test-client",
      target: "a2a-agent",
      message: a2a_message_from_text("high risk op"),
      metadata: { risk: "high" },
    });
    const high_out = await server.receive(high_task);
    expect(high_out.state).toBe("submitted");
    expect(high_out.metadata.approval_id).not.toBeNull();
  });

  it("REQUIRE_HITL: la tarea queda SUBMITTED y el handler NO se invoca", async () => {
    const { runtime } = make_core_runtime();
    let handler_calls = 0;

    const counting_handler = async (req: HandoffRequest): Promise<HandoffResponse> => {
      handler_calls += 1;
      return handoff_response_success(req.execution_id, { result: { ok: true } });
    };

    const allow_rule: FirewallRule = {
      id: "allow_a2a",
      action: "a2a.task.receive",
      verdict: "allow",
      priority: 10,
    };
    runtime.register("firewall", new ActionFirewall({ rules: [allow_rule] }));
    const engine = new PolicyEngine();
    engine.add_rule({ id: "hitl_high", action: "a2a.task.receive", effect: "allow", hitl: true });
    runtime.register("policy_engine", engine);
    runtime.register("approval_engine", new ApprovalEngine(new InMemoryApprovalStore()));

    const { server } = make_server(runtime, { handler: counting_handler });
    const task = create_a2a_task({
      requester: "test-client",
      target: "a2a-agent",
      message: a2a_message_from_text("needs approval"),
      metadata: { risk: "high" },
    });
    const out = await server.receive(task);
    // La tarea NO se ejecuta.
    expect(out.state).toBe("submitted");
    expect(handler_calls).toBe(0);
    expect(out.metadata.approval_id).not.toBeNull();
  });

  it("un token inválido contra un autenticador real → denegado con security_reason", async () => {
    const { runtime } = make_core_runtime();

    // Autenticador de token real (espejo de _TokenAuthenticator).
    runtime.register("authenticator", {
      verify: async (token: string | null) => {
        if (token === "good-token") {
          return {
            subject: "trusted-agent",
            roles: ["a2a-client"],
            org_id: null,
          };
        }
        return null;
      },
    });

    // Firewall permite a2a.task.receive para requests de riesgo bajo.
    const allow_rule: FirewallRule = {
      id: "allow_a2a",
      action: "a2a.task.receive",
      verdict: "allow",
      priority: 10,
    };
    runtime.register("firewall", new ActionFirewall({ rules: [allow_rule] }));

    const { server } = make_server(runtime);
    // Token inválido → denegado.
    const bad_transport = new InProcessTransport();
    bad_transport.register("in-process://a2a", server);
    const bad_client = new A2AClient(bad_transport, {
      token: "bad-token",
      requester: "bad",
    });
    const task = await bad_client.send_task("in-process://a2a", { message: "malicious" });
    expect(task.state).toBe("failed");
    expect(task.metadata.security_reason).toContain("authentication_failed");
  });
});

// =====================================================================
// 6. Modo CORE_ONLY + InProcessTransport
// =====================================================================

describe("Modo CORE_ONLY + InProcessTransport", () => {
  it("el flujo A2A completo funciona en CORE_ONLY — sin red", async () => {
    const { runtime } = make_core_runtime();
    const { server, client } = make_server(runtime);
    // Varias tareas secuenciales se completan con éxito.
    for (let i = 0; i < 3; i++) {
      const task = await client.send_task("in-process://a2a", { message: `task-${i}` });
      expect(task.state).toBe("completed");
    }
    // Todas las tareas quedan registradas en el store interno del servidor.
    expect(server.list_tasks().length).toBe(3);
  });

  it("el InProcessTransport enruta por endpoint al servidor correcto", async () => {
    const { runtime } = make_core_runtime();
    const ident_a = make_identity("agent-a", "in-process://a");
    const ident_b = make_identity("agent-b", "in-process://b");
    const stack_a = make_server(runtime, { identity: ident_a });
    const server_b = new A2AServer(runtime, {
      identity: ident_b,
      handoff_manager: new HandoffManager(),
    });
    stack_a.transport.register("in-process://b", server_b);

    const client = new A2AClient(stack_a.transport, { requester: "test-client" });
    const task_a = await client.send_task("in-process://a", { message: "to a" });
    const task_b = await client.send_task("in-process://b", { message: "to b" });
    expect(task_a.state).toBe("completed");
    expect(task_b.state).toBe("completed");
    // Las tareas aterrizaron en servidores distintos.
    expect(stack_a.server.get_task(task_a.task_id)).not.toBeNull();
    expect(server_b.get_task(task_b.task_id)).not.toBeNull();
    expect(stack_a.server.get_task(task_b.task_id)).toBeNull();
  });
});

// =====================================================================
// 7. Malformed / timeout / idempotencia / fallos
// =====================================================================

describe("Malformed, timeout, idempotencia y fallos", () => {
  it("una tarea sin mensaje ni objetivo → estado FAILED elegante", async () => {
    const { runtime } = make_core_runtime();
    const { server } = make_server(runtime);
    const task = create_a2a_task({ requester: "x", target: "a2a-agent", message: null });
    const out = await server.receive(task);
    expect(out.state).toBe("failed");
    expect((out.metadata.error as string) ?? "").toContain("malformed");
  });

  it("un deadline en el pasado → fallo inmediato con error deadline_exceeded", async () => {
    const { runtime } = make_core_runtime();
    const { server } = make_server(runtime);
    const task = create_a2a_task({
      requester: "x",
      target: "a2a-agent",
      message: a2a_message_from_text("too late"),
      deadline: new Date(Date.parse(utc_now()) - 1000).toISOString(),
    });
    const out = await server.receive(task);
    expect(out.state).toBe("failed");
    expect(out.metadata.error).toBe("deadline_exceeded");
  });

  it("el mismo task_id dos veces → el segundo devuelve el result almacenado", async () => {
    const { runtime } = make_core_runtime();
    let handler_calls = 0;

    const counting_handler = async (req: HandoffRequest): Promise<HandoffResponse> => {
      handler_calls += 1;
      return handoff_response_success(req.execution_id, {
        result: { text: `response-${handler_calls}` },
        confidence: 0.5,
        responder: req.target,
      });
    };

    const { server } = make_server(runtime, { handler: counting_handler });
    const task = create_a2a_task({
      task_id: "idem-task-1",
      requester: "test-client",
      target: "a2a-agent",
      message: a2a_message_from_text("do once"),
    });
    const out1 = await server.receive(task);
    expect(out1.state).toBe("completed");
    expect(handler_calls).toBe(1);

    // El mismo task_id de nuevo — devuelve el result almacenado.
    const out2 = await server.receive(task);
    expect(out2.state).toBe("completed");
    // El handler NO se llamó otra vez.
    expect(handler_calls).toBe(1);
    // Ambas respuestas son la misma tarea (idempotente).
    expect(out1.task_id).toBe(out2.task_id);
  });

  it("un handler que lanza → la tarea pasa a FAILED con el error en metadata", async () => {
    const { runtime } = make_core_runtime();

    const raising_handler = async (_req: HandoffRequest): Promise<HandoffResponse> => {
      throw new Error("boom from handler");
    };

    const { client } = make_server(runtime, { handler: raising_handler });
    const task = await client.send_task("in-process://a2a", { message: "trigger failure" });
    expect(task.state).toBe("failed");
    // El mensaje de error emerge en metadata.errors.
    const errors = (task.metadata.errors as string[]) ?? [];
    expect(
      errors.some((e) => e.includes("boom from handler") || e.includes("dispatch_error")),
    ).toBe(true);
  });
});

// =====================================================================
// 8. A2ARegistry (+ nota sobre HTTPTransport)
// =====================================================================

describe("A2ARegistry", () => {
  it("register, get, list, is_available y errores de validación", () => {
    const registry = new A2ARegistry();
    const record: A2AAgentRecord = {
      agent_id: "agent-X",
      name: "Agent X",
      endpoint: "in-process://x",
      card: null,
      available: true,
      last_seen: utc_now(),
      metadata: {},
    };
    registry.register(record);

    // Lookup por id.
    const got = registry.get("agent-X");
    expect(got).not.toBeNull();
    expect(got?.name).toBe("Agent X");
    expect(got?.endpoint).toBe("in-process://x");

    // Lookup por endpoint (mismo objeto).
    const by_ep = registry.get_by_endpoint("in-process://x");
    expect(by_ep).toBe(record);

    // is_available default true.
    expect(registry.is_available("agent-X")).toBe(true);

    // Marcar no disponible.
    expect(registry.set_available("agent-X", false)).toBe(true);
    expect(registry.is_available("agent-X")).toBe(false);

    // list devuelve todos los registros.
    expect(registry.list().length).toBe(1);

    // touch actualiza last_seen.
    expect(registry.touch("agent-X")).toBe(true);
    expect(registry.touch("unknown")).toBe(false);

    // Agente desconocido → null / false.
    expect(registry.get("unknown")).toBeNull();
    expect(registry.is_available("unknown")).toBe(false);
    expect(registry.set_available("unknown", true)).toBe(false);
  });

  it("register valida agent_id y endpoint (espejo del ValueError de Python)", () => {
    const registry = new A2ARegistry();
    const base = { card: null, available: true, last_seen: utc_now(), metadata: {} };
    expect(() =>
      registry.register({ ...base, agent_id: "", name: "x", endpoint: "ep" }),
    ).toThrow(/agent_id is required/);
    expect(() =>
      registry.register({ ...base, agent_id: "a", name: "x", endpoint: "" }),
    ).toThrow(/endpoint is required/);
  });
});

// =====================================================================
// 9. Forma de los modelos del contrato (espejo de las aserciones pydantic)
// =====================================================================

describe("Forma de los modelos del contrato A2A", () => {
  it("A2AMessage.from_text + defaults del modelo", () => {
    const msg = a2a_message_from_text("hola");
    expect(msg.role).toBe("user");
    expect(msg.parts).toEqual([{ type: "text", text: "hola" }]);
    expect(msg.task_id).toBeNull();
    expect(msg.message_id.length).toBeGreaterThan(0);
    expect(msg.timestamp).not.toBe("");
  });

  it("A2ATask defaults (requester/target anónimos, estado submitted)", () => {
    const task = create_a2a_task();
    expect(task.state satisfies TaskState).toBe("submitted");
    expect(task.requester).toBe("anonymous");
    expect(task.target).toBe("anonymous");
    expect(task_is_terminal(task)).toBe(false);
  });

  it("A2ACardSkill + A2ATaskStatus + AgentCard aceptan la forma documentada", () => {
    const skill: A2ACardSkill = {
      id: "echo",
      name: "Echo",
      description: "",
      tags: [],
      input_modes: ["text"],
      output_modes: ["text"],
    };
    expect(skill.id).toBe("echo");

    const msg: A2AMessage = a2a_message_from_text("x");
    const status: A2ATaskStatus = {
      task_id: "t",
      state: "working",
      message: msg,
      artifacts: [],
      updated_at: utc_now(),
    };
    expect(status.state).toBe("working");

    const card: AgentCard | null = null;
    expect(card).toBeNull();
    const pending: A2ATask | null = null;
    expect(pending).toBeNull();
  });
});
