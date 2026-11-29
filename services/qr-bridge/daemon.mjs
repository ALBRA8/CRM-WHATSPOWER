#!/usr/bin/env node
/**
 * Puente QR de CRM WhatsPower (080) — servicio aparte y opcional.
 *
 * Conecta un número de WhatsApp por el protocolo de WhatsApp Web (QR) y lo
 * expone al CRM con un contrato HMAC:
 *
 *   X-Timestamp:  unix (segundos)
 *   X-Signature:  HMAC-SHA256(cuerpo + timestamp, QR_BRIDGE_SECRET)
 *
 * Endpoints (todos con firma, salvo /v1/health):
 *   POST /v1/connect    { orgId }              → arranca (o reanuda) la sesión
 *   GET  /v1/status?orgId=…                     → { state, phone, pushName, qr, lastError }
 *   POST /v1/disconnect { orgId }              → logout + borra la sesión
 *   POST /v1/send       { orgId, to, … }       → manda texto o adjunto
 *   GET  /v1/health                            → { ok, sesiones }
 *
 * Inbound: cada evento de la sesión (mensaje entrante, acuse, echo del
 * teléfono) sale como el MISMO objeto `value` que manda Meta en su webhook,
 * con el `orgId` de la sesión, firmado con QR_WEBHOOK_SECRET, a QR_WEBHOOK_URL
 * (en el CRM: POST /api/webhooks/wa-qr). Así la ingesta del CRM es la misma
 * para las dos modalidades de conexión.
 *
 * SEGURIDAD (pendientes 6/7/8/9):
 *   - Escucha SOLO en 127.0.0.1 por defecto (QR_BRIDGE_HOST para cambiarlo).
 *   - orgId validado con /^[A-Za-z0-9_-]{1,64}$/ antes de tocar disco (400 si
 *     no; ningún rmSync sale de SESSIONS_DIR — lib/orgid.mjs).
 *   - Las sesiones se guardan CIFRADAS (AES-256-GCM con QR_SESSIONS_KEY,
 *     OBLIGATORIA) en un único session.enc por org; directorio 0700, archivo
 *     0600 (lib/sesiones.mjs). Nunca creds.json en claro.
 *   - Envío con límites por organización (por minuto y por día), jitter y
 *     ventana de 24 h (lib/limites.mjs): fuera de ventana → 403, sin cupo →
 *     429. Sin plantillas por QR y sin contacto en frío.
 *
 * LICENCIA — LÉELO: este servicio usa Baileys (libsignal, GPL-3.0) y por eso
 * está CONFINADO y EXCLUIDO del producto: no es dependencia de apps/web ni de
 * ningún package.json del monorepo. Las dependencias se descargan a demanda
 * con `install.mjs` a `vendor/` (git-ignored) y el puente corre como proceso
 * propio en el host. Si no se ejecuta `install.mjs`, el puente no arranca y
 * nada del CRM cambia: la superficie «Conectar por QR» responde 404.
 *
 * Variables de entorno (ver README.md):
 *   QR_BRIDGE_HOST       (default 127.0.0.1 — pendiente 6)
 *   QR_BRIDGE_PORT       (default 3002)
 *   QR_BRIDGE_SECRET     (obligatoria — la firma de la API)
 *   QR_SESSIONS_KEY      (obligatoria — la clave AES-256-GCM de las sesiones)
 *   QR_WEBHOOK_URL       (obligatoria para el inbound — la URL del CRM)
 *   QR_WEBHOOK_SECRET    (default = QR_BRIDGE_SECRET)
 *   QR_SESSIONS_DIR      (default ./sessions)
 *   QR_MEDIA_MAX_MB      (default 25)
 *   QR_SEND_MAX_PER_MINUTE / QR_SEND_MAX_PER_DAY / QR_SEND_JITTER_MS
 *   QR_LOG               (default todo; "quiet" para menos ruido)
 */

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ErrorOrgInvalido, rutaSesion, validarOrgId } from "./lib/orgid.mjs";
import {
  LimitadorPorOrg,
  Ventana24h,
  calcularJitter,
  dormir,
  limitesDeEntorno,
} from "./lib/limites.mjs";
import { cargarClaveSesiones, crearAuthStateCifrado } from "./lib/sesiones.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const VENDOR = join(AQUI, "vendor");

