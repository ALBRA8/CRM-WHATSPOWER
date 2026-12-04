/**
 * Turno completo hidratado (fase 3) — el TurnExecutor conectado EXCLUSIVAMENTE
 * al CRM:
 *
 *   GET  /api/bot/profile        (caché TTL 30 s por org; llm: null => aborta)
 *   GET  /api/bot/context?conversationId=...   (NUNCA por identity: Laboratorio)
 *   POST /api/bot/typing         (best-effort)
 *   POST /api/bot/llm/chat/completions   (model = profile.llm.model, con tools)
 *   PUT  /api/bot/ficha | POST /api/bot/stage | POST /api/bot/handoff |
 *   GET  /api/bot/availability | POST /api/bot/bookings   (herramientas)
 *   POST /api/bot/messages       (dispatchId + dropIfSuperseded; 409 = no-op)
 *
 * Gates ANTES de pensar: humano activo (aiEnabled=false / handoff /
 * humanActive) o aiPaused => no-op limpio sin llamar al LLM ni entregar.
 */

import { describe, expect, it } from "vitest";

import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";
import { DevTokenAuthenticator } from "../../src/albra_seed/security/auth.ts";
import { start_api_server } from "../../src/albra_seed/api/server.ts";
import { register_crm_dispatch_route, type CrmBridge } from "../../src/albra_specialization/crm/bridge.ts";
import { register_crm_execution_result_route } from "../../src/albra_specialization/crm/execution_result.ts";
import { register_crm_provider_router } from "../../src/albra_specialization/crm/llm_provider.ts";
import { MemoryManager } from "../../src/albra_seed/memory/manager.ts";
import { cleanup_runtime, make_runtime } from "../helpers.ts";
import { start_fake_crm, delivered_messages, fake_profile, type FakeCrmRequest } from "../helpers/fake_crm.ts";
import { PROFILE_SIN_LLM_TTL_MS } from "../../src/albra_specialization/crm/bot_client.ts";

const TOKEN = "test-token-XYZ";
const HMAC_SECRET = "secreto-hidratacion";
const ORG = "org_hydr_1";

let counter = 0;

function make_event(opts?: { text?: string; conversation_id?: string; test?: boolean; contact_ai_paused?: boolean }) {
  counter += 1;
  return {
    event: "conversation.turn.received",
    event_id: `evt-h-${counter}`,
    conversation: { id: opts?.conversation_id ?? `conv-h-${counter}`, channel: "whatsapp", test: opts?.test ?? false },
    contact: {
      id: "contact-h-1",
      identity: "573001112233",
      name: "Camila",
      aiPaused: opts?.contact_ai_paused ?? false,
    },
    organization: { id: ORG, agentId: `org:${ORG}`, timezone: "America/Bogota", locale: "es-CO" },
    messageIds: [`msg-h-${counter}`],
    turn: { text: opts?.text ?? "Hola, ¿qué planes hay para mañana?", media: [], sinceLastReplyMs: 700 },
    capabilities: { booking: true, stageMoves: ["agendado"], windowOpenUntil: "2026-12-31T23:59:59Z" },
  };
}

interface Harness {
  runtime: Runtime;
  bridge: CrmBridge;
  fake: Awaited<ReturnType<typeof start_fake_crm>>;
  dispatch: (event: Record<string, unknown>) => Promise<{ status: number; json: Record<string, unknown> }>;
  llm_calls: () => FakeCrmRequest[];
  mensajes: () => FakeCrmRequest[];
  stop: () => Promise<void>;
}

