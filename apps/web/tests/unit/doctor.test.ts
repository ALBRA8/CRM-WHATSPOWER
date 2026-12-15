import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Todo lo que toca la base recibe su sonda por parámetro; aquí no hay
// Postgres ni drizzle. Se mockea la capa de BD para que el módulo cargue sin
// ella (como en credentials.test.ts) y la prueba siga siendo unitaria.
vi.mock("@/lib/db", () => ({ getDb: vi.fn(), schema: {}, PG_CONNECTION_OPTIONS: {} }));
vi.mock("@/lib/db/tenant", () => ({ scoped: vi.fn() }));

import {
  checkDatabase,
  checkMediaDir,
  checkWhatsApp,
  describeDbError,
  evaluateComposeEnv,
  evaluateEnv,
  evaluarAislamiento,
  evaluarPuenteQr,
  formatResult,
  requiredEnvKeys,
  summarize,
  type CheckResult,
} from "@/server/platform/doctor/checks";
import { renderInitEnv } from "@/server/platform/doctor/init-env";
import type { Credentials } from "@/server/channels/whatsapp/credentials";

/**
 * `pnpm doctor` usa el MISMO esquema que el arranque (safeParseEnv) y, para
 * cada ✗, dice el comando exacto. Y jamás imprime un secreto: aquí se busca
 * cada valor secreto en la salida formateada, no solo en los campos.
 */

const RAIZ = path.resolve(import.meta.dirname, "..", "..");
const EJEMPLO = readFileSync(path.join(RAIZ, ".env.example"), "utf8");

const VALIDO = {
  APP_BASE_URL: "https://localhost",
  DATABASE_URL: "postgresql://postgres:pw-secreta-xyz@postgres:5432/whatspower",
  BETTER_AUTH_SECRET: "secreto-de-sesiones-" + "s".repeat(24),
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  META_WEBHOOK_VERIFY_TOKEN: "token-verificacion-" + "t".repeat(45),
};

const porLabel = (results: CheckResult[], label: string) =>
  results.find((r) => r.label === label);

const salida = (results: CheckResult[]) => results.map(formatResult).join("\n");

describe("requiredEnvKeys", () => {
  it("son las del esquema sin default ni optional, sin copiarlas a mano", () => {
    expect(requiredEnvKeys()).toEqual([
      "APP_BASE_URL",
      "DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "ENCRYPTION_KEY",
      "META_WEBHOOK_VERIFY_TOKEN",
    ]);
  });
});

