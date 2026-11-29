#!/usr/bin/env node
/**
 * Instala las dependencias CONFINADAS del puente QR en `vendor/`.
 *
 * Baileys (libsignal) es GPL-3.0: por la decisión de higiene de licencias del
 * proyecto (MATRIZ_LICENCIAS.md, riesgo L3) NO es dependencia del producto.
 * Vive solo aquí, se descarga a demanda con este script y `vendor/` está en
 * .gitignore — nunca entra al árbol ni a la distribución.
 *
 * PENDIENTE 10 — la versión de cada dependencia es EXACTA (sin ^ ni ~) y vive
 * en lib/versiones.mjs (una sola decisión): doctor.mjs compara lo instalado
 * contra ese pin. Cómo actualizar: README.md §Actualizar Baileys.
 *
 * Uso:  node services/qr-bridge/install.mjs
 * Luego: node services/qr-bridge/daemon.mjs
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSIONES, BAILEYS_VERSION, QRCODE_VERSION } from "./lib/versiones.mjs";

const AQUI = fileURLToPath(new URL(".", import.meta.url));
const VENDOR = join(AQUI, "vendor");

console.log("[qr-bridge] Descargando dependencias GPL confinadas a vendor/ …");
console.log(`[qr-bridge] Versiones EXACTAS fijadas: baileys ${BAILEYS_VERSION}, qrcode ${QRCODE_VERSION}`);
if (existsSync(join(VENDOR, "node_modules"))) {
  rmSync(join(VENDOR, "node_modules"), { recursive: true, force: true });
}
mkdirSync(VENDOR, { recursive: true });
writeFileSync(join(VENDOR, "package.json"), '{"name":"qr-bridge-vendor","private":true}\n');

const DEPS = [VERSIONES.baileys, VERSIONES.qrcode];
execFileSync("npm", ["install", "--no-audit", "--no-fund", ...DEPS], {
  cwd: VENDOR,
  stdio: "inherit",
  shell: process.platform === "win32",
});

// Verificación del pin AL TERMINAR: lo que quedó instalado tiene que ser la
// versión exacta pedida (npm resuelve exacta, pero un tapado en vendor viejo
// o un error silencioso no debe pasar sin más).
for (const [paquete, version] of [
  [join(VENDOR, "node_modules", "@whiskeysockets", "baileys"), BAILEYS_VERSION],
  [join(VENDOR, "node_modules", "qrcode"), QRCODE_VERSION],
]) {
  const instalada = JSON.parse(readFileSync(join(paquete, "package.json"), "utf8")).version;
  if (instalada !== version) {
    console.error(
      `[qr-bridge] FALLO DEL PIN: ${paquete} quedó en ${instalada} y el pin es ${version}.`
    );
    process.exit(1);
  }
}

console.log("[qr-bridge] Pin verificado. Arranca el puente con:");
console.log(
  "[qr-bridge]   QR_BRIDGE_SECRET=… QR_SESSIONS_KEY=$(openssl rand -hex 32) QR_WEBHOOK_URL=http://tu-crm:3000/api/webhooks/wa-qr node services/qr-bridge/daemon.mjs"
);
console.log("[qr-bridge] Recuerda: este directorio está confinado y fuera de la distribución del producto.");