async function make_harness(fake_opts?: Parameters<typeof start_fake_crm>[0]): Promise<Harness> {
  const runtime = await make_runtime({ dev_token: TOKEN });
  runtime.register(
    "authenticator",
    new DevTokenAuthenticator(TOKEN, {
      subject: "crm-gateway",
      roles: ["reviewer"],
      permissions: ["crm:dispatch", "execution:read:any", "approval:list", "approval:decide"],
    }),
  );
  const fake = await start_fake_crm({ delivery_mode: "ok", ...(fake_opts ?? {}) });
  // Misma composición que serve_main.ts: el ÚNICO LLM es el proxy del CRM.
  register_crm_provider_router(runtime, { base_url: fake.base_url, api_key: "bot-key-hydr" });
  let bridge: CrmBridge | null = null;
  const listening = await start_api_server(runtime, {
    install_dev_rules: true,
    port: 0,
    host: "127.0.0.1",
    register_routes: (router) => {
      register_crm_execution_result_route(router, runtime);
      bridge = register_crm_dispatch_route(router, runtime, {
        hmac_secret: HMAC_SECRET,
        bot_api: { base_url: fake.base_url, api_key: "bot-key-hydr" },
        add_firewall_rule: true,
      });
    },
  });
  const base = `http://127.0.0.1:${listening.port}`;
  return {
    runtime,
    bridge: bridge!,
    fake,
    dispatch: async (event) => {
      const { createHmac } = await import("node:crypto");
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
    llm_calls: () => fake.requests.filter((r) => r.method === "POST" && r.path === "/api/bot/llm/chat/completions"),
    mensajes: () => delivered_messages(fake),
    stop: async () => {
      await listening.stop();
      await fake.stop();
      cleanup_runtime(runtime);
    },
  };
}

const harnesses: Harness[] = [];
async function fresh(opts?: Parameters<typeof start_fake_crm>[0]): Promise<Harness> {
  const h = await make_harness(opts);
  harnesses.push(h);
  return h;
}

describe("Turno hidratado: profile + context + LLM por el CRM + herramientas + entrega", () => {
  it("turno con tool-calls: ficha + etapa (permitida) + respuesta final por messages", async () => {
    const h = await fresh();
    h.fake.set_llm_script([
      {
        tool_calls: [
          { id: "call-1", type: "function", function: { name: "guardar_ficha", arguments: '{"ficha":{"presupuesto":"500 USD"}}' } },
          { id: "call-2", type: "function", function: { name: "mover_etapa", arguments: '{"stage":"agendado"}' } },
        ],
      },
      { content: "Listo Camila, te agendé para revisar el plan. ¿Te sirve mañana a las 10?" },
    ]);

    const event = make_event();
    const ack = await h.dispatch(event);
    expect(ack.status).toBe(200);
    expect(ack.json.accepted).toBe(true);
    await h.bridge.pending_work();

    // ---- Hidratación ------------------------------------------------------
    const profile_call = h.fake.requests.find((r) => r.method === "GET" && r.path === "/api/bot/profile");
    expect(profile_call).toBeDefined();
    expect(profile_call!.authorization).toBe("Bearer bot-key-hydr");
    expect(profile_call!.org_header).toBe(ORG);

    const context_call = h.fake.requests.find((r) => r.method === "GET" && r.path.startsWith("/api/bot/context"));
    expect(context_call).toBeDefined();
    // OBLIGATORIO conversationId (NUNCA identity): el Laboratorio queda incluido.
    expect(context_call!.path).toBe(`/api/bot/context?conversationId=${event.conversation.id}`);
    expect(context_call!.path).not.toContain("identity=");

    // ---- Escribiendo… (best-effort) ---------------------------------------
    expect(h.fake.requests.some((r) => r.method === "POST" && r.path === "/api/bot/typing")).toBe(true);

    // ---- LLM por el proxy del CRM ------------------------------------------
    const llm = h.llm_calls();
    expect(llm.length).toBe(2);
    expect(llm[0]!.authorization).toBe("Bearer bot-key-hydr");
    expect(llm[0]!.org_header).toBe(ORG);
    const cuerpo1 = llm[0]!.body as { model?: string; tools?: { function: { name: string } }[]; messages?: { role: string; content: string }[] };
    expect(cuerpo1.model).toBe("crm-test-model");
    const nombres = (cuerpo1.tools ?? []).map((t) => t.function.name);
    expect(nombres).toContain("guardar_ficha");
    expect(nombres).toContain("mover_etapa");
    expect(nombres).toContain("consultar_disponibilidad");
    expect(nombres).toContain("agendar_cita");
    expect(nombres).toContain("escalar_humano"); // SIEMPRE activa
    const system = (cuerpo1.messages ?? []).find((m) => m.role === "system");
    expect(system?.content).toContain("Sofía"); // perfil del negocio
    expect(system?.content).toContain("plan básico"); // kb
    // La 2ª llamada trae los mensajes de herramienta (role "tool").
    const cuerpo2 = llm[1]!.body as { messages?: { role: string; tool_call_id?: string }[] };
    const tool_msgs = (cuerpo2.messages ?? []).filter((m) => m.role === "tool");
    expect(tool_msgs.map((m) => m.tool_call_id)).toEqual(["call-1", "call-2"]);

    // ---- Herramientas ejecutadas contra el CRM ------------------------------
    const ficha = h.fake.requests.find((r) => r.method === "PUT" && r.path === "/api/bot/ficha");
    expect(ficha).toBeDefined();
    expect(ficha!.body).toEqual({ conversationId: event.conversation.id, ficha: { presupuesto: "500 USD" } });
    const stage = h.fake.requests.find((r) => r.method === "POST" && r.path === "/api/bot/stage");
    expect(stage).toBeDefined();
    // Contrato del CRM (038): { conversationId, stage } — la etapa validada
    // contra lead.nextStages del contexto, y la llamada va POR CONVERSACIÓN.
    expect(stage!.body).toEqual({ conversationId: event.conversation.id, stage: "agendado" });

    // ---- Entrega final ------------------------------------------------------
    const mensajes = h.mensajes();
    expect(mensajes.length).toBe(1);
    expect(mensajes[0]!.body["conversationId"]).toBe(event.conversation.id);
    expect(mensajes[0]!.body["dispatchId"]).toBe(event.event_id);
    expect(mensajes[0]!.body["dropIfSuperseded"]).toBe(true);
    expect(mensajes[0]!.body["text"]).toContain("te agendé");
  }, 20_000);

  it("mover_etapa con etapa NO permitida: error para el modelo, stage jamás se llama, turno entrega igual", async () => {
    const h = await fresh({ next_stages: ["agendado"] });
    h.fake.set_llm_script([
      { tool_calls: [{ id: "call-x", type: "function", function: { name: "mover_etapa", arguments: '{"stage":"ganado"}' } }] },
      { content: "Aún no puedo marcar eso; sigue en negociación. ¿Te ayudo con la cita?" },
    ]);
    const event = make_event();
    const ack = await h.dispatch(event);
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();

    // La etapa prohibida NO llegó al CRM (validación local contra nextStages).
    expect(h.fake.requests.some((r) => r.method === "POST" && r.path === "/api/bot/stage")).toBe(false);
    // El modelo recibió el error tipado y cerró con texto.
    const llm = h.llm_calls();
    const cuerpo2 = llm[1]!.body as { messages?: { role: string; content: string }[] };
    const tool_result = (cuerpo2.messages ?? []).find((m) => m.role === "tool");
    expect(tool_result?.content).toContain("no permitida");
    expect(h.mensajes().length).toBe(1);
  }, 20_000);

  it("gates ANTES de pensar: humano activo (aiEnabled=false+handoff) o aiPaused => no-op sin LLM ni entrega", async () => {
    // humano activo (contexto)
    const h1 = await fresh({ ai_enabled: false });
    const ack1 = await h1.dispatch(make_event());
    expect(ack1.status).toBe(200); // el dispatch se acepta; el turno es no-op
    await h1.bridge.pending_work();
    expect(h1.llm_calls().length).toBe(0);
    expect(h1.mensajes().length).toBe(0);
    expect(h1.fake.requests.some((r) => r.method === "POST" && r.path === "/api/bot/typing")).toBe(false);

    // humano activo (campo defensivo humanActive)
    const h2 = await fresh({ human_active: true });
    await h2.dispatch(make_event());
    await h2.bridge.pending_work();
    expect(h2.llm_calls().length).toBe(0);
    expect(h2.mensajes().length).toBe(0);

    // IA en pausa para el contacto (contexto)
    const h3 = await fresh({ contact_ai_paused: true });
    await h3.dispatch(make_event());
    await h3.bridge.pending_work();
    expect(h3.llm_calls().length).toBe(0);
    expect(h3.mensajes().length).toBe(0);

    // IA en pausa en el EVENTO firmado (sin depender del contexto)
    const h4 = await fresh();
    await h4.dispatch(make_event({ contact_ai_paused: true }));
    await h4.bridge.pending_work();
    expect(h4.llm_calls().length).toBe(0);
    expect(h4.mensajes().length).toBe(0);
  }, 30_000);

  it("perfil con llm: null (sin llave de IA) => aborta limpio: ni contexto ni LLM ni entrega", async () => {
    const h = await fresh({ llm_null: true });
    const ack = await h.dispatch(make_event());
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();
    expect(h.fake.requests.some((r) => r.method === "GET" && r.path.startsWith("/api/bot/context"))).toBe(false);
    expect(h.llm_calls().length).toBe(0);
    expect(h.mensajes().length).toBe(0);
    // Outcome honesto en memoria: el turno quedó registrado como abortado.
    const memory = h.runtime.get_component<MemoryManager>("memory");
    const records = await memory.recall({ org_id: ORG, limit: 50 });
    const delivery = records.find((r) => r.metadata["phase"] === "dispatch_result");
    expect((delivery!.metadata["delivery"] as Record<string, unknown>)["reason"]).toBe("llm_not_configured");
  }, 30_000);

  it("la llave de IA recién configurada se usa EN SECONDS (el estado sin llave no se cachea 30 s)", async () => {
    const h = await fresh({ llm_null: true });
    // Turno 1: sin llave, aborta limpio y CACHA ese estado.
    await h.dispatch(make_event());
    await h.bridge.pending_work();
    expect(h.llm_calls().length).toBe(0);

    // El dueño configura la llave (el fake CRM pasa a publicar llm).
    h.fake.set_profile(fake_profile({}));
    // Antes del TTL corto el estado sigue cacheado; tras él, el turno usa la llave.
    await new Promise((resolve) => setTimeout(resolve, PROFILE_SIN_LLM_TTL_MS + 1_000));
    const ack2 = await h.dispatch(make_event());
    expect(ack2.status).toBe(200);
    await h.bridge.pending_work();
    expect(h.llm_calls().length).toBeGreaterThan(0);
    expect(h.mensajes().length).toBe(1);
  }, 30_000);

  it("turno del Laboratorio (conversation.test=true): hidratación por conversationId y entrega normal", async () => {
    const h = await fresh();
    h.fake.set_llm_script([{ content: "Respuesta simulada del Laboratorio" }]);
    const event = make_event({ test: true });
    const ack = await h.dispatch(event);
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();

    const context_call = h.fake.requests.find((r) => r.method === "GET" && r.path.startsWith("/api/bot/context"));
    expect(context_call!.path).toBe(`/api/bot/context?conversationId=${event.conversation.id}`);
    const mensajes = h.mensajes();
    expect(mensajes.length).toBe(1);
    expect(mensajes[0]!.body["text"]).toBe("Respuesta simulada del Laboratorio");
    // El CRM decide qué hacer con un turno de Laboratorio; el runtime NO toca
    // el canal (sólo entrega por la bot API).
  }, 20_000);

  it("409 dispatch_superado en la entrega => no-op limpio (dropped, sin error)", async () => {
    const h = await fresh({ delivery_mode: "superseded" });
    const ack = await h.dispatch(make_event());
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();
    expect(h.mensajes().length).toBe(1); // se intentó UNA vez (409 no reintenta)
    const memory = h.runtime.get_component<MemoryManager>("memory");
    const records = await memory.recall({ org_id: ORG, limit: 50 });
    const delivery = records.find((r) => r.metadata["phase"] === "dispatch_result");
    const outcome = delivery!.metadata["delivery"] as Record<string, unknown>;
    expect(outcome["dropped"]).toBe(true);
    expect(outcome["no_op"]).toBe(true);
    expect(outcome["reason"]).toBe("dispatch_superado");
  }, 20_000);

  it("límite del bucle: 6 iteraciones con tool-calls => cierre SIN herramientas (tool_choice none)", async () => {
    const h = await fresh();
    const loop_call = { id: "c", type: "function" as const, function: { name: "escalar_humano", arguments: '{"reason":"bucle"}' } };
    h.fake.set_llm_script([
      { tool_calls: [{ ...loop_call, id: "c1" }] },
      { tool_calls: [{ ...loop_call, id: "c2" }] },
      { tool_calls: [{ ...loop_call, id: "c3" }] },
      { tool_calls: [{ ...loop_call, id: "c4" }] },
      { tool_calls: [{ ...loop_call, id: "c5" }] },
      { tool_calls: [{ ...loop_call, id: "c6" }] },
      // La 7ª llamada la hace el executor con tool_choice "none".
      { content: "Te paso con una persona del equipo." },
    ]);
    const ack = await h.dispatch(make_event());
    expect(ack.status).toBe(200);
    await h.bridge.pending_work();

    const llm = h.llm_calls();
    expect(llm.length).toBe(7);
    // El cierre va SIN herramientas: el modelo ya no puede pedir más calls
    // (el wire no incluye ni tools ni tool_choice sin catálogo).
    const ultimo = llm[6]!.body as { tools?: unknown; tool_choice?: unknown };
    expect(ultimo.tools).toBeUndefined();
    expect(ultimo.tool_choice).toBeUndefined();
    // escalar_humano se ejecutó 6 veces contra el CRM (best-effort del modelo).
    const handoffs = h.fake.requests.filter((r) => r.method === "POST" && r.path === "/api/bot/handoff");
    expect(handoffs.length).toBe(6);
    expect(h.mensajes().length).toBe(1);
  }, 20_000);
});