/* ---------- Configuración ---------- */

// Pendiente 6 — escucha en loopback por defecto: el puente habla solo con el
// CRM en la misma máquina/red interna; exponerlo a todas las interfaces es
// una decisión explícita del operador (QR_BRIDGE_HOST).
const HOST = (process.env.QR_BRIDGE_HOST || "127.0.0.1").trim();
const PORT = Number(process.env.QR_BRIDGE_PORT || 3002);
const SECRETO = (process.env.QR_BRIDGE_SECRET || "").trim();
const WEBHOOK_URL = (process.env.QR_WEBHOOK_URL || "").trim();
const WEBHOOK_SECRETO = (process.env.QR_WEBHOOK_SECRET || SECRETO).trim();
const SESSIONS_DIR = resolve(process.env.QR_SESSIONS_DIR || join(AQUI, "sessions"));
const MEDIA_MAX_BYTES = Number(process.env.QR_MEDIA_MAX_MB || 25) * 1024 * 1024;
const VENTANA = 300;
const QUIET = process.env.QR_LOG === "quiet";
const LIMITES = limitesDeEntorno(process.env);

function log(...args) {
  if (!QUIET) console.log(new Date().toISOString(), "[qr-bridge]", ...args);
}

if (!SECRETO || SECRETO.length < 16) {
  console.error(
    "[qr-bridge] QR_BRIDGE_SECRET falta o es demasiado corta (mínimo 16 caracteres)."
  );
  process.exit(1);
}

// Pendiente 8 — la clave de cifrado de sesiones es OBLIGATORIA: sin ella no
// hay sesiones cifradas en reposo y el puente se niega a arrancar.
let CLAVE_SESIONES;
try {
  CLAVE_SESIONES = cargarClaveSesiones(process.env.QR_SESSIONS_KEY);
} catch (err) {
  console.error(`[qr-bridge] ${err.message}`);
  process.exit(1);
}

/* ---------- Dependencias confinadas (Baileys) ---------- */

async function cargarBaileys() {
  if (!existsSync(join(VENDOR, "node_modules", "@whiskeysockets", "baileys"))) {
    console.error(
      "[qr-bridge] Baileys no está instalado. Ejecuta antes: node services/qr-bridge/install.mjs"
    );
    console.error(
      "[qr-bridge] (Las dependencias GPL-3.0 viven solo en vendor/, fuera del producto.)"
    );
    process.exit(1);
  }
  const pkg = JSON.parse(
    readFileSync(join(VENDOR, "node_modules", "@whiskeysockets", "baileys", "package.json"), "utf8")
  );
  const entrada = pkg.main
    ? join(VENDOR, "node_modules", "@whiskeysockets", "baileys", pkg.main)
    : join(VENDOR, "node_modules", "@whiskeysockets", "baileys", "lib", "index.js");
  const baileys = await import(pathToFileURL(entrada).href);
  let qrcode;
  try {
    const qpkg = JSON.parse(readFileSync(join(VENDOR, "node_modules", "qrcode", "package.json"), "utf8"));
    const qentrada = qpkg.main
      ? join(VENDOR, "node_modules", "qrcode", qpkg.main.replace("./", ""))
      : join(VENDOR, "node_modules", "qrcode", "lib", "index.js");
    qrcode = await import(pathToFileURL(qentrada).href);
  } catch {
    console.error("[qr-bridge] La dependencia `qrcode` falta en vendor/: reinstala con install.mjs");
    process.exit(1);
  }
  return { baileys, qrcode: qrcode.default ?? qrcode };
}

/* ---------- Firma HMAC (el mismo contrato que el agent-gateway) ---------- */

function firma(body, timestamp) {
  return createHmac("sha256", SECRETO).update(`${body}${timestamp}`).digest("hex");
}

function firmaDeEntrada(body, timestamp, secreto) {
  return createHmac("sha256", secreto).update(`${body}${timestamp}`).digest("hex");
}

const FIRMAS_VISTAS = new Map(); // "${ts}:${sig}" → expiraMs

