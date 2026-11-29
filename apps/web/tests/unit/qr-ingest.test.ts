import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 080 — La ingesta del puente QR reutiliza toda la tubería oficial y añade
 * las dos diferencias honestas: la organización viene en el cuerpo firmado y
 * los adjuntos viajan con bytes (`data_b64`) en vez de id de Graph.
 */

const mockIngestInbound = vi.fn();
const mockIngestEcho = vi.fn();
const mockApplyStatus = vi.fn();
const mockReaccion = vi.fn();
const mockEdicion = vi.fn();
const mockSaveFila = vi.fn();
const mockGetFila = vi.fn();

vi.mock("@/server/conversations/inbox/ingest", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/server/conversations/inbox/ingest")>();
  return {
    ...original,
    ingestInboundMessage: (...a: unknown[]) => mockIngestInbound(...a),
    ingestManualEcho: (...a: unknown[]) => mockIngestEcho(...a),
  };
});

vi.mock("@/server/conversations/inbox/status", () => ({
  applyStatusUpdate: (...a: unknown[]) => mockApplyStatus(...a),
}));

vi.mock("@/server/conversations/inbox/reacciones", () => ({
  registrarReaccionWhatsApp: (...a: unknown[]) => mockReaccion(...a),
}));

vi.mock("@/server/conversations/inbox/ediciones", () => ({
  registrarEdicionWhatsApp: (...a: unknown[]) => mockEdicion(...a),
}));

vi.mock("@/server/channels/whatsapp/qr/credentials", () => ({
  getQrConnectionByOrg: (...a: unknown[]) => mockGetFila(...a),
  saveQrConnection: (...a: unknown[]) => mockSaveFila(...a),
}));

beforeAll(() => {
  process.env.APP_BASE_URL = "http://localhost:3000";
  process.env.DATABASE_URL = "postgresql://t:t@localhost:5432/t";
  process.env.BETTER_AUTH_SECRET = "secret-de-test-suficiente";
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.META_WEBHOOK_VERIFY_TOKEN = "verify-test";
});

function filaQr(status: "connected" | "reconnect_required" = "connected") {
  return {
    id: "qrc_1",
    organizationId: "org_1",
    phone: "573001112233",
    pushName: "Negocio",
    status,
  };
}

describe("mediaInputQr (adjuntos del puente)", () => {
  it("un adjunto con data_b64 va como bytes disponibles, sin descarga posterior", async () => {
    const { mediaInputQr } = await import("@/server/channels/whatsapp/qr/ingest");
    // El literal lleva `data_b64`, la diferencia honesta del 080 con la forma
    // de Meta (el tipo oficial no la declara).
    const input = mediaInputQr({
      id: "wamid.X",
      timestamp: "1",
      type: "image",
      from: "573001112233",
      image: { mime_type: "image/jpeg", caption: "foto", data_b64: "aGVsbG8=" },
    } as Parameters<typeof mediaInputQr>[0]);
    expect(input).toMatchObject({
      kind: "image",
      mimeType: "image/jpeg",
      caption: "foto",
      bytesB64: "aGVsbG8=",
      fetchStatus: "available",
      waMediaId: null,
    });
  });

  it("un adjunto sin bytes conserva la forma de Graph (id pendiente)", async () => {
    const { mediaInputQr } = await import("@/server/channels/whatsapp/qr/ingest");
    const input = mediaInputQr({
      id: "wamid.Y",
      timestamp: "1",
      type: "image",
      from: "573001112233",
      image: { id: "media_1", mime_type: "image/png" },
    });
    expect(input).toMatchObject({
      kind: "image",
      waMediaId: "media_1",
      fetchStatus: "pending",
    });
    expect((input as { bytesB64?: string }).bytesB64).toBeUndefined();
  });

  it("una ubicación y un mensaje sin adjunto no traen bytes", async () => {
    const { mediaInputQr } = await import("@/server/channels/whatsapp/qr/ingest");
    expect(
      mediaInputQr({
        id: "wamid.Z",
        timestamp: "1",
        type: "location",
        from: "573001112233",
        location: { latitude: 4.6, longitude: -74.1 },
      })
    ).toMatchObject({ kind: "location", fetchStatus: "available" });
    expect(
      mediaInputQr({
        id: "wamid.T",
        timestamp: "1",
        type: "text",
        from: "573001112233",
        text: { body: "hola" },
      })
    ).toBeNull();
  });
});

