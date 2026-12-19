#!/usr/bin/env node
/**
 * 2026-12-14 — `pnpm e2e:arranque [opciones]`
 *
 * Levanta la app en la CONFIGURACIÓN E2E y corre el self-test completo (o los
 * grupos que se pidan):
 *
 *   - cerebro falso en http://127.0.0.1:3261/whatspower/dispatch (lo arranca el
 *     propio selftest; la app se configura con BRAIN_DISPATCH_URL),
 *   - mocks de WhatsApp (wa-mock) y del proveedor de IA (ai-mock),
 *   - sin BRAIN_HEALTH_URL (opcional; en el ecosistema apunta al runtime real),
 *   - ventana de despacho corta (AGENT_COALESCE_MS=1500) y AGENDA=on.
 *
 * Antes materializa `apps/web/.env.e2e-036` (gitignored): copia `.env` (que sí
 * tiene los secretos) y encima aplica los overrides de la plantilla
 * `.env.e2e-036.example` (que NO tiene secretos). Si `.env.e2e-036` ya existe,
 * se usa tal cual.
 *
 * Uso:
 *   pnpm e2e:arranque --lista
 *   pnpm e2e:arranque --solo bsuid
 *   pnpm e2e:arranque --solo bsuid,bot-api
 *   pnpm e2e:arranque --desde bot-api
 *   pnpm e2e:arranque            (todos los grupos)
 *
 * El puerto se puede cambiar con E2E_PUERTO (por defecto 3000).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(AQUI, "..");
const PUERTO = Number(process.env.E2E_PUERTO ?? 3000);
const ENV_BASE = path.join(WEB, ".env");
const ENV_E2E = path.join(WEB, ".env.e2e-036");
const PLANTILLA = path.join(WEB, ".env.e2e-036.example");
const args = process.argv.slice(2);

const USO = `Uso: pnpm e2e:arranque [opciones del selftest]

Levanta la app (next dev) en la configuración E2E —cerebro falso en :3261,
mocks de WhatsApp y del proveedor de IA, sin BRAIN_HEALTH_URL— y corre el
self-test E2E. Las opciones se pasan tal cual al selftest:

  --lista          imprime los grupos, su memoria estimada y la secuencia recomendada
  --solo <grupo>   corre solo ese grupo (varios: --solo a,b). Nota: "base" NO es
                   un grupo de --solo; la preparación base corre automáticamente.
  --desde <grupo>  corre desde ese grupo hasta el final
  sin opciones     corre TODOS los grupos

Antes materializa apps/web/.env.e2e-036: copia .env (secretos) y encima
aplica los overrides de .env.e2e-036.example (sin secretos). Si ya existe,
se usa tal cual.
Puerto: E2E_PUERTO (por defecto 3000).`;

function leerEnv(ruta) {
  const out = {};
  if (!existsSync(ruta)) return out;
  for (const linea of readFileSync(ruta, "utf8").split(/\r?\n/)) {
    const m = linea.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** Nombre de la base a partir de DATABASE_URL (URL o cadena suelta). */