describe("evaluateEnv", () => {
  it("un entorno válido: una ✓ por obligatoria y el env parseado", () => {
    const { results, env } = evaluateEnv(VALIDO);
    expect(results.map((r) => r.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(env?.APP_BASE_URL).toBe("https://localhost");
  });

  it("lo que deja pnpm init-env pasa entero", () => {
    const { results, env } = evaluateEnv(parseEnv(renderInitEnv(EJEMPLO).content));
    expect(results.every((r) => r.status === "ok")).toBe(true);
    expect(env).not.toBeNull();
  });

  it("el .env.example copiado tal cual: cada placeholder sale ✗ con su comando", () => {
    const { results, env } = evaluateEnv(parseEnv(EJEMPLO));
    expect(env).toBeNull();
    for (const key of requiredEnvKeys()) {
      const r = porLabel(results, key);
      expect(r?.status, key).toBe("fail");
      expect(r?.detail, key).toContain("REEMPLAZA_");
    }
    expect(porLabel(results, "BETTER_AUTH_SECRET")?.fix).toContain("openssl rand -base64 32");
    expect(porLabel(results, "ENCRYPTION_KEY")?.fix).toContain("openssl rand -base64 32");
    expect(porLabel(results, "META_WEBHOOK_VERIFY_TOKEN")?.fix).toContain("openssl rand -hex 32");
    expect(porLabel(results, "APP_BASE_URL")?.fix).toContain("https://");
    // Las de compose las lista evaluateComposeEnv: aquí no se duplican.
    expect(porLabel(results, "DOMAIN")).toBeUndefined();
    expect(porLabel(results, "POSTGRES_PASSWORD")).toBeUndefined();
  });

  it("una variable que falta y una ENCRYPTION_KEY mal generada: mensaje en español y el arreglo", () => {
    const source: Record<string, string> = { ...VALIDO, ENCRYPTION_KEY: "corta" };
    delete source.META_WEBHOOK_VERIFY_TOKEN;
    const { results } = evaluateEnv(source);
    const token = porLabel(results, "META_WEBHOOK_VERIFY_TOKEN");
    expect(token?.status).toBe("fail");
    expect(token?.detail).toBe("falta");
    expect(token?.fix).toContain("openssl rand -hex 32");
    const key = porLabel(results, "ENCRYPTION_KEY");
    expect(key?.status).toBe("fail");
    expect(key?.detail).toContain("32 bytes");
  });

  it("una URL mal escrita y un secreto corto se explican sin inglés", () => {
    const { results } = evaluateEnv({
      ...VALIDO,
      APP_BASE_URL: "crm.ejemplo.com",
      BETTER_AUTH_SECRET: "corto",
    });
    expect(porLabel(results, "APP_BASE_URL")?.detail).toContain("no es una URL válida");
    expect(porLabel(results, "BETTER_AUTH_SECRET")?.detail).toContain("mínimo 16");
  });

  it("una opcional mal escrita también sale ✗: tumba el arranque igual", () => {
    const { results, env } = evaluateEnv({ ...VALIDO, OPENROUTER_BASE_URL: "no-es-url" });
    expect(env).toBeNull();
    expect(porLabel(results, "OPENROUTER_BASE_URL")?.status).toBe("fail");
  });

  it("jamás imprime un secreto: ni en ✓ ni en ✗", () => {
    const texto = salida(evaluateEnv(VALIDO).results);
    expect(texto).not.toContain("pw-secreta-xyz");
    expect(texto).not.toContain(VALIDO.BETTER_AUTH_SECRET);
    expect(texto).not.toContain(VALIDO.ENCRYPTION_KEY);
    expect(texto).not.toContain(VALIDO.META_WEBHOOK_VERIFY_TOKEN);
    expect(texto).toContain("postgresql://postgres:***@postgres:5432/whatspower");
    expect(texto).toContain("definida (44 caracteres)");

    const roto = salida(
      evaluateEnv({ ...VALIDO, ENCRYPTION_KEY: "clave-rota-no-base64-zzz" }).results
    );
    expect(roto).not.toContain("clave-rota-no-base64-zzz");
  });
});

describe("evaluateComposeEnv (DOMAIN y POSTGRES_PASSWORD)", () => {
  it("placeholder: ✗ con su arreglo; ausente: solo informativo", () => {
    const conPlaceholder = evaluateComposeEnv(parseEnv(EJEMPLO));
    expect(porLabel(conPlaceholder, "DOMAIN")?.status).toBe("fail");
    expect(porLabel(conPlaceholder, "POSTGRES_PASSWORD")?.status).toBe("fail");
    expect(porLabel(conPlaceholder, "POSTGRES_PASSWORD")?.fix).toContain("openssl rand -hex 24");

    const ausentes = evaluateComposeEnv(VALIDO);
    expect(ausentes.map((r) => r.status)).toEqual(["skip", "skip"]);
  });

  it("avisa cuando POSTGRES_PASSWORD no es la contraseña de DATABASE_URL (host postgres)", () => {
    const results = evaluateComposeEnv({ ...VALIDO, DOMAIN: "localhost", POSTGRES_PASSWORD: "otra" });
    const aviso = results.find((r) => r.status === "warn");
    expect(aviso?.label).toBe("POSTGRES_PASSWORD");
    expect(aviso?.fix).toContain("docker compose");
    expect(salida(results)).not.toContain("pw-secreta-xyz");
  });

  it("no avisa cuando coinciden", () => {
    const results = evaluateComposeEnv({ ...VALIDO, DOMAIN: "localhost", POSTGRES_PASSWORD: "pw-secreta-xyz" });
    expect(results.every((r) => r.status === "ok")).toBe(true);
  });
});

describe("checkDatabase", () => {
  const url = VALIDO.DATABASE_URL;

  it("select 1 responde: ✓ con la URL sin contraseña", async () => {
    const r = await checkDatabase(url, async () => {});
    expect(r.status).toBe("ok");
    expect(r.detail).toContain("postgres:***@");
    expect(formatResult(r)).not.toContain("pw-secreta-xyz");
  });

  it("ECONNREFUSED: nada escucha, y cómo arrancar Postgres", async () => {
    const r = await checkDatabase(url, async () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    });
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("nada escucha");
    expect(r.fix).toContain("docker compose");
  });

  it("el host «postgres» sin resolver no es un fallo: es la red interna de compose", () => {
    const r = describeDbError(Object.assign(new Error("getaddrinfo ENOTFOUND postgres"), { code: "ENOTFOUND" }), url);
    expect(r.status).toBe("skip");
    expect(r.fix).toContain("docker compose up -d");
  });

  it("otro host sin resolver sí es ✗", () => {
    const r = describeDbError(
      Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }),
      "postgresql://postgres:x@bd.interna:5432/whatspower"
    );
    expect(r.status).toBe("fail");
  });

  it("28P01: contraseña rechazada, y dónde se corrige", () => {
    const r = describeDbError(Object.assign(new Error("password authentication failed"), { code: "28P01" }), url);
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("contraseña");
    expect(r.fix).toContain("POSTGRES_PASSWORD");
    expect(formatResult(r)).not.toContain("pw-secreta-xyz");
  });
});

