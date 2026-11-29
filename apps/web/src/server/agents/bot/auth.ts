import { timingSafeEqual } from "node:crypto";
import { asc, ne } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { SLUG_ORG_DEMO } from "@/lib/db/instancia";
import { apiError } from "@/lib/api";
import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { markBotSeen } from "@/server/agents/bot/status";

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

/** La superficie está abierta: hay `BOT_API_KEY` y no es débil. Una key
 *  corta equivale a no tenerla (todo responde 401). */
export function isBotKeyConfigured(): boolean {
  const key = process.env.BOT_API_KEY;
  return typeof key === "string" && key.length >= MIN_KEY_LENGTH;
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

/**
 * 036 — La llave llega en `X-API-Key` o, para `/api/bot/llm`, como
 * `Authorization: Bearer`: es lo que manda el SDK de OpenAI del cerebro, que
 * apunta su `base_url` al CRM y no sabe de cabeceras propias.
 */
function llaveDe(req: Request): string | null {
  const directa = req.headers.get("x-api-key");
  if (directa) return directa;
  const auth = req.headers.get("authorization");
  const m = auth ? /^Bearer\s+(.+)$/i.exec(auth.trim()) : null;
  return m?.[1] ?? null;
}

export function requireBotKey(req: Request): Response | null {
  if (!validBotKey(llaveDe(req))) {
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
  const expected = process.env.BOT_API_KEY;
  if (!expected || !isBotKeyConfigured() || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Organización principal (única) de la instancia (self-hosted, un negocio).
 * Determinista: elige la organización no-demo más antigua (`ORDER BY created_at, id`).
 *
 * IMPORTANTE: API v1 (`/api/v1/*`), `/api/bot/*` y OAuth del MCP funcionan SOLO
 * para esta organización principal de la instancia. Si existen más organizaciones
 * no-demo en la misma BD, registra un aviso claro en consola para no mezclar ni
 * silenciar el alcance de estas rutas.
 *
 * La organización demo (D-032) NO es la de la instancia: en una instalación
 * donde el visitante solo entró al demo, devuelve null y no se cachea.
 */
let cachedOrgId: string | null = null;
let multiOrgWarned = false;

export async function resolveInstanceOrg(): Promise<string | null> {
  if (cachedOrgId) return cachedOrgId;
  const db = getDb();
  const rows = await db
    .select({ id: schema.organization.id })
    .from(schema.organization)
    .where(ne(schema.organization.slug, SLUG_ORG_DEMO))
    .orderBy(asc(schema.organization.createdAt), asc(schema.organization.id))
    .limit(2);
  const principal = rows[0]?.id ?? null;
  if (rows.length > 1 && principal && !multiOrgWarned) {
    multiOrgWarned = true;
    console.warn(
      `[instancia] AVISO: hay más de una organización no-demo en la BD; ` +
        `API v1, /api/bot/* y OAuth del MCP operan SOLO sobre la principal (${principal}).`
    );
  }
  cachedOrgId = principal;
  return cachedOrgId;
}

/** Solo para tests. */
export function resetInstanceOrgCache(): void {
  cachedOrgId = null;
  multiOrgWarned = false;
}