function autorizado(req, body) {
  const ts = req.headers["x-timestamp"];
  const sig = req.headers["x-signature"];
  if (!ts || !sig) return false;
  const t = Number(ts);
  if (!Number.isFinite(t)) return false;
  const ahoraMs = Date.now();
  if (Math.abs(Math.floor(ahoraMs / 1000) - t) > VENTANA) return false;
  const esperada = firmaDeEntrada(body, t, SECRETO);
  const a = Buffer.from(esperada, "utf8");
  const b = Buffer.from(String(sig), "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;

  if (req.method === "POST") {
    for (const [k, exp] of FIRMAS_VISTAS) {
      if (exp <= ahoraMs) FIRMAS_VISTAS.delete(k);
    }
    const clave = `${req.method}:${req.url}:${t}:${String(sig)}`;
    if (FIRMAS_VISTAS.has(clave)) return false;
    FIRMAS_VISTAS.set(clave, ahoraMs + VENTANA * 1000);
  }
  return true;
}

async function firmarYPostear(url, payload) {
  if (!url) return false;
  const body = JSON.stringify(payload);
  for (const espera of [0, 1000, 5000, 15000]) {
    if (espera) await new Promise((r) => setTimeout(r, espera));
    const tsIntento = Math.floor(Date.now() / 1000);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-timestamp": String(tsIntento),
          "x-signature": firmaDeEntrada(body, tsIntento, WEBHOOK_SECRETO),
        },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return true;
      log(`webhook respondió HTTP ${res.status}; reintento`);
    } catch (err) {
      log("webhook falló:", err?.message ?? err, "; reintento");
    }
  }
  return false;
}

/* ---------- Estado por organización ---------- */

const SESIONES = new Map();
// orgId → { state, qr, phone, pushName, lastError, sock, cerrando, reintentos }

function estadoDe(orgId) {
  let s = SESIONES.get(orgId);
  if (!s) {
    s = { state: "disconnected", qr: null, phone: null, pushName: null, lastError: null, sock: null, cerrando: false, reintentos: 0 };
    SESIONES.set(orgId, s);
  }
  return s;
}

function snapshot(s) {
  return {
    state: s.state,
    phone: s.phone,
    pushName: s.pushName,
    qr: s.state === "waiting_qr" ? s.qr : null,
    lastError: s.lastError,
  };
}

/* ---------- Baileys ---------- */

const { baileys, qrcode } = await cargarBaileys();
const {
  default: makeWASocket,
  initAuthCreds,
  BufferJSON,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  DisconnectReason,
} = baileys;

// Pendiente 8 — lo que el auth state cifrado necesita del módulo de Baileys.
// Si una versión futura los renombra, el puente falla AQUÍ con el motivo y
// no a mitad de sesión.
if (typeof initAuthCreds !== "function" || !BufferJSON) {
  console.error(
    "[qr-bridge] la versión de Baileys en vendor/ no exporta initAuthCreds/BufferJSON: " +
      "revisa el pin de lib/versiones.mjs y reinstala con install.mjs"
  );
  process.exit(1);
}

const ESTADOS = {
  1: "sent",
  2: "delivered",
  3: "read",
  4: "read",
};

/* ---------- Límites y ventanas (pendiente 9) ---------- */

const LIMITADOR = new LimitadorPorOrg({ porMinuto: LIMITES.porMinuto, porDia: LIMITES.porDia });
const VENTANAS = new Map(); // orgId → Ventana24h (registro persistente por org)

function ventanaDe(orgId) {
  let v = VENTANAS.get(orgId);
  if (!v) {
    v = new Ventana24h({ archivo: join(rutaSesion(SESSIONS_DIR, orgId), "ventanas.json") });
    VENTANAS.set(orgId, v);
  }
  return v;
}

function digitsDeJid(jid) {
  const base = String(jid || "").split("@")[0] || "";
  return base.split(":")[0].replace(/\D/g, "") || null;
}

function esJidIndividual(jid) {
  return typeof jid === "string" && jid.endsWith("@s.whatsapp.net");
}

async function bajarAdjunto(sock, msgNode, kind) {
  try {
    const buffer = await downloadMediaMessage(
      { message: msgNode },
      "buffer",
      {},
      { logger: { level: "silent", child: () => ({ level: "silent", error: () => {}, warn: () => {}, info: () => {}, debug: () => {}, trace: () => {} }) }, reuploadRequest: sock.updateMediaMessage }
    );
    if (!buffer || !buffer.byteLength) return null;
    if (buffer.byteLength > MEDIA_MAX_BYTES) {
      log(`adjunto de ${buffer.byteLength} bytes pasa del tope (${MEDIA_MAX_BYTES}): se manda sin contenido`);
      return null;
    }
    return buffer;
  } catch (err) {
    log(`no se pudo bajar el adjunto (${kind}):`, err?.message ?? err);
    return null;
  }
}

