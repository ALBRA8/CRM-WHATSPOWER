import path from "node:path";
import postgres from "postgres";
import type { ZodIssue } from "zod";
import { accesoPruebaActivo } from "@/lib/banderas";
import { getDb, getSql, PG_CONNECTION_OPTIONS, schema } from "@/lib/db";
import { contarOrganizacionesReales } from "@/lib/db/instancia";
import { scoped } from "@/lib/db/tenant";
import { envSchema, safeParseEnv, type Env } from "@/lib/env";
import { resolveInstanceOrg } from "@/server/agents/bot/auth";
import { ENV_MODO_ORG, modoResolucionOrg } from "@/server/organizations/resolucion-org";
import { leerConfigDespacho } from "@/server/agents/brains/config";
import { GENERATED_SECRETS, PLACEHOLDER_PREFIX } from "@/server/platform/doctor/init-env";
import { probeBucket, probeMediaDir } from "@/server/platform/media-dir";
import { testConnection, type ConnectionCheck } from "@/server/channels/whatsapp/connect";
import {
  getCredentialsByOrg,
  tokenLast4,
  type Credentials,
} from "@/server/channels/whatsapp/credentials";

/**
 * `pnpm doctor` — las comprobaciones, una por línea, con el arreglo exacto de
 * cada ✗. Nada aquí imprime: devuelve resultados y el CLI (scripts/doctor.ts)
 * los formatea. Lo que toca red o disco recibe su sonda por parámetro para
 * poder probarse sin Postgres ni Meta.
 *
 * Regla de la casa (constitución I): jamás un secreto en la salida. De las
 * variables secretas solo se dice que están definidas y cuánto miden; de la
 * URL de la base, todo menos la contraseña; del token de WhatsApp, los
 * últimos 4 caracteres, como en la UI.
 */

export type CheckStatus = "ok" | "fail" | "warn" | "skip";

export type CheckResult = {
  status: CheckStatus;
  label: string;
  detail?: string;
  /** Comando o acción exacta para arreglarlo (en todo ✗ y en los avisos). */
  fix?: string;
};

/* ---------- Variables de entorno ---------- */

/**
 * Las variables que el arranque exige: las del esquema sin default ni
 * `.optional()`. Derivadas del esquema, no copiadas: si env.ts gana una
 * obligatoria, el doctor la comprueba solo.
 */
export function requiredEnvKeys(): string[] {
  return Object.entries(envSchema.shape)
    .filter(([, type]) => !type.isOptional())
    .map(([key]) => key);
}

/** Variables cuyo valor jamás se imprime (ni entero ni en parte). */
const SECRET_KEYS = new Set<string>([
  ...Object.keys(GENERATED_SECRETS),
  "DATABASE_URL",
  "OPENROUTER_API_TOKEN",
  "META_APP_SECRET",
  "BOT_API_KEY",
]);

const FIX: Record<string, string> = {
  APP_BASE_URL:
    "en .env: APP_BASE_URL=https://crm.tudominio.com (con docker compose en esta máquina: https://localhost)",
  DATABASE_URL:
    "en .env: DATABASE_URL=postgresql://postgres:<POSTGRES_PASSWORD>@postgres:5432/whatspower (docker compose) o ...@localhost:5432/whatspower (docker-compose.dev.yml)",
  DOMAIN:
    "en .env: DOMAIN=crm.tudominio.com (o localhost para probar aquí); solo lo usa docker compose para el HTTPS de Caddy",
};

export function fixFor(key: string): string {
  if (key in GENERATED_SECRETS) {
    const { openssl } = GENERATED_SECRETS[key as keyof typeof GENERATED_SECRETS];
    const extra = key === "POSTGRES_PASSWORD" ? " (la misma dentro de DATABASE_URL)" : "";
    return `genera uno nuevo con: ${openssl}  y pégalo en .env${extra}; sin .env todavía, pnpm init-env los genera todos`;
  }
  return FIX[key] ?? "revisa la guía de esa variable en .env.example";
}

