/**
 * Utilidades HTTP crudas — node:http puro, cero frameworks.
 *
 * `read_raw_body` captura los BYTES UTF-8 crudos ANTES de parsear: es el
 * requisito del pipeline HMAC del bridge (fase 2) — HMAC-SHA256(rawBody+ts)
 * debe calcularse sobre el cuerpo exacto recibido, no sobre un re-serialize.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

export const MAX_BODY_BYTES = 2_000_000;

/** Lee el cuerpo crudo como Buffer (sin interpretarlo). */
export function read_raw_body(req: IncomingMessage, limit_bytes = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit_bytes) {
        reject(Object.assign(new Error("cuerpo demasiado grande"), { code: "payload_too_large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** Lee JSON validado: bytes crudos -> utf8 -> JSON.parse -> esquema. */
export async function read_json_body(req: IncomingMessage): Promise<unknown> {
  const raw = await read_raw_body(req);
  const text = raw.toString("utf8");
  if (text.trim().length === 0) {
    throw Object.assign(new Error("cuerpo vacío"), { code: "empty_body" });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw Object.assign(new Error("JSON inválido"), { code: "invalid_json" });
  }
}

export function json_response(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

/** Envelope congelado del catálogo de errores (D-013). */
export interface ErrorEnvelope {
  error: { code: string; message: string; details?: unknown };
}

export function error_envelope(code: string, message: string, details?: unknown): ErrorEnvelope {
  return { error: { code, message, ...(details !== undefined ? { details } : {}) } };
}

export function send_error(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  json_response(res, status, error_envelope(code, message, details));
}

/** Extrae el token Bearer del header Authorization. */
export function parse_bearer(req: IncomingMessage): string | null {
  const header = req.headers["authorization"];
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1]!.trim() : null;
}

/** Echo del X-Request-Id (contrato del gateway entrante, útil desde fase 1). */
export function request_id_of(req: IncomingMessage): string | null {
  const value = req.headers["x-request-id"];
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}