/**
 * Un mensaje de Baileys → la forma que Meta manda en `messages[]` (y los
 * adjuntos con `data_b64`, la diferencia honesta del 080).
 */
async function mensajeAMeta(sock, msg, propio) {
  const key = msg.key || {};
  const jid = key.remoteJid;
  const nodo = msg.message || {};
  const timestamp = String(Number(msg.messageTimestamp) || Math.floor(Date.now() / 1000));
  const id = key.id || randomUUID();
  const contexto = nodo.extendedTextMessage?.contextInfo || nodo.imageMessage?.contextInfo || nodo.documentMessage?.contextInfo || null;
  const context = contexto?.quotedMsgId
    ? { id: contexto.quotedMsgId, from: digitsDeJid(contexto.remoteJid) ?? undefined }
    : undefined;

  const payload = { id, timestamp, ...(context ? { context } : {}) };
  if (propio) payload.to = digitsDeJid(jid) ?? jid;
  else payload.from = digitsDeJid(jid) ?? jid;

  if (nodo.conversation) {
    return { ...payload, type: "text", text: { body: String(nodo.conversation) } };
  }
  const ext = nodo.extendedTextMessage;
  if (ext?.text) {
    return { ...payload, type: "text", text: { body: String(ext.text) } };
  }
  const reaccion = nodo.reactionMessage;
  if (reaccion) {
    return {
      ...payload,
      type: "reaction",
      reaction: { message_id: reaccion.key?.id ?? "", emoji: reaccion.text || "" },
    };
  }
  const imagen = nodo.imageMessage;
  if (imagen) {
    const b64 = await bajarAdjunto(sock, nodo, "image");
    return {
      ...payload,
      type: "image",
      image: {
        mime_type: imagen.mimetype,
        caption: imagen.caption || undefined,
        ...(b64 ? { data_b64: b64.toString("base64") } : {}),
      },
    };
  }
  const video = nodo.videoMessage;
  if (video) {
    const b64 = await bajarAdjunto(sock, nodo, "video");
    return {
      ...payload,
      type: "video",
      video: {
        mime_type: video.mimetype,
        caption: video.caption || undefined,
        ...(b64 ? { data_b64: b64.toString("base64") } : {}),
      },
    };
  }
  const audio = nodo.audioMessage;
  if (audio) {
    const b64 = await bajarAdjunto(sock, nodo, "audio");
    return {
      ...payload,
      type: "audio",
      audio: {
        mime_type: audio.mimetype,
        voice: audio.ptt === true,
        ...(b64 ? { data_b64: b64.toString("base64") } : {}),
      },
    };
  }
  const documento = nodo.documentMessage;
  if (documento) {
    const b64 = await bajarAdjunto(sock, nodo, "document");
    return {
      ...payload,
      type: "document",
      document: {
        mime_type: documento.mimetype,
        filename: documento.fileName || undefined,
        caption: documento.caption || undefined,
        ...(b64 ? { data_b64: b64.toString("base64") } : {}),
      },
    };
  }
  const sticker = nodo.stickerMessage;
  if (sticker) {
    const b64 = await bajarAdjunto(sock, nodo, "sticker");
    return {
      ...payload,
      type: "sticker",
      sticker: {
        mime_type: sticker.mimetype,
        ...(b64 ? { data_b64: b64.toString("base64") } : {}),
      },
    };
  }
  const ubicacion = nodo.locationMessage;
  if (ubicacion) {
    return {
      ...payload,
      type: "location",
      location: {
        latitude: ubicacion.degreesLatitude,
        longitude: ubicacion.degreesLongitude,
        ...(ubicacion.name ? { name: ubicacion.name } : {}),
        ...(ubicacion.address ? { address: ubicacion.address } : {}),
      },
    };
  }
  const contacto = nodo.contactMessage;
  if (contacto) {
    return {
      ...payload,
      type: "contacts",
      contacts: [
        {
          name: { formatted_name: contacto.displayName || contacto.vcard?.slice(0, 40) || "Contacto", first_name: contacto.displayName || "Contacto" },
          phones: contacto.vcard?.match(/waid=(\d+)/) ? [{ phone: contacto.vcard.match(/waid=(\d+)/)[1], type: "CELL" }] : [],
        },
      ],
    };
  }
  // Lo que no sabe dibujar la bandeja viaja como `unsupported` (074): llega,
  // se guarda sin vista, y el equipo lo abre en el teléfono.
  return { ...payload, type: "unsupported" };
}