describe("processQrEntrega (la entrega firmada del puente)", () => {
  beforeEach(() => {
    [mockIngestInbound, mockIngestEcho, mockApplyStatus, mockReaccion, mockEdicion, mockSaveFila].forEach(
      (m) => m.mockReset()
    );
    mockSaveFila.mockResolvedValue(undefined);
    mockGetFila.mockReset();
    mockGetFila.mockResolvedValue(filaQr());
  });

  it("acuses → applyStatusUpdate con la organización del cuerpo", async () => {
    const { processQrEntrega } = await import("@/server/channels/whatsapp/qr/ingest");
    await processQrEntrega({
      orgId: "org_1",
      value: { statuses: [{ id: "wamid.A", status: "read", timestamp: "1" }] },
    });
    expect(mockApplyStatus).toHaveBeenCalledWith("org_1", {
      id: "wamid.A",
      status: "read",
      timestamp: "1",
    });
  });

  it("texto entrante → ingestInboundMessage con identidad y texto", async () => {
    const { processQrEntrega } = await import("@/server/channels/whatsapp/qr/ingest");
    await processQrEntrega({
      orgId: "org_1",
      value: {
        metadata: { display_phone_number: "573001112233" },
        contacts: [{ wa_id: "573201234567", profile: { name: "Ana" } }],
        messages: [
          { id: "wamid.B", from: "573201234567", timestamp: "1", type: "text", text: { body: "Hola" } },
        ],
      },
    });
    expect(mockIngestInbound).toHaveBeenCalledTimes(1);
    const llamada = mockIngestInbound.mock.calls[0]?.[0];
    expect(llamada).toBeTruthy();
    expect(llamada.organizationId).toBe("org_1");
    expect(llamada.identity).toMatchObject({ phone: "573201234567", profileName: "Ana" });
    expect(llamada.type).toBe("text");
    expect(llamada.text).toBe("Hola");
    // La fila de la conexión se renueva con el número del puente (idempotente)
    expect(mockSaveFila).toHaveBeenCalledWith({
      organizationId: "org_1",
      phone: "573001112233",
      pushName: "Ana",
    });
  });

  it("reacción → camino propio (072), no mensaje nuevo", async () => {
    const { processQrEntrega } = await import("@/server/channels/whatsapp/qr/ingest");
    await processQrEntrega({
      orgId: "org_1",
      value: {
        messages: [
          {
            id: "wamid.C",
            from: "573201234567",
            timestamp: "1",
            type: "reaction",
            reaction: { message_id: "wamid.B", emoji: "👍" },
          },
        ],
      },
    });
    expect(mockReaccion).toHaveBeenCalledTimes(1);
    expect(mockIngestInbound).not.toHaveBeenCalled();
  });

  it("echo manual (fromMe) → ingestManualEcho (008: pausa la IA)", async () => {
    const { processQrEntrega } = await import("@/server/channels/whatsapp/qr/ingest");
    await processQrEntrega({
      orgId: "org_1",
      value: {
        message_echoes: [
          { id: "wamid.D", to: "573201234567", timestamp: "1", type: "text", text: { body: "ya te llamo" } },
        ],
      },
    });
    expect(mockIngestEcho).toHaveBeenCalledTimes(1);
    expect(mockIngestEcho.mock.calls[0]?.[0]).toBe("org_1");
    expect(mockIngestEcho.mock.calls[0]?.[1]).toMatchObject({ to: "573201234567" });
  });

  it("sin conexión QR en la organización (la soltaron) → descartado sin efectos", async () => {
    mockGetFila.mockResolvedValue(null);
    const { processQrEntrega } = await import("@/server/channels/whatsapp/qr/ingest");
    await processQrEntrega({
      orgId: "org_2",
      value: {
        messages: [
          { id: "wamid.E", from: "573201234567", timestamp: "1", type: "text", text: { body: "?" } },
        ],
      },
    });
    expect(mockIngestInbound).not.toHaveBeenCalled();
    expect(mockSaveFila).not.toHaveBeenCalled();
  });

  it("mensaje sin identidad utilizable → descartado sin reventar nada", async () => {
    const { processQrEntrega } = await import("@/server/channels/whatsapp/qr/ingest");
    await processQrEntrega({
      orgId: "org_1",
      value: { messages: [{ id: "wamid.F", timestamp: "1", type: "text", text: { body: "?" } }] },
    });
    expect(mockIngestInbound).not.toHaveBeenCalled();
  });
});
