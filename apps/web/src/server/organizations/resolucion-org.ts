import { timingSafeEqual } from "node:crypto";
import { asc, eq, ne } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { SLUG_ORG_DEMO } from "@/lib/db/instancia";
import { resolveActiveOrganizationId } from "@/server/identity/auth/on-signup";
import { leerSesion } from "@/lib/auth/leer-sesion";

/**
 * Estrategia intercambiable de resolución de organización (PENDIENTES.md §1, ChatX).
 *
 * Antes API v1, `/api/bot/*` y el OAuth del MCP operaban SIEMPRE sobre la
 * organización principal de la instancia (`resolveInstanceOrg`, determinista).
 * Eso sigue siendo el modo por defecto y su comportamiento no cambia NI UN
 * BYTE (pruebas de regresión en `tests/unit/instance-org.test.ts` y
 * `tests/unit/resolucion-org.test.ts`). Lo nuevo: el operador puede elegir
 * cómo se resuelve la organización con `ORG_RESOLUCION`:
 *
 * - `instancia` (default): la organización principal no-demo más antigua
 *   (`ORDER BY created_at, id`). Instalación por cliente, un negocio.
 * - `llave`: la organización sale de la CREDENCIAL de la petición. En
 *   `/api/v1/*` la llave ya autenticada porta su organización (`orgDeLlave`);
 *   en `/api/bot/*` valen llaves por organización (`BOT_API_KEY_<ORG>`) y la
 *   llave global `BOT_API_KEY` sigue valiendo para la principal (compat); en
 *   `/api/oauth/*` el cliente OAuth (consentimiento ya firmado) porta la suya.
 *   Sin credencial conocida → null (fail-closed, nunca se mezclan datos).
 * - `sesion`: la organización sale de la SESIÓN o del consentimiento. En
 *   `/api/oauth/*` el cliente OAuth o la sesión del usuario que autoriza; en
 *   el resto, la sesión Better Auth del que llama. Sin sesión → null.
 *   Las superficies de máquina (`/api/bot/*`, `/api/v1/*` por llave) no tienen
 *   sesión: en este modo responden `no_org`/401 — usa `llave` para máquinas.
 *
 * Un valor de `ORG_RESOLUCION` desconocido NO activa nada nuevo: se avisa en
 * voz alta y se queda en `instancia` (el modo más conservador: acota todo a la
 * organización principal).
 *
 * Frontera (D-035): la resolución de organización es capacidad del dominio
 * `organizations`; `resolveInstanceOrg` deja de vivir en `agents/bot/auth.ts`
 * (que la reexporta para no romper a quien ya la importaba) y la sesión se
 * resuelve con la membresía de `identity`. Aristas revisadas a propósito en
 * `tests/unit/fronteras-dominios.test.ts`.
 */

export type ModoResolucionOrg = "instancia" | "llave" | "sesion";

const MODOS: ModoResolucionOrg[] = ["instancia", "llave", "sesion"];

export const ENV_MODO_ORG = "ORG_RESOLUCION";

let avisoModoInvalidoHecho = false;

/** El modo activo. Sin variable o con valor desconocido → `instancia`. */
export function modoResolucionOrg(
  env: Record<string, string | undefined> = process.env
): ModoResolucionOrg {
  const raw = (env[ENV_MODO_ORG] ?? "").trim().toLowerCase();
  if (!raw) return "instancia";
  if ((MODOS as string[]).includes(raw)) return raw as ModoResolucionOrg;
  if (!avisoModoInvalidoHecho) {
    avisoModoInvalidoHecho = true;
    console.warn(
      `[resolucion-org] AVISO: ${ENV_MODO_ORG}="${raw}" no es un modo conocido ` +
        `(instancia | llave | sesion); se opera en modo «instancia».`
    );
  }
  return "instancia";
}

/* ============================================================
 * Modo `instancia` — el comportamiento de siempre, intacto
 * ============================================================ */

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

/* ============================================================
 * La credencial de la petición (misma regla que /api/bot/*)
 * ============================================================ */

/**
 * 036 — La llave llega en `X-API-Key` o, para `/api/bot/llm`, como
 * `Authorization: Bearer`: es lo que manda el SDK de OpenAI del cerebro, que
 * apunta su `base_url` al CRM y no sabe de cabeceras propias.
 */
export function credencialDe(req: Request): string | null {
  const directa = req.headers.get("x-api-key");
  if (directa) return directa;
  const auth = req.headers.get("authorization");
  const m = auth ? /^Bearer\s+(.+)$/i.exec(auth.trim()) : null;
  return m?.[1] ?? null;
}

