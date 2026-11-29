import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 080 — El envío por QR: sin credenciales de Meta, una organización con la
 * conexión QR manda por el puente. Con Meta conectada, la oficial tiene
 * prioridad y el puente no se toca. Y la ventana de 24 h con plantilla es
 * política de la Cloud API: por QR el texto libre vale a cualquier hora.
 */

const graphRequest = vi.fn();
const enviarPorPuente = vi.fn();
const puenteQrConfig = vi.fn();
const getCredentialsByOrg = vi.fn();
const getQrConnectionByOrg = vi.fn();
const publishMock = vi.fn();

vi.mock("@/lib/meta/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/meta/client")>();
  return { ...original, graphRequest };
});

vi.mock("@/server/channels/whatsapp/credentials", () => ({
  getCredentialsByOrg: (...a: unknown[]) => getCredentialsByOrg(...a),
  markReconnectRequired: vi.fn(),
  getCredentialsByPhoneNumberId: vi.fn(),
  getCredentialsByWabaId: vi.fn(),
}));

vi.mock("@/server/channels/whatsapp/qr/bridge", () => ({
  enviarPorPuente: (...a: unknown[]) => enviarPorPuente(...a),
  puenteQrConfig: (...a: unknown[]) => puenteQrConfig(...a),
}));

vi.mock("@/server/channels/whatsapp/qr/credentials", () => ({
  getQrConnectionByOrg: (...a: unknown[]) => getQrConnectionByOrg(...a),
}));

vi.mock("@/server/conversations/events/bus", () => ({
  publish: (...a: unknown[]) => publishMock(...a),
}));

vi.mock("@/server/conversations/inbox/ingest", () => ({
  serializeMessage: () => ({}) ,
}));

const mensajesInsertados: Record<string, unknown>[] = [];
const actualizaciones: Record<string, unknown>[] = [];

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => {
      const chain: Record<string, unknown> = {};
      for (const m of ["from", "innerJoin", "where", "orderBy"]) {
        chain[m] = () => chain;
      }
      // `filaConversacion` guarda UNA fila por llamada (el array de filas).
      chain.limit = () => Promise.resolve(filaConversacion.shift() ?? []);
      return chain;
    },
    insert: () => ({
      values: (v: Record<string, unknown>) => ({
        returning: () => {
          mensajesInsertados.push(v);
          return Promise.resolve([{ id: "msg_1", ...v }]);
        },
      }),
    }),
    update: () => {
      const chain: Record<string, unknown> = {};
      for (const m of ["set", "where"]) {
        chain[m] = (v?: unknown) => {
          actualizaciones.push(v as Record<string, unknown>);
          return chain;
        };
      }
      return chain;
    },
  }),
  schema: {
    conversation: { contactId: "contactId", id: "id", lastMessageAt: "lastMessageAt", updatedAt: "updatedAt" },
    contact: { id: "id" },
    message: {},
  },
}));

const filaConversacion: unknown[][] = [];

function conversacionQr(lastInboundAt: Date) {
  return [
    {
      conversation: {
        id: "cv_1",
        organizationId: "org_1",
        channel: "whatsapp",
        isTest: false,
        lastInboundAt,
        aiEnabled: true,
      },
      contact: { id: "ct_1", phone: "573201234567", waIdentity: "573201234567" },
    },
  ];
}

const credencialesMeta = {
  id: "cred_1",
  organizationId: "org_1",
  wabaId: "waba_1",
  messagingAccountId: null,
  phoneNumberId: "pn_1",
  displayPhoneNumber: "+57 300 111 2233",
  verifiedName: "Negocio",
  status: "connected",
  token: "EAAG-token",
};

const filaQr = {
  id: "qrc_1",
  organizationId: "org_1",
  phone: "573001112233",
  pushName: "Negocio",
  status: "connected",
};

beforeAll(() => {
  process.env.APP_BASE_URL = "http://localhost:3000";
  process.env.DATABASE_URL = "postgresql://t:t@localhost:5432/t";
  process.env.BETTER_AUTH_SECRET = "secret-de-test-suficiente";
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.META_WEBHOOK_VERIFY_TOKEN = "verify-test";
});

