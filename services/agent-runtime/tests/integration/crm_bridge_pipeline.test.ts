/**
 * Pipeline completo del puente de dispatch (fase 2) contra la semilla real:
 * 503 fail-closed -> 401 bearer -> 401 HMAC(rawBody+ts) -> 422 contrato ->
 * 403 tenant_mismatch -> 429 rate limit -> RBAC/firewall/HITL -> replay ->
 * memoria org -> ACK -> entrega vía bot API (409 no-op limpio incluido).
 */

import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";
import { DevTokenAuthenticator } from "../../src/albra_seed/security/auth.ts";
import { start_api_server } from "../../src/albra_seed/api/server.ts";
import { ActionFirewall } from "../../src/albra_seed/firewall/firewall.ts";
import { MemoryManager } from "../../src/albra_seed/memory/manager.ts";
import { AuditLog } from "../../src/albra_seed/audit/normal.ts";
import { cleanup_runtime, make_runtime } from "../helpers.ts";
import {
  register_crm_dispatch_route,
  verify_dispatch_signature,
  compute_dispatch_signature,
  type CrmBridge,
} from "../../src/albra_specialization/crm/bridge.ts";
import type { ConversationTurnReceived } from "../../src/albra_specialization/crm/contracts.ts";
import { SUPERSEDED_NOOP_CODES } from "../../src/albra_specialization/crm/contracts.ts";
import { register_crm_provider_router } from "../../src/albra_specialization/crm/llm_provider.ts";
import { register_crm_execution_result_route } from "../../src/albra_specialization/crm/execution_result.ts";
import { start_fake_crm, delivered_messages, type DeliveryMode } from "../helpers/fake_crm.ts";

const TOKEN = "test-token-XYZ";
const HMAC_SECRET = "shared-secret-fase2";
const BOT_KEY = "bot-api-key";
const ORG = "org_test_1";

// ------------------------------------------------------------------ helpers

let event_counter = 0;

function make_event(opts?: {
  org?: string;
  agent_id?: string;
  event_id?: string;
  conversation_id?: string;
  contact_id?: string;
  text?: string;
}): ConversationTurnReceived {
  const org = opts?.org ?? ORG;
  event_counter += 1;
  return {
    event: "conversation.turn.received",
    event_id: opts?.event_id ?? `evt-${event_counter}`,
    conversation: { id: opts?.conversation_id ?? "conv-1", channel: "whatsapp", test: false },
    contact: {
      id: opts?.contact_id ?? "contact-1",
      identity: "573001112233",
      name: "Camila",
      stage: "nuevo",
      aiPaused: false,
    },
    organization: {
      id: org,
      agentId: opts?.agent_id ?? `org:${org}`,
      timezone: "America/Bogota",
      locale: "es-CO",
    },
    messageIds: [`msg-${event_counter}`],
    turn: { text: opts?.text ?? "Hola, quiero agendar una cita", media: [], sinceLastReplyMs: 1200 },
    capabilities: { booking: true, stageMoves: ["agendado"], windowOpenUntil: "2026-01-01T00:00:00Z" },
  };
}

type SignOpts = { ts_offset_s?: number; signature?: string | null; ts?: string; org_header?: string | null };

function sign_headers(raw: string, secret: string, org: string, opts?: SignOpts): Record<string, string> {
  const ts = opts?.ts ?? String(Math.floor(Date.now() / 1000) + (opts?.ts_offset_s ?? 0));
  const signature =
    opts?.signature !== undefined ? opts.signature : compute_dispatch_signature(secret, Buffer.from(raw, "utf8"), ts);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signature !== null) headers["x-signature"] = signature;
  if (opts?.ts !== null && signature !== null) headers["x-timestamp"] = ts;
  if (opts?.org_header !== null) headers["x-org-id"] = opts?.org_header ?? org;
  return headers;
}

interface BridgeHarness {
  runtime: Runtime;
  base_url: string;
  bridge: CrmBridge;
  bot: Awaited<ReturnType<typeof start_fake_crm>>;
  stop_all: () => Promise<void>;
}