describe("checkMediaDir", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), "whatspower-doctor-media-"));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it("directorio escribible (lo crea si falta): ✓", async () => {
    const r = await checkMediaDir(path.join(tmp, "media"));
    expect(r.status).toBe("ok");
  });

  it("no escribible: ✗ con qué hacer dentro y fuera de Docker", async () => {
    const archivo = path.join(tmp, "no-soy-directorio");
    await writeFile(archivo, "x");
    const r = await checkMediaDir(path.join(archivo, "media"));
    expect(r.status).toBe("fail");
    expect(r.fix).toContain("/data");
  });
});

describe("checkWhatsApp", () => {
  const credenciales = (token: string): Credentials => ({
    id: "cred_1",
    organizationId: "org_1",
    wabaId: "waba1",
    messagingAccountId: null,
    phoneNumberId: "pn1",
    displayPhoneNumber: "+52 1 55 0000 0000",
    verifiedName: "Ferretería",
    status: "connected",
    coexistence: false,
    token,
  });
  const guardada = (token: string) => ({
    organization: "Ferretería El Martillo",
    phoneNumberId: "pn1",
    displayPhoneNumber: "+52 1 55 0000 0000",
    credentials: credenciales(token),
  });

  it("sin conexión guardada: informativo, no ✗ (se conecta desde la app)", async () => {
    const [r] = await checkWhatsApp({ load: async () => [] });
    expect(r?.status).toBe("skip");
    expect(r?.detail).toContain("Configuración → WhatsApp");
  });

  it("token vigente: ✓ con los últimos 4 del token y nunca el token entero", async () => {
    const token = "EAAG-token-super-secreto-abcd";
    const [r] = await checkWhatsApp({
      load: async () => [guardada(token)],
      test: async () => ({ ok: true, displayPhoneNumber: "+52 55 0000 0000", verifiedName: "Ferretería" }),
    });
    expect(r?.status).toBe("ok");
    expect(r?.detail).toContain("…abcd");
    expect(formatResult(r!)).not.toContain("EAAG-token");
  });

  it("token vencido: ✗ y el arreglo es pegar uno nuevo en la app", async () => {
    const [r] = await checkWhatsApp({
      load: async () => [guardada("EAAG-vencido-9999")],
      test: async () => ({ ok: false, code: "invalid_token", message: "El token no es válido o expiró." }),
    });
    expect(r?.status).toBe("fail");
    expect(r?.fix).toContain("Configuración → WhatsApp");
    expect(formatResult(r!)).not.toContain("EAAG-vencido");
  });

  it("Meta caída: aviso, no ✗ (no es algo que el usuario arregle)", async () => {
    const [r] = await checkWhatsApp({
      load: async () => [guardada("EAAG-x-1234")],
      test: async () => ({ ok: false, code: "meta_unavailable", message: "Meta no está disponible" }),
    });
    expect(r?.status).toBe("warn");
  });

  it("una fila que no descifra apunta a la ENCRYPTION_KEY", async () => {
    const [r] = await checkWhatsApp({
      load: async () => [{ ...guardada("x"), credentials: null }],
    });
    expect(r?.status).toBe("fail");
    expect(r?.detail).toContain("ENCRYPTION_KEY");
  });

  it("tablas sin migrar (42P01): informativo, con el paso que las crea", async () => {
    const [r] = await checkWhatsApp({
      load: async () => {
        throw Object.assign(new Error('relation "organization" does not exist'), { code: "42P01" });
      },
    });
    expect(r?.status).toBe("skip");
    expect(r?.fix).toContain("docker compose up -d");
  });
});

