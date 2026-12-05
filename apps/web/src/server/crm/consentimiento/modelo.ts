import { z } from "zod";

/**
 * B1 (ADR-001 §1, D-039/D-040) — modelo puro del consentimiento y la
 * supresión. El CRM es el dueño ÚNICO de «consentimiento, bajas y «no
 * contactar»»: 2A y 2B lo consultan (Fase B2, CrmPort) y jamás lo definen.
 *
 * Regla fail-closed del dominio: silencio NO es consentimiento. Sin fila de
 * consentimiento POSITIVO, un contacto no es contactable; con supresión
 * viva, tampoco (aunque haya consentimiento). Toda duda = no enviar.
 */

export const CANALES = [
  "whatsapp",
  "instagram",
  "messenger",
  "tiktok",
  "telegram",
] as const;
export type Canal = (typeof CANALES)[number];
export const CANAL_DEFAULT: Canal = "whatsapp";

/**
 * La llave de contacto es la misma convención que `contact.wa_identity`
 * (contrato publicado): teléfono normalizado o `bsuid:<id>` / `ig:<IGSID>`.
 * Se normaliza aquí para que «5215512345678» y «+52 1 55 1234 5678» no
 * sean dos contactos distintos. Los prefijos se escriben en minúsculas y
 * el resto viaja tal cual (es un id opaco de la plataforma).
 */
export function parseCanal(raw: string): Canal {
  const canal = CANALES.find((c) => c === raw);
  if (!canal) {
    throw new Error(`Canal inválido: ${raw}. Permitidos: ${CANALES.join(", ")}`);
  }
  return canal;
}

export function normalizarContacto(entrada: string): string {
  const s = entrada.trim();
  const conPrefijo = /^(bsuid|ig|tt|fb|tg):(.+)$/i.exec(s);
  const prefijo = conPrefijo?.[1];
  const resto = conPrefijo?.[2];
  if (prefijo && resto) return `${prefijo.toLowerCase()}:${resto.trim()}`;
  // Teléfono en cualquier formato humano (espacios, «+», guiones, paréntesis):
  // solo si es esencialmente numérico se compacta a dígitos.
  if (/^[\d\s()+.-]+$/.test(s) && /\d/.test(s)) return s.replace(/\D/g, "");
  return s;
}

/**
 * La decisión de despacho, PURA y fail-closed: `contactable` solo con
 * consentimiento positivo explícito y sin supresión viva. Es la única
 * semántica; el ADR la fija y las pruebas la congelan.
 */
export function estadoContactable(
  consentido: boolean | null,
  suprimido: boolean
): { consentido: boolean | null; suprimido: boolean; contactable: boolean } {
  return { consentido, suprimido, contactable: consentido === true && !suprimido };
}

/**
 * D-044 — Qué bloquea una baja dentro del CRM.
 *
 * Una PLANTILLA es envío PROACTIVO: inicia la conversación o la reabre con
 * dinero de la reputation de la plantilla. A un contacto que pidió «no
 * contactar» no se le manda, punto.
 *
 * Una RESPUESTA dentro de la ventana la provocó el contacto (escribió él), así
 * que no se bloquea: se AVISA en la Bandeja y queda la decisión en manos de la
 * persona. Tampoco bloquea el consentimiento: es de marketing, no de servicio.
 *
 * Solo la supresión bloquea, y solo lo proactivo. La regla vive aquí, pura,
 * para que no se reinterprete en cada punto de envío.
 */
export function bloqueaEnvioProactivo(estado: { suprimido: boolean }): boolean {
  return estado.suprimido;
}

export const canalSchema = z.enum(CANALES).default(CANAL_DEFAULT);

const contactoSchema = z
  .string()
  .trim()
  .min(1, "falta el contacto")
  .max(320, "el contacto no puede pasar de 320 caracteres");

/** GET /api/bot/consentimiento?contacto=…&channel=whatsapp */
export const consentimientoConsultaSchema = z.object({
  contacto: contactoSchema,
  channel: canalSchema,
});

/** POST /api/bot/consentimiento — fija la última decisión del negocio. */
export const consentimientoPostSchema = z.object({
  contacto: contactoSchema,
  channel: canalSchema,
  consentido: z.boolean(),
  fuente: z.string().trim().max(64).optional(),
  nota: z.string().trim().max(1000).optional(),
});

/** POST /api/bot/supresion — añade/actualiza la lista de «no contactar». */
export const supresionPostSchema = z.object({
  contacto: contactoSchema,
  channel: canalSchema,
  motivo: z.enum(["baja", "queja", "supresion", "error"]).default("baja"),
  fuente: z.string().trim().max(64).optional(),
  nota: z.string().trim().max(1000).optional(),
});

/** DELETE /api/bot/supresion — quita la supresión (no devuelve el consentimiento). */
export const supresionDeleteSchema = z.object({
  contacto: contactoSchema,
  channel: canalSchema,
});
