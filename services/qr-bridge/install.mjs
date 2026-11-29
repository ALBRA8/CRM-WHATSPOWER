#!/usr/bin/env node
/**
 * Instala las dependencias CONFINADAS del puente QR en `vendor/`.
 *
 * Baileys (libsignal) es GPL-3.0: por la decisión de higiene de licencias del
 * proyecto (MATRIZ_LICENCIAS.md, riesgo L3) NO es dependencia del producto.
 * Vive solo aquí, se descarga a demanda con este script y `vendor/` está en
 * .gitignore — nunca entra al árbol ni a la distribución.
 *
 * Uso:  node services/qr-bridge/install.mjs
 * Luego: node services/qr-bridge/daemon.mjs
 */

import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = fileURLToPath(new URL(".", import.meta.url));
const VENDOR = join(AQUI, "vendor");

console.log("[qr-bridge] Descargando dependencias GPL confinadas a vendor/ …");
if (existsSync(join(VENDOR, "node_modules"))) {
  rmSync(join(VENDOR, "node_modules"), { recursive: true, force: true });
}

const DEPS = ["@whiskeysockets/baileys@^7.0.0-rc14", "qrcode@^1.5.4"];
execFileSync("npm", ["install", "--prefix", VENDOR, "--no-audit", "--no-fund", ...DEPS], {
  stdio: "inherit",
});

console.log("[qr-bridge] Listo. Arranca el puente con:");
console.log("[qr-bridge]   QR_BRIDGE_SECRET=… QR_WEBHOOK_URL=http://tu-crm:3000/api/webhooks/wa-qr node services/qr-bridge/daemon.mjs");
console.log("[qr-bridge] Recuerda: este directorio está confinado y fuera de la distribución del producto.");