describe("formatResult y summarize", () => {
  it("✓ en una línea; ✗ con la flecha del arreglo debajo", () => {
    expect(formatResult({ status: "ok", label: "X", detail: "bien" })).toBe("✓ X — bien");
    expect(formatResult({ status: "fail", label: "X", detail: "mal", fix: "haz esto" })).toBe(
      "✗ X — mal\n    → haz esto"
    );
  });

  it("sale con 1 solo si hay ✗: los avisos y lo informativo no cuentan", () => {
    const ok: CheckResult = { status: "ok", label: "a" };
    const warn: CheckResult = { status: "warn", label: "b" };
    const skip: CheckResult = { status: "skip", label: "c" };
    const fail: CheckResult = { status: "fail", label: "d" };
    expect(summarize([ok, warn, skip]).exitCode).toBe(0);
    expect(summarize([ok, warn, skip, fail])).toMatchObject({ ok: 1, warn: 1, skip: 1, fail: 1, exitCode: 1 });
  });
});

/**
 * D-043 — La segunda valla (RLS) puede estar aplicada y no proteger nada.
 * Lo que se congela aquí es la LECTURA de los hechos: cada estado del
 * despliegue produce exactamente un veredicto y, cuando es ✗, dice qué hacer.
 */
describe("evaluarAislamiento (segunda valla RLS)", () => {
  const base = {
    rol: "whatspower",
    superusuario: false,
    bypassRls: false,
    tablasOrgScoped: 38,
    conRls: 38,
    conPolitica: 38,
    tablaSonda: "conversation" as string | null,
    filasSinContexto: 0 as number | null,
    filasConContexto: 12 as number | null,
  };

  it("sin tablas de dominio no hay nada que aislar", () => {
    const r = evaluarAislamiento({ ...base, tablasOrgScoped: 0, conRls: 0, conPolitica: 0 });
    expect(r.status).toBe("skip");
  });

  it("RLS sin aplicar es el estado soportado: lo dice sin alarmar", () => {
    const r = evaluarAislamiento({ ...base, conRls: 0, conPolitica: 0 });
    expect(r.status).toBe("ok");
    expect(r.detail).toContain("0/38");
  });

  it("RLS parcial es ✗: las tablas sin política devuelven siempre 0 filas", () => {
    const r = evaluarAislamiento({ ...base, conRls: 30, conPolitica: 30 });
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("RLS PARCIAL");
    expect(r.fix).toContain("003_rls_policies.sql");
  });

  it("RLS parcial con rol superusuario es AVISO, no ✗: ahí la RLS es inerte", () => {
    const r = evaluarAislamiento({ ...base, conRls: 30, conPolitica: 30, superusuario: true });
    expect(r.status).toBe("warn");
    expect(r.detail).toContain("30/38");
  });

  it("RLS activada sin la política tenant_isolation es ✗", () => {
    const r = evaluarAislamiento({ ...base, conPolitica: 36 });
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("sin la política tenant_isolation");
  });

  it("superusuario: RLS aplicada pero INERTE — aviso, no ✗ (es el modo soportado hoy)", () => {
    const r = evaluarAislamiento({ ...base, superusuario: true });
    expect(r.status).toBe("warn");
    expect(r.detail).toContain("SUPERUSER");
    expect(r.detail).toContain("INERTE");
  });

  it("BYPASSRLS también deja la valla inerte", () => {
    const r = evaluarAislamiento({ ...base, bypassRls: true });
    expect(r.status).toBe("warn");
    expect(r.detail).toContain("BYPASSRLS");
  });

  it("rol sujeto a RLS sin contexto y con datos: la app vería 0 filas (✗)", () => {
    const r = evaluarAislamiento(base);
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("NO fija app.current_org");
    expect(r.fix).toContain("DATABASE_URL_RUNTIME");
  });

  it("rol sujeto a RLS que NO filtra es ✗ (política mal escrita)", () => {
    const r = evaluarAislamiento({ ...base, filasSinContexto: 7, filasConContexto: 12 });
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("NO filtra");
  });

  it("sin datos para sondear no se afirma nada: aviso", () => {
    const r = evaluarAislamiento({ ...base, filasSinContexto: null, filasConContexto: null, tablaSonda: null });
    expect(r.status).toBe("warn");
    expect(r.detail).toContain("no se pudo confirmar");
  });

  it("tabla de sondeo vacía: no se puede confirmar el contexto", () => {
    const r = evaluarAislamiento({ ...base, filasSinContexto: 0, filasConContexto: 0 });
    expect(r.status).toBe("skip");
  });
});