/** Arranca (o reanuda) la sesión de una organización. */
async function conectarSesion(orgId, { manual = false } = {}) {
  const v = validarOrgId(orgId);
  if (!v) throw new ErrorOrgInvalido(orgId);
  const s = estadoDe(v);
  if (s.sock && s.state !== "disconnected") {
    // Ya hay un socket vivo o en curso: solo reporta su estado.
    if (manual) log(`sesión de ${v} ya está en estado ${s.state}`);
    return;
  }

  s.lastError = null;
  s.state = "connecting";
  // Pendiente 7 — rutaSesion valida y confina; jamás sale de SESSIONS_DIR.
  const dir = rutaSesion(SESSIONS_DIR, v);
  // Pendiente 8 — el directorio de sesiones SOLO lo lee su dueño (0700); si
  // existía con permisos laxos (o el FS se los cambió), se re-fuerza aquí.
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {}

  // Pendiente 8 — auth state CIFRADO: creds y claves viven en session.enc
  // (AES-256-GCM con QR_SESSIONS_KEY, archivo a 0600). Nada en claro.
  const { state, saveCreds } = crearAuthStateCifrado(dir, CLAVE_SESIONES, { initAuthCreds, BufferJSON });
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    browser: ["CRM WhatsPower", "Chrome", "120.0.0"],
  });
  s.sock = sock;
  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (u) => {
    try {
      if (u.qr) {
        s.qr = await qrcode.toDataURL(u.qr, { margin: 1, width: 512 });
        s.state = "waiting_qr";
        log(`QR generado para ${orgId}`);
        return;
      }
      if (u.connection === "open") {
        const jid = sock.user?.id || "";
        s.phone = digitsDeJid(jid);
        s.pushName = sock.user?.name || sock.user?.verifiedName || null;
        s.state = "connected";
        s.reintentos = 0;
        log(`sesión ${orgId} conectada (${s.phone})`);
        // Notifica al CRM: la fila de la organización se crea/renueva ahí.
        await firmarYPostear(WEBHOOK_URL, { orgId, value: { messaging_product: "whatsapp", metadata: { display_phone_number: s.phone } } });
        return;
      }
      if (u.connection === "close") {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        s.sock = null;
        if (code === DisconnectReason.loggedOut || code === 401 || code === 403) {
          // La sesión dejó de servir de verdad: se borra y queda desconectada.
          rmSync(dir, { recursive: true, force: true });
          s.state = "disconnected";
          s.qr = null;
          s.phone = null;
          s.pushName = null;
          s.lastError = "La sesión se cerró desde el teléfono: conecta de nuevo.";
          log(`sesión ${orgId} cerrada (${code}); credenciales borradas`);
          void firmarYPostear(WEBHOOK_URL, {
            orgId,
            event: "logged_out",
            value: { metadata: {}, messages: [], statuses: [] },
          });
          return;
        }
        // Cualquier otra caída (red, 428, 515): reintento con la sesión guardada.
        s.reintentos += 1;
        const espera = Math.min(30_000, 1000 * 2 ** Math.min(s.reintentos, 5));
        log(`sesión ${orgId} cayó (${code}); reintento ${s.reintentos} en ${espera} ms`);
        s.state = "connecting";
        setTimeout(() => {
          const vivo = SESIONES.get(orgId);
          if (vivo && vivo.state !== "connected") conectarSesion(orgId);
        }, espera);
        return;
      }
    } catch (err) {
      log("error en connection.update:", err?.message ?? err);
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (!Array.isArray(messages)) return;
    const propios = [];
    const entrantes = [];
    const contacts = [];
    for (const m of messages) {
      if (!m?.key?.remoteJid) continue;
      if (!esJidIndividual(m.key.remoteJid)) continue; // v1: sin grupos ni listas
      const meta = await mensajeAMeta(sock, m, m.key.fromMe === true);
      if (meta.type === "unsupported" && !meta.text) {
        // sin nada que mostrar y sin vista: se registra igual por la vía de
        // `messages[]` — la ingesta lo guarda sin contenido (074).
      }
      if (m.key.fromMe === true) propios.push(meta);
      else {
        entrantes.push(meta);
        // Pendiente 9 — un mensaje ENTRANTE abre (o refresca) la ventana de
        // 24 h de ese contacto para esta org: es lo que habilita responder.
        try {
          ventanaDe(orgId).registrarEntrada(meta.from);
        } catch {}
        const nombre = m.pushName || null;
        if (nombre) contacts.push({ wa_id: meta.from, profile: { name: nombre } });
      }
    }
    if (!entrantes.length && !propios.length) return;
    const value = {
      messaging_product: "whatsapp",
      metadata: { display_phone_number: s.phone },
      ...(contacts.length ? { contacts } : {}),
      ...(entrantes.length ? { messages: entrantes } : {}),
      ...(propios.length ? { message_echoes: propios } : {}),
    };
    // El echo (`type: "appender"`) no debe reabrir turnos en el CRM: entra
    // por el mismo webhook y el CRM decide (008: pausa la IA).
    await firmarYPostear(WEBHOOK_URL, { orgId, value });
  });

  sock.ev.on("messages.update", async (updates) => {
    if (!Array.isArray(updates)) return;
    const statuses = [];
    for (const u of updates) {
      const id = u?.key?.id;
      const st = u?.update?.status;
      if (!id || !Number.isFinite(Number(st))) continue;
      const nombre = ESTADOS[Number(st)];
      if (!nombre) continue;
      if (u.key.fromMe !== true) continue;
      statuses.push({ id, status: nombre, timestamp: String(Math.floor(Date.now() / 1000)) });
    }
    if (!statuses.length) return;
    await firmarYPostear(WEBHOOK_URL, {
      orgId,
      value: { messaging_product: "whatsapp", metadata: { display_phone_number: s.phone }, statuses },
    });
  });
}

