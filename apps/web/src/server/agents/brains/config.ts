/**
 * 021 — ¿Hay un cerebro al que despacharle? Dos cosas, y las dos por entorno:
 * `BRAIN_DISPATCH_URL` (a dónde) y los SECRETOS DEL CONTRATO (con qué se
 * firma, y con qué contesta el cerebro por `/api/bot/*`).
 *
 * CONTRATOS_INTEGRACION §2 — el despacho Núcleo → AGENTE-GENERAL se autentica
 * con DOS secretos dedicados, distintos de la llave de la API del bot:
 *
 *   - `AGENT_API_KEY`        → `Authorization: Bearer …` (perímetro del puente).
 *   - `ALBRA_CRM_HMAC_SECRET`→ `X-Signature` HMAC-SHA256(cuerpo + X-Timestamp).
 *
 * Son secretos DEDICADOS del despacho: `BOT_API_KEY` queda EXCLUSIVAMENTE para
 * la dirección contraria (Agente → CRM por `/api/bot/*`, §2 de
 * CONTRATOS_INTEGRACION). Usar la llave del bot para firmar el despacho era el
 * cableado roto: el puente la rechaza con 401 y cada turno moría en la cola.
 *
 * Fail-closed: sin URL, o sin NINGUNO de los dos secretos (o con menos de 16
 * caracteres), el despacho no está activo — la instancia queda como bandeja
 * manual y la tarjeta «Quién responde» dice qué corregir. Mal configurado NO
 * está activo, nunca lo intenta a medias.
 *
 * A diferencia de la edición cloud, aquí no se exige una URL pública: la pone
 * quien instala, no un tercero, y lo normal es la dirección interna del
 * cerebro (`http://127.0.0.1:3005/crm/dispatch`).
 */

const MIN_KEY_LENGTH = 16;

export type ProblemaDespacho =
  /** `BRAIN_DISPATCH_URL` no es una URL http(s), o lleva usuario y clave. */
  | "url"
  /** Falta `AGENT_API_KEY` o `ALBRA_CRM_HMAC_SECRET` (o miden menos de 16). */
  | "sin_llave";

export type ConfigDespacho =
  | {
      active: true
      url: string
      host: string
      /** Secreto HMAC del contrato (`ALBRA_CRM_HMAC_SECRET`). */
      secret: string
      /** Llave Bearer del contrato (`AGENT_API_KEY`). */
      bearer: string
    }
  | { active: false; host: string | null; problem: ProblemaDespacho | null };

type Entorno = Record<string, string | undefined>;

/** Pura sobre el entorno que recibe: la usan el worker, la tarjeta y `pnpm doctor`. */
export function leerConfigDespacho(env: Entorno = process.env): ConfigDespacho {
  const raw = env.BRAIN_DISPATCH_URL?.trim();
  if (!raw) return { active: false, host: null, problem: null };

  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return { active: false, host: null, problem: "url" };
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return { active: false, host: null, problem: "url" };
  }
  // Sin credenciales en la URL: el despacho ya va firmado, y `fetch` rechaza
  // una URL que las trae. Mejor decirlo que fallar en cada turno.
  if (target.username || target.password) {
    return { active: false, host: target.host, problem: "url" };
  }

  const bearer = env.AGENT_API_KEY;
  const secret = env.ALBRA_CRM_HMAC_SECRET;
  if (
    typeof bearer !== "string" ||
    bearer.length < MIN_KEY_LENGTH ||
    typeof secret !== "string" ||
    secret.length < MIN_KEY_LENGTH
  ) {
    return { active: false, host: target.host, problem: "sin_llave" };
  }
  return { active: true, url: target.toString(), host: target.host, secret, bearer };
}

/** El CRM está empujando turnos a un cerebro. */
export function despachoActivo(): boolean {
  return leerConfigDespacho().active;
}

/**
 * 036 — A dónde preguntarle al cerebro si está sano: `BRAIN_HEALTH_URL` o, sin
 * ella, el health del mismo origen del despacho — `/api/v1/health`, lo que
 * sirve AGENTE-GENERAL (CONTRATOS_INTEGRACION §3, operación 15). `null` si no
 * hay ninguna de las dos.
 */
export function urlSaludCerebro(env: Entorno = process.env): string | null {
  const directa = env.BRAIN_HEALTH_URL?.trim();
  if (directa) return directa;
  const despacho = leerConfigDespacho(env);
  if (!despacho.active) return null;
  return new URL("/api/v1/health", despacho.url).toString();
}