/**
 * D-045 — El puente QR es un proceso aparte. Lo que se congela es que el
 * doctor distinga configuración incompleta, URL inválida con credenciales y
 * proceso apagado, en vez de un «no se pudo conectar» que no dice nada.
 */
describe("evaluarPuenteQr (puente QR opcional)", () => {
  const base = {
    tieneUrl: true,
    tieneSecreto: true,
    urlValida: true,
    urlConCredenciales: false,
    secretoLargo: 48,
    destino: "127.0.0.1:3002" as string | null,
    alcanzable: true as boolean | null,
    saludOk: true as boolean | null,
  };

  it("sin configurar es informativo: el CRM funciona igual", () => {
    const r = evaluarPuenteQr({ ...base, tieneUrl: false, tieneSecreto: false, secretoLargo: 0 });
    expect(r.status).toBe("skip");
    expect(r.detail).toContain("no configurado");
  });

  it("con una sola variable es ✗ y dice cuál falta", () => {
    const r = evaluarPuenteQr({ ...base, tieneSecreto: false, secretoLargo: 0 });
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("WA_QR_BRIDGE_SECRET");
  });

  it("URL inválida es ✗", () => {
    expect(evaluarPuenteQr({ ...base, urlValida: false }).status).toBe("fail");
  });

  it("credenciales embebidas en la URL son ✗ (no deben acabar en logs)", () => {
    const r = evaluarPuenteQr({ ...base, urlConCredenciales: true });
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("usuario:clave");
  });

  it("secreto corto es ✗", () => {
    const r = evaluarPuenteQr({ ...base, secretoLargo: 8 });
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("mínimo 16");
  });

  it("proceso apagado es ✗ y dice cómo arrancarlo", () => {
    const r = evaluarPuenteQr({ ...base, alcanzable: false });
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("127.0.0.1:3002");
    expect(r.fix).toContain("INICIAR_ECOSISTEMA.bat");
  });

  it("responde pero sin salud es aviso (secreto distinto, clave de sesiones)", () => {
    const r = evaluarPuenteQr({ ...base, saludOk: false });
    expect(r.status).toBe("warn");
    expect(r.fix).toContain("QR_SESSIONS_KEY");
  });

  it("configurado y sano es ✓ con el destino y la LONGITUD del secreto, nunca el secreto", () => {
    const r = evaluarPuenteQr(base);
    expect(r.status).toBe("ok");
    expect(r.detail).toContain("127.0.0.1:3002");
    expect(r.detail).toContain("48 caracteres");
  });
});
