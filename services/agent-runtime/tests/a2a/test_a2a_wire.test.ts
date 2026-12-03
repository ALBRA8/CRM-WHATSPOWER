/**
 * Tests del wire format A2A 1.0 + transporte HTTP.
 *
 * Espejo Node de `tests/a2a/test_a2a_wire.py`. Verifica:
 *   * Serialización wire (agent_card_to_wire, task_to_wire, ...).
 *   * Helpers del envelope JSON-RPC 2.0.
 *   * HTTPTransport con HTTP real — en el gemelo Node se levanta un server
 *     node:http efímero en 127.0.0.1 (equivalente al httpx.MockTransport
 *     del Python: cero red externa).
 *   * Propagación de errores desde respuestas de error JSON-RPC.
 */

import { afterEach, describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  HTTPTransport,
  InProcessTransport,
  a2a_artifact_from_text,
  a2a_message_from_text,
  agent_card_to_wire,
  artifact_to_wire,
  create_a2a_card_skill,
  create_a2a_task,
  make_jsonrpc_request,
  make_jsonrpc_response,
  message_to_wire,
  task_to_wire,
  wire_to_agent_card,
  wire_to_task,
  WIRE_STATE_MAP,
  WIRE_STATE_REVERSE,
} from "../../src/albra_seed/a2a/index.ts";
import type { A2AArtifact, AgentCard, TaskState } from "../../src/albra_seed/a2a/index.ts";
import { start_http_server, type HttpTestServer } from "./helpers.ts";

// =====================================================================
// Helpers
// =====================================================================

function make_card(): AgentCard {
  return {
    protocol_version: "1.0",
    name: "wire-agent",
    description: "test card",
    version: "2.0.0",
    endpoint: "https://example.com/a2a",
    capabilities: ["a2a.task.receive"],
    skills: [
      create_a2a_card_skill({
        id: "echo",
        name: "Echo",
        description: "echo skill",
        tags: ["test"],
        input_modes: ["text"],
        output_modes: ["text"],
      }),
    ],
    default_input_modes: ["text"],
    default_output_modes: ["text"],
    authentication: { schemes: { bearer: { type: "http" } } },
    provider: { organization: "ALBRA" },
    metadata: { agent_id: "agent-1" },
    generated_at: "2024-01-01T00:00:00.000Z",
  };
}

function make_task() {
  return create_a2a_task({
    task_id: "task-wire-1",
    state: "working",
    message: a2a_message_from_text("hello", { role: "user" }),
    artifacts: [a2a_artifact_from_text("result text", { name: "out" })],
    metadata: { session_id: "sess-1", custom: "value" },
  });
}

// =====================================================================
// 1. AgentCard wire serialization
// =====================================================================

describe("agent_card_to_wire", () => {
  it("usa los nombres de campo del spec: url, capabilities (objeto), securitySchemes", () => {
    const wire = agent_card_to_wire(make_card());
    expect(wire.name).toBe("wire-agent");
    expect(wire.version).toBe("2.0.0");
    // El spec usa 'url', no 'endpoint'.
    expect(wire.url).toBe("https://example.com/a2a");
    expect("endpoint" in wire).toBe(false);
    // capabilities es un objeto con las claves del spec.
    const capabilities = wire.capabilities as Record<string, unknown>;
    expect(capabilities.streaming).toBe(false);
    expect("pushNotifications" in capabilities).toBe(true);
    expect("stateTransitionHistory" in capabilities).toBe(true);
    // securitySchemes (no authentication).
    expect("securitySchemes" in wire).toBe(true);
    expect("authentication" in wire).toBe(false);
    expect(wire.securitySchemes).toEqual({ bearer: { type: "http" } });
    expect(wire.provider).toEqual({ organization: "ALBRA" });
  });

  it("las skills usan los nombres camelCase del spec: inputModes, outputModes", () => {
    const wire = agent_card_to_wire(make_card());
    const skills = wire.skills as Array<Record<string, unknown>>;
    expect(skills.length).toBe(1);
    const s = skills[0];
    expect(s.id).toBe("echo");
    expect(s.name).toBe("Echo");
    expect(s.description).toBe("echo skill");
    expect(s.tags).toEqual(["test"]);
    expect(s.inputModes).toEqual(["text"]);
    expect(s.outputModes).toEqual(["text"]);
  });

  it("round-trip serialize → deserialize preserva los campos clave", () => {
    const original = make_card();
    const wire = agent_card_to_wire(original);
    const restored = wire_to_agent_card(wire);
    expect(restored.name).toBe(original.name);
    expect(restored.version).toBe(original.version);
    expect(restored.endpoint).toBe(original.endpoint);
    expect(restored.description).toBe(original.description);
    // capabilities round-trip vía x-albra-metadata.
    expect(restored.capabilities).toEqual(original.capabilities);
    // skills round-trip.
    expect(restored.skills.length).toBe(original.skills.length);
    expect(restored.skills[0].id).toBe(original.skills[0].id);
    expect(restored.skills[0].name).toBe(original.skills[0].name);
    expect(restored.skills[0].input_modes).toEqual(original.skills[0].input_modes);
    expect(restored.skills[0].output_modes).toEqual(original.skills[0].output_modes);
    // modos default round-trip.
    expect(restored.default_input_modes).toEqual(original.default_input_modes);
    expect(restored.default_output_modes).toEqual(original.default_output_modes);
  });
});