/** Cierra la sesión y borra sus credenciales. */
async function desconectarSesion(orgId) {
  const v = validarOrgId(orgId);
  if (!v) throw new ErrorOrgInvalido(orgId);
  const s = SESIONES.get(v);
  if (!s) return;
  s.cerrando = true;
  try {
    await s.sock?.logout?.();
  } catch {
    // logout puede fallar si la sesión ya está muerta: da igual
  }
  try {
    s.sock?.end?.();
  } catch {
    // idem
  }
  s.sock = null;
  s.state = "disconnected";
  s.qr = null;
  s.phone = null;
  s.pushName = null;
  s.lastError = null;
  // Pendiente 7 — rutaSesion confina el borrado dentro de SESSIONS_DIR.
  rmSync(rutaSesion(SESSIONS_DIR, v), { recursive: true, force: true });
  VENTANAS.delete(v);
  SESIONES.delete(v);
  log(`sesión ${v} desconectada y borrada`);
}

/* ---------- Envío ---------- */

function stubCita(jid, quotedId) {
  return {
    key: { remoteJid: jid, fromMe: false, id: quotedId },
    message: { conversation: "" },
  };
}

async function enviar(orgId, body) {
  const v = validarOrgId(orgId);
  if (!v) throw new ErrorOrgInvalido(orgId);
  const s = SESIONES.get(v);
  if (!s || s.state !== "connected" || !s.sock) {
    return { error: "La sesión no está conectada: genera el QR y escanéalo." };
  }
  const to = String(body.to || "").replace(/\D/g, "");
  if (!to) return { error: "El destinatario no tiene teléfono utilizable." };

  // Pendiente 9 — VENTANA DE 24 H: sin último mensaje entrante del contacto
  // dentro de las últimas 24 h, NO se envía (sin plantillas por QR y sin
  // contacto en frío). Fail-closed: sin registro → cerrada.
  const estadoVentana = ventanaDe(v).dentroDeVentana(to);
  if (!estadoVentana.abierta) {
    return {
      http: 403,
      error:
        "Fuera de la ventana de 24 h: por el puente QR no hay plantillas ni contacto en frío. " +
        "El contacto tiene que escribir (o haber escrito hace menos de 24 h) para poder enviarle por aquí.",
    };
  }

  // Pendiente 9 — límites por organización (minuto/día) con reintento.
  const cupo = LIMITADOR.consumir(v);
  if (!cupo.ok) {
    return {
      http: 429,
      error:
        cupo.motivo === "minuto"
          ? `Límite por minuto alcanzado (${LIMITES.porMinuto}/min) para esta organización; reintenta en ${Math.ceil(cupo.reintentoEnMs / 1000)} s.`
          : `Límite por día alcanzado (${LIMITES.porDia}/día) para esta organización; reintenta en ${Math.ceil(cupo.reintentoEnMs / 3600000)} h.`,
    };
  }

  // Pendiente 9 — jitter: la ráfaga sale espaciada (base ±50%), no en el
  // mismo milisegundo. Con QR_SEND_JITTER_MS=0 se apaga a propósito.
  const espera = calcularJitter(LIMITES.jitterMs);
  if (espera > 0) await dormir(espera);

  const jid = `${to}@s.whatsapp.net`;
  const opts = {};
  if (body.replyToWaMessageId) opts.quoted = stubCita(jid, body.replyToWaMessageId);

  let resultado;
  if (body.media) {
    const media = body.media;
    const buffer = Buffer.from(String(media.dataB64 || ""), "base64");
    if (!buffer.byteLength) return { error: "El adjunto llegó vacío." };
    if (buffer.byteLength > MEDIA_MAX_BYTES) {
      return { error: `El adjunto pasa el tope de ${Math.floor(MEDIA_MAX_BYTES / 1024 / 1024)} MB.` };
    }
    if (media.kind === "image") {
      resultado = await s.sock.sendMessage(jid, { image: buffer, caption: media.caption || undefined, ...opts });
    } else if (media.kind === "video") {
      resultado = await s.sock.sendMessage(jid, { video: buffer, caption: media.caption || undefined, ...opts });
    } else if (media.kind === "audio") {
      resultado = await s.sock.sendMessage(jid, {
        audio: buffer,
        mimetype: media.mimeType || "audio/ogg; codecs=opus",
        ptt: media.voice === true,
        ...opts,
      });
    } else {
      resultado = await s.sock.sendMessage(jid, {
        document: buffer,
        mimetype: media.mimeType || "application/octet-stream",
        fileName: media.fileName || "archivo",
        caption: media.caption || undefined,
        ...opts,
      });
    }
  } else {
    const text = String(body.text ?? "");
    if (!text.trim()) return { error: "El mensaje está vacío." };
    resultado = await s.sock.sendMessage(jid, { text, ...opts });
  }
  const waMessageId = resultado?.key?.id;
  if (!waMessageId) return { error: "WhatsApp no devolvió ID de mensaje." };
  return { waMessageId };
}