function igualesTiempoConstante(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/* ============================================================
 * Llaves de bot por organización (`BOT_API_KEY_<ORG>`)
 * ============================================================ */

const PREFIJO_LLAVE_POR_ORG = "BOT_API_KEY_";

/**
 * El nombre de env de la llave de bot de UNA organización: los ids son
 * `org_` + minúsculas/dígitos, así que `org_abc123` → `BOT_API_KEY_ORG_ABC123`.
 */
export function envLlaveBotDeOrg(orgId: string): string {
  return PREFIJO_LLAVE_POR_ORG + orgId.toUpperCase();
}

/** Las llaves por organización configuradas: [{ env, orgId, valor }]. */
function llavesBotPorOrg(
  env: Record<string, string | undefined> = process.env
): { env: string; orgId: string; valor: string }[] {
  const out: { env: string; orgId: string; valor: string }[] = [];
  for (const [nombre, valor] of Object.entries(env)) {
    if (!nombre.startsWith(PREFIJO_LLAVE_POR_ORG) || !valor) continue;
    const orgId = nombre.slice(PREFIJO_LLAVE_POR_ORG.length).toLowerCase();
    if (!orgId.startsWith("org_")) continue; // BOT_API_KEY_ORG… exige id org_…
    out.push({ env: nombre, orgId, valor });
  }
  return out;
}

/** ¿Hay ALGUNA llave de bot por organización configurada? */
export function hayLlavesBotPorOrg(
  env: Record<string, string | undefined> = process.env
): boolean {
  return llavesBotPorOrg(env).length > 0;
}

/** Misma política que la llave global: corta equivale a no tenerla. */
const MIN_LONGITUD_LLAVE = 16;

/**
 * ¿La credencial sirve como llave de bot de UNA organización? (solo modos
 * dinámicos; el modo `instancia` ni la mira). Comparación en tiempo constante.
 */
export function aceptaLlaveBotDinamica(
  valor: string,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (valor.length < MIN_LONGITUD_LLAVE) return false;
  return orgDeLlaveBot(valor, env) !== null;
}

/**
 * La organización de una llave de bot por organización (comparación en tiempo
 * constante). Si el MISMO valor aparece en dos organizaciones es un error del
 * operador: null y aviso en voz alta, nunca se elige una al azar.
 */
export function orgDeLlaveBot(
  valor: string,
  env: Record<string, string | undefined> = process.env
): string | null {
  const candidatas = llavesBotPorOrg(env).filter((k) =>
    igualesTiempoConstante(valor, k.valor)
  );
  if (candidatas.length === 0) return null;
  const orgs = new Set(candidatas.map((k) => k.orgId));
  if (orgs.size > 1) {
    console.error(
      `[resolucion-org] AVISO: la misma llave de bot sirve a ${orgs.size} organizaciones ` +
        `(${[...orgs].join(", ")}); ninguna petición se resuelve hasta que cada organización ` +
        `tenga su propia ${PREFIJO_LLAVE_POR_ORG}<ORG>.`
    );
    return null;
  }
  return candidatas[0]?.orgId ?? null;
}

/* ============================================================
 * Fuentes de organización de los modos dinámicos
 * ============================================================ */

/** El cliente OAuth (consentimiento ya firmado) porta su organización. */
async function orgDeClienteOAuth(clientId: string): Promise<string | null> {
  const [fila] = await getDb()
    .select({ organizationId: schema.oauthClient.organizationId })
    .from(schema.oauthClient)
    .where(eq(schema.oauthClient.id, clientId))
    .limit(1);
  return fila?.organizationId ?? null;
}

/** La organización activa de la sesión Better Auth que llama. */
async function orgDeSesion(req: Request): Promise<string | null> {
  const sesion = await leerSesion(req.headers);
  const userId = sesion?.user?.id;
  if (!userId || typeof userId !== "string") return null;
  return resolveActiveOrganizationId(userId);
}

/* ============================================================
 * El punto único de decisión
 * ============================================================ */

export type OpcionesResolucionOrg = {
  /** `/api/v1/*`: la llave/token ya autenticado porta su organización. */
  orgDeLlave?: string | null;
  /** `/api/oauth/*`: el client_id del cuerpo (token, revoke). */
  clientIdOAuth?: string | null;
};

/**
 * La organización de esta petición según la estrategia activa.
 *
 * - `instancia`: lo de siempre, IGNORA la petición (byte a byte igual que
 *   antes — las pruebas de regresión lo congelan).
 * - `llave` / `sesion`: la cadena de fuentes de cada modo, arriba.
 *   Fail-closed: sin fuente conocida → null (el que llama responde 401/409).
 */
export async function resolveOrganizacion(
  req?: Request,
  opciones: OpcionesResolucionOrg = {}
): Promise<string | null> {
  const modo = modoResolucionOrg();
  if (modo === "instancia") return resolveInstanceOrg();

  // El consentimiento ya firmado (un cliente OAuth) vale en ambos modos
  // dinámicos: en `llave` porque el cliente ES una credencial; en `sesion`
  // porque el grant es consentimiento.
  if (opciones.clientIdOAuth) {
    const org = await orgDeClienteOAuth(opciones.clientIdOAuth);
    if (org) return org;
  }

  if (modo === "llave") {
    // /api/v1: la credencial ya autenticada porta su organización.
    if (opciones.orgDeLlave) return opciones.orgDeLlave;
    // /api/bot: llave por organización; la global sigue valiendo para la
    // organización principal (compat con los despliegues que actualizan).
    if (req) {
      const valor = credencialDe(req);
      if (valor) {
        const porOrg = orgDeLlaveBot(valor);
        if (porOrg) return porOrg;
        const global = process.env.BOT_API_KEY;
        if (global && igualesTiempoConstante(valor, global)) return resolveInstanceOrg();
      }
    }
    return null; // llave desconocida → fail-closed
  }

  // modo `sesion`
  if (req) return orgDeSesion(req);
  return null;
}

/** Solo para tests: repone los avisos «una sola vez». */
export function resetAvisosResolucion(): void {
  avisoModoInvalidoHecho = false;
}