// =====================================================================
// 2. Task wire serialization
// =====================================================================

describe("task_to_wire / wire_to_task", () => {
  it("usa los nombres del spec: id (no task_id), status (no state), sessionId", () => {
    const wire = task_to_wire(make_task());
    expect(wire.id).toBe("task-wire-1");
    expect("task_id" in wire).toBe(false);
    expect("state" in wire).toBe(false);
    const status = wire.status as Record<string, unknown>;
    expect(status.state).toBe("working");
    // sessionId extraído de metadata.
    expect(wire.sessionId).toBe("sess-1");
    // session_id eliminado de metadata.
    const metadata = wire.metadata as Record<string, unknown>;
    expect("session_id" in metadata).toBe(false);
    expect(metadata.custom).toBe("value");
  });

  it("round-trip preserva task_id, state, message y artifacts", () => {
    const original = make_task();
    const wire = task_to_wire(original);
    const restored = wire_to_task(wire);
    expect(restored.task_id).toBe(original.task_id);
    expect(restored.state).toBe(original.state);
    expect(restored.message).not.toBeNull();
    expect(restored.message?.parts[0].text).toBe("hello");
    expect(restored.message?.role).toBe("user");
    expect(restored.artifacts.length).toBe(original.artifacts.length);
    expect(restored.artifacts[0].name).toBe(original.artifacts[0].name);
    // session_id restaurado a metadata.
    expect(restored.metadata.session_id).toBe("sess-1");
  });

  it("los 6 estados de TaskState mapean a los strings kebab-case del wire", () => {
    expect(WIRE_STATE_MAP).toEqual({
      submitted: "submitted",
      working: "working",
      input_required: "input-required",
      completed: "completed",
      canceled: "canceled",
      failed: "failed",
    });
    // Round-trip de cada estado.
    const states: TaskState[] = [
      "submitted",
      "working",
      "input_required",
      "completed",
      "canceled",
      "failed",
    ];
    for (const state of states) {
      const task = create_a2a_task({ task_id: "t", state, message: a2a_message_from_text("x") });
      const wire = task_to_wire(task);
      const restored = wire_to_task(wire);
      expect(restored.state).toBe(state);
    }
    // El reverse cubre los mismos strings del wire.
    expect(Object.keys(WIRE_STATE_REVERSE).sort()).toEqual(
      ["canceled", "completed", "failed", "input-required", "submitted", "working"].sort(),
    );
  });

  it("message_to_wire / artifact_to_wire exponen el shape camelCase del spec", () => {
    const msg = a2a_message_from_text("hola");
    const wire_msg = message_to_wire(msg);
    expect(wire_msg.role).toBe("user");
    expect(wire_msg.messageId).toBe(msg.message_id);
    expect(wire_msg.taskId).toBeNull();

    const artifact: A2AArtifact = a2a_artifact_from_text("out");
    const wire_artifact = artifact_to_wire(artifact);
    expect(wire_artifact.artifactId).toBe(artifact.artifact_id);
    expect(wire_artifact.name).toBe("result");
  });
});

