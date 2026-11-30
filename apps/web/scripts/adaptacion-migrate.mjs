#!/usr/bin/env node
/**
 * adaptacion-migrate.mjs — runner genérico de migraciones por ADAPTACIÓN
 * (guía de extensión: CONTEXTO CRM/09_KNOWLEDGE/GUIA_EXTENSION.md §1.2).
 *
 * Las migraciones del NÚCLEO viven en `drizzle/` con su journal y las aplica
 * `pnpm db:migrate`. Las de cada adaptación viven APARTE, en su propia carpeta
 * y con su propio registro en BD, de modo que actualizar el núcleo no las
 * toca y jamás colisionan con su journal:
 *
 *   apps/web/migraciones-adaptaciones/<adaptacion>/0001_….sql
 *   → tabla de registro: _adaptacion_<adaptacion>_migraciones
 *
 * Uso:
 *   DATABASE_URL=postgresql://… node scripts/adaptacion-migrate.mjs --adaptacion cotizaciones
 *   (sin DATABASE_URL lee la línea DATABASE_URL= del .env de apps/web)
 *
 * Propiedades:
 *   - Idempotente: los archivos ya registrados se saltan; los pendientes se
 *     aplican EN ORDEN de nombre. El nombre del archivo es la clave.
 *   - Cada archivo corre en UNA transacción: si falla, no queda a medias y el
 *     registro no se escribe.
 *   - Solo DDL aditivo dirigido a tablas con prefijo `adapt_<adaptacion>__`
 *     (lo verifica por nombre de archivo/contenido a modo de vallado: un
 *     DROP/TRUNCATE/ALTER sobre tablas del núcleo se rechaza de raíz).
 *   - Tras aplicar pendientes recuerda re-ejecutar `infra/sql/003_rls_policies.sql`
 *     (idempotente, RLS dinámica D-019) — el runner NO lo ejecuta: es del
 *     despliegue del núcleo y se ejecuta con el rol de migraciones.
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = join(__dirname, "..");
const ADAPTACIONES_DIR = join(WEB_ROOT, "migraciones-adaptaciones");

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const env = readFileSync(join(WEB_ROOT, ".env"), "utf8");
    const line = env.split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
    if (line) return line.slice("DATABASE_URL=".length).trim();
  } catch {
    // sin .env: error claro abajo
  }
  return "";
}

/** Vallado: el SQL de una adaptación no toca nada que no sea suyo. */
function validarSql(adaptacion, sql) {
  const prohibidos = /\b(DROP|TRUNCATE|ALTER)\s+(TABLE|SEQUENCE)\s+(IF\s+EXISTS\s+)?(public\.)?(?!adapt_)/gi;
  const m = prohibidos.exec(sql);
  if (m) {
    throw new Error(
      `SQL prohibido para una adaptación («${m[1]} ${m[2]}» sobre algo que no empieza por adapt_): ` +
        `las migraciones de adaptación son ADITIVAS y solo crean/modifican tablas ` +
        `con prefijo adapt_${adaptacion}__ (ver GUIA_EXTENSION.md §1.2).`
    );
  }
  if (!/adapt_/i.test(sql)) {
    throw new Error(
      `La migración no menciona ninguna tabla adapt_: ¿es de esta adaptación?`
    );
  }
}

function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf("--adaptacion");
  const nombre = i >= 0 ? args[i + 1] : null;
  if (!nombre || !/^[a-z][a-z0-9_]*$/.test(nombre)) {
    console.error(
      "Uso: node scripts/adaptacion-migrate.mjs --adaptacion <nombre>\n" +
        "  <nombre>: minúsculas/dígitos/_, p. ej. cotizaciones"
    );
    process.exit(2);
  }
  const dir = join(ADAPTACIONES_DIR, nombre);
  if (!existsSync(dir)) {
    console.error(`No existe la carpeta de migraciones: ${dir}`);
    process.exit(2);
  }
  const url = databaseUrl();
  if (!url) {
    console.error("Sin DATABASE_URL (env ni .env). Nada se aplicó.");
    process.exit(2);
  }
  return { nombre, dir, url };
}

const { nombre, dir, url } = main();
const sql = postgres(url, { onnotice: () => {} });

const registro = `_adaptacion_${nombre}_migraciones`;

try {
  // El registro ES de la adaptación (prefijo _adaptacion_): no es tabla del núcleo.
  await sql.unsafe(
    `CREATE TABLE IF NOT EXISTS ${registro} (
       archivo text PRIMARY KEY,
       aplicada_en timestamptz NOT NULL DEFAULT now()
     )`
  );

  const aplicados = new Set(
    (await sql.unsafe(`SELECT archivo FROM ${registro}`)).map((r) => r.archivo)
  );
  const pendientes = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .filter((f) => !aplicados.has(f));

  if (pendientes.length === 0) {
    console.log(`[adaptacion:${nombre}] sin pendientes (${aplicados.size} aplicadas).`);
  } else {
    console.log(`[adaptacion:${nombre}] ${pendientes.length} pendientes: ${pendientes.join(", ")}`);
  }

  let ok = 0;
  for (const archivo of pendientes) {
    const contenido = readFileSync(join(dir, archivo), "utf8");
    validarSql(nombre, contenido);
    await sql.begin(async (tx) => {
      await tx.unsafe(contenido);
      await tx.unsafe(
        `INSERT INTO ${registro} (archivo) VALUES ($1)`,
        [archivo]
      );
    });
    ok++;
    console.log(`[adaptacion:${nombre}] aplicada ${archivo}`);
  }

  if (ok > 0) {
    console.log(
      `[adaptacion:${nombre}] ${ok} migraciones aplicadas. Recuerda re-ejecutar ` +
        `infra/sql/003_rls_policies.sql (idempotente) para que las tablas nuevas ` +
        `hereden la RLS dinámica (D-019).`
    );
  }
  process.exit(0);
} catch (err) {
  console.error(`[adaptacion:${nombre}] FALLO:`, err.message);
  process.exit(1);
} finally {
  await sql.end({ timeout: 5 });
}