describe("el transporte del envío de WhatsApp", () => {
  beforeEach(() => {
    graphRequest.mockReset();
    enviarPorPuente.mockReset();
    filaConversacion.length = 0;
    mensajesInsertados.length = 0;
    getCredentialsByOrg.mockReset().mockResolvedValue(null);
    getQrConnectionByOrg.mockReset().mockResolvedValue(null);
    puenteQrConfig.mockReset().mockReturnValue({ baseUrl: "http://puente:3002", secret: "s".repeat(16) });
  });

  it("sin Meta y con QR → el texto sale por el puente con el teléfono del contacto", async () => {
    filaConversacion.push(conversacionQr(new Date()));
    getQrConnectionByOrg.mockResolvedValue(filaQr);
    enviarPorPuente.mockResolvedValue({ ok: true, data: { waMessageId: "wamid.QR1" } });

    const { sendText } = await import("@/server/conversations/inbox/send");
    const res = await sendText({ conversationId: "cv_1", organizationId: "org_1", text: "hola" });
    expect(res.messageId).toEqual(expect.any(String));

    expect(enviarPorPuente).toHaveBeenCalledTimes(1);
    const llamada = enviarPorPuente.mock.calls[0] ?? [];
    const [cfg, orgId, envio] = llamada;
    expect(cfg).toEqual({ baseUrl: "http://puente:3002", secret: expect.any(String) });
    expect(orgId).toBe("org_1");
    expect(envio).toMatchObject({ to: "573201234567", text: "hola" });
    expect(graphRequest).not.toHaveBeenCalled();

    // El mensaje queda guardado y pendiente: el acuse llega por el webhook del puente
    expect(mensajesInsertados[0]).toMatchObject({ waMessageId: "wamid.QR1", status: "pending" });
  });

  it("con Meta conectada, la oficial manda y el puente no se toca", async () => {
    filaConversacion.push(conversacionQr(new Date()));
    getCredentialsByOrg.mockResolvedValue(credencialesMeta);
    getQrConnectionByOrg.mockResolvedValue(filaQr);
    graphRequest.mockResolvedValue({ messages: [{ id: "wamid.META1" }] });

    const { sendText } = await import("@/server/conversations/inbox/send");
    await sendText({ conversationId: "cv_1", organizationId: "org_1", text: "hola" });

    expect(graphRequest).toHaveBeenCalledTimes(1);
    expect(enviarPorPuente).not.toHaveBeenCalled();
    expect(mensajesInsertados[0]).toMatchObject({ waMessageId: "wamid.META1" });
  });

  it("fuera de la ventana de 24 h, por QR el texto libre sigue saliendo", async () => {
    // La conversación quedó fría hace 3 días: por Meta exigiría plantilla
    // (window_closed); por QR el protocolo manda texto libre.
    filaConversacion.push(conversacionQr(new Date(Date.now() - 3 * 24 * 3600 * 1000)));
    getQrConnectionByOrg.mockResolvedValue(filaQr);
    enviarPorPuente.mockResolvedValue({ ok: true, data: { waMessageId: "wamid.QR2" } });

    const { sendText } = await import("@/server/conversations/inbox/send");
    const res = await sendText({ conversationId: "cv_1", organizationId: "org_1", text: "retomando" });
    expect(res.messageId).toEqual(expect.any(String));
    expect(enviarPorPuente).toHaveBeenCalledTimes(1);
    expect(graphRequest).not.toHaveBeenCalled();
  });

  it("fuera de la ventana de 24 h por Meta → window_closed (política de la Cloud API intacta)", async () => {
    filaConversacion.push(conversacionQr(new Date(Date.now() - 3 * 24 * 3600 * 1000)));
    getCredentialsByOrg.mockResolvedValue(credencialesMeta);

    const { sendText } = await import("@/server/conversations/inbox/send");
    await expect(
      sendText({ conversationId: "cv_1", organizationId: "org_1", text: "hola" })
    ).rejects.toMatchObject({ code: "window_closed" });
    expect(graphRequest).not.toHaveBeenCalled();
  });

  it("sin Meta y sin QR → not_connected como siempre", async () => {
    filaConversacion.push(conversacionQr(new Date()));

    const { sendText } = await import("@/server/conversations/inbox/send");
    await expect(
      sendText({ conversationId: "cv_1", organizationId: "org_1", text: "hola" })
    ).rejects.toMatchObject({ code: "not_connected" });
    expect(enviarPorPuente).not.toHaveBeenCalled();
  });

  it("el puente caído → error tipado, sin inventar estados", async () => {
    filaConversacion.push(conversacionQr(new Date()));
    getQrConnectionByOrg.mockResolvedValue(filaQr);
    enviarPorPuente.mockResolvedValue({ ok: false, code: "unavailable", message: "No se pudo conectar con el puente QR" });

    const { sendText } = await import("@/server/conversations/inbox/send");
    await expect(
      sendText({ conversationId: "cv_1", organizationId: "org_1", text: "hola" })
    ).rejects.toMatchObject({ code: "meta_unavailable" });
    // Nada se guarda como enviado: no hay waMessageId
    expect(mensajesInsertados.length).toBe(0);
  });
});