async function make_bridge_harness(opts?: {
  secret?: string | null;
  rate?: number;
  roles?: string[];
  permissions?: string[] | null;
  dev_rules?: boolean;
  add_firewall_rule?: boolean;
  bot_mode?: DeliveryMode;
}): Promise<BridgeHarness> {
  const runtime = await make_runtime({ dev_token: TOKEN });
  runtime.register(
    "authenticator",
    new DevTokenAuthenticator(TOKEN, {
      subject: "crm-gateway",
      roles: opts?.roles ?? ["reviewer"],
      permissions:
        opts?.permissions === null
          ? undefined
          : (opts?.permissions ??
            ["crm:dispatch", "execution:read", "execution:read:any", "approval:list", "approval:decide"]),
    }),
  );
  // Fake CRM: sirve /api/bot/profile + /api/bot/context + /api/bot/typing +
  // /api/bot/llm/chat/completions (texto plano por defecto) + /api/bot/messages.
  const bot = await start_fake_crm({ delivery_mode: opts?.bot_mode ?? "ok" });
  // Misma composición que serve_main.ts: LLM exclusivo del CRM (bot API).
  register_crm_provider_router(runtime, { base_url: bot.base_url, api_key: BOT_KEY });
  let bridge: CrmBridge | null = null;
  const listening = await start_api_server(runtime, {
    install_dev_rules: opts?.dev_rules ?? true,
    port: 0,
    host: "127.0.0.1",
    register_routes: (router) => {
      // Misma composición que install_crm_dispatch: EXECUTION_RESULT del CRM +
      // puente de dispatch.
      register_crm_execution_result_route(router, runtime);
      bridge = register_crm_dispatch_route(router, runtime, {
        hmac_secret: opts?.secret !== undefined ? opts.secret : HMAC_SECRET,
        rate_per_minute: opts?.rate,
        bot_api: { base_url: bot.base_url, api_key: BOT_KEY },
        add_firewall_rule: opts?.add_firewall_rule ?? true,
      });
    },
  });
  return {
    runtime,
    base_url: `http://127.0.0.1:${listening.port}`,
    bridge: bridge!,
    bot,
    stop_all: async () => {
      await listening.stop();
      await bot.stop();
      cleanup_runtime(runtime);
    },
  };
}

async function dispatch_call(
  base_url: string,
  event: ConversationTurnReceived,
  opts?: { token?: string | null; headers?: Record<string, string> },
): Promise<{ status: number; json: any; headers: Headers }> {
  const raw = JSON.stringify(event);
  const headers = { ...sign_headers(raw, HMAC_SECRET, event.organization.id), ...(opts?.headers ?? {}) };
  const headers_out: Record<string, string> = { ...headers };
  if (opts?.token !== null) headers_out["authorization"] = `Bearer ${opts?.token ?? TOKEN}`;
  const response = await fetch(`${base_url}/crm/dispatch`, {
    method: "POST",
    headers: headers_out,
    body: raw,
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json, headers: response.headers };
}

// -------------------------------------------------------------------- tests

const harnesses: BridgeHarness[] = [];

async function fresh(opts?: Parameters<typeof make_bridge_harness>[0]): Promise<BridgeHarness> {
  const harness = await make_bridge_harness(opts);
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop()!;
    await harness.stop_all();
  }
});

