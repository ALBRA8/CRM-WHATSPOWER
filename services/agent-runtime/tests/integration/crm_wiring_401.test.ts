/**
 * Prueba de vigía del CABLEADO CRM → agent-runtime (fallo del PC, 2026-12).
 *
 * El CRM firmaba el despacho con BOT_API_KEY y el esquema viejo
 * (x-whatspower-signature, sin Bearer, cuerpo interno); el puente exige los
 * SECRETOS DEDICADOS del contrato (CONTRATOS_INTEGRACION §2): Bearer
 * AGENT_API_KEY + X-Signature HMAC-SHA256(cuerpo + X-Timestamp,
 * ALBRA_CRM_HMAC_SECRET) + X-Org-Id, sobre el cuerpo conversation.turn.received.
 * Resultado en el PC: 401 en /crm/dispatch y la cola moría en reintentos.
 *
 * Esta prueba reproduce el ANTES (401) y el DESPUÉS (200 + ciclo completo)
 * contra el PROCESO REAL del puente, y congela el fail-closed de producción.
 */

import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { start_fake_crm, delivered_messages } from "../helpers/fake_crm.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");

const AGENT_API_KEY = "ak_cableado_e2e_0000000001";
const HMAC_SECRET = "hs_cableado_e2e_000000000000001";
const BOT_KEY = "bot-key-cableado";
const DEV_TOKEN = "dev-token-cableado";
const PORT = 31_000 + Math.floor(Math.random() * 20_000);
const BASE_URL = `http://127.0.0.1:${PORT}`;

let fake_crm: Awaited<ReturnType<typeof start_fake_crm>> | null = null;
let bot_port = 0;
const delivered = () => (fake_crm ? delivered_messages(fake_crm) : []);

beforeAll(async () => {
  fake_crm = await start_fake_crm({ delivery_mode: "ok" });
  bot_port = Number(fake_crm.base_url.split(":").pop());
}, 20_000);

afterAll(async () => {
  if (fake_crm) {
    await fake_crm.stop();
    fake_crm = null;
  }
});

// ------------------------------------------------------------- utilidades

/** El cuerpo interno del CRM (evento normalizado, esquema viejo). */
function cuerpo_viejo_crm(): Record<string, unknown> {
  return {
    dispatchId: "dsp_viejo_000000000001",
    organization: { id: "org_cableado", slug: "mi-negocio" },
    conversation: {
      id: "cv_cableado",
      channel: "whatsapp",
      aiEnabled: true,
      windowOpen: true,
      windowExpiresAt: "2026-01-01T00:00:00.000Z",
    },
    contact: { id: "ct_1", displayName: "Ana", identity: "5215511111111" },
    messages: [{ id: "msg_1", at: "2026-01-01T00:00:00.000Z", type: "text", text: "hola", mediaId: null }],
    firstMessageAt: "2026-01-01T00:00:00.000Z",
    lastMessageAt: "2026-01-01T00:00:00.000Z",
  };
}

/** El cuerpo del CONTRATO ESTÁNDAR (espejo de envolverEvento del CRM). */
function cuerpo_contrato(event_id: string): Record<string, unknown> {
  return {
    event: "conversation.turn.received",
    event_id,
    conversation: { id: "cv_cableado", channel: "whatsapp", test: false },
    contact: { id: "ct_1", identity: "5215511111111", name: "Ana" },
    organization: {
      id: "org_cableado",
      agentId: "org:org_cableado",
      timezone: "America/Bogota",
      locale: "es",
    },
    messageIds: ["msg_1"],
    turn: { text: "hola, ¿me ayudas?", media: [], sinceLastReplyMs: 900 },
    capabilities: { booking: true, stageMoves: [], windowOpenUntil: "2026-01-01T00:00:00.000Z" },
  };
}

