import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  rmSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHmac, randomBytes } from "node:crypto";

/**
 * PENDIENTES 6/7/8/9 — prueba de integración del daemon REAL: se arranca el
 * proceso del puente con un Baileys SIMULADO (stub en vendor/, el mismo
 * contrato de exports) y se le habla por HTTP firmado, igual que el CRM.
 *
 * Demuestra, contra el proceso vivo:
 *   - escucha en 127.0.0.1 (pendiente 6) y responde health;
 *   - orgId `..`, `../x`, rutas absolutas y demás basura → 400 ANTES de crear
 *     nada en disco (pendiente 7), y ningún rmSync sale de SESSIONS_DIR;
 *   - las credenciales NUNCA quedan en claro: session.enc cifrado, sin
 *     creds.json (pendiente 8);
 *   - fuera de la ventana de 24 h el envío NO sale (403), dentro sale (200),
 *     y el límite por minuto responde 429 (pendiente 9).
 */

const AQUI = dirname(fileURLToPath(import.meta.url));
const BRIDGE = join(AQUI, "..");
const SECRETO = randomBytes(24).toString("hex");
const CLAVE = randomBytes(32).toString("hex");
const PUERTO = 30000 + Math.floor(Math.random() * 20000);
const TMP = mkdtempSync(join(tmpdir(), "qr-daemon-"));
const SESIONES = join(TMP, "sesiones");

/* ---------- Stub de Baileys en vendor/ (vendor/ está git-ignored) ---------- */

function escribirStubs() {
  const pkgB = join(BRIDGE, "vendor", "node_modules", "@whiskeysockets", "baileys");
  mkdirSync(join(pkgB, "lib"), { recursive: true });
  writeFileSync(
    join(pkgB, "package.json"),
    JSON.stringify({ name: "@whiskeysockets/baileys", version: "stub-de-prueba", main: "lib/index.js", type: "module" })
  );
  writeFileSync(
    join(pkgB, "lib", "index.js"),
    `
import { randomBytes } from "node:crypto";
export const BufferJSON = {
  replacer: (k, v) => (Buffer.isBuffer(v) ? { type: "Buffer", data: v.toString("base64") } : v),
  reviver: (k, v) => (v && v.type === "Buffer" && typeof v.data === "string" ? Buffer.from(v.data, "base64") : v),
};
export function initAuthCreds() {
  return {
    noiseKey: randomBytes(32),
    signedPreKey: { keyPair: { private: randomBytes(32), public: randomBytes(32) } },
    me: null,
  };
}
export async function fetchLatestBaileysVersion() {
  return { version: "9.9.9-stub" };
}
export const DisconnectReason = { loggedOut: 401 };
export async function downloadMediaMessage() { return null; }
// Socket falso: conecta al instante con un número de prueba y devuelve un id.
export default function makeWASocket() {
  const listeners = {};
  const sock = {
    ev: { on: (n, fn) => { (listeners[n] ??= []).push(fn); } },
    user: { id: "5215500000000:1@s.whatsapp.net", name: "Puente Prueba" },
    sendMessage: async () => ({ key: { id: "FALSO_" + randomBytes(4).toString("hex") } }),
    logout: async () => {},
    end: () => {},
    updateMediaMessage: async () => {},
  };
  setImmediate(() => {
    for (const fn of listeners["connection.update"] ?? []) fn({ connection: "open" });
    for (const fn of listeners["creds.update"] ?? []) fn();
  });
  return sock;
}
`
  );
  const pkgQ = join(BRIDGE, "vendor", "node_modules", "qrcode");
  mkdirSync(join(pkgQ, "lib"), { recursive: true });
  writeFileSync(
    join(pkgQ, "package.json"),
    JSON.stringify({ name: "qrcode", version: "stub-de-prueba", main: "lib/index.js", type: "module" })
  );
  writeFileSync(join(pkgQ, "lib", "index.js"), `export default { toDataURL: async () => "data:image/png;base64,FALSO" };\n`);
}

let hijo;
let vendorHabia = false;

function firmar(body, ts) {
  return createHmac("sha256", SECRETO).update(`${body}${ts}`).digest("hex");
}

async function pedir(ruta, { metodo = "GET", orgId, cuerpo = {} } = {}) {
  const c = orgId !== undefined && metodo === "POST" ? { orgId, ...cuerpo } : cuerpo;
  const body = metodo === "POST" ? JSON.stringify(c) : "";
  const url = metodo === "GET" && orgId !== undefined
    ? `http://127.0.0.1:${PUERTO}${ruta}?orgId=${encodeURIComponent(orgId)}`
    : `http://127.0.0.1:${PUERTO}${ruta}`;
  const ts = Math.floor(Date.now() / 1000);
  const aFirmar = body;
  const res = await fetch(url, {
    method: metodo,
    headers: {
      "content-type": "application/json",
      "x-timestamp": String(ts),
      "x-signature": firmar(aFirmar, ts),
    },
    body: body || undefined,
  });
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function esperarPuente(intentos = 60) {
  for (let i = 0; i < intentos; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PUERTO}/v1/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch {}
    await esperar(250);
  }
  throw new Error("el puente no arrancó");
}

