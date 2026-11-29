import { beforeAll, describe, expect, it } from "vitest";

/**
 * 080 — El contrato de firma del puente QR: HMAC-SHA256(cuerpo + timestamp,
 * secreto) con ventana de ±300 s y comparación en tiempo constante. Es lo
 * único que separa al webhook `wa-qr` de cualquiera que sepa la URL.
 */

beforeAll(() => {
  process.env.APP_BASE_URL = "http://localhost:3000";
  process.env.DATABASE_URL = "postgresql://t:t@localhost:5432/t";
  process.env.BETTER_AUTH_SECRET = "secret-de-test-suficiente";
  process.env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
  process.env.META_WEBHOOK_VERIFY_TOKEN = "verify-test";
  process.env.WA_QR_BRIDGE_URL = "http://puente:3002/";
  process.env.WA_QR_BRIDGE_SECRET = "secreto-compartido-del-puente-qr";
});

describe("firma del puente QR", () => {
  it("una firma correcta con timestamp fresco pasa", async () => {
    const { firmaValida, firmarCuerpo } = await import(
      "@/server/channels/whatsapp/qr/bridge"
    );
    const body = JSON.stringify({ orgId: "org_1", value: {} });
    const ts = Math.floor(Date.now() / 1000);
    const sig = firmarCuerpo(body, ts, "secreto-compartido-del-puente-qr");
    expect(firmaValida(body, String(ts), sig, "secreto-compartido-del-puente-qr")).toBe(true);
  });

  it("un cuerpo tocado no pasa", async () => {
    const { firmaValida, firmarCuerpo } = await import(
      "@/server/channels/whatsapp/qr/bridge"
    );
    const ts = Math.floor(Date.now() / 1000);
    const sig = firmarCuerpo("body-original", ts, "secreto-compartido-del-puente-qr");
    expect(
      firmaValida("body-falsificado", String(ts), sig, "secreto-compartido-del-puente-qr")
    ).toBe(false);
  });

  it("una firma con secreto distinto no pasa", async () => {
    const { firmaValida, firmarCuerpo } = await import(
      "@/server/channels/whatsapp/qr/bridge"
    );
    const body = "x";
    const ts = Math.floor(Date.now() / 1000);
    const sig = firmarCuerpo(body, ts, "otro-secreto");
    expect(firmaValida(body, String(ts), sig, "secreto-compartido-del-puente-qr")).toBe(false);
  });

  it("fuera de la ventana de ±300 s no pasa (reinyección de cuerpo viejo)", async () => {
    const { firmaValida, firmarCuerpo } = await import(
      "@/server/channels/whatsapp/qr/bridge"
    );
    const body = JSON.stringify({ orgId: "org_1" });
    const hace = Math.floor(Date.now() / 1000) - 301;
    const sig = firmarCuerpo(body, hace, "secreto-compartido-del-puente-qr");
    expect(firmaValida(body, String(hace), sig, "secreto-compartido-del-puente-qr")).toBe(false);
  });

  it("sin cabeceras o con timestamp ilegible no pasa", async () => {
    const { firmaValida } = await import("@/server/channels/whatsapp/qr/bridge");
    expect(firmaValida("x", null, "abc", "secreto-compartido-del-puente-qr")).toBe(false);
    expect(firmaValida("x", "no-numero", "abc", "secreto-compartido-del-puente-qr")).toBe(false);
    expect(firmaValida("x", "123", null, "secreto-compartido-del-puente-qr")).toBe(false);
  });

  it("la configuración del puente recorta la URL y existe con las dos variables", async () => {
    const { puenteQrConfig } = await import("@/server/channels/whatsapp/qr/bridge");
    const cfg = puenteQrConfig();
    expect(cfg).toEqual({
      baseUrl: "http://puente:3002",
      secret: "secreto-compartido-del-puente-qr",
    });
  });

  it("consumirFirma rechaza un replay con el mismo timestamp y firma dentro de la ventana", async () => {
    const { consumirFirma, firmarCuerpo } = await import(
      "@/server/channels/whatsapp/qr/bridge"
    );
    const body = JSON.stringify({ orgId: "org_replay", value: {} });
    const ts = Math.floor(Date.now() / 1000);
    const sig = firmarCuerpo(body, ts, "secreto-compartido-del-puente-qr");
    expect(consumirFirma(body, String(ts), sig, "secreto-compartido-del-puente-qr")).toBe(true);
    expect(consumirFirma(body, String(ts), sig, "secreto-compartido-del-puente-qr")).toBe(false);
  });
});