describe("Fase 2 — fail-closed y autenticación del puente", () => {
  it("503 service_unavailable SIN secreto HMAC, antes de procesar cualquier cosa", async () => {
    const h = await fresh({ secret: null });
    const event = make_event();
    const { status, json, headers } = await dispatch_call(h.base_url, event, { token: null });
    expect(status).toBe(503);
    expect(json.error.code).toBe("service_unavailable");
    expect(headers.get("cache-control")).toBe("no-store");
    expect(h.bot.requests.length).toBe(0);
  });

  it("401 unauthorized sin Bearer (con HMAC válido)", async () => {
    const h = await fresh();
    const { status, json } = await dispatch_call(h.base_url, make_event(), { token: null });
    expect(status).toBe(401);
    expect(json.error.code).toBe("unauthorized");
  });

  it("401 invalid_token con Bearer incorrecto", async () => {
    const h = await fresh();
    const { status, json } = await dispatch_call(h.base_url, make_event(), { token: "token-equivocado" });
    expect(status).toBe(401);
    expect(json.error.code).toBe("invalid_token");
  });

  it("401 sin headers X-Signature / X-Timestamp", async () => {
    const h = await fresh();
    const event = make_event();
    const raw = JSON.stringify(event);
    const headers = { "content-type": "application/json", "x-org-id": ORG };
    const response = await fetch(`${h.base_url}/crm/dispatch`, {
      method: "POST",
      headers: { ...headers, authorization: `Bearer ${TOKEN}` },
      body: raw,
    });
    const json = (await response.json()) as any;
    expect(response.status).toBe(401);
    expect(json.error.code).toBe("unauthorized");
  });

  it("401 con X-Timestamp inválido y con timestamp fuera de ±300s", async () => {
    const h = await fresh();
    const expired = make_event();
    const r1 = await dispatch_call(h.base_url, expired, {
      headers: sign_headers(JSON.stringify(expired), HMAC_SECRET, ORG, { ts_offset_s: -301 }),
    });
    expect(r1.status).toBe(401);
    expect(r1.json.error.message).toContain("±300");

    const bad_ts = make_event();
    const r2 = await dispatch_call(h.base_url, bad_ts, {
      headers: sign_headers(JSON.stringify(bad_ts), HMAC_SECRET, ORG, { ts: "no-es-numero" }),
    });
    expect(r2.status).toBe(401);
    expect(r2.json.error.message).toContain("X-Timestamp");
  });

  it("401 HMAC adulterado (firma de otro cuerpo) — error tipado, bot sin llamadas", async () => {
    const h = await fresh();
    const event = make_event();
    const raw = JSON.stringify(event);
    const other_signature = compute_dispatch_signature(
      HMAC_SECRET,
      Buffer.from('{"otro":"cuerpo"}', "utf8"),
      String(Math.floor(Date.now() / 1000)),
    );
    const { status, json } = await dispatch_call(h.base_url, event, {
      headers: sign_headers(raw, HMAC_SECRET, ORG, { signature: other_signature }),
    });
    expect(status).toBe(401);
    expect(json.error.code).toBe("unauthorized");
    expect(json.error.message).toContain("firma");
    expect(delivered_messages(h.bot).length).toBe(0);
  });

  it("verify_dispatch_signature: bytes crudos + ts (parity con el original)", () => {
    const raw = Buffer.from('{"a":1}', "utf8");
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = compute_dispatch_signature(HMAC_SECRET, raw, ts);
    expect(signature).toBe(createHmac("sha256", HMAC_SECRET).update(Buffer.concat([raw, Buffer.from(ts)])).digest("hex"));
    expect(verify_dispatch_signature(HMAC_SECRET, raw, signature.toUpperCase(), ts).ok).toBe(true);
    expect(verify_dispatch_signature(HMAC_SECRET, Buffer.from('{"a":2}', "utf8"), signature, ts).ok).toBe(false);
    expect(verify_dispatch_signature(HMAC_SECRET, raw, signature, String(Number(ts) + 400)).ok).toBe(false);
  });
});

