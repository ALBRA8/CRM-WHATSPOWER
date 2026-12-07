/**
 * El CONTRATO ESTÁNDAR del despacho, lado RECEPTOR — el espejo para los
 * guiones E2E de lo que `src/server/agents/brains/contract.ts` (y `config.ts`)
 * declaran lado emisor.
 *
 * ¿Por qué un espejo y no un import? El contrato vive en TypeScript con el
 * alias `@/` y una dependencia interna (`remote-media`); los guiones E2E corren
 * con `node` plano y el módulo del contrato está congelado, así que no se puede
 * importar desde aquí sin cambiar cómo se arranca todo el arnés. Lo que evita
 * que este espejo se desfase —el fallo que tuvo el arnés entre d609e06 y esta
 * alineación— es la prueba centinela `tests/unit/cerebro-falso-contrato.test.ts`:
 * importa el contrato REAL y este espejo y exige igualdad de constantes,
 * de fórmula de firma, de ventana y de lectura del entorno. Si el contrato
 * cambia y este espejo no, esa prueba rompe el CI.
 *
 * CONTRATOS_INTEGRACION §2 — cabeceras del despacho Núcleo → AGENTE-GENERAL:
 *
 *   Authorization: Bearer AGENT_API_KEY
 *   X-Signature:   HMAC-SHA256(cuerpo + X-Timestamp, ALBRA_CRM_HMAC_SECRET)
 *   X-Timestamp:   unix en segundos (ventana ±300 s del receptor)
 *   X-Org-Id:      organization.id — el receptor verifica el eco EXACTO
 *
 * Los eventos que NO son un turno (hoy `conversation.deleted`, 026) viajan a la
 * misma URL con el esquema anterior: `X-WhatsPower-Signature: sha256=<HMAC del
 * cuerpo crudo con el secreto HMAC>` — ver `firmarCuerpo` en contract.ts.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/** §4 — el único evento que el receptor acepta como turno. */
export const EVENTO_TURNO = "conversation.turn.received";

/** 026 — el único aviso que no es un turno que el receptor espera. */
export const TIPO_OLVIDO = "conversation.deleted";

/** §2 — cabeceras del turno. Nombres EXACTOS (el receptor compara tal cual). */
export const CABECERA_CONTRATO_FIRMA = "x-signature";
export const CABECERA_CONTRATO_TIMESTAMP = "x-timestamp";
export const CABECERA_CONTRATO_ORG = "x-org-id";

/** Cabeceras de los avisos que no son un turno (026) — esquema anterior. */
export const CABECERA_FIRMA = "x-whatspower-signature";
export const CABECERA_EVENTO = "x-whatspower-event";
export const CABECERA_ORG = "x-whatspower-organization";

/** §2 — ventana del X-Timestamp que tolera el receptor (±300 s). */
export const VENTANA_TIMESTAMP_SEGUNDOS = 300;

/** `config.ts`: los secretos del contrato miden al menos esto. */
export const MIN_LLAVE = 16;

/**
 * La fórmula del puente: HMAC-SHA256(cuerpo + timestamp) en hex minúscula,
 * SIN prefijo. Espejo byte a byte de `firmarContrato` en contract.ts (y de
 * `compute_dispatch_signature` de AGENTE-GENERAL).
 */
export function firmarContrato(cuerpoCrudo, secreto, timestamp) {
  return createHmac("sha256", secreto)
    .update(Buffer.concat([Buffer.from(cuerpoCrudo, "utf8"), Buffer.from(timestamp, "utf8")]))
    .digest("hex");
}

/**
 * Firma del cuerpo CRUDO con prefijo `sha256=` — el esquema de los avisos que
 * no son un turno. Espejo de `firmarCuerpo` en contract.ts.
 */
export function firmarCuerpoAviso(cuerpoCrudo, secreto) {
  return `sha256=${createHmac("sha256", secreto).update(cuerpoCrudo, "utf8").digest("hex")}`;
}

/**
 * Verificación del TURNO con el contrato completo (§2). Todo o nada:
 * cabecera de firma, timestamp dentro de la ventana, Bearer del contrato y el
 * eco EXACTO de la organización (el id, no el slug). Devuelve el motivo para
 * que el receptor responda 401 sabiendo qué falló, sin filtrar secretos.
 */
export function verificarTurno({
  crudo,
  secreto,
  firma,
  timestamp,
  authorization,
  bearerEsperado,
  orgRecibida,
  orgEsperada,
  ahoraMs = Date.now(),
}) {
  if (typeof timestamp !== "string" || !/^\d{9,12}$/.test(timestamp)) {
    return { ok: false, motivo: "X-Timestamp ausente o mal formado" };
  }
  const ahora = Math.floor(ahoraMs / 1000);
  if (Math.abs(ahora - Number(timestamp)) > VENTANA_TIMESTAMP_SEGUNDOS) {
    return { ok: false, motivo: "X-Timestamp fuera de la ventana de ±300 s" };
  }
  if (typeof firma !== "string" || firma.length === 0) {
    return { ok: false, motivo: "X-Signature ausente" };
  }
  // Firma en tiempo constante sobre la fórmula del puente (cuerpo + timestamp).
  const esperada = Buffer.from(firmarContrato(crudo, secreto, timestamp));
  const recibida = Buffer.from(firma);
  if (esperada.length !== recibida.length || !timingSafeEqual(esperada, recibida)) {
    return { ok: false, motivo: "X-Signature no valida sobre el cuerpo crudo" };
  }
  if (authorization !== `Bearer ${bearerEsperado}`) {
    return { ok: false, motivo: "Authorization no es el Bearer del contrato" };
  }
  if (orgEsperada && orgRecibida !== orgEsperada) {
    return { ok: false, motivo: "X-Org-Id no es el eco exacto de organization.id" };
  }
  return { ok: true, motivo: null };
}

/**
 * Verificación de un AVISO (no turno) con el esquema anterior: HMAC del cuerpo
 * crudo con prefijo `sha256=` en `X-WhatsPower-Signature`. Espejo de lo que
 * `firmaValida` espera en contract.ts.
 */
export function firmaAvisoValida(secreto, crudo, cabecera) {
  if (typeof cabecera !== "string" || !cabecera.startsWith("sha256=")) return false;
  const esperada = Buffer.from(firmarCuerpoAviso(crudo, secreto));
  const recibida = Buffer.from(cabecera);
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
}

/**
 * Los DOS secretos del contrato, del entorno — espejo de la regla de
 * `leerConfigDespacho` (config.ts): presentes y de al menos 16 caracteres,
 * o no hay contrato. `faltan` nombra las variables exactas que faltan.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function leerSecretosDespacho(env = process.env) {
  const faltan = [];
  const bearer = env.AGENT_API_KEY;
  const secreto = env.ALBRA_CRM_HMAC_SECRET;
  if (typeof bearer !== "string" || bearer.length < MIN_LLAVE) faltan.push("AGENT_API_KEY");
  if (typeof secreto !== "string" || secreto.length < MIN_LLAVE) faltan.push("ALBRA_CRM_HMAC_SECRET");
  return faltan.length ? { ok: false, bearer: null, secreto: null, faltan } : { ok: true, bearer, secreto, faltan };
}
