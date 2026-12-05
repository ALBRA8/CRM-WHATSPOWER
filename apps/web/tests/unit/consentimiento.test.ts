import { describe, expect, it } from "vitest";
import {
  CANAL_DEFAULT,
  bloqueaEnvioProactivo,
  consentimientoConsultaSchema,
  consentimientoPostSchema,
  estadoContactable,
  normalizarContacto,
  supresionDeleteSchema,
  supresionPostSchema,
} from "@/server/crm/consentimiento/modelo";
import { ACCIONES_AUDIT } from "@/lib/audit";

/**
 * B1 (ADR-001 §1) — el modelo puro del consentimiento y la supresión.
 * La regla que se congela aquí es la del ADR: silencio NO es consentimiento
 * y toda duda es no enviar (fail-closed). El dueño único de la capacidad es
 * el CRM; 2A/2B la consultan y jamás la definen.
 */

describe("la llave de contacto se normaliza como wa_identity", () => {
  it("teléfono: quita espacios, «+» y todo lo que no sea dígito", () => {
    expect(normalizarContacto(" +52 1 55 1234 5678 ")).toBe("5215512345678");
    expect(normalizarContacto("5215512345678")).toBe("5215512345678");
    expect(normalizarContacto("(55) 1234-5678")).toBe("5512345678");
  });

  it("identidades con prefijo: minúsculas en el prefijo, id opaco intacto", () => {
    expect(normalizarContacto("BSUID:AbC-123")).toBe("bsuid:AbC-123");
    expect(normalizarContacto(" ig: 17841400000000 ")).toBe("ig:17841400000000");
  });

  it("lo que no es teléfono ni prefijo viaja tal cual (recortado)", () => {
    expect(normalizarContacto("  raro-id_x  ")).toBe("raro-id_x");
  });
});

describe("la decisión de despacho es fail-closed", () => {
  it("sin fila de consentimiento (null) NO es contactable: silencio no es consentimiento", () => {
    expect(estadoContactable(null, false)).toEqual({
      consentido: null,
      suprimido: false,
      contactable: false,
    });
  });

  it("consentimiento revocado explícitamente NO contacta", () => {
    expect(estadoContactable(false, false).contactable).toBe(false);
  });

  it("consentimiento positivo y sin supresión: sí contacta", () => {
    expect(estadoContactable(true, false).contactable).toBe(true);
  });

  it("la supresión gana SIEMPRE, incluso con consentimiento vivo", () => {
    expect(estadoContactable(true, true)).toEqual({
      consentido: true,
      suprimido: true,
      contactable: false,
    });
  });
});

describe("los contratos zod de la superficie", () => {
  it("el canal tiene default whatsapp y rechaza los que no existen", () => {
    expect(consentimientoConsultaSchema.safeParse({ contacto: "5215512345678" }).success).toBe(true);
    expect(consentimientoConsultaSchema.parse({ contacto: "x" }).channel).toBe(CANAL_DEFAULT);
    expect(
      consentimientoConsultaSchema.safeParse({ contacto: "x", channel: "fax" }).success
    ).toBe(false);
  });

  it("081 — Telegram es un canal de consentimiento propio: una baja de Telegram no es una baja de WhatsApp", () => {
    expect(
      consentimientoConsultaSchema.safeParse({ contacto: "tg:123456789", channel: "telegram" }).success
    ).toBe(true);
  });

  it("POST consentimiento exige contacto y consentido booleano", () => {
    expect(consentimientoPostSchema.safeParse({ contacto: "x" }).success).toBe(false);
    expect(consentimientoPostSchema.safeParse({ contacto: "x", consentido: "sí" }).success).toBe(false);
    expect(consentimientoPostSchema.safeParse({ contacto: " x ", consentido: true }).success).toBe(true);
  });

  it("POST supresión: motivo con default baja, nota acotada", () => {
    const parsed = supresionPostSchema.parse({ contacto: "5215512345678", motivo: "queja" });
    expect(parsed.motivo).toBe("queja");
    expect(supresionPostSchema.parse({ contacto: "x" }).motivo).toBe("baja");
    expect(
      supresionPostSchema.safeParse({ contacto: "x", nota: "n".repeat(1001) }).success
    ).toBe(false);
  });

  it("DELETE supresión es contacto + canal, nada más", () => {
    expect(supresionDeleteSchema.safeParse({}).success).toBe(false);
    expect(supresionDeleteSchema.safeParse({ contacto: "x" }).success).toBe(true);
  });
});

describe("la decisión del negocio deja huella en la bitácora", () => {
  it("las tres acciones de B1 existen y los candados NO auditan (alta frecuencia)", () => {
    expect(ACCIONES_AUDIT.consentimientoFijado).toBe("contact.consent_updated");
    expect(ACCIONES_AUDIT.supresionAnadida).toBe("contact.suppressed");
    expect(ACCIONES_AUDIT.supresionQuitada).toBe("contact.unsuppressed");
    expect(Object.values(ACCIONES_AUDIT).every((a) => !a.startsWith("lock."))).toBe(true);
  });
});

/**
 * D-044 — Qué bloquea una baja dentro del CRM. La regla que se congela:
 * la SUPRESIÓN bloquea lo PROACTIVO (plantilla, que inicia o reabre la
 * conversación); una respuesta dentro de la ventana la provocó el contacto y
 * no se bloquea. El consentimiento es de marketing y TAMPOCO bloquea el
 * servicio: por eso son dos predicados distintos y no uno.
 */
describe("D-044: la supresión bloquea lo proactivo, no la respuesta", () => {
  it("con supresión viva, la plantilla no se manda", () => {
    expect(bloqueaEnvioProactivo({ suprimido: true })).toBe(true);
  });

  it("sin supresión, la plantilla se manda", () => {
    expect(bloqueaEnvioProactivo({ suprimido: false })).toBe(false);
  });

  it("sin consentimiento de marketing se puede RESPONDER: el silencio no es baja", () => {
    const estado = estadoContactable(false, false);
    expect(estado.contactable).toBe(false); // no sirve para campañas
    expect(bloqueaEnvioProactivo(estado)).toBe(false); // sí sirve para atender
  });

  it("la supresión manda aunque haya consentimiento vivo", () => {
    const estado = estadoContactable(true, true);
    expect(bloqueaEnvioProactivo(estado)).toBe(true);
  });
});