/** `postgresql://usuario:***@host:puerto/base` — todo menos la contraseña. */
export function redactDatabaseUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.username || "?"}:***@${u.host}${u.pathname}`;
  } catch {
    return "(no se pudo interpretar como URL)";
  }
}

export function describeValue(key: string, value: string): string {
  if (key === "DATABASE_URL") return redactDatabaseUrl(value);
  if (SECRET_KEYS.has(key)) return `definida (${value.length} caracteres)`;
  return value;
}

/**
 * El mensaje de zod en español y sin el valor (zod no lo incluye, pero por si
 * acaso). Zod 4 ya no dice qué recibió: si falta se sabe por `value`.
 */
export function translateIssue(issue: ZodIssue, value?: string): string {
  switch (issue.code) {
    case "invalid_type":
      return value === undefined
        ? "falta"
        : `tipo inválido (se esperaba ${issue.expected})`;
    case "invalid_format":
      return issue.format === "url"
        ? "no es una URL válida (debe empezar por http:// o https://)"
        : issue.message;
    case "too_small":
      return `demasiado corta: mínimo ${issue.minimum} caracteres`;
    default:
      return issue.message;
  }
}

function hasPlaceholder(value: string | undefined): value is string {
  return typeof value === "string" && value.includes(PLACEHOLDER_PREFIX);
}

function checkVar(
  key: string,
  value: string | undefined,
  issue: ZodIssue | undefined,
  required: boolean
): CheckResult {
  if (hasPlaceholder(value)) {
    return {
      status: "fail",
      label: key,
      detail: `sigue con el valor de ejemplo (${PLACEHOLDER_PREFIX}…)`,
      fix: fixFor(key),
    };
  }
  if (issue) {
    return { status: "fail", label: key, detail: translateIssue(issue, value), fix: fixFor(key) };
  }
  const present = typeof value === "string" && value !== "";
  if (!present) {
    return required
      ? { status: "fail", label: key, detail: "falta", fix: fixFor(key) }
      : { status: "skip", label: key, detail: "no definida (opcional)" };
  }
  return { status: "ok", label: key, detail: describeValue(key, value) };
}

export type EnvEvaluation = { results: CheckResult[]; env: Env | null };

/**
 * Pasa el entorno por el MISMO esquema que el arranque (safeParseEnv) y
 * devuelve una línea por variable obligatoria, más una por cada opcional que
 * tenga un problema (también tumban el arranque) o siga con su placeholder.
 */
export function evaluateEnv(source: Record<string, string | undefined>): EnvEvaluation {
  const parsed = safeParseEnv(source);
  const issues = new Map<string, ZodIssue>();
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "");
      if (key && !issues.has(key)) issues.set(key, issue);
    }
  }

  const results: CheckResult[] = [];
  const seen = new Set<string>();
  for (const key of requiredEnvKeys()) {
    seen.add(key);
    results.push(checkVar(key, source[key], issues.get(key), true));
  }
  for (const [key, issue] of issues) {
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(checkVar(key, source[key], issue, false));
  }
  for (const [key, value] of Object.entries(source)) {
    if (seen.has(key) || !hasPlaceholder(value)) continue;
    if ((COMPOSE_ONLY_KEYS as readonly string[]).includes(key)) continue; // las lista evaluateComposeEnv
    seen.add(key);
    results.push(checkVar(key, value, undefined, false));
  }
  return { results, env: parsed.success ? parsed.data : null };
}

/** Variables que no lee la app pero sí docker-compose.yml (Ruta B). */
export const COMPOSE_ONLY_KEYS = ["DOMAIN", "POSTGRES_PASSWORD"] as const;

export function evaluateComposeEnv(source: Record<string, string | undefined>): CheckResult[] {
  const results: CheckResult[] = [];
  for (const key of COMPOSE_ONLY_KEYS) {
    const value = source[key];
    if (hasPlaceholder(value)) {
      results.push(checkVar(key, value, undefined, true));
    } else if (typeof value === "string" && value !== "") {
      results.push({ status: "ok", label: key, detail: describeValue(key, value) });
    } else {
      results.push({
        status: "skip",
        label: key,
        detail: "no definida: solo la usa docker compose (Ruta B)",
        fix: fixFor(key),
      });
    }
  }

  // docker compose arma la DATABASE_URL de la app con POSTGRES_PASSWORD; la
  // de .env solo la leen pnpm dev y este doctor. Si no coinciden, lo que se
  // prueba aquí no es lo que correrá en el contenedor.
  const password = source.POSTGRES_PASSWORD;
  const url = source.DATABASE_URL;
  if (password && url && !hasPlaceholder(password) && !hasPlaceholder(url)) {
    try {
      const u = new URL(url);
      if (u.hostname === "postgres" && decodeURIComponent(u.password) !== password) {
        results.push({
          status: "warn",
          label: "POSTGRES_PASSWORD",
          detail: "no es la contraseña que lleva DATABASE_URL",
          fix: "deja la misma en las dos: docker compose usa POSTGRES_PASSWORD para la base y para la app; DATABASE_URL de .env solo la leen pnpm dev y pnpm doctor",
        });
      }
    } catch {
      // la URL inválida ya salió como ✗ en evaluateEnv
    }
  }
  return results;
}

/* ---------- Base de datos ---------- */

export type DbProbe = (url: string) => Promise<void>;

/** Un `select 1` con las mismas opciones de conexión que la app. */
export const probeDatabase: DbProbe = async (url) => {
  const sql = postgres(url, { max: 1, connect_timeout: 5, ...PG_CONNECTION_OPTIONS });
  try {
    await sql`select 1`;
  } finally {
    await sql.end({ timeout: 1 }).catch(() => {});
  }
};

export async function checkDatabase(
  url: string,
  probe: DbProbe = probeDatabase
): Promise<CheckResult> {
  const started = Date.now();
  try {
    await probe(url);
    return {
      status: "ok",
      label: "DATABASE_URL",
      detail: `select 1 respondió en ${Date.now() - started} ms (${redactDatabaseUrl(url)})`,
    };
  } catch (err) {
    return describeDbError(err, url);
  }
}

export function describeDbError(err: unknown, url: string): CheckResult {
  const code = String((err as { code?: unknown } | null)?.code ?? "");
  const message = err instanceof Error ? err.message : String(err);
  let hostname = "";
  try {
    hostname = new URL(url).hostname;
  } catch {}
  const where = redactDatabaseUrl(url);
  const label = "DATABASE_URL";

  if ((code === "ENOTFOUND" || code === "EAI_AGAIN") && hostname === "postgres") {
    return {
      status: "skip",
      label,
      detail: `el host "postgres" solo existe dentro de la red de docker compose: desde aquí no se puede probar (${where})`,
      fix: "arranca con docker compose up -d y comprueba docker compose ps y docker compose logs app: la app valida la conexión al arrancar y /api/health responde ok cuando la base contesta",
    };
  }
  switch (code) {
    case "ECONNREFUSED":
      return {
        status: "fail",
        label,
        detail: `nada escucha en ${where}`,
        fix: "arranca Postgres: docker compose -f docker-compose.dev.yml up -d (desarrollo local) o docker compose up -d postgres (Ruta B), o corrige host y puerto en DATABASE_URL",
      };
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return {
        status: "fail",
        label,
        detail: `el host no resuelve (${where})`,
        fix: "corrige el host de DATABASE_URL: localhost con docker-compose.dev.yml, postgres dentro de docker compose",
      };
    case "CONNECT_TIMEOUT":
      return {
        status: "fail",
        label,
        detail: `no respondió en 5 s (${where})`,
        fix: "revisa que Postgres esté arriba y que el puerto sea alcanzable desde esta máquina",
      };
    case "28P01":
    case "28000":
      return {
        status: "fail",
        label,
        detail: `usuario o contraseña rechazados (${where})`,
        fix: "la contraseña de DATABASE_URL debe ser la de Postgres (en docker compose, POSTGRES_PASSWORD); si cambiaste la contraseña después del primer arranque, Postgres conserva la vieja en su volumen",
      };
    case "3D000":
      return {
        status: "fail",
        label,
        detail: `la base de datos no existe (${where})`,
        fix: "créala (CREATE DATABASE whatspower) o deja que docker compose la cree con POSTGRES_DB=whatspower",
      };
    default:
      return {
        status: "fail",
        label,
        detail: `${message} (${where})`,
        fix: "revisa DATABASE_URL en .env y que Postgres esté arriba",
      };
  }
}

/* ---------- Adjuntos ---------- */

/**
 * El mismo sondeo que hacen el arranque y `/api/health` (`mediaWritable`,
 * #82): escribir de verdad y borrar el rastro. Sin caché: aquí se quiere la
 * respuesta de ahora.
 */
export async function checkMediaDir(dir: string): Promise<CheckResult> {
  const media = await probeMediaDir(path.resolve(dir));
  if (media.writable) {
    return { status: "ok", label: "MEDIA_DIR", detail: `${media.dir} es escribible` };
  }
  return {
    status: "fail",
    label: "MEDIA_DIR",
    detail: `${media.dir} no es escribible (${media.code}): adjuntos, logo e icono no se podrían guardar`,
    fix: "fuera de Docker: apunta MEDIA_DIR a un directorio escribible (o quítala: el default es ./.dev-media). En Docker no la definas: la imagen usa /data/media y docker compose monta el volumen en /data",
  };
}

/* ---------- WhatsApp (Meta) ---------- */

export type StoredWhatsApp = {
  organization: string;
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  /** null = la fila existe pero no se pudo descifrar con la ENCRYPTION_KEY actual. */
  credentials: Credentials | null;
};

/**
 * Las conexiones guardadas, organización por organización y por la misma
 * puerta que usa la app (getCredentialsByOrg: query acotada + descifrado).
 * WhatsPower raíz no tiene credenciales de WhatsApp en el entorno: viven cifradas
 * en la base.
 */
export async function loadWhatsAppCredentials(): Promise<StoredWhatsApp[]> {
  const db = getDb();
  const orgs = await db
    .select({ id: schema.organization.id, name: schema.organization.name })
    .from(schema.organization);
  const out: StoredWhatsApp[] = [];
  for (const org of orgs) {
    try {
      const credentials = await getCredentialsByOrg(org.id);
      if (!credentials) continue;
      out.push({
        organization: org.name,
        phoneNumberId: credentials.phoneNumberId,
        displayPhoneNumber: credentials.displayPhoneNumber,
        credentials,
      });
    } catch (err) {
      // La fila está, pero el token no descifra: ENCRYPTION_KEY distinta.
      // Cualquier otro error (tabla ausente, BD caída) sí sube.
      if (!isDecryptError(err)) throw err;
      const rows = await db
        .select({
          phoneNumberId: schema.metaCredentials.phoneNumberId,
          displayPhoneNumber: schema.metaCredentials.displayPhoneNumber,
        })
        .from(schema.metaCredentials)
        .where(scoped(schema.metaCredentials.organizationId, org.id))
        .limit(1);
      const row = rows[0];
      if (row) {
        out.push({ organization: org.name, ...row, credentials: null });
      }
    }
  }
  return out;
}

function isDecryptError(err: unknown): boolean {
  // GCM con otra clave: "Unsupported state or unable to authenticate data".
  const message = err instanceof Error ? err.message : "";
  return /unable to authenticate|unsupported state|ENCRYPTION_KEY/i.test(message);
}

export type WhatsAppDeps = {
  load?: () => Promise<StoredWhatsApp[]>;
  test?: (phoneNumberId: string, token: string) => Promise<ConnectionCheck>;
};

/**
 * Una llamada de prueba a Meta por conexión guardada, con el mismo
 * testConnection del wizard (GET del número con el token). Sin conexión
 * guardada no es un fallo: WhatsApp se conecta desde la app.
 */
export async function checkWhatsApp(deps: WhatsAppDeps = {}): Promise<CheckResult[]> {
  const load = deps.load ?? loadWhatsAppCredentials;
  const test = deps.test ?? testConnection;

  let stored: StoredWhatsApp[];
  try {
    stored = await load();
  } catch (err) {
    const code = String((err as { code?: unknown } | null)?.code ?? "");
    if (code === "42P01") {
      return [
        {
          status: "skip",
          label: "WhatsApp",
          detail: "las tablas no existen todavía: las migraciones corren al arrancar la app",
          fix: "docker compose up -d (o pnpm db:migrate en desarrollo) y vuelve a correr pnpm doctor",
        },
      ];
    }
    return [
      {
        status: "warn",
        label: "WhatsApp",
        detail: `no se pudieron leer las conexiones guardadas: ${err instanceof Error ? err.message : String(err)}`,
        fix: "revisa la conexión a la base de datos",
      },
    ];
  }

  if (stored.length === 0) {
    return [
      {
        status: "skip",
        label: "WhatsApp",
        detail: "sin conexión guardada: se conecta desde la app (Configuración → WhatsApp), no es parte de la instalación",
      },
    ];
  }

  const results: CheckResult[] = [];
  for (const item of stored) {
    const label = `WhatsApp ${item.displayPhoneNumber ?? item.phoneNumberId} (${item.organization})`;
    if (!item.credentials) {
      results.push({
        status: "fail",
        label,
        detail: "el token guardado no se pudo descifrar: la ENCRYPTION_KEY no es la misma con la que se guardó",
        fix: "restaura la ENCRYPTION_KEY original o vuelve a pegar el token en Configuración → WhatsApp",
      });
      continue;
    }
    const { token, phoneNumberId } = item.credentials;
    let check: ConnectionCheck;
    try {
      check = await test(phoneNumberId, token);
    } catch (err) {
      results.push({
        status: "warn",
        label,
        detail: `la prueba contra Meta falló: ${err instanceof Error ? err.message : String(err)}`,
        fix: "reintenta en unos minutos",
      });
      continue;
    }
    if (check.ok) {
      const name = check.verifiedName ? ` (${check.verifiedName})` : "";
      results.push({
        status: "ok",
        label,
        detail: `Meta respondió ${check.displayPhoneNumber}${name} · token …${tokenLast4(token)}`,
      });
    } else if (check.code === "invalid_token") {
      results.push({
        status: "fail",
        label,
        detail: `${check.message} (token …${tokenLast4(token)})`,
        fix: "Configuración → WhatsApp: pega un token vigente (modo directo: token de usuario del sistema, que no expira)",
      });
    } else if (check.code === "meta_unavailable") {
      results.push({ status: "warn", label, detail: check.message, fix: "reintenta en unos minutos" });
    } else {
      results.push({
        status: "fail",
        label,
        detail: check.message,
        fix: "revisa el Phone Number ID y el token en Configuración → WhatsApp",
      });
    }
  }
  return results;
}

/* ---------- IA (opcional) ---------- */

export function checkAi(env: Env): CheckResult {
  if (!env.OPENROUTER_API_TOKEN) {
    return {
      status: "skip",
      label: "OPENROUTER_API_TOKEN",
      detail: "no definida: el CRM funciona completo salvo el agente y el Laboratorio",
      fix: "para activarlos, OPENROUTER_API_TOKEN y OPENROUTER_MODEL en .env (guía en .env.example)",
    };
  }
  if (!env.OPENROUTER_MODEL) {
    return {
      status: "warn",
      label: "OPENROUTER_API_TOKEN",
      detail: "definida, pero sin OPENROUTER_MODEL el agente no sabe qué modelo pedir",
      fix: "en .env: OPENROUTER_MODEL=anthropic/claude-sonnet-4.5 (u otro de openrouter.ai/models)",
    };
  }
  const judge = env.OPENROUTER_JUDGE_MODEL ? ` · juez ${env.OPENROUTER_JUDGE_MODEL}` : "";
  return {
    status: "ok",
    label: "OPENROUTER_API_TOKEN",
    detail: `definida · modelo ${env.OPENROUTER_MODEL}${judge}`,
  };
}

/* ---------- Despacho al cerebro (opcional) ---------- */

/**
 * 021 — `BRAIN_DISPATCH_URL` mal puesta no tumba nada: el despacho queda
 * inactivo y contesta el agente incluido, como en 1.5. Por eso es un aviso y
 * no una ✗: es justo el caso que alguien busca cuando «el cerebro no recibe
 * nada». Nunca se imprime la URL entera (puede llevar ruta con secreto).
 */
export function checkDispatch(
  source: Record<string, string | undefined>
): CheckResult {
  const config = leerConfigDespacho(source);
  const label = "BRAIN_DISPATCH_URL";
  if (config.active) {
    return {
      status: "ok",
      label,
      detail: `el CRM le despacha cada turno a ${config.host}, firmado con AGENT_API_KEY + ALBRA_CRM_HMAC_SECRET (contrato §2); el agente incluido queda en silencio`,
    };
  }
  if (config.problem === "url") {
    return {
      status: "warn",
      label,
      detail: "no es una URL http:// o https:// válida (o lleva usuario:clave): el despacho queda INACTIVO",
      fix: "en .env: BRAIN_DISPATCH_URL=http://agente:8000/crm/dispatch (la dirección interna de tu cerebro)",
    };
  }
  if (config.problem === "sin_llave") {
    return {
      status: "warn",
      label,
      detail: `apunta a ${config.host}, pero faltan AGENT_API_KEY y ALBRA_CRM_HMAC_SECRET (mínimo 16 caracteres cada uno): el despacho queda INACTIVO`,
      fix: "en .env: AGENT_API_KEY=$(openssl rand -hex 32) y ALBRA_CRM_HMAC_SECRET=$(openssl rand -hex 32); `pnpm init-env` los genera, y el puente de AGENTE-GENERAL verifica con los mismos",
    };
  }
  return {
    status: "skip",
    label,
    detail: "no definida: contesta el agente incluido, o un cerebro que reciba el webhook por su cuenta",
  };
}

/* ---------- Acceso de prueba (D-033) ---------- */

/**
 * D-033 — El doctor repite EN VOZ ALTA el aviso del arranque: con
 * `PRUEBA_MODE` (o `DEMO_MODE` legacy) activa, cualquiera entra sin registro.
 * No es una ✗ (la instancia funciona: es la puerta de pruebas de una
 * instalación nueva), pero sí un aviso que no se calla, y su retiro es un
 * punto BLOQUEANTE del checklist de producción (CHECKLIST_PRODUCCION_PUENTE
 * C8): apagar la bandera Y cambiar/borrar la cuenta prueba@whatspower.test.
 */
export function checkAccesoPrueba(
  source: Record<string, string | undefined>
): CheckResult {
  const { activa, cual } = accesoPruebaActivo(source);
  const label = "Acceso de prueba";
  if (!activa) {
    return {
      status: "ok",
      label,
      detail: "bandera apagada: POST /api/prueba/sesion no existe en esta instancia (404)",
    };
  }
  return {
    status: "warn",
    label,
    detail:
      `${cual} está ACTIVA: quien llegue a esta instancia puede entrar sin registro ` +
      "y la cuenta prueba@whatspower.test reentra con su contraseña fija",
    fix:
      "para exponer la instancia (BLOQUEANTE, CHECKLIST_PRODUCCION_PUENTE C8): " +
      `quita ${cual} del despliegue y cambia o borra la cuenta prueba@whatspower.test en la BD`,
  };
}

/**
 * Avisa si hay más de una organización no-demo en la BD: API v1, /api/bot/*
 * y OAuth del MCP operan solo sobre la principal (más antigua).
 */
export async function checkOrganizacionesInstancia(): Promise<CheckResult> {
  const label = "Organizaciones (instancia)";
  // PENDIENTES.md §1 (D-035): la estrategia de resolución es visible en el
  // doctor; en el modo por defecto (`instancia`) todo sigue igual que siempre.
  const modo = modoResolucionOrg();
  const modoTxt =
    modo === "instancia" ? "instancia (por defecto)" : `${modo} (${ENV_MODO_ORG})`;
  const total = await contarOrganizacionesReales(getDb());
  if (total === 0) {
    return {
      status: "ok",
      label,
      detail: `instancia virgen (0 organizaciones no-demo); resolución: ${modoTxt}`,
    };
  }
  const principal = await resolveInstanceOrg();
  if (total === 1) {
    return {
      status: "ok",
      label,
      detail: `1 organización principal (${principal ?? "?"}); resolución: ${modoTxt}`,
    };
  }
  return {
    status: "warn",
    label,
    detail:
      `hay ${total} organizaciones no-demo en la BD; resolución: ${modoTxt}. ` +
      (modo === "instancia"
        ? `API v1, /api/bot/* y OAuth del MCP operan SOLO sobre la más antigua (${principal ?? "?"})`
        : `la organización se resuelve por ${modo === "llave" ? "credencial" : "sesión/consentimiento"} por petición`),
    fix:
      "en instalaciones por cliente mantén ALLOW_SIGNUP=false tras el primer registro; " +
      "para multi-organización en ChatX ver CONTEXTO CRM/00_MASTER/PENDIENTES.md",
  };
}

/* ---------- Salida ---------- */