// =====================================================================
// 3. JSON-RPC 2.0 envelope helpers
// =====================================================================

describe("Envelope JSON-RPC 2.0", () => {
  it("el request lleva jsonrpc=2.0, method, params, id", () => {
    const rpc = make_jsonrpc_request("message/send", { message: {} }, "r1");
    expect(rpc.jsonrpc).toBe("2.0");
    expect(rpc.method).toBe("message/send");
    expect(rpc.params).toEqual({ message: {} });
    expect(rpc.id).toBe("r1");
  });

  it("la respuesta exitosa lleva 'result' y no 'error'", () => {
    const resp = make_jsonrpc_response({ id: "t1" }, null, "r1");
    expect(resp.jsonrpc).toBe("2.0");
    expect(resp.id).toBe("r1");
    expect(resp.result).toEqual({ id: "t1" });
    expect("error" in resp).toBe(false);
  });

  it("la respuesta de error lleva 'error' con code + message y sin 'result'", () => {
    const resp = make_jsonrpc_response(null, { code: -32601, message: "method not found" }, "r1");
    expect(resp.jsonrpc).toBe("2.0");
    expect(resp.id).toBe("r1");
    const error = resp.error as Record<string, unknown>;
    expect(error.code).toBe(-32601);
    expect(error.message).toBe("method not found");
    expect("result" in resp).toBe(false);
  });
});

// =====================================================================
// 4. HTTPTransport — HTTP real vía server efímero (sin red externa)
// =====================================================================

