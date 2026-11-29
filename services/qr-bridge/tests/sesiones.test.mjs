import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtempSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  cargarClaveSesiones,
  cifrarBuffer,
  descifrarBuffer,
  crearAuthStateCifrado,
  ErrorClaveSesiones,
} from "../lib/sesiones.mjs";

/**
 * Pendiente 8 — las credenciales de la sesión (creds.json de Baileys) JAMÁS
 * pueden leerse en claro en el disco: todo va cifrado con AES-256-GCM bajo
 * QR_SESSIONS_KEY, en un único session.enc a 0600 dentro de un directorio
 * 0700. Aquí se congela eso con un auth state real de prueba (las claves
 * BufferJSON/initAuthCreds son las mismas formas que exporta Baileys).
 */

const CLAVE = randomBytes(32);

/**
 * La MISMA forma que exporta Baileys para serializar buffers. Ojo al orden de
 * JSON.stringify: Buffer.prototype.toJSON corre ANTES que el replacer, así
 * que el replacer solo ve los Uint8Array sin toJSON y el reviver tiene que
 * aceptar las dos formas (array del toJSON y base64 del replacer).
 */
const BufferJSON = {
  replacer: (k, v) =>
    v instanceof Uint8Array ? { type: "Buffer", data: Buffer.from(v).toString("base64") } : v,
  reviver: (k, v) => {
    if (v && typeof v === "object" && v.type === "Buffer") {
      return Array.isArray(v.data) ? Buffer.from(v.data) : Buffer.from(v.data, "base64");
    }
    return v;
  },
};

function initAuthCreds() {
  return {
    noiseKey: randomBytes(32),
    signedPreKey: { keyPair: { private: randomBytes(32), public: randomBytes(32) } },
    me: null,
  };
}

function dirDe() {
  return mkdtempSync(join(tmpdir(), "qr-sesion-"));
}

test("QR_SESSIONS_KEY: hex de 32 bytes o base64 de 32 bytes; lo demás se rechaza", () => {
  const hex = randomBytes(32).toString("hex");
  assert.equal(cargarClaveSesiones(hex).length, 32);
  const b64 = randomBytes(32).toString("base64");
  assert.equal(cargarClaveSesiones(b64).length, 32);
  assert.throws(() => cargarClaveSesiones(""), ErrorClaveSesiones);
  assert.throws(() => cargarClaveSesiones(undefined), ErrorClaveSesiones);
  assert.throws(() => cargarClaveSesiones("a".repeat(63)), ErrorClaveSesiones); // 31.5 bytes
  assert.throws(() => cargarClaveSesiones("contraseña-de-texto"), ErrorClaveSesiones);
  assert.throws(() => cargarClaveSesiones("g".repeat(64)), ErrorClaveSesiones); // hex inválido
});

test("GCM autentica: otra clave o archivo tocado NO descifra", () => {
  const ct = cifrarBuffer(Buffer.from("secreto"), CLAVE);
  assert.equal(descifrarBuffer(ct, CLAVE).toString(), "secreto");
  assert.throws(() => descifrarBuffer(ct, randomBytes(32)), ErrorClaveSesiones);
  const corrompido = Buffer.from(ct);
  corrompido[corrompido.length - 1] ^= 0xff;
  assert.throws(() => descifrarBuffer(corrompido, CLAVE), ErrorClaveSesiones);
  assert.throws(() => descifrarBuffer(Buffer.from("creds.json cualquiera"), CLAVE), ErrorClaveSesiones);
});

test("creds.json NO puede leerse en claro: session.enc cifrado, 0600, dir 0700", () => {
  const dir = dirDe();
  const { state, saveCreds } = crearAuthStateCifrado(dir, CLAVE, { initAuthCreds, BufferJSON });
  saveCreds();

  // 1. No existe ningún creds.json en el directorio.
  const archivos = readdirSync(dir);
  assert.ok(!archivos.includes("creds.json"), "creds.json NO debe existir");
  assert.ok(archivos.includes("session.enc"), "session.enc sí debe existir");

  // 2. El archivo NO contiene claves en claro: ni nombres ni buffers.
  const crudo = readFileSync(join(dir, "session.enc"));
  assert.equal(crudo.subarray(0, 4).toString(), "WQB1", "el archivo lleva el formato cifrado del puente");
  const texto = crudo.toString("latin1");
  for (const marca of ["noiseKey", "signedPreKey", "creds", "keys", "Buffer"]) {
    assert.ok(!texto.includes(marca), `el archivo cifrado no debe contener «${marca}» en claro`);
  }

  // 3. Permisos: dir 0700, archivo 0600 (solo POSIX).
  if (process.platform !== "win32") {
    const modoDir = statSync(dir).mode & 0o777;
    const modoArchivo = statSync(join(dir, "session.enc")).mode & 0o777;
    assert.equal(modoDir.toString(8), "700", "el directorio de sesiones es 0700");
    assert.equal(modoArchivo.toString(8), "600", "session.enc es 0600");
  }
});

test("el estado guarda y recupera claves como buffers (la reanudación descifra)", () => {
  const dir = dirDe();
  const uno = crearAuthStateCifrado(dir, CLAVE, { initAuthCreds, BufferJSON });
  // Baileys escribe claves con keys.set(): pre-keys, session, sender-key…
  uno.state.keys.set({
    "pre-key": { "3": { keyId: 3, private: randomBytes(32), public: randomBytes(32) } },
    session: { "5215512345678@s.whatsapp.net": randomBytes(64) },
  });
  uno.state.creds.noiseKey = randomBytes(32);
  uno.saveCreds();

  // La misma clave en un estado NUEVO (reinicio del puente) reanuda la sesión.
  const dos = crearAuthStateCifrado(dir, CLAVE, { initAuthCreds, BufferJSON });
  assert.ok(Buffer.isBuffer(dos.state.creds.noiseKey), "creds vuelve como buffer");
  const session = dos.state.keys.get("session", ["5215512345678@s.whatsapp.net"]);
  assert.ok(Buffer.isBuffer(session["5215512345678@s.whatsapp.net"]), "la clave de sesión vuelve como buffer");
  const preKey = dos.state.keys.get("pre-key", ["3"]);
  assert.equal(preKey["3"].keyId, 3);
  assert.ok(Buffer.isBuffer(preKey["3"].private));
  // Lo que nunca existió vuelve vacío (get por id no inventa).
  assert.deepEqual(dos.state.keys.get("pre-key", ["999"]), {});
});

test("con OTRA clave el session.enc existente no se abre (no se inventa sesión)", () => {
  const dir = dirDe();
  crearAuthStateCifrado(dir, CLAVE, { initAuthCreds, BufferJSON }).saveCreds();
  const otra = randomBytes(32);
  assert.throws(() => crearAuthStateCifrado(dir, otra, { initAuthCreds, BufferJSON }), ErrorClaveSesiones);
  // Y el archivo sigue ahí, intacto (GCM no lo tocó).
  assert.ok(existsSync(join(dir, "session.enc")));
});