const MARK: Record<CheckStatus, string> = { ok: "✓", fail: "✗", warn: "!", skip: "-" };

export function formatResult(r: CheckResult): string {
  const head = `${MARK[r.status]} ${r.label}${r.detail ? ` — ${r.detail}` : ""}`;
  return r.fix && r.status !== "ok" ? `${head}\n    → ${r.fix}` : head;
}

export function summarize(results: CheckResult[]) {
  const count = (status: CheckStatus) => results.filter((r) => r.status === status).length;
  const fail = count("fail");
  return { ok: count("ok"), fail, warn: count("warn"), skip: count("skip"), exitCode: fail > 0 ? 1 : 0 };
}

/**
 * 037 — Con `MEDIA_STORE=bucket`, el mismo sondeo que el arranque: escribir y
 * borrar un objeto en el bucket. Sin la bandera no se menciona (constitución
 * II.3.1: apagado, el conector no existe). Solo enseña el host, nunca llaves.
 */
export async function checkMediaBucket(env: Record<string, string | undefined>): Promise<CheckResult | null> {
  if ((env.MEDIA_STORE ?? "").trim().toLowerCase() !== "bucket") return null;
  const label = "Bucket de adjuntos";
  const { MEDIA_BUCKET_ENDPOINT: endpoint, MEDIA_BUCKET_NAME: bucket, MEDIA_BUCKET_KEY_ID: keyId, MEDIA_BUCKET_SECRET: secret } = env;
  if (!endpoint || !bucket || !keyId || !secret) {
    return {
      status: "fail",
      label,
      detail: "MEDIA_STORE=bucket pero faltan variables del bucket: los adjuntos se guardan en disco",
      fix: "define MEDIA_BUCKET_ENDPOINT, MEDIA_BUCKET_NAME, MEDIA_BUCKET_KEY_ID y MEDIA_BUCKET_SECRET (y MEDIA_BUCKET_REGION si no es `auto`), o quita MEDIA_STORE",
    };
  }
  let host: string;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocolo");
    host = url.host;
  } catch {
    return { status: "fail", label, detail: "MEDIA_BUCKET_ENDPOINT no es una URL http(s)", fix: "p. ej. http://minio:9000 o https://<cuenta>.r2.cloudflarestorage.com" };
  }
  const r = await probeBucket({
    endpoint: endpoint.replace(/\/+$/, ""),
    bucket,
    accessKeyId: keyId,
    secretAccessKey: secret,
    region: env.MEDIA_BUCKET_REGION || "auto",
  });
  if (r.writable) return { status: "ok", label, detail: `${host}/${bucket} acepta escrituras` };
  return {
    status: "fail",
    label,
    detail: `${host}/${bucket} no acepta escrituras (${r.code}): los adjuntos se guardan en disco mientras tanto`,
    fix: "revisa que el bucket exista, la llave y su permiso de escritura, y la región (MinIO y R2: `auto` o `us-east-1`)",
  };
}