describe("HTTPTransport (server efímero)", () => {
  let http: HttpTestServer | null = null;
  let captured: { rpc: Record<string, unknown>; headers: Record<string, string> } = {
    rpc: {},
    headers: {},
  };

  afterEach(async () => {
    if (http) {
      await http.close();
      http = null;
    }
  });

  /** Levanta un server efímero que captura el envelope y responde canned. */
  async function start_mock(
    canned_result: Record<string, unknown> | null = null,
    error: Record<string, unknown> | null = null,
  ): Promise<string> {
    let base_url = "";
    const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks).toString("utf8");
      const rpc = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      captured = {
        rpc,
        headers: { ...(req.headers as Record<string, string>) },
      };
      const resp_body: Record<string, unknown> = { jsonrpc: "2.0", id: rpc.id ?? null };
      if (error !== null) {
        resp_body.error = error;
      } else {
        resp_body.result = canned_result ?? {};
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(resp_body));
    };
    http = await start_http_server(handler);
    base_url = http.base_url;
    return base_url;
  }

  it("send() POSTea message/send y devuelve la tarea wire deserializada", async () => {
    const canned = task_to_wire(
      create_a2a_task({
        task_id: "rt-1",
        state: "completed",
        message: a2a_message_from_text("done"),
      }),
    );
    const base_url = await start_mock(canned);
    const transport = new HTTPTransport();
    try {
      const task = create_a2a_task({
        task_id: "rt-1",
        message: a2a_message_from_text("hi"),
        requester: "x",
        target: "y",
      });
      const result = await transport.send(`${base_url}/a2a/v1/`, task);
      // El envelope RPC fue message/send.
      expect(captured.rpc.method).toBe("message/send");
      expect(captured.rpc.jsonrpc).toBe("2.0");
      expect(captured.rpc.id).toBe("rt-1");
      // params contienen el mensaje wire.
      expect("message" in (captured.rpc.params as Record<string, unknown>)).toBe(true);
      // El result es la tarea wire deserializada.
      expect(result.task_id).toBe("rt-1");
      expect(result.state).toBe("completed");
    } finally {
      await transport.close();
    }
  });

  it("get_status() POSTea tasks/get y devuelve un A2ATaskStatus", async () => {
    const canned = {
      id: "gs-1",
      status: { state: "working", message: null },
      artifacts: [],
    };
    const base_url = await start_mock(canned);
    const transport = new HTTPTransport();
    try {
      const status = await transport.get_status(`${base_url}/a2a/v1/`, "gs-1");
      expect(captured.rpc.method).toBe("tasks/get");
      expect(captured.rpc.params).toEqual({ id: "gs-1" });
      expect(status).not.toBeNull();
      expect(status?.task_id).toBe("gs-1");
      expect(status?.state).toBe("working");
    } finally {
      await transport.close();
    }
  });

  it("cancel() POSTea tasks/cancel y devuelve la tarea cancelada", async () => {
    const canned = task_to_wire(
      create_a2a_task({
        task_id: "cn-1",
        state: "canceled",
        message: a2a_message_from_text("bye"),
      }),
    );
    const base_url = await start_mock(canned);
    const transport = new HTTPTransport();
    try {
      const result = await transport.cancel(`${base_url}/a2a/v1/`, "cn-1");
      expect(captured.rpc.method).toBe("tasks/cancel");
      expect(captured.rpc.params).toEqual({ id: "cn-1" });
      expect(result).not.toBeNull();
      expect(result?.task_id).toBe("cn-1");
      expect(result?.state).toBe("canceled");
    } finally {
      await transport.close();
    }
  });

  it("discover() GET /.well-known/agent-card.json y devuelve la AgentCard", async () => {
    const wire_card = agent_card_to_wire(make_card());
    let seen_path = "";
    const handler = async (_req: IncomingMessage, res: ServerResponse): Promise<void> => {
      seen_path = _req.url ?? "";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(wire_card));
    };
    http = await start_http_server(handler);
    const transport = new HTTPTransport();
    try {
      const card = await transport.discover(http.base_url);
      expect(seen_path).toBe("/.well-known/agent-card.json");
      expect(card).not.toBeNull();
      expect(card?.name).toBe("wire-agent");
      expect(card?.endpoint).toBe("https://example.com/a2a");
    } finally {
      await transport.close();
    }
  });

  it("una respuesta de error JSON-RPC → tarea FAILED con error en metadata", async () => {
    const base_url = await start_mock(null, { code: -32602, message: "invalid params" });
    const transport = new HTTPTransport();
    try {
      const task = create_a2a_task({
        task_id: "err-1",
        message: a2a_message_from_text("hi"),
        requester: "x",
        target: "y",
      });
      const result = await transport.send(`${base_url}/a2a/v1/`, task);
      expect(result.state).toBe("failed");
      const error = result.metadata.error as Record<string, unknown>;
      expect(error.code).toBe(-32602);
    } finally {
      await transport.close();
    }
  });

  it("con token se envía el header Authorization: Bearer", async () => {
    const canned = task_to_wire(create_a2a_task({ task_id: "auth-1", state: "completed" }));
    const base_url = await start_mock(canned);
    const transport = new HTTPTransport();
    try {
      const task = create_a2a_task({
        task_id: "auth-1",
        message: a2a_message_from_text("hi"),
        requester: "x",
        target: "y",
      });
      await transport.send(`${base_url}/a2a/v1/`, task, { token: "secret-token" });
      expect(captured.headers.authorization).toBe("Bearer secret-token");
    } finally {
      await transport.close();
    }
  });

  it("health() reporta vivo antes de close() y cerrado después", async () => {
    const transport = new HTTPTransport();
    expect(await transport.health("https://example.com")).toBe(true);
    await transport.close();
    expect(await transport.health("https://example.com")).toBe(false);
  });

  it("un endpoint inexistente del InProcessTransport marca la tarea FAILED", async () => {
    // Espejo del comportamiento HTTP: endpoint desconocido → FAILED con
    // transport_error en metadata (muta la tarea, igual que en Python).
    const transport = new InProcessTransport();
    const task = create_a2a_task({ task_id: "t-x", message: a2a_message_from_text("hi") });
    const out = await transport.send("in-process://missing", task);
    expect(out.state).toBe("failed");
    expect(out.metadata.transport_error).toBe("unknown endpoint: in-process://missing");
    expect(transport.has_endpoint("in-process://missing")).toBe(false);
    expect(await transport.health("in-process://missing")).toBe(false);
  });
});
