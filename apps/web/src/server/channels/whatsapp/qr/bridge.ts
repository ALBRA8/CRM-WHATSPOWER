import { createHmac, timingSafeEqual } from "node:crypto";
import { getEnv } from "@/lib/env";

/**
 * 080 — Cliente del puente QR (`services/qr-bridge`).
 *
 * El puente es un servicio aparte y OPCIONAL: si `WA_QR_BRIDGE_URL` no está,
 * la superficie «Conectar por QR» entera responde 404 y nada más cambia —
 * igual que Embedded Signup con sus variables de Meta (066).
 *
 * Contrato de firma (el mismo esquema del agent-gateway, §2 de
 * CONTRATOS_INTEGRACION.md):
 *   X-Timestamp:  unix (segundos)
 *   X-Signature:  HMAC-SHA256(cuerpo + timestamp, secreto)
 * Ventana de ±300 s: un cuerpo repetido fuera de ella no pasa.
 *
 * Fail-closed: sin `WA_QR_BRIDGE_SECRET` no se firma ni se valida nada, y la
 * superficie se considera apagada aunque la URL esté.
 */

const VENTANA_SEGUNDOS = 300;

export type QrBridgeConfig = {
  baseUrl: string;
  secret: string;
};

/** La configuración del puente, o null si la instancia no lo tiene encendido. */
export function puenteQrConfig(): QrBridgeConfig | null {
  const env = getEnv();
  const baseUrl = env.WA_QR_BRIDGE_URL?.trim();
  const secret = env.WA_QR_BRIDGE_SECRET?.trim();
  if (!baseUrl || !secret) return null;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  // Una credencial embebida en la URL (`http://user:pass@host`) acabaría en
  // logs y en mensajes de error. El secreto tiene su propia variable: si la
  // URL las lleva, la configuración se considera inválida (fail-closed) y el
  // doctor lo dice con el arreglo exacto.
  if (url.username || url.password) return null;
  return { baseUrl: baseUrl.replace(/\/+$/, ""), secret };
}

/** `host:puerto` del puente, para mensajes que digan QUÉ no responde (sin secreto). */
export function destinoPuente(cfg: QrBridgeConfig): string {
  try {
    const u = new URL(cfg.baseUrl);
    return u.port ? `${u.hostname}:${u.port}` : u.hostname;
  } catch {
    return "el puente configurado";
  }
}

/** Firma un cuerpo: HMAC-SHA256(cuerpo + timestamp, secreto). */
export function firmarCuerpo(body: string, timestamp: number, secret: string): string {
  return createHmac("sha256", secret).update(`${body}${timestamp}`).digest("hex");
}

/**
 * Valida la firma de una entrega entrante del puente. Constante en tiempo;
 * la ventana de ±300 s es lo que impide reinyectar un cuerpo viejo.
 */
export function firmaValida(
  rawBody: string,
  timestampHeader: string | null,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!timestampHeader || !signatureHeader) return false;
  const timestamp = Number(timestampHeader);
  if (!Number.isFinite(timestamp)) return false;
  const ahora = Math.floor(Date.now() / 1000);
  if (Math.abs(ahora - timestamp) > VENTANA_SEGUNDOS) return false;
  const esperada = firmarCuerpo(rawBody, timestamp, secret);
  const a = Buffer.from(esperada, "utf8");
  const b = Buffer.from(signatureHeader, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const globalForReplay = globalThis as unknown as {
  __whatspowerQrReplay?: Map<string, number>;
};

/**
 * Valida la firma HMAC y consume el par (timestamp, signature) una sola vez
 * dentro de la ventana de ±300 s para bloquear replays.
 */
export function consumirFirma(
  rawBody: string,
  timestampHeader: string | null,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!firmaValida(rawBody, timestampHeader, signatureHeader, secret)) return false;
  if (!globalForReplay.__whatspowerQrReplay) {
    globalForReplay.__whatspowerQrReplay = new Map<string, number>();
  }
  const vistas = globalForReplay.__whatspowerQrReplay;
  const ahoraMs = Date.now();
  for (const [k, exp] of vistas) {
    if (exp <= ahoraMs) vistas.delete(k);
  }
  const clave = `${timestampHeader}:${signatureHeader}`;
  if (vistas.has(clave)) return false;
  vistas.set(clave, ahoraMs + VENTANA_SEGUNDOS * 1000);
  return true;
}

/* ---------- Estado del puente ---------- */

