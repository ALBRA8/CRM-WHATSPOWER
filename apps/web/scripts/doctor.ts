/**
 * CLI de `pnpm doctor`: valida el entorno con el MISMO esquema zod de
 * src/lib/env.ts, prueba DATABASE_URL (select 1), la escritura en MEDIA_DIR
 * y, si hay una conexión de WhatsApp guardada, una llamada a Meta con el
 * cliente de siempre. Una línea por comprobación (✓/✗) con el arreglo exacto
 * de cada ✗. Sale con 1 si algo obligatorio falla. Jamás imprime secretos.
 *
 * Carga `.env` él mismo (sin pisar lo que ya traiga el entorno del proceso),
 * así que también sirve `node --env-file=.env .tmp-doctor.mjs`. Se bundlea
 * con esbuild (alias @ → ./src), igual que seed:demo; la lógica vive en
 * src/server/doctor/checks.ts.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { getSql } from "@/lib/db";
import {
  checkAccesoPrueba,
  checkAi,
  checkAislamientoBd,
  checkDispatch,
  checkDatabase,
  checkMediaBucket,
  checkMediaDir,
  checkOrganizacionesInstancia,
  checkPuenteQr,
  checkSuperficieConsentimiento,
  checkWhatsApp,
  evaluateComposeEnv,
  evaluateEnv,
  formatResult,
  summarize,
  type CheckResult,
} from "@/server/platform/doctor/checks";

const cwd = process.cwd();
const envPath = path.join(cwd, ".env");
const hasEnvFile = existsSync(envPath);
if (hasEnvFile) process.loadEnvFile(envPath);

const all: CheckResult[] = [];
function section(title: string, results: CheckResult[]): void {
  console.log(`\n${title}`);
  for (const r of results) {
    console.log(`  ${formatResult(r).replace(/\n/g, "\n  ")}`);
    all.push(r);
  }
}

const skip = (label: string, detail: string): CheckResult => ({ status: "skip", label, detail });

console.log("CRM WhatsPower — doctor");

section("Archivo .env", [
  hasEnvFile
    ? { status: "ok", label: ".env", detail: envPath }
    : {
        status: "warn",
        label: ".env",
        detail: `no existe en ${cwd}: se evalúa solo el entorno del proceso`,
        fix: "pnpm init-env (crea .env con los secretos generados; con tu dominio: pnpm init-env --domain crm.tudominio.com)",
      },
]);

const { results, env } = evaluateEnv(process.env);
section("Variables de entorno (esquema de src/lib/env.ts)", [
  ...results,
  ...evaluateComposeEnv(process.env),
]);

// D-033 — Aviso EN VOZ ALTA si la puerta de prueba sigue encendida: el mismo
// que da el arranque (avisarAccesoPrueba). Aunque el entorno no pase el
// esquema, se muestra: una bandera mal escrita no es una bandera apagada.
section("Acceso de prueba", [checkAccesoPrueba(process.env)]);

if (!env) {
  const porque = "el entorno no pasa el esquema: corrige las ✗ de arriba";
  section("Base de datos", [skip("DATABASE_URL", porque)]);
  section("Adjuntos", [skip("MEDIA_DIR", porque)]);
  section("WhatsApp", [skip("WhatsApp", porque)]);
} else {
  const db = await checkDatabase(env.DATABASE_URL);
  section("Base de datos", [db]);
  // 037 — El bucket solo aparece si MEDIA_STORE=bucket (conector apagado = no existe).
  const bucket = await checkMediaBucket(process.env);
  section("Adjuntos", [await checkMediaDir(env.MEDIA_DIR), ...(bucket ? [bucket] : [])]);
  if (db.status === "ok") {
    section("Organización", [await checkOrganizacionesInstancia()]);
    // D-043 — La «segunda valla» (RLS) se puede aplicar sin proteger nada:
    // el rol SUPERUSER la ignora y el rol de runtime todavía no tiene contexto.
    // El doctor dice cuál de los estados es el del despliegue.
    section("Aislamiento de BD (RLS)", [await checkAislamientoBd()]);
    // B1 (ADR-001 §1): la superficie del consentimiento/supresión/candados
    // se informa junto al resto de la base — el dueño único se ve en el doctor.
    section("Consentimiento y candados (B1)", [await checkSuperficieConsentimiento()]);
    section("WhatsApp", await checkWhatsApp());
    // D-045 — El puente QR es un proceso aparte: sin esta línea, «no se pudo
    // conectar» no decía si faltaba configuración o si el proceso estaba apagado.
    section("Puente QR (opcional)", [await checkPuenteQr(process.env)]);
    await getSql()
      .end({ timeout: 1 })
      .catch(() => {});
  } else {
    section("WhatsApp", [
      skip("WhatsApp", "sin base de datos no se pueden leer las conexiones guardadas"),
    ]);
  }
  section("IA (opcional)", [checkAi(env)]);
  section("Cerebro externo (opcional)", [checkDispatch(process.env)]);
}

const s = summarize(all);
console.log(`\nResultado: ${s.ok} ✓ · ${s.fail} ✗ · ${s.warn} avisos`);
if (s.fail === 0) {
  console.log("Todo listo. Siguiente paso: docker compose up -d (Ruta B) o pnpm dev (desarrollo).");
} else {
  console.log("Corrige las ✗ (cada una dice cómo) y vuelve a correr pnpm doctor.");
}
process.exit(s.exitCode);
