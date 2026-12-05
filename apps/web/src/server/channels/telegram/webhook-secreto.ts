import { createHash, timingSafeEqual } from "node:crypto";

/**
 * 081 — El secreto del webhook de Telegram, verificado en dos capas con una
 * sola pieza: Telegram lo manda de vuelta en `X-Telegram-Bot-Api-Secret-Token`
 * y forma el segmento secreto de la URL.
 *
 * La fila de credenciales guarda su SHA-256 en claro (para BUSCARLA sin
 * descifrar) y el valor cifrado (para re-registrar el webhook). El módulo es
 * puro: lo comparten la ruta del webhook y la de Ajustes sin que una importe
 * a la otra.
 */

/** El SHA-256 con el que se busca la fila del webhook. */
export function hashDeWebhookToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Comparación a tiempo constante del header contra el segmento de la URL. */
export function secretoCoincide(header: string | null, segmento: string): boolean {
  if (!header) return false;
  const a = Buffer.from(header, "utf8");
  const b = Buffer.from(segmento, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
