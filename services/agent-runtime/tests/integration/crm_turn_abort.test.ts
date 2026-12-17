/**
 * 2026-12-14 — Turno ABORTADO (proveedor LLM caído / timeout):
 *
 *   1. Los timeouts hacia el CRM y hacia el proxy LLM se pueden subir por
 *      entorno (AGENT_CRM_TIMEOUT_MS / AGENT_LLM_TIMEOUT_MS) sin cambiar los
 *      defaults (10 s y 60 s).
 *   2. Un aborto deja rastro con la URL, el intento y los ms transcurridos.
 *   3. Política para el cliente cuando el turno se aborta: traspaso a humano
 *      con motivo `error` del catálogo del CRM (la conversación sale de la IA
 *      y queda «para humano»). El runtime NO inventa un mensaje para el
 *      cliente; tampoco entrega uno vacío.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { createHmac } from "node:crypto";
import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";
import type { MemoryManager } from "../../src/albra_seed/memory/manager.ts";
import type { ProviderRouter } from "../../src/albra_seed/providers/router.ts";
import { DevTokenAuthenticator } from "../../src/albra_seed/security/auth.ts";
import { start_api_server } from "../../src/albra_seed/api/server.ts";
import { register_crm_dispatch_route, type CrmBridge } from "../../src/albra_specialization/crm/bridge.ts";
import { register_crm_provider_router } from "../../src/albra_specialization/crm/llm_provider.ts";
import { crm_timeout_ms, llm_timeout_ms } from "../../src/albra_specialization/crm/timeouts.ts";
import { cleanup_runtime, make_runtime } from "../helpers.ts";
import { start_fake_crm, delivered_messages } from "../helpers/fake_crm.ts";

const TOKEN = "test-token-XYZ";
const HMAC_SECRET = "secreto-aborto";
const ORG = "org_abort_1";

let counter = 0;
function make_event() {
  counter += 1;
  return {
    event: "conversation.turn.received",
    event_id: `evt-a-${counter}`,
    conversation: { id: `conv-a-${counter}`, channel: "whatsapp", test: false },
    contact: { id: "contact-a-1", identity: "573001112233", name: "Camila", aiPaused: false },
    organization: { id: ORG, agentId: `org:${ORG}`, timezone: "America/Bogota", locale: "es-CO" },
    messageIds: [`msg-a-${counter}`],
    turn: { text: "Hola, ¿me pasas un asesor?", media: [], sinceLastReplyMs: 700 },
    capabilities: { booking: true, stageMoves: ["agendado"], windowOpenUntil: "2026-12-31T23:59:59Z" },
  };
}

interface Harness {
  runtime: Runtime;
  bridge: CrmBridge;
  fake: Awaited<ReturnType<typeof start_fake_crm>>;
  dispatch: (event: Record<string, unknown>) => Promise<{ status: number; json: Record<string, unknown> }>;
  warns: () => Array<{ event: string; fields: Record<string, unknown> }>;
  stop: () => Promise<void>;
}

async function make_harness(): Promise<Harness> {
  const runtime = await make_runtime({ dev_token: TOKEN });
  runtime.register(
    "authenticator",
    new DevTokenAuthenticator(TOKEN, {
      subject: "crm-gateway",
      roles: ["reviewer"],
      permissions: ["crm:dispatch", "execution:read:any", "approval:list", "approval:decide"],
    }),
  );
  const warns: Array<{ event: string; fields: Record<string, unknown> }> = [];
  vi.spyOn(runtime.logger, "warn").mockImplementation((event: string, fields?: Record<string, unknown>) => {
    warns.push({ event, fields: fields ?? {} });
  });
  const fake = await start_fake_crm({ delivery_mode: "ok" });
  register_crm_provider_router(runtime, { base_url: fake.base_url, api_key: "bot-key-abort" });
  let bridge: CrmBridge | null = null;
  const listening = await start_api_server(runtime, {
    install_dev_rules: true,
    port: 0,
    host: "127.0.0.1",
    register_routes: (router) => {
      bridge = register_crm_dispatch_route(router, runtime, {
        hmac_secret: HMAC_SECRET,
        bot_api: { base_url: fake.base_url, api_key: "bot-key-abort" },
        add_firewall_rule: true,
      });
    },
  });
  const base = `http://127.0.0.1:${listening.port}`;
  return {
    runtime,
    bridge: bridge!,
    fake,
    warns: () => warns,
    dispatch: async (event) => {
      const raw = JSON.stringify(event);
      const ts = String(Math.floor(Date.now() / 1000));
      const firma = createHmac("sha256", HMAC_SECRET)
        .update(Buffer.concat([Buffer.from(raw, "utf8"), Buffer.from(ts)]))
        .digest("hex");
      const res = await fetch(`${base}/crm/dispatch`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TOKEN}`,
          "x-signature": firma,
          "x-timestamp": ts,
          "x-org-id": ORG,
        },
        body: raw,
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    },
    stop: async () => {
      await listening.stop();
      await fake.stop();
      cleanup_runtime(runtime);
    },
  };
}

const creados: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (creados.length > 0) await creados.pop()!();
});

describe("timeouts por entorno (defaults intactos)", () => {
  const previo = { crm: process.env.AGENT_CRM_TIMEOUT_MS, llm: process.env.AGENT_LLM_TIMEOUT_MS };
  afterEach(() => {
    if (previo.crm === undefined) delete process.env.AGENT_CRM_TIMEOUT_MS;
    else process.env.AGENT_CRM_TIMEOUT_MS = previo.crm;
    if (previo.llm === undefined) delete process.env.AGENT_LLM_TIMEOUT_MS;
    else process.env.AGENT_LLM_TIMEOUT_MS = previo.llm;
  });

  it("sin variables: 10 s hacia el CRM y 60 s hacia el proxy LLM", () => {
    delete process.env.AGENT_CRM_TIMEOUT_MS;
    delete process.env.AGENT_LLM_TIMEOUT_MS;
    expect(crm_timeout_ms()).toBe(10_000);
    expect(llm_timeout_ms()).toBe(60_000);
  });

  it("AGENT_CRM_TIMEOUT_MS y AGENT_LLM_TIMEOUT_MS los suben", () => {
    process.env.AGENT_CRM_TIMEOUT_MS = "30000";
    process.env.AGENT_LLM_TIMEOUT_MS = "120000";
    expect(crm_timeout_ms()).toBe(30_000);
    expect(llm_timeout_ms()).toBe(120_000);
  });

  it("un valor explícito manda; un valor inválido no rompe: cae al default", () => {
    expect(crm_timeout_ms(1234)).toBe(1_234);
    process.env.AGENT_CRM_TIMEOUT_MS = "mil";
    expect(crm_timeout_ms()).toBe(10_000);
    process.env.AGENT_CRM_TIMEOUT_MS = "-5";
    expect(crm_timeout_ms()).toBe(10_000);
  });
});

describe("turno abortado: traspaso a humano, sin mensaje inventado", () => {
  it("si el proveedor LLM falla, la conversación pasa a humano con motivo `error`", async () => {
    const h = await make_harness();
    creados.push(h.stop);
    h.fake.set_llm_fail(true);

    const ev = make_event();
    const ack = await h.dispatch(ev);
    expect(ack.status).toBe(200);
    expect(ack.json.accepted).toBe(true);
    await h.bridge.pending_work();

    // El handoff se encola al fallar el turno; se espera a que llegue al fake
    // (pending_work() fotografía el conjunto de trabajo al llamarse).
    let handoff: (typeof h.fake.requests)[number] | undefined;
    const limite = Date.now() + 2_000;
    while (Date.now() < limite) {
      handoff = h.fake.requests.find((r) => r.method === "POST" && r.path === "/api/bot/handoff");
      if (handoff) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(handoff).toBeDefined();
    expect(handoff!.body).toMatchObject({ conversationId: ev.conversation.id, reason: "error" });
    // Al cliente no se le manda un mensaje inventado ni vacío.
    expect(delivered_messages(h.fake)).toHaveLength(0);

    // El rastro: el turno falló y el handoff se registró.
    expect(h.warns().some((w) => w.event === "crm.turn_abort_handoff" && w.fields["ok"] === true)).toBe(true);
    // 2026-12-15 — Antes de traspasar se reintentó UNA vez (el 500 es transitorio):
    // 2 llamadas al LLM, 1 reintento registrado, y ninguna entrega al cliente.
    const llm = h.fake.requests.filter(
      (r) => r.method === "POST" && r.path === "/api/bot/llm/chat/completions"
    );
    expect(llm.length).toBe(2);
    expect(h.warns().filter((w) => w.event === "crm.turn_retry")).toHaveLength(1);
  });

  it("un error transitorio que se arregla en el reintento NO traspasa", async () => {
    const h = await make_harness();
    creados.push(h.stop);
    h.fake.set_llm_fail_veces(1); // solo falla la primera llamada al proxy LLM

    const ev = make_event();
    const ack = await h.dispatch(ev);
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();

    const llm = h.fake.requests.filter(
      (r) => r.method === "POST" && r.path === "/api/bot/llm/chat/completions"
    );
    expect(llm.length).toBe(2); // falla + reintento
    expect(h.warns().filter((w) => w.event === "crm.turn_retry")).toHaveLength(1);
    // El reintento salió bien: respuesta entregada y SIN traspaso.
    expect(delivered_messages(h.fake)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 150));
    expect(h.fake.requests.some((r) => r.method === "POST" && r.path === "/api/bot/handoff")).toBe(false);
    expect(h.warns().some((w) => w.event === "crm.turn_abort_handoff")).toBe(false);
  });

  it("(a) si falla después de entregar el mensaje, NO reintenta ni duplica la respuesta y traspasa con motivo `error`", async () => {
    const h = await make_harness();
    creados.push(h.stop);
    const memory = h.runtime.get_component<MemoryManager>("memory");
    const writeOrig = memory.write.bind(memory);
    vi.spyOn(memory, "write").mockImplementation(async (entry) => {
      if ((entry.metadata as Record<string, unknown> | undefined)?.["phase"] === "dispatch_result") {
        throw new Error("timeout al persistir memoria");
      }
      return writeOrig(entry);
    });

    const ev = make_event();
    const ack = await h.dispatch(ev);
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();

    let handoff: (typeof h.fake.requests)[number] | undefined;
    const limite = Date.now() + 2_000;
    while (Date.now() < limite) {
      handoff = h.fake.requests.find((r) => r.method === "POST" && r.path === "/api/bot/handoff");
      if (handoff) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(handoff).toBeDefined();
    expect(handoff!.body).toMatchObject({ conversationId: ev.conversation.id, reason: "error" });
    expect(h.warns().filter((w) => w.event === "crm.turn_retry")).toHaveLength(0);
    expect(delivered_messages(h.fake)).toHaveLength(1);
  });

  it("(b) si falla después de ejecutar una herramienta con efecto, NO reintenta ni repite efectos y traspasa con motivo `error`", async () => {
    const h = await make_harness();
    creados.push(h.stop);
    h.fake.set_llm_script([
      {
        content: "",
        tool_calls: [
          {
            id: "tc_ficha_1",
            type: "function",
            function: {
              name: "guardar_ficha",
              arguments: JSON.stringify({ ficha: { nombre: "Camila" } }),
            },
          },
        ],
      },
    ]);
    const router = h.runtime.get_component<ProviderRouter>("provider_router");
    const completeOrig = router.complete.bind(router);
    let llmCalls = 0;
    vi.spyOn(router, "complete").mockImplementation(async (req) => {
      llmCalls += 1;
      if (llmCalls === 1) return completeOrig(req);
      throw new Error("timeout del proveedor LLM tras herramienta");
    });

    const ev = make_event();
    const ack = await h.dispatch(ev);
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();

    let handoff: (typeof h.fake.requests)[number] | undefined;
    const limite = Date.now() + 2_000;
    while (Date.now() < limite) {
      handoff = h.fake.requests.find((r) => r.method === "POST" && r.path === "/api/bot/handoff");
      if (handoff) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(handoff).toBeDefined();
    expect(handoff!.body).toMatchObject({ conversationId: ev.conversation.id, reason: "error" });
    expect(h.warns().filter((w) => w.event === "crm.turn_retry")).toHaveLength(0);
    expect(h.fake.requests.filter((r) => r.method === "PUT" && r.path === "/api/bot/ficha")).toHaveLength(1);
    expect(delivered_messages(h.fake)).toHaveLength(0);
  });

  it("(c) entrega ambigua: el CRM procesa el mensaje pero excede el timeout → 1 mensaje, 0 reintentos y traspaso con motivo `error`", async () => {
    const prevTimeout = process.env.AGENT_CRM_TIMEOUT_MS;
    process.env.AGENT_CRM_TIMEOUT_MS = "120";
    const origFetch = globalThis.fetch;
    const h = await make_harness();
    creados.push(async () => {
      vi.restoreAllMocks();
      if (prevTimeout === undefined) delete process.env.AGENT_CRM_TIMEOUT_MS;
      else process.env.AGENT_CRM_TIMEOUT_MS = prevTimeout;
      await h.stop();
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/bot/messages") && (init?.method ?? "GET").toUpperCase() === "POST") {
        // El CRM procesa el mensaje, pero la respuesta tarda más que el timeout del cliente.
        await origFetch(input, { ...init, signal: undefined });
        return await new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          const abortar = () => {
            const err = new Error("The operation was aborted");
            err.name = "AbortError";
            reject(err);
          };
          if (signal?.aborted) abortar();
          else signal?.addEventListener("abort", abortar, { once: true });
        });
      }
      return origFetch(input, init);
    });

    const ev = make_event();
    const ack = await h.dispatch(ev);
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();

    let handoff: (typeof h.fake.requests)[number] | undefined;
    const limite = Date.now() + 2_000;
    while (Date.now() < limite) {
      handoff = h.fake.requests.find((r) => r.method === "POST" && r.path === "/api/bot/handoff");
      if (handoff) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(handoff).toBeDefined();
    expect(handoff!.body).toMatchObject({ conversationId: ev.conversation.id, reason: "error" });
    expect(delivered_messages(h.fake)).toHaveLength(1);
    expect(h.warns().filter((w) => w.event === "crm.turn_retry")).toHaveLength(0);
  });
});