/** El estado vivo de una sesión del puente, tal cual lo reporta. */
export type EstadoPuente = {
  /** Estado de la conexión con WhatsApp. */
  state: "disconnected" | "waiting_qr" | "connecting" | "connected";
  /** El número conectado (solo cuando state = connected). */
  phone: string | null;
  /** El nombre del perfil del número, si el puente lo conoce. */
  pushName: string | null;
  /** El QR vigente como data URL PNG (solo en waiting_qr). */
  qr: string | null;
  /** El último error de la sesión, si lo hubo. */
  lastError: string | null;
};

export type ResultadoPuente<T> =
  | { ok: true; data: T }
  | { ok: false; code: "unavailable" | "bridge_error"; message: string };

async function llamarPuente<T>(
  cfg: QrBridgeConfig,
  path: string,
  init: { method: "GET" | "POST" | "DELETE"; body?: unknown }
): Promise<ResultadoPuente<T>> {
  const body = init.body === undefined ? "" : JSON.stringify(init.body);
  const timestamp = Math.floor(Date.now() / 1000);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-timestamp": String(timestamp),
    "x-signature": firmarCuerpo(body, timestamp, cfg.secret),
  };
  try {
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method: init.method,
      headers,
      ...(body ? { body } : {}),
      // El puente vive en la misma máquina o en la red del despliegue; si no
      // responde en 15 s, la UI ya quiere saberlo.
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) {
      let message = `El puente respondió HTTP ${res.status}`;
      try {
        const data = JSON.parse(text) as { error?: string; message?: string };
        message = data.error ?? data.message ?? message;
      } catch {
        // cuerpo no JSON: el mensaje por defecto vale
      }
      return { ok: false, code: "bridge_error", message };
    }
    return { ok: true, data: (text ? JSON.parse(text) : null) as T };
  } catch (err) {
    // El mensaje dice QUÉ no responde y qué hacer: «No se pudo conectar» a
    // secas dejaba al operador sin saber que el puente es un proceso aparte.
    const donde = destinoPuente(cfg);
    if (err instanceof Error && err.name === "TimeoutError") {
      return {
        ok: false,
        code: "unavailable",
        message: `El puente QR (${donde}) no respondió a tiempo: el proceso está colgado o la máquina está sin recursos.`,
      };
    }
    return {
      ok: false,
      code: "unavailable",
      message: `No se pudo conectar con el puente QR en ${donde}: el proceso no está corriendo. Arráncalo con INICIAR_ECOSISTEMA.bat o con «node services/qr-bridge/daemon.mjs».`,
    };
  }
}

/** Estado vivo de la sesión de una organización (GET /v1/status). */
export function estadoPuente(
  cfg: QrBridgeConfig,
  organizationId: string
): Promise<ResultadoPuente<EstadoPuente>> {
  return llamarPuente(cfg, `/v1/status?orgId=${encodeURIComponent(organizationId)}`, {
    method: "GET",
  });
}

/** Arranca (o reanuda) la sesión: el puente genera el QR (POST /v1/connect). */
export function conectarPuente(
  cfg: QrBridgeConfig,
  organizationId: string
): Promise<ResultadoPuente<EstadoPuente>> {
  return llamarPuente(cfg, "/v1/connect", {
    method: "POST",
    body: { orgId: organizationId },
  });
}

/** Cierra la sesión y borra sus credenciales en el puente (POST /v1/disconnect). */
export function desconectarPuente(
  cfg: QrBridgeConfig,
  organizationId: string
): Promise<ResultadoPuente<{ ok: true }>> {
  return llamarPuente(cfg, "/v1/disconnect", {
    method: "POST",
    body: { orgId: organizationId },
  });
}

export type EnvioQr = {
  to: string;
  text?: string;
  media?: {
    kind: "image" | "video" | "audio" | "document";
    mimeType: string;
    /** El archivo en base64; el puente lo baja de ahí y lo manda. */
    dataB64: string;
    fileName?: string;
    caption?: string;
    /** true → nota de voz (044). */
    voice?: boolean;
  };
  /** 039: el id de plataforma del mensaje citado, si se cita. */
  replyToWaMessageId?: string | null;
};

export type EnviadoQr = { waMessageId: string };

/** Envía por la sesión de la organización (POST /v1/send). */
export function enviarPorPuente(
  cfg: QrBridgeConfig,
  organizationId: string,
  envio: EnvioQr
): Promise<ResultadoPuente<EnviadoQr>> {
  return llamarPuente(cfg, "/v1/send", {
    method: "POST",
    body: { orgId: organizationId, ...envio },
  });
}