/* ---------- Servidor HTTP ---------- */

const servidor = {
  async responde(req, body) {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const ruta = url.pathname;

    if (ruta === "/v1/health" && req.method === "GET") {
      return { status: 200, json: { ok: true, sesiones: SESIONES.size } };
    }

    if (!autorizado(req, body)) {
      return { status: 401, json: { error: "Firma inválida o caducada" } };
    }

    if (ruta === "/v1/status" && req.method === "GET") {
      const orgId = url.searchParams.get("orgId");
      if (!orgId) return { status: 422, json: { error: "Falta orgId" } };
      // Pendiente 7 — validación ANTES de cualquier uso de disco (400).
      if (!validarOrgId(orgId)) {
        return { status: 400, json: { error: "orgId inválido" } };
      }
      // Reanudación perezosa: si hay sesión guardada (CIFRADA) en disco y
      // ningún socket vivo (el puente se reinició, por ejemplo), la sesión se
      // reanuda sola al preguntar. Sin esto el CRM la marcaría como caída por
      // error.
      const s = estadoDe(orgId);
      if (!s.sock && !s.qr && s.state === "disconnected" && !s.cerrando) {
        if (existsSync(join(rutaSesion(SESSIONS_DIR, orgId), "session.enc"))) {
          s.state = "connecting";
          conectarSesion(orgId).catch((err) => {
            const roto = estadoDe(orgId);
            roto.state = "disconnected";
            roto.lastError = String(err?.message ?? err);
            log("reanudación falló:", err?.message ?? err);
          });
        }
      }
      return { status: 200, json: snapshot(estadoDe(orgId)) };
    }

    let payload = {};
    if (body) {
      try {
        payload = JSON.parse(body);
      } catch {
        return { status: 422, json: { error: "Body no es JSON válido" } };
      }
    }

    if (ruta === "/v1/connect" && req.method === "POST") {
      const orgId = payload.orgId;
      if (!orgId) return { status: 422, json: { error: "Falta orgId" } };
      // Pendiente 7 — validación antes de tocar disco (400).
      if (!validarOrgId(orgId)) {
        return { status: 400, json: { error: "orgId inválido" } };
      }
      conectarSesion(orgId, { manual: true }).catch((err) => {
        const s = estadoDe(orgId);
        s.state = "disconnected";
        s.lastError = String(err?.message ?? err);
        log("no se pudo conectar:", err?.message ?? err);
      });
      return { status: 200, json: snapshot(estadoDe(orgId)) };
    }

    if (ruta === "/v1/disconnect" && req.method === "POST") {
      const orgId = payload.orgId;
      if (!orgId) return { status: 422, json: { error: "Falta orgId" } };
      if (!validarOrgId(orgId)) {
        return { status: 400, json: { error: "orgId inválido" } };
      }
      await desconectarSesion(orgId);
      return { status: 200, json: { ok: true } };
    }

    if (ruta === "/v1/send" && req.method === "POST") {
      const orgId = payload.orgId;
      if (!orgId) return { status: 422, json: { error: "Falta orgId" } };
      if (!validarOrgId(orgId)) {
        return { status: 400, json: { error: "orgId inválido" } };
      }
      try {
        const res = await enviar(orgId, payload);
        if (res.error) return { status: res.http ?? 409, json: { error: res.error } };
        return { status: 200, json: res };
      } catch (err) {
        if (err instanceof ErrorOrgInvalido) {
          return { status: 400, json: { error: err.motivo } };
        }
        log("error enviando:", err?.message ?? err);
        return { status: 500, json: { error: String(err?.message ?? err) } };
      }
    }

    return { status: 404, json: { error: "Ruta desconocida" } };
  },
};