/**
 * B1 (ADR-001 §1, D-039/D-040) — informa la superficie nueva: las tres
 * tablas del consentimiento/supresión/candados (migración 0037) y las seis
 * rutas que las exponen. El CRM es el dueño ÚNICO de la capacidad; 2A/2B
 * la consumen desde la Fase B2 vía CrmPort. Una tabla ausente es FAIL con
 * el arreglo exacto: sin ella la condición de envío fail-closed no existe.
 */
export async function checkSuperficieConsentimiento(): Promise<CheckResult> {
  const label = "Consentimiento, supresión y candados (B1)";
  const tablas = ["contact_consent", "contact_suppression", "conversation_lock"] as const;
  const sql = getSql();
  const existentes: string[] = [];
  for (const t of tablas) {
    // El nombre viene de una lista fija del código, nunca de fuera.
    const filas = await sql.unsafe(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`,
      [t]
    );
    if (filas.length > 0) existentes.push(t);
  }
  if (existentes.length < tablas.length) {
    const faltan = tablas.filter((t) => !existentes.includes(t));
    return {
      status: "fail",
      label,
      detail: `faltan las tablas ${faltan.join(", ")}: la condición de envío fail-closed (consentimiento, supresión, candados) no existe todavía`,
      fix: "aplica las migraciones: docker compose recrea la base con 0037 incluido, o pnpm migrate con la DATABASE_URL del despliegue",
    };
  }
  const contar = async (t: string): Promise<number> => {
    const filas = await sql.unsafe(`SELECT count(*)::int AS n FROM ${t}`);
    return (filas[0] as { n: number } | undefined)?.n ?? 0;
  };
  const consent = await contar("contact_consent");
  const supr = await contar("contact_suppression");
  const locks = await contar("conversation_lock");
  return {
    status: "ok",
    label,
    detail:
      `tablas 0037 presentes · contact_consent: ${consent} · contact_suppression: ${supr} · conversation_lock: ${locks} · ` +
      "superficie: /api/bot/{consentimiento,supresion,lock} + /api/v1/{consentimiento,supresion,lock} (resolveOrganizacion D-035); consumo por 2A/2B desde la Fase B2 (CrmPort)",
  };
}

/* ---------- Aislamiento de BD (segunda valla: RLS) ---------- */

/**
 * D-043 — La «segunda valla» del modelo multi-tenant (RLS) se puede aplicar
 * sin que proteja nada, y el operador no tenía forma de saberlo:
 *
 * - PostgreSQL IGNORA la RLS para un rol `SUPERUSER` (el `postgres`/`whatspower`
 *   de los compose lo es), aunque las políticas tengan `FORCE`. Ese es el modo
 *   en el que corre el CRM hoy: la valla efectiva es `scoped()` en la app.
 * - Con un rol sin privilegios (`whatspower_runtime`, `NOBYPASSRLS`) la RLS sí
 *   muerde, pero la app todavía NO fija `app.current_org` por transacción
 *   (PENDIENTES §8): definir `DATABASE_URL_RUNTIME` hoy deja TODA consulta de
 *   dominio en 0 filas.
 * - Aplicar `003_rls_policies.sql` a medias (lista fija de tablas) deja tablas
 *   sin política: siempre 0 filas para ese rol.
 *
 * Esta comprobación mira HECHOS (rol, catálogo y un sondeo real con y sin
 * contexto) y dice en voz alta cuál de los tres estados es el del despliegue.
 * La evaluación es pura (`evaluarAislamiento`) para poder probarla sin Postgres.
 */
export type HechosAislamiento = {
  rol: string;
  superusuario: boolean;
  bypassRls: boolean;
  /** Tablas de public con columna `organization_id` (relkind 'r'). */
  tablasOrgScoped: number;
  /** De ellas, con `relrowsecurity`. */
  conRls: number;
  /** De ellas, con una política `tenant_isolation` creada. */
  conPolitica: number;
  /** Tabla usada para el sondeo funcional (null si no hubo con qué). */
  tablaSonda: string | null;
  /** Filas visibles sin contexto. null = no se pudo sondear. */
  filasSinContexto: number | null;
  /** Filas visibles con `app.current_org` fijado en la transacción. */
  filasConContexto: number | null;
};

export function evaluarAislamiento(h: HechosAislamiento): CheckResult {
  const label = "Aislamiento de BD (RLS)";
  const sondeo =
    h.tablaSonda === null
      ? "sin sondeo (no hay tabla de dominio con filas para probar)"
      : `sondeo en ${h.tablaSonda}: ${h.filasSinContexto ?? "?"} filas sin contexto · ${h.filasConContexto ?? "?"} con contexto`;

  if (h.tablasOrgScoped === 0) {
    return {
      status: "skip",
      label,
      detail: "no hay tablas de dominio con organization_id: nada que aislar todavía",
    };
  }

  if (h.conRls === 0) {
    return {
      status: "ok",
      label,
      detail:
        `RLS no aplicada (0/${h.tablasOrgScoped} tablas): el aislamiento efectivo es scoped() en la app ` +
        `(primera valla). La valla de BD se activa con infra/sql/003_rls_policies.sql y solo tiene efecto ` +
        `con un rol sin privilegios de superusuario`,
    };
  }

  // Con un rol que IGNORA la RLS (superusuario o BYPASSRLS), cualquier estado
  // de las políticas es inerte: ni una tabla parcial rompe nada ni una completa
  // protege. Va ANTES de juzgar parcial/completa para no dar un ✗ falso.
  if (h.superusuario || h.bypassRls) {
    const cobertura = `${h.conRls}/${h.tablasOrgScoped}`;
    return {
      status: "warn",
      label,
      detail:
        `RLS aplicada en ${cobertura} tablas, pero INERTE para este despliegue: ` +
        `el rol «${h.rol}» ${h.superusuario ? "es SUPERUSER y PostgreSQL ignora la RLS" : "tiene BYPASSRLS"}` +
        ` · ${sondeo}. El aislamiento efectivo hoy es scoped() (primera valla)`,
      fix:
        "es el modo soportado por ahora: la valla de BD solo muerde con DATABASE_URL_RUNTIME (whatspower_runtime), " +
        "y eso exige el contexto por transacción que aún NO existe (PENDIENTES §8, D-043)",
    };
  }

  if (h.conRls < h.tablasOrgScoped) {
    const faltan = h.tablasOrgScoped - h.conRls;
    return {
      status: "fail",
      label,
      detail: `RLS PARCIAL: ${h.conRls}/${h.tablasOrgScoped} tablas org-scoped (${faltan} sin RLS) — las tablas sin política devuelven 0 filas para cualquier rol sujeto a RLS · ${sondeo}`,
      fix: "re-ejecuta infra/sql/003_rls_policies.sql completo (descubre las tablas dinámicamente y aborta si alguna queda sin política)",
    };
  }

  if (h.conPolitica < h.conRls) {
    const sinPolitica = h.conRls - h.conPolitica;
    return {
      status: "fail",
      label,
      detail: `RLS activada en ${h.conRls} tablas pero ${sinPolitica} sin la política tenant_isolation: esas tablas devuelven 0 filas siempre · ${sondeo}`,
      fix: "re-ejecuta infra/sql/003_rls_policies.sql: crea/repone la política tenant_isolation en cada tabla org-scoped",
    };
  }

  // Aquí el rol SÍ está sujeto a la RLS (los casos inertes se resolvieron
  // arriba): el fail-closed es real y hay que mirar el sondeo.
  const resumen =
    `RLS aplicada en ${h.conRls}/${h.tablasOrgScoped} tablas y el rol «${h.rol}» SÍ está sujeto a ella` +
    ` · ${sondeo}`;

  if (h.filasConContexto === null || h.filasSinContexto === null) {
    return {
      status: "warn",
      label,
      detail: `${resumen}: no se pudo confirmar que la política filtre (sin datos para probar)`,
      fix: "con datos en la instancia, repite pnpm doctor para confirmar el fail-closed",
    };
  }
  if (h.filasSinContexto > 0) {
    return {
      status: "fail",
      label,
      detail: `RLS activa para «${h.rol}», pero NO filtra: ${h.filasSinContexto} filas visibles sin contexto · ${sondeo}`,
      fix: "revisa que la política tenant_isolation use current_setting('app.current_org', true) y que la tabla tenga FORCE RLS",
    };
  }
  if (h.filasConContexto === 0) {
    return {
      status: "skip",
      label,
      detail: `${resumen}: tabla de sondeo vacía, no se puede confirmar que el contexto restaure la visibilidad`,
    };
  }
  return {
    status: "fail",
    label,
    detail:
      `el rol «${h.rol}» está sujeto a RLS y la app NO fija app.current_org: TODA consulta de dominio devuelve 0 filas ` +
      `· ${sondeo}`,
    fix:
      "vuelve al rol dueño (quita DATABASE_URL_RUNTIME) hasta que exista la propagación de contexto por transacción (PENDIENTES §8, D-043)",
  };
}

/** Reúne los hechos del despliegue real (rol, catálogo y un sondeo con/sin contexto). */
export async function checkAislamientoBd(): Promise<CheckResult> {  const db = getSql();
  const [rol] = await db`
    SELECT current_user AS nombre,
           COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = current_user), false) AS superusuario,
           COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user), false) AS bypass
  ` as unknown as { nombre: string; superusuario: boolean; bypass: boolean }[];

  const [tablas] = await db`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE c.relrowsecurity)::int AS con_rls,
           count(*) FILTER (
             WHERE EXISTS (
               SELECT 1 FROM pg_policies p
                WHERE p.schemaname = 'public' AND p.tablename = c.relname
                  AND p.policyname = 'tenant_isolation'
             )
           )::int AS con_politica
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
       AND EXISTS (
         SELECT 1 FROM information_schema.columns ic
          WHERE ic.table_schema = 'public' AND ic.table_name = c.relname
            AND ic.column_name = 'organization_id'
       )
  ` as unknown as { total: number; con_rls: number; con_politica: number }[];

  const hechos: HechosAislamiento = {
    rol: rol?.nombre ?? "desconocido",
    superusuario: rol?.superusuario ?? false,
    bypassRls: rol?.bypass ?? false,
    tablasOrgScoped: tablas?.total ?? 0,
    conRls: tablas?.con_rls ?? 0,
    conPolitica: tablas?.con_politica ?? 0,
    tablaSonda: null,
    filasSinContexto: null,
    filasConContexto: null,
  };

  // Sondeo funcional: la misma consulta sin contexto y con `app.current_org`
  // fijado (SET LOCAL vía set_config(..., true): no deja rastro en el pool).
  const [org] = await db`SELECT id FROM organization ORDER BY created_at, id LIMIT 1` as unknown as { id: string }[];
  if (org?.id) {
    // Nombres de una lista FIJA: el identificador no llega nunca de fuera.
    const candidatas = ["conversation", "contact", "lead"] as const;
    const existentes = await db`
      SELECT c.relname::text AS nombre
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND c.relname = ANY(${candidatas as unknown as string[]})
    ` as unknown as { nombre: string }[];
    const sonda = candidatas.find((t) => existentes.some((e) => e.nombre === t));
    if (sonda) {
      const sin = await db.unsafe(`SELECT count(*)::int AS n FROM "${sonda}"`);
      const con = await db.begin(async (tx) => {
        await tx`SELECT set_config('app.current_org', ${org.id}, true)`;
        const filas = await tx.unsafe(`SELECT count(*)::int AS n FROM "${sonda}"`);
        return filas;
      });
      hechos.tablaSonda = sonda;
      hechos.filasSinContexto = (sin[0] as { n: number } | undefined)?.n ?? null;
      hechos.filasConContexto = (con[0] as { n: number } | undefined)?.n ?? null;
    }
  }

  return evaluarAislamiento(hechos);
}

/* ---------- Puente QR (opcional, 080) ---------- */

/**
 * D-045 — El puente QR es un proceso APARTE. Cuando no está corriendo, la UI
 * solo decía «No se pudo conectar»; el operador no tenía forma de saber si
 * faltaba configuración, si el proceso estaba apagado o si el puerto era otro.
 *
 * Esta comprobación separa esos tres casos y da el arreglo exacto. El secreto
 * NUNCA se imprime: solo se informa su longitud y si cumple el mínimo.
 */
export type HechosPuenteQr = {
  tieneUrl: boolean;
  tieneSecreto: boolean;
  /** La URL parsea como http(s). */
  urlValida: boolean;
  /** La URL lleva usuario:clave embebidos (no debe). */
  urlConCredenciales: boolean;
  secretoLargo: number;
  /** `host:puerto` del puente, sin secreto. */
  destino: string | null;
  /** null = no se sondeó (configuración incompleta). */
  alcanzable: boolean | null;
  saludOk: boolean | null;
};

const SECRETO_QR_MINIMO = 16;

export function evaluarPuenteQr(h: HechosPuenteQr): CheckResult {
  const label = "Puente QR (WhatsApp por QR)";

  if (!h.tieneUrl && !h.tieneSecreto) {
    return {
      status: "skip",
      label,
      detail:
        "no configurado: el CRM funciona igual (la tarjeta «Conectar por QR» no aparece). " +
        "Se enciende con WA_QR_BRIDGE_URL + WA_QR_BRIDGE_SECRET y el servicio de services/qr-bridge",
    };
  }

  if (!h.tieneUrl || !h.tieneSecreto) {
    const falta = !h.tieneUrl ? "WA_QR_BRIDGE_URL" : "WA_QR_BRIDGE_SECRET";
    return {
      status: "fail",
      label,
      detail: `configuración a medias: falta ${falta}. Con una sola de las dos, la tarjeta no aparece`,
      fix:
        "define las DOS con el mismo secreto del puente (QR_BRIDGE_SECRET) o quita la que quede " +
        "(sin ninguna, el CRM funciona igual)",
    };
  }

  if (!h.urlValida) {
    return {
      status: "fail",
      label,
      detail: "WA_QR_BRIDGE_URL no es una URL válida",
      fix: "usa la URL base del puente, p. ej. WA_QR_BRIDGE_URL=http://127.0.0.1:3002",
    };
  }

  if (h.urlConCredenciales) {
    return {
      status: "fail",
      label,
      detail: "WA_QR_BRIDGE_URL lleva usuario:clave embebidos (acabarían en logs y mensajes)",
      fix: "deja la URL limpia (http://host:puerto) y pon el secreto solo en WA_QR_BRIDGE_SECRET",
    };
  }

  if (h.secretoLargo < SECRETO_QR_MINIMO) {
    return {
      status: "fail",
      label,
      detail: `WA_QR_BRIDGE_SECRET mide ${h.secretoLargo} caracteres (mínimo ${SECRETO_QR_MINIMO})`,
      fix: "genera uno con: openssl rand -hex 24 (el MISMO valor en QR_BRIDGE_SECRET del puente)",
    };
  }

  const donde = h.destino ?? "el puente configurado";

  if (h.alcanzable === false) {
    return {
      status: "fail",
      label,
      detail: `el puente no responde en ${donde}: el proceso está apagado o el puerto es otro`,
      fix:
        "arráncalo con INICIAR_ECOSISTEMA.bat (o node services/qr-bridge/daemon.mjs con QR_BRIDGE_PORT=" +
        `${donde.split(":").at(-1) ?? "3002"}); luego reintenta «Conectar por QR»`,
    };
  }

  if (h.saludOk === false) {
    return {
      status: "warn",
      label,
      detail: `el puente responde en ${donde} pero /v1/health no está ok`,
      fix: "revisa el log del puente: suele ser QR_SESSIONS_KEY ausente o el secreto distinto del CRM",
    };
  }

  return {
    status: "ok",
    label,
    detail: `puente alcanzable en ${donde} · secreto de ${h.secretoLargo} caracteres · sesiones cifradas en el puente`,
  };
}

/** Sondea de verdad el puente configurado (nunca imprime el secreto). */
export async function checkPuenteQr(
  source: Record<string, string | undefined> = process.env
): Promise<CheckResult> {
  const rawUrl = source.WA_QR_BRIDGE_URL?.trim() ?? "";
  const rawSecret = source.WA_QR_BRIDGE_SECRET?.trim() ?? "";
  const hechos: HechosPuenteQr = {
    tieneUrl: rawUrl.length > 0,
    tieneSecreto: rawSecret.length > 0,
    urlValida: false,
    urlConCredenciales: false,
    secretoLargo: rawSecret.length,
    destino: null,
    alcanzable: null,
    saludOk: null,
  };

  if (hechos.tieneUrl) {
    try {
      const u = new URL(rawUrl);
      hechos.urlValida = u.protocol === "http:" || u.protocol === "https:";
      hechos.urlConCredenciales = Boolean(u.username || u.password);
      hechos.destino = u.port ? `${u.hostname}:${u.port}` : u.hostname;
    } catch {
      hechos.urlValida = false;
    }
  }

  const puedeSondear =
    hechos.tieneUrl &&
    hechos.tieneSecreto &&
    hechos.urlValida &&
    !hechos.urlConCredenciales &&
    hechos.secretoLargo >= SECRETO_QR_MINIMO;

  if (puedeSondear) {
    try {
      const res = await fetch(`${rawUrl.replace(/\/+$/, "")}/v1/health`, {
        signal: AbortSignal.timeout(3000),
      });
      hechos.alcanzable = true;
      hechos.saludOk = res.ok;
    } catch {
      hechos.alcanzable = false;
    }
  }

  return evaluarPuenteQr(hechos);
}
