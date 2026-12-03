/**
 * Autenticación endurecida del puente — `AGENT_API_KEY` timing-safe en
 * development Y production, con el CLIENTE REAL del gateway del CRM
 * (`services/agent-gateway/src/client.ts`) como emisor:
 *
 *   POST /crm/dispatch                     Bearer + HMAC(body+ts) -> ACK
 *   GET  /api/v1/health                    público
 *   GET  /api/v1/approvals/pending         Bearer (HITL visible en el CRM)
 *   POST /api/v1/approvals/:id/decision    Bearer (decisión humana)
 *   GET  /api/v1/execution/:id             Bearer (EXECUTION_RESULT)
 *
 * Fail-closed: en production sin `AGENT_API_KEY` (sin autenticador) el
 * dispatch responde 503; el `dev_token` de la semilla NO vale en production
 * y, en development, sólo como fallback sin `AGENT_API_KEY`.
 */

import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";
import { start_api_server } from "../../src/albra_seed/api/server.ts";
import { SharedSecretAuthenticator } from "../../src/albra_specialization/crm/auth.ts";
import { register_crm_dispatch_route, type CrmBridge } from "../../src/albra_specialization/crm/bridge.ts";
import { register_crm_execution_result_route } from "../../src/albra_specialization/crm/execution_result.ts";
import { register_crm_provider_router } from "../../src/albra_specialization/crm/llm_provider.ts";
import { cleanup_runtime, make_runtime } from "../helpers.ts";
import { start_fake_crm, delivered_messages, type FakeCrmOptions } from "../helpers/fake_crm.ts";
import { AgentGateway } from "../../../../services/agent-gateway/src/client.ts";

const AGENT_API_KEY = "agente-api-key-e2e-0001";
const HMAC_SECRET = "secreto-hmac-puente-e2e";
const ORG = "org_auth_1";

interface Harness {
  runtime: Runtime;
  gateway: AgentGateway;
  bridge: CrmBridge;
  fake: Awaited<ReturnType<typeof start_fake_crm>>;
  stop: () => Promise<void>;
}

/**
 * Puente con la MISMA composición que `serve_main.ts`: SharedSecret
 * (AGENT_API_KEY) o sin autenticador, firewall rule del dispatch y fake CRM
 * como bot API. `production` se simula con `environment: "production"`.
 */
async function make_harness(opts?: {
  environment?: "development" | "production";
  register_auth?: boolean;
  use_dev_token_authenticator?: boolean;
  bot_api?: boolean;
  fake?: FakeCrmOptions;
}): Promise<Harness> {
  const environment = opts?.environment ?? "production";
  const runtime = await make_runtime({
    environment,
    dev_token: environment === "production" ? "dev-token-no-vale-en-prod-0001" : "dev-token-de-fallback",
  });
  if (opts?.register_auth !== false && opts?.use_dev_token_authenticator) {
    const { DevTokenAuthenticator } = await import("../../src/albra_seed/security/auth.ts");
    runtime.register(
      "authenticator",
      new DevTokenAuthenticator("dev-token-de-fallback", {
        subject: "crm-gateway",
        roles: ["reviewer"],
        permissions: ["crm:dispatch", "execution:read:any", "approval:list", "approval:decide"],
      }),
    );
  } else if (opts?.register_auth !== false) {
    runtime.register("authenticator", new SharedSecretAuthenticator(AGENT_API_KEY));
  } else {
    // Production sin AGENT_API_KEY: SIN autenticador (serve_main no registra).
  }

  const fake = await start_fake_crm({ delivery_mode: "ok", ...(opts?.fake ?? {}) });
  // Misma composición que serve_main.ts: LLM exclusivo del CRM cuando hay bot API.
  register_crm_provider_router(
    runtime,
    opts?.bot_api === false ? null : { base_url: fake.base_url, api_key: "bot-key-crm" },
  );
  let bridge: CrmBridge | null = null;
  const listening = await start_api_server(runtime, {
    // install_dev_rules SOLO development (igual que serve_main.ts).
    install_dev_rules: environment === "development",
    port: 0,
    host: "127.0.0.1",
    register_routes: (router) => {
      // Misma composición que install_crm_dispatch: EXECUTION_RESULT en la
      // forma del CRM + puente de dispatch.
      register_crm_execution_result_route(router, runtime);
      bridge = register_crm_dispatch_route(router, runtime, {
        hmac_secret: HMAC_SECRET,
        bot_api: opts?.bot_api === false ? null : { base_url: fake.base_url, api_key: "bot-key-crm" },
        // La especialización instala SU regla (serve_main.ts: true).
        add_firewall_rule: true,
      });
    },
  });

  const gateway = new AgentGateway({
    dispatchUrl: `http://127.0.0.1:${listening.port}/crm/dispatch`,
    apiUrl: `http://127.0.0.1:${listening.port}`,
    apiKey: AGENT_API_KEY,
    signingSecret: HMAC_SECRET,
    organizationId: ORG,
    timeoutMs: 5_000,
    maxRetries: 0,
  });

  return {
    runtime,
    gateway,
    bridge: bridge!,
    fake,
    stop: async () => {
      await listening.stop();
      await fake.stop();
      cleanup_runtime(runtime);
    },
  };
}