describe("Fase 2 — contrato, tenant y rate limit", () => {
  it("422 validation_failed con payload que rompe el contrato (errores saneados)", async () => {
    const h = await fresh();
    const event = make_event();
    (event as Record<string, unknown>)["event"] = "evento.inventado";
    const { status, json } = await dispatch_call(h.base_url, event);
    expect(status).toBe(422);
    expect(json.error.code).toBe("validation_failed");
    expect(Array.isArray(json.error.details)).toBe(true);
    expect(json.error.details[0].loc).toEqual(["event"]);
    // Sanitizado: sin eco de valores enviados.
    expect(JSON.stringify(json.error.details)).not.toContain("evento.inventado");
  });

  it("403 tenant_mismatch cuando X-Org-Id no coincide con organization.id", async () => {
    const h = await fresh();
    const event = make_event();
    const raw = JSON.stringify(event);
    const { status, json } = await dispatch_call(h.base_url, event, {
      headers: { ...sign_headers(raw, HMAC_SECRET, ORG), "x-org-id": "org_otra" },
    });
    expect(status).toBe(403);
    expect(json.error.code).toBe("tenant_mismatch");
  });

  it("403 tenant_mismatch con agentId de OTRA organización (D-014)", async () => {
    const h = await fresh();
    const { status, json } = await dispatch_call(h.base_url, make_event({ agent_id: "org:org_otra" }));
    expect(status).toBe(403);
    expect(json.error.code).toBe("tenant_mismatch");
    expect(json.error.message).toContain("D-014");
  });

  it("422 validation_failed con agentId sin formato D-014 org:<id>", async () => {
    const h = await fresh();
    const { status, json } = await dispatch_call(h.base_url, make_event({ agent_id: "agente-sin-formato" }));
    expect(status).toBe(422);
    expect(json.error.code).toBe("validation_failed");
    // El rechazo ahora vive en el CONTRATO (espejo del AGENT_ID del CRM):
    // el detalle saneado apunta al campo y cita el formato D-014.
    expect(json.error.details[0].loc).toEqual(["organization", "agentId"]);
    expect(json.error.details[0].msg).toContain("org:<organizationId>");
  });

  it("403 unauthorized_scope sin grant crm:dispatch (default-deny)", async () => {
    const h = await fresh({ permissions: null });
    const { status, json } = await dispatch_call(h.base_url, make_event());
    expect(status).toBe(403);
    expect(json.error.code).toBe("unauthorized_scope");
    expect(json.error.message).toContain("crm:dispatch");
    expect(delivered_messages(h.bot).length).toBe(0);
  });

  it("429 rate_limited por organización con header Retry-After", async () => {
    const h = await fresh({ rate: 2 });
    const r1 = await dispatch_call(h.base_url, make_event());
    expect(r1.status).toBe(200);
    const r2 = await dispatch_call(h.base_url, make_event());
    expect(r2.status).toBe(200);
    const r3 = await dispatch_call(h.base_url, make_event());
    expect(r3.status).toBe(429);
    expect(r3.json.error.code).toBe("rate_limited");
    expect(Number(r3.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    // Otra organización NO comparte la ventana.
    const other = await dispatch_call(h.base_url, make_event({ org: "org_test_2" }));
    expect(other.status).toBe(200);
  });
});

describe("Fase 2 — firewall y HITL", () => {
  it("403 no_matching_rule sin regla de firewall para el dispatch (default-deny)", async () => {
    const h = await fresh({ dev_rules: false, add_firewall_rule: false });
    const { status, json } = await dispatch_call(h.base_url, make_event());
    expect(status).toBe(403);
    expect(json.error.code).toBe("no_matching_rule");
  });

  it("403 firewall_denied con kill switch activo", async () => {
    const h = await fresh({ dev_rules: false, add_firewall_rule: true });
    h.runtime.get_component<ActionFirewall>("firewall").kill_switch.activate("incidente de prueba");
    const { status, json } = await dispatch_call(h.base_url, make_event());
    expect(status).toBe(403);
    expect(json.error.code).toBe("firewall_denied");
    expect(json.error.details.reason).toContain("kill_switch_active");
  });

  it("202 approval_required + roundtrip HITL: aprobar -> replay del MISMO event_id ejecuta", async () => {
    const h = await fresh({ dev_rules: false, add_firewall_rule: false });
    h.runtime
      .get_component<ActionFirewall>("firewall")
      .add_rule({ id: "crm.hitl", action: "crm.dispatch", verdict: "require_hitl", priority: 10 });

    const event = make_event();
    const first = await dispatch_call(h.base_url, event);
    expect(first.status).toBe(202);
    expect(first.json.error.code).toBe("approval_required");
    const approval_id = first.json.error.details.approval_id as string;
    expect(approval_id).toBeTruthy();
    expect(first.json.error.details.stage).toBe("dispatch_firewall");

    // La solicitud aparece en /api/v1/approvals/pending (grant del gateway).
    const pending = await fetch(`${h.base_url}/api/v1/approvals/pending`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const pending_json = (await pending.json()) as any;
    expect(pending.status).toBe(200);
    expect(pending_json.approvals.some((a: { id: string }) => a.id === approval_id)).toBe(true);

    // Replay ANTES de decidir: mismo 202, misma aprobación (replay:true).
    const replay_202 = await dispatch_call(h.base_url, event);
    expect(replay_202.status).toBe(202);
    expect(replay_202.json.error.details.replay).toBe(true);
    expect(replay_202.json.error.details.approval_id).toBe(approval_id);

    // Aprobación humana + replay del mismo event_id -> ahora ejecuta.
    const decision = await fetch(`${h.base_url}/api/v1/approvals/${approval_id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ decision: "approved", decided_by: "humana-revisora", reason: "ok" }),
    });
    expect(decision.status).toBe(200);

    const second = await dispatch_call(h.base_url, event);
    expect(second.status).toBe(200);
    expect(second.json.accepted).toBe(true);
    expect(second.json.event_id).toBe(event.event_id);
    expect(second.json.execution_id).toBeTruthy();
    await h.bridge.pending_work();
    expect(delivered_messages(h.bot).length).toBe(1);
    expect(delivered_messages(h.bot)[0]!.body["dispatchId"]).toBe(event.event_id);
  });

  it("HITL rechazada: replay del mismo event_id -> no-op limpio dropped (terminal y estable)", async () => {
    const h = await fresh({ dev_rules: false, add_firewall_rule: false });
    h.runtime
      .get_component<ActionFirewall>("firewall")
      .add_rule({ id: "crm.hitl", action: "crm.dispatch", verdict: "require_hitl", priority: 10 });

    const event = make_event();
    const first = await dispatch_call(h.base_url, event);
    expect(first.status).toBe(202);
    const approval_id = first.json.error.details.approval_id as string;
    const decision = await fetch(`${h.base_url}/api/v1/approvals/${approval_id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ decision: "rejected", decided_by: "humana-revisora" }),
    });
    expect(decision.status).toBe(200);

    const replay = await dispatch_call(h.base_url, event);
    expect(replay.status).toBe(200);
    expect(replay.json.accepted).toBe(false);
    expect(replay.json.dropped).toBe(true);
    expect(replay.json.reason).toBe("approval_rejected");
    expect(h.bot.requests.length).toBe(0);

    // Terminal y estable: el replay posterior devuelve el mismo ACK del ledger.
    const replay2 = await dispatch_call(h.base_url, event);
    expect(replay2.status).toBe(200);
    expect(replay2.json.dropped).toBe(true);
    expect(replay2.json.replay).toBe(true);
  });
});

describe("Fase 2 — happy path: memoria org antes del ACK, entrega vía bot, EXECUTION_RESULT", () => {
  it("ACK 200 con execution_id; entrega a la API del bot con dispatchId + dropIfSuperseded; memoria org-scoped; replay sin re-ejecutar", async () => {
    const h = await fresh();
    const event = make_event();

    const ack = await dispatch_call(h.base_url, event);
    expect(ack.status).toBe(200);
    expect(ack.json.accepted).toBe(true);
    expect(ack.json.event_id).toBe(event.event_id);
    expect(ack.json.approvalRequired).toBe(false);
    expect(typeof ack.json.execution_id).toBe("string");

    await h.bridge.pending_work();

    // Entrega por la API del bot (NUNCA por la respuesta HTTP). La
    // hidratación también llamó al fake CRM (profile/context/typing/llm):
    // lo que se cuenta aquí son los MENSAJES al cliente.
    expect(delivered_messages(h.bot).length).toBe(1);
    const delivered = delivered_messages(h.bot)[0]!;
    expect(delivered.path).toBe("/api/bot/messages");
    expect(delivered.authorization).toBe(`Bearer ${BOT_KEY}`);
    expect(delivered.org_header).toBe(ORG);
    expect(delivered.body["conversationId"]).toBe(event.conversation.id);
    expect(delivered.body["dispatchId"]).toBe(event.event_id);
    expect(delivered.body["dropIfSuperseded"]).toBe(true);
    expect(typeof delivered.body["text"]).toBe("string");
    expect((delivered.body["text"] as string).length).toBeGreaterThan(0);

    // Memoria org-scoped: turno persistido ANTES del ACK + registro de
    // entrega. El loop del turno es el del executor (RECEIVE->HYDRATE->
    // REASON->RESPOND sobre run_external): 2 registros en total.
    const memory = h.runtime.get_component<MemoryManager>("memory");
    const org_records = await memory.recall({ org_id: ORG, limit: 50 });
    expect(org_records.length).toBeGreaterThanOrEqual(2);
    const turn_record = org_records.find((r) => r.metadata["phase"] === "dispatch_received");
    expect(turn_record).toBeDefined();
    expect(turn_record!.agent_id).toBe(`org:${ORG}`);
    expect(turn_record!.context_id).toBe(event.conversation.id);
    expect(turn_record!.user_id).toBe(event.contact.id);
    const content = JSON.parse(turn_record!.content) as Record<string, unknown>;
    expect(content["event_id"]).toBe(event.event_id);
    // Aislamiento T9: otra organización no ve NADA.
    expect((await memory.recall({ org_id: "org_otra", limit: 50 })).length).toBe(0);

    // EXECUTION_RESULT: GET /api/v1/execution/:id en la FORMA DEL CRM
    // (packages/contracts v1-api: executionId/status/steps[].tool) — es lo
    // que parsea services/agent-gateway/src/client.ts.
    const result = await fetch(`${h.base_url}/api/v1/execution/${ack.json.execution_id}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(result.status).toBe(200);
    const result_json = (await result.json()) as any;
    expect(result_json.executionId).toBe(ack.json.execution_id);
    expect(result_json.status).toBe("succeeded");
    const herramientas = result_json.steps.map((s: { tool: string }) => s.tool);
    expect(herramientas).toContain("RECEIVE");
    expect(herramientas).toContain("HYDRATE");
    expect(herramientas).toContain("RESPOND");

    // Auditoría: crm.dispatch (ACK) + crm.delivery (entrega).
    const audit = h.runtime.get_component<AuditLog>("audit_logger");
    const actions = audit.list({ org_id: ORG }).map((entry) => entry.action);
    expect(actions).toContain("crm.dispatch");
    expect(actions).toContain("crm.delivery");
    const delivery_entry = audit.list({ org_id: ORG }).find((entry) => entry.action === "crm.delivery");
    expect(delivery_entry!.outcome).toBe("allow");

    // Replay idempotente: mismo (org, conversation, event) -> mismo ACK, sin
    // re-ejecutar efectos (el bot recibe UNA sola llamada).
    const replay = await dispatch_call(h.base_url, event);
    expect(replay.status).toBe(200);
    expect(replay.json.accepted).toBe(true);
    expect(replay.json.replay).toBe(true);
    expect(replay.json.execution_id).toBe(ack.json.execution_id);
    await h.bridge.pending_work();
    expect(delivered_messages(h.bot).length).toBe(1);
  });

  it("409 dispatch_superado y ai_paused son no-ops limpios (dropped, sin error)", async () => {
    const h = await fresh({ bot_mode: "superseded" });
    const event = make_event();
    const ack = await dispatch_call(h.base_url, event);
    expect(ack.status).toBe(200);
    expect(ack.json.accepted).toBe(true);
    await h.bridge.pending_work();

    const memory = h.runtime.get_component<MemoryManager>("memory");
    const records = await memory.recall({ org_id: ORG, limit: 50 });
    const delivery_record = records.find((r) => r.metadata["phase"] === "dispatch_result");
    expect(delivery_record).toBeDefined();
    const delivery = delivery_record!.metadata["delivery"] as Record<string, unknown>;
    expect(delivery["delivered"]).toBe(false);
    expect(delivery["dropped"]).toBe(true);
    expect(delivery["no_op"]).toBe(true);
    expect(delivery["reason"]).toBe("dispatch_superado");

    const audit = h.runtime.get_component<AuditLog>("audit_logger");
    const delivery_entry = audit.list({ org_id: ORG }).find((entry) => entry.action === "crm.delivery");
    expect(delivery_entry!.outcome).toBe("info");
  });

  it("409 ai_paused (segundo código de no-op limpio del contrato)", async () => {
    const h = await fresh({ bot_mode: "ai_paused" });
    const ack = await dispatch_call(h.base_url, make_event());
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();
    const memory = h.runtime.get_component<MemoryManager>("memory");
    const records = await memory.recall({ org_id: ORG, limit: 50 });
    const delivery_record = records.find((r) => r.metadata["phase"] === "dispatch_result");
    expect((delivery_record!.metadata["delivery"] as Record<string, unknown>)["reason"]).toBe(
      SUPERSEDED_NOOP_CODES[1],
    );
  });

  it("bot API caído (500): reintentos y outcome honesto sin fingir entrega", async () => {
    const h = await fresh({ bot_mode: "server_error" });
    const ack = await dispatch_call(h.base_url, make_event());
    expect(ack.status).toBe(200); // el ACK no depende de la entrega
    await h.bridge.pending_work();
    expect(delivered_messages(h.bot).length).toBeGreaterThanOrEqual(2); // reintentó
    const memory = h.runtime.get_component<MemoryManager>("memory");
    const records = await memory.recall({ org_id: ORG, limit: 50 });
    const delivery_record = records.find((r) => r.metadata["phase"] === "dispatch_result");
    const delivery = delivery_record!.metadata["delivery"] as Record<string, unknown>;
    expect(delivery["delivered"]).toBe(false);
    expect(delivery["dropped"]).toBe(false);
    expect(String(delivery["reason"])).toContain("bot_api_server_error_500");
    const audit = h.runtime.get_component<AuditLog>("audit_logger");
    const delivery_entry = audit.list({ org_id: ORG }).find((entry) => entry.action === "crm.delivery");
    expect(delivery_entry!.outcome).toBe("error");
  }, 15000);

  it("modo dry (sin bot API) en development: turno corre, entrega registrada como no-op seco", async () => {
    const runtime = await make_runtime({ dev_token: TOKEN });
    runtime.register(
      "authenticator",
      new DevTokenAuthenticator(TOKEN, {
        subject: "crm-gateway",
        roles: ["reviewer"],
        permissions: ["crm:dispatch", "execution:read"],
      }),
    );
    let bridge: CrmBridge | null = null;
    const listening = await start_api_server(runtime, {
      install_dev_rules: true,
      port: 0,
      host: "127.0.0.1",
      register_routes: (router) => {
        bridge = register_crm_dispatch_route(router, runtime, {
          hmac_secret: HMAC_SECRET,
          bot_api: null,
        });
      },
    });
    const base_url = `http://127.0.0.1:${listening.port}`;
    try {
      const event = make_event();
      const ack = await dispatch_call(base_url, event);
      expect(ack.status).toBe(200);
      await bridge!.pending_work();
      const memory = runtime.get_component<MemoryManager>("memory");
      const records = await memory.recall({ org_id: ORG, limit: 50 });
      const delivery_record = records.find((r) => r.metadata["phase"] === "dispatch_result");
      const delivery = delivery_record!.metadata["delivery"] as Record<string, unknown>;
      expect(delivery["dry"]).toBe(true);
      expect(delivery["reason"]).toBe("bot_api_not_configured");
    } finally {
      await listening.stop();
      cleanup_runtime(runtime);
    }
  });
});