function nombreBaseDe(url) {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\/+/, "").split("/")[0] ?? "");
  } catch {
    const m = String(url).match(/\/([^/?#]+)(?:\?|#|$)/);
    return m ? decodeURIComponent(m[1]) : null;
  }
}

/** Misma URL (credenciales, host, puerto, parámetros) con OTRO nombre de base. */
function derivarUrl(baseUrl, nombre) {
  const u = new URL(baseUrl);
  u.pathname = "/" + nombre;
  return u.toString();
}

/** Igual que la guarda del smoke: la BD tiene que terminar en _test o _dev. */
function esBaseDePrueba(nombre) {
  return /(?:_test|_dev)$/i.test(String(nombre ?? "").trim());
}

function alBajarApp(app) {
  if (!app || app.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    app.kill("SIGTERM");
  }
}

async function hayAlgoEnPuerto() {
  try {
    await fetch(`http://127.0.0.1:${PUERTO}/api/health`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * 2026-12-15 — Calentamiento de rutas: en `next dev` la primera visita a una
 * ruta la compila, y en una máquina cargada eso pasa de los 20-25 s que
 * esperan algunos checks del selftest (fr022, botones…). Se paga UNA vez aquí,
 * antes de correr el guion, igual que hace el smoke. Las peticiones van sin
 * sesión y con datos de relleno: responden 4xx y no dejan rastro.
 */
const RUTAS_CALIENTES = [
  ["GET", "/"],
  ["GET", "/api/health"],
  ["GET", "/api/bot/profile"],
  ["GET", "/api/bot/context?conversationId=calentar"],
  ["GET", "/api/bot/lock?contacto=calentar"],
  ["GET", "/api/bot/consentimiento?contacto=calentar&channel=whatsapp"],
  ["PUT", "/api/bot/ficha", { conversationId: "calentar", ficha: {} }],
  ["POST", "/api/bot/stage", { conversationId: "calentar", stage: "calentar" }],
  ["POST", "/api/bot/handoff", { conversationId: "calentar", reason: "cliente" }],
  ["POST", "/api/bot/messages", { conversationId: "calentar", text: "calentar" }],
  ["POST", "/api/bot/typing", { conversationId: "calentar" }],
  ["POST", "/api/bot/reset", { conversationId: "calentar" }],
  ["POST", "/api/bot/llm/chat/completions", { model: "calentar", messages: [{ role: "user", content: "calentar" }] }],
  ["GET", "/api/bot/availability?date=2026-01-01"],
  ["GET", "/api/bot/media/calentar"],
  ["GET", "/api/conversations"],
  ["GET", "/api/contacts"],
  ["GET", "/api/pipeline/stages"],
  ["GET", "/api/agent/profile"],
  ["GET", "/api/agent/brain-status"],
  ["GET", "/api/kb"],
  ["GET", "/api/settings/whatsapp"],
  ["GET", "/api/settings/zoom"],
  ["GET", "/api/onboarding/status"],
  ["GET", "/api/calendar/settings"],
  ["GET", "/api/calendar/availability"],
  ["GET", "/api/bookings"],
  ["GET", "/api/settings/capi"],
  ["GET", "/api/settings/capi/events"],
  ["GET", "/api/dev/wa-mock/outbox"],
  ["GET", "/api/dev/zoom-mock/_state"],
  ["POST", "/api/dev/zoom-mock/_reset"],
  ["POST", "/api/dev/wa-mock/inbound", { phoneNumberId: "calentar", from: "5215500000000", text: "calentar" }],
  ["POST", "/api/bot/bookings", { conversationId: "calentar", slot: "calentar" }],
];

async function calentar(base, env) {
  const t0 = Date.now();
  const cabeceras = {
    "content-type": "application/json",
    ...(env.BOT_API_KEY ? { "x-api-key": env.BOT_API_KEY } : {}),
  };
  for (const [metodo, ruta, cuerpo] of RUTAS_CALIENTES) {
    try {
      const r = await fetch(`${base}${ruta}`, {
        method: metodo,
        headers: cabeceras,
        ...(cuerpo !== undefined ? { body: JSON.stringify(cuerpo) } : {}),
        signal: AbortSignal.timeout(180_000),
      });
      await r.arrayBuffer().catch(() => {});
    } catch {
      /* una ruta que no compile no detiene el arranque */
    }
  }
  return Date.now() - t0;
}

async function main() {
  if (args.includes("--ayuda") || args.includes("--help") || args.includes("-h")) {
    console.log(USO);
    return 0;
  }
  if (!existsSync(ENV_BASE)) {
    console.error("[e2e] Falta apps/web/.env: corre `pnpm init-env` antes.");
    return 1;
  }
  if (!existsSync(PLANTILLA)) {
    console.error("[e2e] Falta apps/web/.env.e2e-036.example (plantilla del arranque e2e).");
    return 1;
  }

  if (!existsSync(ENV_E2E)) {
    const base = readFileSync(ENV_BASE, "utf8").trimEnd();
    const plantillaOriginal = readFileSync(PLANTILLA, "utf8");
    const envBase = leerEnv(ENV_BASE);
    const envPlantilla = leerEnv(PLANTILLA);
    // La plantilla apunta a una base PROPIA (whatspower_e2e_test): la URL se
    // deriva de DATABASE_URL de .env cambiando solo el nombre de la base.
    const nombreBase = envPlantilla.DATABASE_URL ? nombreBaseDe(envPlantilla.DATABASE_URL) ?? "whatspower_e2e_test" : "whatspower_e2e_test";
    let urlBase = envPlantilla.DATABASE_URL ?? null;
    if (envBase.DATABASE_URL) urlBase = derivarUrl(envBase.DATABASE_URL, nombreBase);
    const plantilla = urlBase
      ? plantillaOriginal.replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=${urlBase}`)
      : plantillaOriginal;
    writeFileSync(
      ENV_E2E,
      `# Generado por pnpm e2e:arranque — .env (secretos) + .env.e2e-036.example (overrides)\n` +
        `# gitignored; se puede editar.\n${base}\n\n# ---- overrides e2e ----\n${plantilla}\n`,
      "utf8"
    );
    console.log(`[e2e] .env.e2e-036 creado (copia de .env + overrides de la plantilla; la plantilla no trae secretos) · base derivada: ${nombreBase}`);
  } else {
    console.log("[e2e] uso el .env.e2e-036 existente");
  }

  const env = { ...process.env, ...leerEnv(ENV_E2E) };
  env.APP_BASE_URL = env.APP_BASE_URL || `http://localhost:${PUERTO}`;
  env.NEXT_TELEMETRY_DISABLED = "1";
  env.NODE_ENV = "development";

  // Guarda (como la del smoke): el selftest escribe y restaura datos, así que
  // solo corre contra una BD que termine en _test o _dev — salvo que se pase
  // --instancia-de-prueba a sabiendas.
  const nombreBd = nombreBaseDe(env.DATABASE_URL);
  const banderaExplicita = args.includes("--instancia-de-prueba");
  if (!esBaseDePrueba(nombreBd) && !banderaExplicita) {
    console.error(
      `[e2e] la BD «${nombreBd ?? "¿?"}» de .env.e2e-036 no termina en _test ni _dev: el selftest escribe y restaura datos.\n` +
        `[e2e] usa una base propia (por ejemplo whatspower_e2e_test: borra .env.e2e-036 para regenerarlo) ` +
        `o pasa --instancia-de-prueba a sabiendas.`
    );
    return 1;
  }

  // --lista / --ayuda no necesitan la app: el selftest los atiende sin hablar
  // con el servidor.
  if (args.includes("--lista")) {
    const directo = spawn(process.execPath, ["scripts/e2e-selftest.mjs", ...args], { cwd: WEB, env, stdio: "inherit" });
    return await new Promise((res) => directo.on("exit", (c) => res(c ?? 1)));
  }

  if (await hayAlgoEnPuerto()) {
    console.error(
      `[e2e] Ya hay algo escuchando en :${PUERTO} (¿el ecosistema o tu pnpm dev?). ` +
        `Páralo antes: pnpm ecosistema:stop — o usa otro puerto: E2E_PUERTO=3100 pnpm e2e:arranque …`
    );
    return 1;
  }

  // Crea la base derivada si falta y aplica las migraciones (la primera vez).
  if (nombreBd) {
    try {
      const admin = postgres(derivarUrl(env.DATABASE_URL, "postgres"), { max: 1, onnotice: () => {} });
      const fila = await admin`SELECT 1 FROM pg_database WHERE datname = ${nombreBd}`;
      let creada = false;
      if (fila.length === 0) {
        await admin.unsafe(`CREATE DATABASE "${nombreBd.replace(/"/g, '""')}"`);
        creada = true;
        console.log(`[e2e] base «${nombreBd}» creada`);
      }
      await admin.end();
      const migrar = spawnSync(
        process.execPath,
        [path.join(WEB, "scripts", "migrate.mjs")],
        {
          cwd: WEB,
          env: { ...env, MIGRATIONS_DIR: path.join(WEB, "drizzle") },
          encoding: "utf8",
        }
      );
      if (migrar.status !== 0) {
        console.error(`[e2e] migrate.mjs falló (código ${migrar.status}):\n${(migrar.stderr || migrar.stdout || "").trim()}`);
        return 1;
      }
      console.log(`[e2e] migraciones al día en «${nombreBd}»${creada ? " (base nueva)" : ""}`);
    } catch (err) {
      console.error(`[e2e] no se pudo preparar la base «${nombreBd}»: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  const nextBin = path.join(WEB, "node_modules", "next", "dist", "bin", "next");
  const app = spawn(process.execPath, [nextBin, "dev", "-p", String(PUERTO)], {
    cwd: WEB,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const flujo of [app.stdout, app.stderr]) {
    flujo?.on("data", (trozo) => {
      for (const l of String(trozo).split(/\r?\n/)) if (l.trim()) console.log(`[app] ${l}`);
    });
  }
  const bajar = () => alBajarApp(app);
  process.on("SIGINT", () => {
    bajar();
    process.exit(130);
  });

  try {
    console.log(`[e2e] arrancando la app en :${PUERTO} (configuración e2e)…`);
    const fin = Date.now() + 300_000;
    let lista = false;
    while (Date.now() < fin) {
      if (app.exitCode !== null) throw new Error(`la app salió antes de tiempo (código ${app.exitCode})`);
      try {
        const r = await fetch(`http://127.0.0.1:${PUERTO}/api/health`, { signal: AbortSignal.timeout(2000) });
        if (r.ok) {
          lista = true;
          break;
        }
      } catch {
        /* aún compilando */
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (!lista) throw new Error("la app no respondió /api/health en 300 s");
    console.log("[e2e] calentando rutas (la primera visita en dev compila)…");
    const msCalientes = await calentar(`http://127.0.0.1:${PUERTO}`, env);
    console.log(`[e2e] rutas calientes en ${msCalientes} ms; corro el selftest`);

    const selftest = spawn(process.execPath, ["scripts/e2e-selftest.mjs", ...args], { cwd: WEB, env, stdio: "inherit" });
    const codigo = await new Promise((res) => selftest.on("exit", (c, senal) => res(c ?? (senal ? 1 : 0))));
    return codigo;
  } finally {
    bajar();
  }
}

main()
  .then((codigo) => process.exit(codigo))
  .catch((err) => {
    console.error(`[e2e] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
