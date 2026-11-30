import { timingSafeEqual } from "node:crypto";
import { apiError } from "@/lib/api";
import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { markBotSeen } from "@/server/agents/bot/status";
import {
  aceptaLlaveBotDinamica,
  credencialDe,
  hayLlavesBotPorOrg,
  modoResolucionOrg,
} from "@/server/organizations/resolucion-org";

// PENDIENTES.md §1 (D-035): la resolución de organización es capacidad del
// dominio `organizations`. Estas dos funciones viven ahora en
// `src/server/organizations/resolucion-org.ts` (estrategia intercambiable:
// instancia | llave | sesion); se reexportan aquí para no romper a quien ya
// las importaba (`/api/bot/*`, `pnpm doctor`, pruebas de regresión).
export { resetInstanceOrgCache, resolveInstanceOrg } from "@/server/organizations/resolucion-org";

/**
 * Autenticación de la API de servicio `/api/bot/*`.
 *
 * Esta superficie NO la consume el navegador: la consume un cerebro externo
 * (un microservicio propio del operador, en su mismo servidor) que quiere
 * conducir la conversación sin que el token de WhatsApp salga del CRM.
 * Header `X-API-Key` (o `Authorization: Bearer`) contra `BOT_API_KEY` (env),
 * comparación en tiempo constante. Sin `BOT_API_KEY` configurada, toda la superficie responde 401.
 *
 * Primero se autentica y DESPUÉS se cuenta. Antes había un solo cubo global
 * contado antes de mirar la key: 600 requests anónimos por minuto dejaban al
 * cerebro en 429 el resto de la ventana, y los clientes sin respuesta.
 */

const MIN_KEY_LENGTH = 16;

/**
 * La superficie está abierta: hay `BOT_API_KEY` global y no es débil, o hay
 * llaves por organización (`BOT_API_KEY_<ORG>`, PENDIENTES.md §1) en un modo
 * dinámico de resolución (`ORG_RESOLUCION=llave|sesion`). Una key corta
 * equivale a no tenerla (todo responde 401).
 */
export function isBotKeyConfigured(): boolean {
  const key = process.env.BOT_API_KEY;
  if (typeof key === "string" && key.length >= MIN_KEY_LENGTH) return true;
  return modoResolucionOrg() !== "instancia" && hayLlavesBotPorOrg();
}

/**
 * Presupuesto del cerebro AUTENTICADO: 1200/min (20/s sostenidos). AGENTE-GENERAL hace
 * ~4-10 llamadas por turno de cliente (contexto, "escribiendo…", 1-3
 * mensajes y, cuando aplica, ficha, handoff, agenda o adjuntos): alcanza para
 * 120-300 turnos por minuto, por encima del pico de un solo negocio. Un
 * cerebro desbocado en un bucle queda en 20/s, carga que el monolito absorbe
 * sin que la bandeja lo note.
 */
export const BOT_API_BUDGET = { windowMs: 60_000, max: 1200 };

/**
 * Autenticaciones FALLIDAS por IP: 30/min, y luego 429. Jamás tocan el
 * presupuesto de arriba, y una key correcta pasa aunque su IP esté frenada:
 * detrás del mismo proxy (o sin proxy, donde todo es "local") el cerebro puede
 * compartir IP con quien inunda. Adivinar la key tampoco es el riesgo: mide
 * 16+ caracteres.
 */
export const BOT_AUTH_FAILURES = { windowMs: 60_000, max: 30 };

export function requireBotKey(req: Request): Response | null {
  if (!validBotKey(credencialDe(req))) {
    const ip = clientIp(req.headers);
    const fails = checkRateLimit(`bot-api-fail:${ip}`, BOT_AUTH_FAILURES);
    return fails.allowed
      ? apiError(401, "unauthorized", "No autorizado")
      : apiError(429, "rate_limited", "Demasiados intentos fallidos");
  }
  // «Quién responde»: la única huella que deja el cerebro externo en el CRM.
  // Se marca al autenticar, antes del presupuesto: un cerebro frenado por 429
  // sigue siendo el que contesta.
  markBotSeen();
  const rl = checkRateLimit("bot-api", BOT_API_BUDGET);
  if (!rl.allowed) return apiError(429, "rate_limited", "Demasiadas solicitudes");
  return null;
}

function validBotKey(provided: string | null): boolean {
  if (!provided) return false;
  const expected = process.env.BOT_API_KEY;
  if (expected && isBotKeyConfigured()) {
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  // Modos dinámicos (ORG_RESOLUCION=llave|sesion): además de la llave global
  // valen las llaves por organización (BOT_API_KEY_<ORG>). En modo «instancia»
  // NO: el comportamiento por defecto es exactamente el de siempre.
  if (modoResolucionOrg() !== "instancia" && aceptaLlaveBotDinamica(provided)) return true;
  return false;
}
