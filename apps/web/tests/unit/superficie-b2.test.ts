import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * B2 (D-041, Parte C) — el contrato que el CrmPort de 2A/2B exige al CRM:
 * 1. TODA respuesta 200 confirma la organización (`organizationId`): sin eco
 *    o desajustado, el satélite rechaza (TENANT_UNVERIFIED / TENANT_MISMATCH).
 * 2. GET /lock acepta `?contacto=` (teléfono/identidad) como llave
 *    alternativa a `conversationId`, con la misma regla de /api/bot/context;
 *    sin conversación responde `locked:false` con `conversationId:null`.
 * La validación sigue siendo ANTES de la base y el fail-closed intacto.
 */

const getDbMock = vi.fn();
const getSqlMock = vi.fn();

/** Columnas que los servicios tocan al construir consultas (solo acceso a propiedades). */
function cols(...nombres: string[]) {
  return Object.fromEntries(nombres.map((n) => [n, n]));
}

vi.mock("@/lib/db", () => ({
  getDb: (...a: unknown[]) => getDbMock(...a),
  getSql: (...a: unknown[]) => getSqlMock(...a),
  schema: {
    contactConsent: cols("organizationId", "channel", "contacto", "consentido", "fuente", "nota", "registradoPor", "updatedAt"),
    contactSuppression: cols("organizationId", "channel", "contacto", "motivo", "fuente", "nota", "registradoPor", "updatedAt"),
    contact: cols("organizationId", "channel", "waIdentity", "waUserId", "phone", "name", "nameSource", "archivedAt", "id", "createdAt"),
    conversation: cols("organizationId", "id", "contactId", "isTest", "channel"),
  },
  PG_CONNECTION_OPTIONS: {},
}));

import { consentimientoGet } from "@/server/crm/consentimiento/http";
import { lockGet } from "@/server/conversations/http/locks";

function reqGet(url: string): Request {
  return new Request(url, { headers: { "x-api-key": "k".repeat(16) } });
}

/** Cadena drizzle simulada: select→from→where→limit → filas dadas. */
function dbRows(rows: unknown[]) {
  const q: Record<string, unknown> = {};
  const chain = () => q;
  q.select = chain;
  q.from = chain;
  q.where = chain;
  q.orderBy = chain;
  q.limit = () => Promise.resolve(rows);
  return q;
}

beforeEach(() => {
  getDbMock.mockReset();
  getSqlMock.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe("toda respuesta confirma la organización (eco para el CrmPort)", () => {
  it("consentimiento GET 200 lleva organizationId del que responde", async () => {
    // 1ª consulta: consent (sin fila); 2ª: supresión (sin fila)
    getDbMock
      .mockImplementationOnce(() => dbRows([]))
      .mockImplementationOnce(() => dbRows([]));
    const res = await consentimientoGet(
      "org_x",
      reqGet("https://crm.test/api/bot/consentimiento?contacto=5215512345678")
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.organizationId).toBe("org_x");
    expect(json).toMatchObject({ ok: true, consentido: null, suprimido: false, contactable: false });
  });

  it("lock POST 200 lleva organizationId (adquisición atómica simulada)", async () => {
    getDbMock.mockImplementationOnce(() => dbRows([{ id: "cv_1" }]));
    getSqlMock.mockImplementation(() => ({
      unsafe: async () => [
        { holder: "2a", lease_until: new Date(Date.now() + 60_000), acquired_at: new Date(), nuevo: true },
      ],
    }));
    const res = await lockGet("org_x", reqGet("https://crm.test/api/bot/lock?conversationId=cv_1"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.organizationId).toBe("org_x");
    expect(json).toMatchObject({ ok: true, conversationId: "cv_1", locked: true, holder: "2a" });
  });
});

describe("GET /lock por contacto (llave alternativa del CrmPort)", () => {
  it("resuelve contacto → conversación vigente y responde el candado + conversationId", async () => {
    // 1ª consulta: contacto por identidad; 2ª: conversación no-test
    getDbMock
      .mockImplementationOnce(() => dbRows([{ id: "ct_1" }]))
      .mockImplementationOnce(() => dbRows([{ id: "cv_9" }]));
    getSqlMock.mockImplementation(() => ({ unsafe: async () => [] }));
    const res = await lockGet("org_x", reqGet("https://crm.test/api/bot/lock?contacto=573100000001"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.organizationId).toBe("org_x");
    expect(json).toMatchObject({ ok: true, conversationId: "cv_9", locked: false });
  });

  it("contacto sin conversación: locked:false con conversationId:null (respuesta definida, no error)", async () => {
    getDbMock
      .mockImplementationOnce(() => dbRows([{ id: "ct_1" }]))
      .mockImplementationOnce(() => dbRows([]));
    const res = await lockGet("org_x", reqGet("https://crm.test/api/bot/lock?contacto=573100000001"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toMatchObject({ ok: true, conversationId: null, locked: false, holder: null });
  });

  it("contacto desconocido: igual respuesta definida (no puede haber candado)", async () => {
    // 1ª consulta: llave exacta; 2ª: la reconciliación de la ingesta
    getDbMock
      .mockImplementationOnce(() => dbRows([]))
      .mockImplementationOnce(() => dbRows([]));
    const res = await lockGet("org_x", reqGet("https://crm.test/api/bot/lock?contacto=573100000001"));
    expect(res.status).toBe(200);
    expect((await res.json()) as Record<string, unknown>).toMatchObject({ conversationId: null, locked: false });
  });

  it("con las DOS llaves a la vez es 422 (una sola)", async () => {
    const res = await lockGet(
      "org_x",
      reqGet("https://crm.test/api/bot/lock?conversationId=cv_1&contacto=573100000001")
    );
    expect(res.status).toBe(422);
    expect(getDbMock).not.toHaveBeenCalled();
  });
});