function valid_event(event_id: string): Record<string, unknown> {
  return {
    event: "conversation.turn.received",
    event_id,
    conversation: { id: `conv-${event_id}`, channel: "whatsapp", test: false },
    contact: { id: "contact-9", identity: "573001112233", name: "Camila", aiPaused: false },
    organization: { id: ORG, agentId: `org:${ORG}`, timezone: "America/Bogota", locale: "es-CO" },
    messageIds: [`msg-${event_id}`],
    turn: { text: "¿Tienen cita mañana?", media: [], sinceLastReplyMs: 800 },
    capabilities: { booking: true, stageMoves: ["agendado"], windowOpenUntil: "2026-12-31T23:59:59Z" },
  };
}

const harnesses: Harness[] = [];
async function fresh(opts?: Parameters<typeof make_harness>[0]): Promise<Harness> {
  const h = await make_harness(opts);
  harnesses.push(h);
  return h;
}

describe("Autenticación del puente con el cliente REAL del gateway (AGENT_API_KEY)", () => {
  it("production: dispatch firmado (Bearer AGENT_API_KEY + HMAC) -> ACK + entrega vía bot API", async () => {
    const h = await fresh({ environment: "production" });
    const result = await h.gateway.dispatch(valid_event("evt-auth-1") as never, "req-auth-1");
    expect(result.ok, JSON.stringify(result.error ?? {})).toBe(true);
    expect(result.status).toBe(200);
    expect(result.data?.accepted).toBe(true);
    await h.bridge.pending_work();
    const mensajes = delivered_messages(h.fake);
    expect(mensajes.length).toBe(1);
    expect(mensajes[0]!.authorization).toBe("Bearer bot-key-crm");
    expect(mensajes[0]!.org_header).toBe(ORG);
    expect(mensajes[0]!.body["dispatchId"]).toBe("evt-auth-1");
    expect(mensajes[0]!.body["dropIfSuperseded"]).toBe(true);
  }, 20_000);

  it("production: Bearer equivocado -> 401 tipado por el cliente (el token dev NO vale)", async () => {
    const h = await fresh({ environment: "production" });
    const mal = new AgentGateway({
      dispatchUrl: `${h.gateway["cfg"].dispatchUrl}`,
      apiUrl: h.gateway["cfg"].apiUrl,
      apiKey: "bearer-equivocado-0001",
      signingSecret: HMAC_SECRET,
      organizationId: ORG,
      timeoutMs: 5_000,
      maxRetries: 0,
    });
    const result = await mal.dispatch(valid_event("evt-auth-2") as never, "req-auth-2");
    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    // El catálogo congelado del CRM no tiene 401 tipado: el cliente lo clasifica
    // como network_error PRESERVANDO el status (401). El envelope crudo SÍ trae
    // el código del puente — se verifica aparte en la prueba del turno.
    expect(result.error?.code).toBe("network_error");
    await h.bridge.pending_work();
    expect(delivered_messages(h.fake).length).toBe(0);
  }, 20_000);

  it("production SIN AGENT_API_KEY (sin autenticador): fail-closed 503 aunque el cuerpo sea válido", async () => {
    const h = await fresh({ environment: "production", register_auth: false });
    const result = await h.gateway.dispatch(valid_event("evt-auth-3") as never, "req-auth-3");
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(result.error?.code).toBe("network_error"); // status 503 preservado
    expect(delivered_messages(h.fake).length).toBe(0);
  }, 20_000);

  it("production SIN bot API: 503 antes de aceptar nada (el agente no contesta por la HTTP)", async () => {
    const h = await fresh({ environment: "production", bot_api: false });
    const result = await h.gateway.dispatch(valid_event("evt-auth-4") as never, "req-auth-4");
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
    expect(result.error?.code).toBe("network_error"); // status 503 preservado
  }, 20_000);

  it("development: AGENT_API_KEY autentica y el fallback dev_token SOLO vale sin ella", async () => {
    const con_clave = await fresh({ environment: "development" });
    const ok = await con_clave.gateway.dispatch(valid_event("evt-auth-5") as never, "req-auth-5");
    expect(ok.ok).toBe(true);
    await con_clave.bridge.pending_work();
    expect(delivered_messages(con_clave.fake).length).toBe(1);

    // El mismo runtime con clave: el dev_token queda RECHAZADO (primacía de
    // AGENT_API_KEY en development también).
    const dev_token_client = new AgentGateway({
      dispatchUrl: con_clave.gateway["cfg"].dispatchUrl,
      apiUrl: con_clave.gateway["cfg"].apiUrl,
      apiKey: "dev-token-de-fallback",
      signingSecret: HMAC_SECRET,
      organizationId: ORG,
      timeoutMs: 5_000,
      maxRetries: 0,
    });
    const rechazado = await dev_token_client.dispatch(valid_event("evt-auth-6") as never, "req-auth-6");
    expect(rechazado.ok).toBe(false);
    expect(rechazado.status).toBe(401);
    expect(delivered_messages(con_clave.fake).length).toBe(1); // sin segunda entrega

    // Runtime SIN AGENT_API_KEY (fallback): el dev_token SÍ autentica.
    const sin_clave = await fresh({ environment: "development", use_dev_token_authenticator: true });
    const fallback = new AgentGateway({
      dispatchUrl: sin_clave.gateway["cfg"].dispatchUrl,
      apiUrl: sin_clave.gateway["cfg"].apiUrl,
      apiKey: "dev-token-de-fallback",
      signingSecret: HMAC_SECRET,
      organizationId: ORG,
      timeoutMs: 5_000,
      maxRetries: 0,
    });
    const ok_fallback = await fallback.dispatch(valid_event("evt-auth-7") as never, "req-auth-7");
    expect(ok_fallback.ok, JSON.stringify(ok_fallback.error ?? {})).toBe(true);
    await sin_clave.bridge.pending_work();
    expect(delivered_messages(sin_clave.fake).length).toBe(1);
  }, 30_000);

  it("GET /api/v1/health es público (sin Bearer) y AGENT_API_KEY abre approvals + execution", async () => {
    const h = await fresh({ environment: "production" });
    // Health público.
    const health = await fetch(`${h.gateway["cfg"].apiUrl}/api/v1/health`);
    expect(health.status).toBe(200);

    // ACK firmado desde el gateway (firma HMAC idéntica a la del cliente):
    // el ACK trae execution_id para el EXECUTION_RESULT.
    const event = valid_event("evt-auth-8");
    const raw = JSON.stringify(event);
    const ts = String(Math.floor(Date.now() / 1000));
    const firma = createHmac("sha256", HMAC_SECRET).update(Buffer.concat([Buffer.from(raw, "utf8"), Buffer.from(ts)])).digest("hex");
    const ack_response = await fetch(`${h.gateway["cfg"].apiUrl}/crm/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${AGENT_API_KEY}`,
        "x-signature": firma,
        "x-timestamp": ts,
        "x-org-id": ORG,
      },
      body: raw,
    });
    expect(ack_response.status).toBe(200);
    const ack = (await ack_response.json()) as { accepted: boolean; execution_id: string };
    expect(ack.accepted).toBe(true);
    const execution_id = ack.execution_id;

    // APPROVALS PENDING con el AGENT_API_KEY del gateway (grant approval:list).
    const pendientes = await h.gateway.approvalsPending("req-auth-9");
    expect(pendientes.ok).toBe(true);
    expect(pendientes.data).toEqual([]);

    // EXECUTION_RESULT con el AGENT_API_KEY (grant execution:read:any) — el
    // cliente del gateway parsea la forma congelada del CRM (v1-api).
    await h.bridge.pending_work();
    const resultado = await h.gateway.executionResult(execution_id, "req-auth-10");
    expect(resultado.ok, JSON.stringify(resultado.error ?? {})).toBe(true);
    expect(resultado.data?.executionId).toBe(execution_id);
    expect(resultado.data?.status).toBe("succeeded");
    expect(resultado.data?.steps.map((s) => s.tool)).toContain("RESPOND");
  }, 20_000);
});