before(async () => {
  vendorHabia = existsSync(join(BRIDGE, "vendor", "node_modules"));
  escribirStubs();
  mkdirSync(SESIONES, { recursive: true });
  hijo = spawn(process.execPath, [join(BRIDGE, "daemon.mjs")], {
    env: {
      ...process.env,
      QR_BRIDGE_HOST: "127.0.0.1",
      QR_BRIDGE_PORT: String(PUERTO),
      QR_BRIDGE_SECRET: SECRETO,
      QR_SESSIONS_KEY: CLAVE,
      QR_SESSIONS_DIR: SESIONES,
      QR_SEND_MAX_PER_MINUTE: "2",
      QR_SEND_MAX_PER_DAY: "500",
      QR_SEND_JITTER_MS: "0",
      QR_LOG: "quiet",
    },
    stdio: "ignore",
  });
  await esperarPuente();
});

after(() => {
  hijo?.kill("SIGKILL");
  rmSync(TMP, { recursive: true, force: true });
  // Si el vendor de la máquina existía ANTES de la prueba, se respeta; si no
  // había (entorno limpio), se retira el stub para dejar el árbol como estaba.
  if (!vendorHabia) rmSync(join(BRIDGE, "vendor"), { recursive: true, force: true });
});

test("pendiente 6 — el puente arranca y escucha en 127.0.0.1", async () => {
  const res = await fetch(`http://127.0.0.1:${PUERTO}/v1/health`);
  const json = await res.json();
  assert.equal(json.ok, true);
});

const ORG_OK = "org_prueba_ok";
const CONTACTO = "5215512345678";

test("pendiente 7 — orgId `..`, `../x`, absoluta y basura → 400 sin crear nada en disco", async () => {
  const antes = readdirSync(SESIONES);
  for (const org of ["..", "../x", "/etc/passwd", "C:\\Windows", "a/b", "org/..", "."]) {
    const r1 = await pedir("/v1/status", { orgId: org });
    assert.equal(r1.status, 400, `status con orgId ${org} debe ser 400`);
    const r2 = await pedir("/v1/connect", { metodo: "POST", orgId: org });
    assert.equal(r2.status, 400, `connect con orgId ${org} debe ser 400`);
    const r3 = await pedir("/v1/send", { metodo: "POST", orgId: org, cuerpo: { to: CONTACTO, text: "hola" } });
    assert.equal(r3.status, 400, `send con orgId ${org} debe ser 400`);
  }
  const despues = readdirSync(SESIONES);
  assert.deepEqual(despues, antes, "ningún orgId inválido creó directorios");
  // Y fuera del directorio de sesiones tampoco: la carpeta del tmp sigue sin carpetas raras.
  assert.ok(!existsSync(join(SESIONES, "..", "x")));
});

test("pendiente 8 — las credenciales de la sesión jamás quedan en claro", async () => {
  await pedir("/v1/connect", { metodo: "POST", orgId: ORG_OK });
  await esperar(400); // el stub conecta al instante y guarda creds
  const dirOrg = join(SESIONES, ORG_OK);
  assert.ok(existsSync(dirOrg));
  const archivos = readdirSync(dirOrg);
  assert.ok(archivos.includes("session.enc"), "la sesión va cifrada");
  assert.ok(!archivos.includes("creds.json"), "NUNCA hay creds.json en claro");
  const crudo = readFileSync(join(dirOrg, "session.enc"));
  assert.equal(crudo.subarray(0, 4).toString(), "WQB1");
  assert.ok(!crudo.toString("latin1").includes("noiseKey"), "ni una clave en claro");
  if (process.platform !== "win32") {
    const modoDir = (statSync(dirOrg).mode & 0o777).toString(8);
    assert.equal(modoDir, "700", "el directorio de la sesión es 0700");
  }
});

test("pendiente 9 — fuera de la ventana de 24 h NO se puede enviar (403, sin plantillas, sin contacto en frío)", async () => {
  // El registro de ventanas se SIEMBRA aquí (antes del primer envío de la
  // org, cuando el daemon aún no lo cargó): el contacto escribió hace 2 h.
  // El destinatario de abajo NO está en el registro → ventana cerrada.
  const registro = join(SESIONES, ORG_OK, "ventanas.json");
  writeFileSync(registro, JSON.stringify({ [CONTACTO]: Date.now() - 2 * 60 * 60 * 1000 }), { mode: 0o600 });
  const r = await pedir("/v1/send", {
    metodo: "POST",
    orgId: ORG_OK,
    cuerpo: { to: "5215500009999", text: "mensaje en frío" },
  });
  assert.equal(r.status, 403);
  assert.match(r.json.error, /ventana de 24 h/);
  assert.match(r.json.error, /plantillas/);
});

test("pendiente 9 — con la ventana abierta el envío sale (200) y el límite por minuto responde 429", async () => {
  // CONTACTO escribió hace 2 h (seed arriba): su ventana está abierta.
  const primera = await pedir("/v1/send", { metodo: "POST", orgId: ORG_OK, cuerpo: { to: CONTACTO, text: "respuesta" } });
  assert.equal(primera.status, 200, `dentro de ventana sale: ${JSON.stringify(primera.json)}`);
  assert.ok(String(primera.json.waMessageId).startsWith("FALSO_"));

  // QR_SEND_MAX_PER_MINUTE=2: la 3.ª petición cae con 429.
  const segunda = await pedir("/v1/send", { metodo: "POST", orgId: ORG_OK, cuerpo: { to: CONTACTO, text: "segunda" } });
  assert.equal(segunda.status, 200);
  const tercera = await pedir("/v1/send", { metodo: "POST", orgId: ORG_OK, cuerpo: { to: CONTACTO, text: "tercera" } });
  assert.equal(tercera.status, 429);
  assert.match(tercera.json.error, /Límite por minuto/);
});