/** Firma del contrato: HMAC-SHA256(cuerpo + timestamp) hex — la del puente. */
function firma_contrato(raw: string, ts: string): string {
  return createHmac("sha256", HMAC_SECRET)
    .update(Buffer.concat([Buffer.from(raw, "utf8"), Buffer.from(ts, "utf8")]))
    .digest("hex");
}

function poll_health(timeout_ms = 30_000): Promise<boolean> {
  const deadline = Date.now() + timeout_ms;
  const check = async (): Promise<boolean> => {
    try {
      const response = await fetch(`${BASE_URL}/api/v1/health`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        const body = (await response.json()) as Record<string, unknown>;
        return body.status === "ok";
      }
    } catch {
      /* aún no arranca */
    }
    return false;
  };
  return (async () => {
    while (Date.now() < deadline) {
      if (await check()) return true;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return false;
  })();
}

function lanzar(env_extra: Record<string, string>): ReturnType<typeof spawn> {
  return spawn(
    process.execPath,
    ["--experimental-strip-types", path.join(ROOT, "src", "albra_specialization", "crm", "serve.ts")],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        AGENT_RUNTIME_PORT: String(PORT),
        AGENT_API_KEY,
        ALBRA_CRM_HMAC_SECRET: HMAC_SECRET,
        ALBRA_DEV_TOKEN: DEV_TOKEN,
        ALBRA_CRM_BOT_API_URL: `http://127.0.0.1:${bot_port}`,
        ALBRA_CRM_BOT_API_KEY: BOT_KEY,
        ALBRA_LOG_LEVEL: "warn",
        ...env_extra,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

async function detener(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// ------------------------------------------------------------------ tests

describe("Cableado CRM → agente: el 401 de antes y el ciclo de después", () => {
  let child: ReturnType<typeof spawn> | null = null;
  let stderr_log = "";

  beforeAll(async () => {
    child = lanzar({});
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr_log += chunk.toString();
    });
    const healthy = await poll_health();
    if (!healthy) throw new Error(`el puente no arrancó.\nstderr:\n${stderr_log}`);
  }, 45_000);

  afterAll(async () => {
    if (child) await detener(child);
  });

  it("ANTES — el despacho como lo mandaba el CRM viejo (BOT_API_KEY, sin Bearer): 401", async () => {
    const raw = JSON.stringify(cuerpo_viejo_crm());
    // Firma VIEJA: sha256=HMAC(cuerpo, llave del bot) — sin timestamp, sin
    // Bearer, sin X-Org-Id. Es EXACTAMENTE lo que el PC tenía cableado.
    const firma_vieja =
      "sha256=" +
      createHmac("sha256", BOT_KEY).update(Buffer.from(raw, "utf8")).digest("hex");
    const response = await fetch(`${BASE_URL}/crm/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-whatspower-signature": firma_vieja,
        "x-whatspower-dispatch-id": "dsp_viejo_000000000001",
        "x-whatspower-organization": "mi-negocio",
      },
      body: raw,
    });
    expect(response.status).toBe(401);
    const json = (await response.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("unauthorized");
    expect(json.error.message).toContain("Bearer");
    // La cola del CRM viejo moría aquí: el puente jamás aceptó ese turno.
    expect(delivered()).toHaveLength(0);
  });

  it("DESPUÉS — Bearer AGENT_API_KEY + HMAC dedicado + X-Org-Id + contrato estándar: 200 y ciclo completo", async () => {
    const event = cuerpo_contrato("evt-cableado-1");
    const raw = JSON.stringify(event);
    const ts = String(Math.floor(Date.now() / 1000));
    const response = await fetch(`${BASE_URL}/crm/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${AGENT_API_KEY}`,
        "x-signature": firma_contrato(raw, ts),
        "x-timestamp": ts,
        "x-org-id": "org_cableado",
      },
      body: raw,
    });
    expect(response.status).toBe(200);
    const ack = (await response.json()) as Record<string, unknown>;
    expect(ack["accepted"]).toBe(true);
    expect(ack["event_id"]).toBe("evt-cableado-1");
    const execution_id = ack["execution_id"] as string;
    expect(execution_id).toBeTruthy();

    // La respuesta del agente llega a la API del bot del CRM, firmada con la
    // llave del bot (la DIRECCIÓN contraria, §2) y el dispatchId del evento.
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline && delivered().length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    expect(delivered().length).toBeGreaterThanOrEqual(1);
    expect(delivered()[0]!.authorization).toBe(`Bearer ${BOT_KEY}`);
    expect(delivered()[0]!.org_header).toBe("org_cableado");
    expect(delivered()[0]!.body["dispatchId"]).toBe("evt-cableado-1");
    expect(delivered()[0]!.body["dropIfSuperseded"]).toBe(true);
  }, 20_000);

  it("el mismo secreto NO sirve si el HMAC no reproduce el cuerpo + timestamp: 401", async () => {
    const raw = JSON.stringify(cuerpo_contrato("evt-cableado-2"));
    const ts = String(Math.floor(Date.now() / 1000));
    const response = await fetch(`${BASE_URL}/crm/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${AGENT_API_KEY}`,
        // Firma con la LLAVE DEL BOT (el cableado roto): el HMAC no reproduce.
        "x-signature": createHmac("sha256", BOT_KEY)
          .update(Buffer.concat([Buffer.from(raw, "utf8"), Buffer.from(ts, "utf8")]))
          .digest("hex"),
        "x-timestamp": ts,
        "x-org-id": "org_cableado",
      },
      body: raw,
    });
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain("firma");
  });

  it("sin X-Timestamp no hay verificación posible: 401 (fail-closed)", async () => {
    const raw = JSON.stringify(cuerpo_contrato("evt-cableado-3"));
    const response = await fetch(`${BASE_URL}/crm/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${AGENT_API_KEY}`,
        "x-signature": firma_contrato(raw, "1760000000"),
        "x-org-id": "org_cableado",
      },
      body: raw,
    });
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain(
      "X-Signature y X-Timestamp",
    );
  });
});

describe("Fail-closed en production sin los secretos del contrato", () => {
  it("production SIN AGENT_API_KEY: el dispatch responde 503, nunca un 401 adivinable", async () => {
    const child = lanzar({ APP_ENV: "production", AGENT_API_KEY: "", ALBRA_CRM_HMAC_SECRET: HMAC_SECRET });
    try {
      const healthy = await poll_health();
      if (!healthy) throw new Error("el puente de producción no arrancó");
      const raw = JSON.stringify(cuerpo_contrato("evt-prod-1"));
      const ts = String(Math.floor(Date.now() / 1000));
      const response = await fetch(`${BASE_URL}/crm/dispatch`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signature": firma_contrato(raw, ts),
          "x-timestamp": ts,
          "x-org-id": "org_cableado",
        },
        body: raw,
      });
      expect(response.status).toBe(503);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        "service_unavailable",
      );
    } finally {
      await detener(child);
    }
  }, 45_000);

  it("production SIN ALBRA_CRM_HMAC_SECRET: el puente queda fail-closed (503)", async () => {
    const child = lanzar({ APP_ENV: "production", AGENT_API_KEY, ALBRA_CRM_HMAC_SECRET: "" });
    try {
      const healthy = await poll_health();
      if (!healthy) throw new Error("el puente de producción no arrancó");
      const raw = JSON.stringify(cuerpo_contrato("evt-prod-2"));
      const ts = String(Math.floor(Date.now() / 1000));
      const response = await fetch(`${BASE_URL}/crm/dispatch`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${AGENT_API_KEY}`,
          "x-signature": firma_contrato(raw, ts),
          "x-timestamp": ts,
          "x-org-id": "org_cableado",
        },
        body: raw,
      });
      expect(response.status).toBe(503);
    } finally {
      await detener(child);
    }
  }, 45_000);
});
