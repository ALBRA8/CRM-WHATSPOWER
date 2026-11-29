#!/usr/bin/env node
/**
 * doctor.mjs — PENDIENTE 10: verificación del puente QR, de la máquina en la
 * que corre (no pide red salvo que se lo pidas). Una línea por comprobación,
 * con el arreglo exacto de cada ✗; sale con 1 si algo obligatorio falla.
 *
 * Qué revisa:
 *   D1  QR_BRIDGE_SECRET presente y de longitud razonable (sin imprimirla).
 *   D2  QR_SESSIONS_KEY utilizable como clave AES-256 (32 bytes).
 *   D3  QR_WEBHOOK_URL: si falta, avisa (el inbound no llegará al CRM).
 *   D4  vendor/: Baileys y qrcode instalados y EXACTAMENTE en la versión del
 *       pin de lib/versiones.mjs (install.mjs es la única vía de cambio).
 *   D5  QR_SESSIONS_DIR: si existe, permisos 0700 y NINGÚN creds.json en
 *       claro dentro (solo session.enc cifrado) — lo que el pendiente 8 exige.
 *   D6  el servidor del puente responde /v1/health (si corre en esta máquina
 *       y el puerto es el de QR_BRIDGE_PORT; informativo, no bloqueante).
 *
 * Uso:  node services/qr-bridge/doctor.mjs
 *       (con .env del puente: node --env-file=.env services/qr-bridge/doctor.mjs)
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BAILEYS_VERSION, QRCODE_VERSION } from "./lib/versiones.mjs";
import { cargarClaveSesiones } from "./lib/sesiones.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const VENDOR = join(AQUI, "vendor");
const SESSIONS_DIR = resolve(process.env.QR_SESSIONS_DIR || join(AQUI, "sessions"));
const PORT = Number(process.env.QR_BRIDGE_PORT || 3002);
const HOST = (process.env.QR_BRIDGE_HOST || "127.0.0.1").trim();

const resultados = [];
function caso(id, ok, texto) {
  resultados.push({ id, ok: !!ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${id}  ${texto}`);
}
function aviso(id, texto) {
  resultados.push({ id, ok: true });
  console.log(`WARN  ${id}  ${texto}`);
}

console.log("== doctor del puente QR (080) —", new Date().toISOString());

/* D1 — secreto HMAC */
const secreto = (process.env.QR_BRIDGE_SECRET || "").trim();
caso(
  "D1",
  secreto.length >= 16,
  secreto.length >= 16
    ? `QR_BRIDGE_SECRET definida (${secreto.length} caracteres; jamás se imprime)`
    : "QR_BRIDGE_SECRET falta o es corta (mínimo 16): arranca el puente con ella o morirá al pedir la firma"
);

/* D2 — clave de sesiones */
try {
  const clave = cargarClaveSesiones(process.env.QR_SESSIONS_KEY);
  caso("D2", clave.length === 32, `QR_SESSIONS_KEY utilizable (${clave.length * 8} bits para AES-256-GCM)`);
} catch (err) {
  caso("D2", false, err.message);
}

/* D3 — webhook del CRM */
if (!process.env.QR_WEBHOOK_URL) {
  aviso("D3", "QR_WEBHOOK_URL no definida: el puente arranca pero los mensajes entrantes no llegarán al CRM");
} else {
  caso("D3", true, `QR_WEBHOOK_URL definida (${process.env.QR_WEBHOOK_URL.replace(/\/$/, "")})`);
}

/* D4 — vendor/ y pin de versiones */
const PKG_BAILEYS = join(VENDOR, "node_modules", "@whiskeysockets", "baileys", "package.json");
const PKG_QRCODE = join(VENDOR, "node_modules", "qrcode", "package.json");
if (!existsSync(PKG_BAILEYS)) {
  caso(
    "D4",
    false,
    `Baileys no está en vendor/: ejecuta node services/qr-bridge/install.mjs (pin: ${BAILEYS_VERSION})`
  );
} else {
  const instalada = JSON.parse(readFileSync(PKG_BAILEYS, "utf8")).version;
  caso(
    "D4",
    instalada === BAILEYS_VERSION,
    instalada === BAILEYS_VERSION
      ? `Baileys ${instalada} = pin de lib/versiones.mjs`
      : `Baileys instalada ${instalada} ≠ pin ${BAILEYS_VERSION}: reinstala con install.mjs`
  );
  const qInstalada = existsSync(PKG_QRCODE) ? JSON.parse(readFileSync(PKG_QRCODE, "utf8")).version : null;
  caso(
    "D4b",
    qInstalada === QRCODE_VERSION,
    qInstalada === QRCODE_VERSION
      ? `qrcode ${qInstalada} = pin`
      : `qrcode ${qInstalada ?? "ausente"} ≠ pin ${QRCODE_VERSION}: reinstala con install.mjs`
  );
}

/* D5 — sesiones: permisos y nada en claro */
if (!existsSync(SESSIONS_DIR)) {
  aviso("D5", `${SESSIONS_DIR} aún no existe: se creará a 0700 en la primera conexión`);
} else {
  const modo = statSync(SESSIONS_DIR).mode & 0o777;
  caso(
    "D5",
    (modo & 0o077) === 0,
    `permisos de ${SESSIONS_DIR}: ${(modo & 0o777).toString(8).padStart(3, "0")} ${((modo & 0o077) === 0 ? "(solo el dueño)" : "— ABIERTO a grupo/otros: chmod 700 " + SESSIONS_DIR)}`
  );
  let enClaro = [];
  const revisar = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) revisar(p);
      else if (e.name === "creds.json") enClaro.push(p);
    }
  };
  revisar(SESSIONS_DIR);
  caso(
    "D5b",
    enClaro.length === 0,
    enClaro.length === 0
      ? "ningún creds.json en claro bajo SESSIONS_DIR (solo session.enc cifrado)"
      : `¡sesiones en claro!: ${enClaro.join(", ")} — no se pueden leer con la clave actual: borra el archivo y reconecta el QR`
  );
}

/* D6 — el puente vivo responde health (informativo) */
const puenteUrl = process.env.QR_BRIDGE_URL || `http://${HOST}:${PORT}`;
try {
  const res = await fetch(`${puenteUrl}/v1/health`, { signal: AbortSignal.timeout(2000) });
  const json = await res.json().catch(() => ({}));
  caso(
    "D6",
    res.ok && json.ok === true,
    res.ok && json.ok === true
      ? `el puente responde en ${puenteUrl}/v1/health (sesiones activas: ${json.sesiones})`
      : `el puerto ${PORT} contesta pero NO es el puente esperado`
  );
} catch {
  aviso("D6", `nada responde en ${puenteUrl}/v1/health: ¿está arrancado el daemon? (informativo)`);
}

const fallos = resultados.filter((r) => !r.ok).length;
console.log(`== resultado: ${resultados.length - fallos} PASS, ${fallos} FAIL`);
process.exit(fallos > 0 ? 1 : 0);