function readBody(req) {
  return new Promise((resolveBody) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 60 * 1024 * 1024) {
        resolveBody("");
        req.destroy();
      }
    });
    req.on("end", () => resolveBody(data));
    req.on("error", () => resolveBody(""));
  });
}

// Pendiente 6 — createServer (y no la función que faltaba: el daemon no
// arrancaba de fábrica) + bind EXPLÍCITO al HOST configurado (127.0.0.1 por
// defecto: solo el CRM en la misma máquina).
createServer(async (req, res) => {
  const body = req.method === "POST" ? await readBody(req) : "";
  try {
    const out = await servidor.responde(req, body);
    res.writeHead(out.status, { "content-type": "application/json" });
    res.end(JSON.stringify(out.json));
  } catch (err) {
    if (err instanceof ErrorOrgInvalido) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err.motivo }));
      return;
    }
    log("error interno:", err?.message ?? err);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Error interno" }));
  }
}).listen(PORT, HOST, () => {
  log(`puente QR escuchando en ${HOST}:${PORT}`);
  log(`sesiones cifradas (AES-256-GCM) en ${SESSIONS_DIR}`);
  log(`límites de envío: ${LIMITES.porMinuto}/min, ${LIMITES.porDia}/día, jitter ${LIMITES.jitterMs} ms`);
  log(`webhook del CRM: ${WEBHOOK_URL || "(sin configurar: no habrá inbound)"}`);
  if (HOST !== "127.0.0.1") {
    console.warn(
      `[qr-bridge] QR_BRIDGE_HOST=${HOST}: el puente NO queda confinado a loopback; ` +
        "expóngelo solo en una red interna donde el CRM sea el único cliente."
    );
  }
  if (!WEBHOOK_URL) console.warn("[qr-bridge] QR_WEBHOOK_URL falta: los mensajes entrantes no llegarán al CRM.");
});
