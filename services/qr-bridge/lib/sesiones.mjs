/**
 * Pendiente 8 — sesiones de Baileys CIFRADAS EN REPOSO.
 *
 * `useMultiFileAuthState` de Baileys deja `creds.json` en claro en el disco:
 * ese archivo contiene las claves de identidad del número (noise keys, pre-
 * keys, sender keys) — si alguien roba el volumen o el respaldo, roba la
 * sesión entera. Aquí el auth state se guarda en UN SOLO archivo
 * `session.enc` por organización, cifrado con AES-256-GCM bajo
 * `QR_SESSIONS_KEY` (OBLIGATORIA: el puente no arranca sin ella), con el
 * directorio a 0700 y el archivo a 0600 (tmp + rename, como pide Baileys).
 *
 * Formato del archivo: "WQB1" + iv(12) + tag(16) + ciphertext. El tag GCM
 * autentica: con otra clave, el archivo no se descifra (no hay padding oracle
 * que explorar). La clave se acepta como hex de 64 caracteres (32 bytes) o
 * base64 que decodifique a 32 bytes — `openssl rand -hex 32`.
 *
 * El estado en memoria y la escritura usan `BufferJSON.replacer`/`reviver` de
 * Baileys (el mismo contrato que useMultiFileAuthState), así que las claves
 * viajan como buffers de verdad y libsignal no nota la diferencia.
 */

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAGICO = "WQB1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class ErrorClaveSesiones extends Error {
  constructor(mensaje) {
    super(mensaje);
    this.name = "ErrorClaveSesiones";
  }
}

/**
 * Carga la clave de cifrado de sesiones desde el entorno. OBLIGATORIA:
 * acepta hex de 64 caracteres o base64 de 32 bytes exactos.
 */
export function cargarClaveSesiones(valor) {
  const v = (valor ?? "").trim();
  if (!v) {
    throw new ErrorClaveSesiones(
      "QR_SESSIONS_KEY falta: genera una con `openssl rand -hex 32` y pásala al puente. " +
        "Sin clave no se pueden cifrar las sesiones y el puente no arranca."
    );
  }
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, "hex");
  try {
    const b = Buffer.from(v, "base64");
    if (b.length === 32) return b;
  } catch {
    // cae al error de abajo
  }
  throw new ErrorClaveSesiones(
    "QR_SESSIONS_KEY no es utilizable: se espera hex de 64 caracteres (32 bytes) o base64 de 32 bytes. " +
      "Genera una con `openssl rand -hex 32`."
  );
}

/** Cifra: "WQB1" + iv + tag + ciphertext (AES-256-GCM). */
export function cifrarBuffer(plano, clave) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", clave, iv);
  const ct = Buffer.concat([cipher.update(plano), cipher.final()]);
  return Buffer.concat([Buffer.from(MAGICO, "utf8"), iv, cipher.getAuthTag(), ct]);
}

/** Descifra; con clave distinta o archivo corrupto lanza (GCM autentica). */
export function descifrarBuffer(cifrado, clave) {
  if (cifrado.length < MAGICO.length + IV_BYTES + TAG_BYTES || !cifrado.subarray(0, MAGICO.length).equals(Buffer.from(MAGICO, "utf8"))) {
    throw new ErrorClaveSesiones("el archivo de sesión no tiene el formato cifrado del puente");
  }
  const iv = cifrado.subarray(MAGICO.length, MAGICO.length + IV_BYTES);
  const tag = cifrado.subarray(MAGICO.length + IV_BYTES, MAGICO.length + IV_BYTES + TAG_BYTES);
  const ct = cifrado.subarray(MAGICO.length + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", clave, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    // GCM no autentica: otra QR_SESSIONS_KEY o archivo manipulado. Nunca se
    // devuelve media sesión descifrada.
    throw new ErrorClaveSesiones(
      "la sesión no descifra con la clave actual (¿QR_SESSIONS_KEY distinta de la que cifró, o archivo manipulado?): " +
        "restaura la clave original o borra session.enc y escanea el QR de nuevo"
    );
  }
}

/**
 * Auth state cifrado con la MISMA forma que `useMultiFileAuthState` de
 * Baileys: devuelve `{ state, saveCreds }`. `BufferJSON` e `initAuthCreds`
 * vienen del módulo de Baileys ya cargado (el puente los pasa; las pruebas
 * pasan dobles).
 *
 * @param {string} dir   directorio de la sesión de la org (se crea a 0700)
 * @param {Buffer} clave clave de 32 bytes de cargarClaveSesiones
 * @param {object} baileys { initAuthCreds, BufferJSON }
 */
export function crearAuthStateCifrado(dir, clave, { initAuthCreds, BufferJSON }) {
  if (typeof initAuthCreds !== "function" || !BufferJSON) {
    throw new ErrorClaveSesiones(
      "falta el módulo de Baileys (initAuthCreds/BufferJSON): instala vendor/ con install.mjs"
    );
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const archivo = join(dir, "session.enc");

  let creds;
  let claves = {}; // "tipo-id" → valor (la forma interna de keys de Baileys)
  if (existsSync(archivo)) {
    const plano = descifrarBuffer(readFileSync(archivo), clave);
    const obj = JSON.parse(plano.toString("utf8"), BufferJSON.reviver);
    creds = obj.creds;
    claves = obj.keys ?? {};
    if (!creds) throw new ErrorClaveSesiones("session.enc no trae creds: borra el archivo y genera el QR de nuevo");
  } else {
    creds = initAuthCreds();
  }

  const guardar = () => {
    const json = JSON.stringify({ creds, keys: claves }, BufferJSON.replacer);
    const cifrado = cifrarBuffer(Buffer.from(json, "utf8"), clave);
    const tmp = `${archivo}.tmp`;
    writeFileSync(tmp, cifrado, { mode: 0o600 });
    renameSync(tmp, archivo);
  };

  const state = {
    creds,
    keys: {
      get(type, ids) {
        const salida = {};
        for (const id of ids ?? []) {
          const v = claves[`${type}-${id}`];
          if (v !== undefined) salida[id] = v;
        }
        return salida;
      },
      set(data) {
        for (const [tipo, valores] of Object.entries(data ?? {})) {
          for (const [id, v] of Object.entries(valores ?? {})) {
            claves[`${tipo}-${id}`] = v;
          }
        }
        guardar();
      },
      clear() {
        for (const k of Object.keys(claves)) delete claves[k];
        guardar();
      },
    },
  };

  return { state, saveCreds: guardar };
}
