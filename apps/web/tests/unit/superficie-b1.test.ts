import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * B1 (ADR-001 §1) — la superficie: autenticación primero (401 sin llave),
 * validación después (422) y, cuando la base no responde, fail-closed
 * explícito (503 con `contactable:false` — jamás un «sí» optimista).
 */

const getDbMock = vi.fn();
const getSqlMock = vi.fn();

vi.mock("@/lib/db", () => ({
  getDb: (...a: unknown[]) => getDbMock(...a),
  getSql: (...a: unknown[]) => getSqlMock(...a),
  schema: {},
  PG_CONNECTION_OPTIONS: {},
}));

import { GET as botConsentGet } from "@/app/api/bot/consentimiento/route";
import { consentimientoGet, consentimientoPost } from "@/server/crm/consentimiento/http";
import { lockGet, lockPost } from "@/server/conversations/http/locks";

function reqGet(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { headers });
}

function reqJson(url: string, method: string, body: unknown): Request {
  return new Request(url, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  getDbMock.mockReset();
  getSqlMock.mockReset();
  delete process.env.BOT_API_KEY;
  delete process.env.ORG_RESOLUCION;
});
afterEach(() => vi.restoreAllMocks());

describe("la puerta del bot se cierra sin llave", () => {
  it("GET /api/bot/consentimiento sin BOT_API_KEY es 401, antes de tocar la base", async () => {
    const res = await botConsentGet(reqGet("https://crm.test/api/bot/consentimiento?contacto=5215512345678"));
    expect(res.status).toBe(401);
    expect(getDbMock).not.toHaveBeenCalled();
  });
});

describe("la validación rechaza lo que no es contrato", () => {
  it("consulta sin contacto es 422", async () => {
    const res = await consentimientoGet("org_x", reqGet("https://crm.test/api/bot/consentimiento"));
    expect(res.status).toBe(422);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("invalid_params");
  });

  it("lock GET sin conversationId es 422; POST sin holder también", async () => {
    expect((await lockGet("org_x", reqGet("https://crm.test/api/bot/lock"))).status).toBe(422);
    const res = await lockPost("org_x", reqJson("https://crm.test/api/bot/lock", "POST", { conversationId: "cv_1" }));
    expect(res.status).toBe(422);
  });

  it("POST consentimiento sin consentido booleano es 422", async () => {
    const res = await consentimientoPost(
      "org_x",
      reqJson("https://crm.test/api/bot/consentimiento", "POST", { contacto: "5215512345678", consentido: "sí" }),
      { tipo: "agent", id: "bot-api", fuente: "bot-api" }
    );
    expect(res.status).toBe(422);
    expect(getDbMock).not.toHaveBeenCalled();
  });
});

describe("si la base no responde, la respuesta es no enviar", () => {
  it("la consulta de consentimiento contesta 503 con contactable:false", async () => {
    getDbMock.mockImplementation(() => {
      throw new Error("bd caída");
    });
    const res = await consentimientoGet("org_x", reqGet("https://crm.test/api/bot/consentimiento?contacto=5215512345678"));
    expect(res.status).toBe(503);
    const json = (await res.json()) as { ok: boolean; contactable: boolean; reason: string };
    expect(json).toMatchObject({ ok: false, contactable: false, reason: "db_unavailable" });
  });

  it("fijar consentimiento con la base caída NO contesta ok (nada optimista)", async () => {
    getDbMock.mockImplementation(() => {
      throw new Error("bd caída");
    });
    const res = await consentimientoPost(
      "org_x",
      reqJson("https://crm.test/api/bot/consentimiento", "POST", { contacto: "5215512345678", consentido: true }),
      { tipo: "agent", id: "bot-api", fuente: "bot-api" }
    );
    expect(res.status).toBe(503);
  });

  it("lock POST con la base caída es 503: estado desconocido = no enviar", async () => {
    getDbMock.mockImplementation(() => {
      throw new Error("bd caída");
    });
    const res = await lockPost(
      "org_x",
      reqJson("https://crm.test/api/bot/lock", "POST", { conversationId: "cv_1", holder: "2b" })
    );
    expect(res.status).toBe(503);
    const json = (await res.json()) as { ok: boolean; reason: string };
    expect(json).toMatchObject({ ok: false, reason: "db_unavailable" });
  });
});
