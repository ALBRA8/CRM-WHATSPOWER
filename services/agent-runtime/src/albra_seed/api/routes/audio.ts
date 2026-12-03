/**
 * Endpoint público de ingesta de audio y transcripción ASR.
 *
 * Espejo Node de `api/routes/audio.py`: POST /api/v1/audio/transcribe recibe
 * un archivo de audio (OGG/Opus de notas de voz de mensajería, WAV, MP3, etc.)
 * vía multipart/form-data, valida bytes mágicos y límites de tamaño, aplica
 * autenticación Bearer + autorización RBAC fail-closed, delega en el proveedor
 * ASR configurado y devuelve el texto transcrito con metadata — sin modificar
 * ni disparar el chat de texto de los agentes.
 *
 * En Node no existe el UploadFile de FastAPI: el multipart/form-data se
 * parsea a mano (boundary del Content-Type, separación de partes por bytes)
 * y la lectura del cuerpo es acotada (`read_raw_body` + margen de framing)
 * para rechazar 413 ANTES de bufferizar por encima del máximo.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { RequestContext } from "../context.ts";
import type { Router } from "../router.ts";
import { json_response, parse_bearer, read_raw_body, send_error } from "../http_utils.ts";

import type { Runtime } from "../../runtime/runtime.ts";
import type { Principal } from "../../core/types.ts";
import type { Authenticator } from "../../security/auth.ts";
import { has_permission } from "../../security/roles.ts";
import {
  ASRAuthError,
  ASRNotConfiguredError,
  ASRRemoteError,
  ASRTimeoutError,
  AudioFormatNotSupportedError,
  AudioPayloadTooLargeError,
  AudioValidationError,
} from "../../audio/exceptions.ts";
import { get_default_asr_provider } from "../../audio/provider.ts";
import type { ASRProvider } from "../../audio/provider.ts";
import type { TranscriptionResponse } from "../../audio/schemas.ts";
import { DEFAULT_MAX_AUDIO_BYTES, validate_audio_bytes } from "../../audio/validators.ts";

/**
 * Margen de framing multipart sobre el máximo del audio: líneas de boundary,
 * cabeceras de cada parte y campos form pequeños (language/prompt). 64 KiB,
 * el mismo orden que el chunk de lectura acotada del original
 * (_AUDIO_READ_CHUNK). Si el stream cruza `max_bytes + margen`, la lectura
 * falla sin haber bufferizado el excedente.
 */
const MULTIPART_FRAMING_OVERHEAD_BYTES = 64 * 1024;

/** Parte de archivo extraída del multipart. */
interface MultipartFilePart {
  filename: string | null;
  data: Buffer;
}

/** Resultado del parseo multipart: campos form + parte `file`. */
interface MultipartForm {
  fields: Record<string, string>;
  file: MultipartFilePart | null;
}

/** ¿Coinciden los bytes ASCII de `text` en `data` a partir de `offset`? */
function ascii_at(data: Buffer, offset: number, text: string): boolean {
  if (offset + text.length > data.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (data[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/** Extrae el boundary de un Content-Type multipart/form-data (null si no lo es). */
function parse_boundary(content_type: string | undefined): string | null {
  if (content_type === undefined) return null;
  const match =
    /multipart\/form-data\s*;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(content_type);
  if (match === null) return null;
  return match[1] ?? match[2] ?? null;
}

/** Lee un parámetro quoted (name/filename) de un Content-Disposition form-data. */
function disposition_param(disposition: string, param: string): string | null {
  const match = new RegExp(`(?:^|;)\\s*${param}\\*?="([^"]*)"`, "i").exec(disposition);
  return match === null ? null : (match[1] ?? null);
}

/**
 * Parsea multipart/form-data a nivel de bytes (sin dependencias).
 * La primera parte con name="file" es la parte de archivo; el resto se
 * tratan como campos form UTF-8. Devuelve null si el framing es malformado.
 */
function parse_multipart_form(body: Buffer, boundary: string): MultipartForm | null {
  const delimiter = Buffer.from(`--${boundary}`, "utf8");
  const part_separator = Buffer.from(`\r\n--${boundary}`, "utf8");
  const form: MultipartForm = { fields: {}, file: null };

  let pos = body.indexOf(delimiter);
  if (pos === -1) return null;
  pos += delimiter.length;

  while (pos < body.length) {
    // Cierre "--boundary--": dos guiones justo tras el delimitador.
    if (ascii_at(body, pos, "--")) break;
    if (!ascii_at(body, pos, "\r\n")) return null; // framing malformado
    pos += 2;

    const header_end = body.indexOf("\r\n\r\n", pos);
    if (header_end === -1) return null;
    const header_text = body.subarray(pos, header_end).toString("utf8");

    let name: string | null = null;
    let filename: string | null = null;
    for (const line of header_text.split("\r\n")) {
      const sep = line.indexOf(":");
      if (sep === -1) continue;
      const key = line.slice(0, sep).trim().toLowerCase();
      const value = line.slice(sep + 1).trim();
      if (key === "content-disposition" && value.toLowerCase().startsWith("form-data")) {
        name = disposition_param(value, "name");
        filename = disposition_param(value, "filename");
      }
    }

    const content_start = header_end + 4;
    const next = body.indexOf(part_separator, content_start);
    if (next === -1) return null;
    const data = body.subarray(content_start, next);

    if (name === "file") {
      if (form.file === null) form.file = { filename, data };
    } else if (name !== null) {
      form.fields[name] = data.toString("utf8");
    }
    pos = next + 2 + delimiter.length;
  }
  return form;
}

/**
 * Máximo de audio permitido: env ASR_MAX_FILE_BYTES (int válido > 0) o
 * DEFAULT_MAX_AUDIO_BYTES. Espejo exacto de la resolución del Python.
 */
function resolve_max_audio_bytes(): number {
  const raw = process.env["ASR_MAX_FILE_BYTES"];
  if (raw !== undefined && /^[+-]?\d+$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (parsed > 0) return parsed;
  }
  return DEFAULT_MAX_AUDIO_BYTES;
}

/** Content-Length declarado (null si ausente o inválido). */
function declared_content_length(req: IncomingMessage): number | null {
  const header = req.headers["content-length"];
  if (header === undefined || Array.isArray(header)) return null;
  const parsed = Number.parseInt(header, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Espejo del check de producción del servidor (fail-closed del dev token). */
function is_production(runtime: Runtime): boolean {
  return (
    runtime.config.environment === "production" ||
    process.env["RENDER"] !== undefined ||
    process.env["DYNO"] !== undefined
  );
}

/**
 * Autenticación Bearer fail-closed (mismo patrón que la ruta execution del
 * server.ts y `verified_principal` del Python): 503 sin autenticador real,
 * 401 sin/inválido token, 401 si verify lanza. Devuelve principal o null
 * cuando YA respondió el error.
 */
async function authenticate_bearer(
  runtime: Runtime,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Principal | null> {
  const authenticator = runtime.try_get_component<Authenticator>("authenticator");
  const fail_closed =
    authenticator === null ||
    authenticator.kind === "noop" ||
    (is_production(runtime) && authenticator.kind === "dev");
  if (fail_closed) {
    send_error(
      res,
      503,
      "service_unavailable",
      "sin autenticador real configurado: endpoints autenticados denegados (fail-closed)",
    );
    return null;
  }
  const token = parse_bearer(req);
  if (token === null) {
    send_error(res, 401, "unauthorized", "falta token Bearer");
    return null;
  }
  let principal: Principal | null;
  try {
    principal = await authenticator.verify(token);
  } catch {
    send_error(res, 401, "invalid_token", "token inválido o expirado");
    return null;
  }
  if (principal === null) {
    send_error(res, 401, "invalid_token", "token inválido o expirado");
    return null;
  }
  return principal;
}

/**
 * Permiso de transcripción con la política de exención local del Python:
 * se acepta el permiso dedicado `audio:transcribe` O el general
 * `execution:run`; ninguno permite cortocircuitar el perímetro RBAC.
 * Sin policy engine → 503 (perímetro incompleto, fail-closed), no 403.
 * (El Python además verifica duck-typing de rule_set/permission_registry;
 * el PolicyEngine de Node es una clase concreta siempre cableada, así que
 * el espejo colapsa en la comprobación de nulidad.)
 */
function require_transcribe_permission(
  runtime: Runtime,
  res: ServerResponse,
  principal: Principal,
): boolean {
  const policy = runtime.try_get_component("policy_engine");
  if (policy === null) {
    send_error(res, 503, "service_unavailable", "Authorization policy engine is not configured.");
    return false;
  }
  const allowed =
    has_permission(principal, "audio:transcribe") || has_permission(principal, "execution:run");
  if (!allowed) {
    send_error(res, 403, "unauthorized_scope", "audio:transcribe permission denied");
    return false;
  }
  return true;
}

/**
 * Registra POST /api/v1/audio/transcribe sobre el router de la semilla.
 *
 * Contrato espejado de `build_public_audio_router` (audio.py): el llamador
 * (server.ts) aporta router + RequestContext; esta función NO toca server.ts.
 * Orden de seguridad espejado: (1) autenticación → (2) policy engine +
 * permiso/exención → (3) lectura acotada del cuerpo → (4) validación de
 * bytes → (5) proveedor ASR → (6) respuesta TranscriptionResponse.
 */
export function register_audio_routes(router: Router, ctx: RequestContext): void {
  router.post("/api/v1/audio/transcribe", async (req, res) => {
    // 1. Autenticación del llamador (fail-closed, anónimo nunca pasa).
    const principal = await authenticate_bearer(ctx.runtime, req, res);
    if (principal === null) return;
    if (!require_transcribe_permission(ctx.runtime, res, principal)) return;

    // 2. Lectura y validación del payload con memoria acotada.
    const max_bytes = resolve_max_audio_bytes();

    // Rechazo temprano por Content-Length (defensa en profundidad; la
    // verificación autoritativa es la lectura acotada + el tamaño de la
    // parte file, porque el header puede omitirse o mentir).
    const declared_size = declared_content_length(req);
    if (declared_size !== null && declared_size > max_bytes + MULTIPART_FRAMING_OVERHEAD_BYTES) {
      send_error(
        res,
        413,
        "audio_payload_too_large",
        `Audio file size (${declared_size} bytes) exceeds the maximum allowed limit of ${max_bytes} bytes.`,
      );
      return;
    }

    let raw: Buffer;
    try {
      raw = await read_raw_body(req, max_bytes + MULTIPART_FRAMING_OVERHEAD_BYTES);
    } catch (error) {
      if ((error as { code?: string }).code === "payload_too_large") {
        // El stream cruzó el límite en plena lectura: 413 sin excedente.
        send_error(
          res,
          413,
          "audio_payload_too_large",
          `Audio file size exceeds the maximum allowed limit of ${max_bytes} bytes.`,
        );
        return;
      }
      send_error(res, 400, "bad_request", "Failed to read uploaded audio file.");
      return;
    }

    const boundary = parse_boundary(req.headers["content-type"]);
    const form = boundary === null ? null : parse_multipart_form(raw, boundary);
    if (form === null || form.file === null) {
      // El Python (FastAPI) responde 422 cuando falta el campo file requerido.
      send_error(
        res,
        422,
        "validation_error",
        "se esperaba multipart/form-data con el campo 'file' (audio OGG/WAV/MP3, etc.)",
      );
      return;
    }
    const file_part = form.file;
    const content = file_part.data;

    // Equivalente a la comprobación post-lectura acotada del Python.
    if (content.length > max_bytes) {
      send_error(
        res,
        413,
        "audio_payload_too_large",
        `Audio file size exceeds the maximum allowed limit of ${max_bytes} bytes.`,
      );
      return;
    }

    // Mapeo de errores de validación confirmado en audio.py:
    // AudioValidationError/AudioFormatNotSupportedError → 400, tamaño → 413.
    let detected_format: string;
    let mime_type: string;
    try {
      [detected_format, mime_type] = validate_audio_bytes(content, file_part.filename, max_bytes);
    } catch (error) {
      if (error instanceof AudioFormatNotSupportedError) {
        send_error(res, 400, "audio_format_not_supported", error.message);
      } else if (error instanceof AudioValidationError) {
        send_error(res, 400, "audio_validation_error", error.message);
      } else if (error instanceof AudioPayloadTooLargeError) {
        send_error(res, 413, "audio_payload_too_large", error.message);
      } else {
        send_error(res, 400, "bad_request", "Failed to read uploaded audio file.");
      }
      return;
    }

    // 3. Proveedor ASR: componente registrado > resolución por entorno.
    const asr_provider =
      ctx.runtime.try_get_component<ASRProvider>("asr_provider") ?? get_default_asr_provider();
    if (asr_provider === null) {
      send_error(
        res,
        503,
        "asr_not_configured",
        "ASR provider is not configured. Configure ASR_BASE_URL/ASR_API_KEY or register an ASRProvider component.",
      );
      return;
    }

    // 4. Transcripción (el orden de captura espeja los except del Python).
    const language = form.fields["language"] ?? "es";
    const prompt = form.fields["prompt"] ?? null;
    const filename =
      file_part.filename !== null && file_part.filename.length > 0
        ? file_part.filename
        : `audio.${detected_format}`;

    let response: TranscriptionResponse;
    try {
      response = await asr_provider.transcribe(content, filename, mime_type, language, prompt);
    } catch (error) {
      if (error instanceof ASRTimeoutError) {
        send_error(res, 504, "asr_timeout_error", error.message);
      } else if (error instanceof ASRAuthError) {
        // El Python sustituye el detalle para no filtrar el motivo remoto.
        send_error(res, 502, "asr_auth_error", "Remote ASR provider authentication failed.");
      } else if (error instanceof ASRRemoteError) {
        send_error(res, 502, "asr_remote_error", error.message);
      } else if (error instanceof ASRNotConfiguredError) {
        send_error(res, 503, "asr_not_configured", error.message);
      } else {
        // Detalle redactado: sólo el tipo del error (sin credenciales internas).
        const error_name = error instanceof Error ? error.name : "Unknown";
        send_error(res, 500, "internal_error", `Transcription processing error: ${error_name}`);
      }
      return;
    }

    // 6. Respuesta: shape del TranscriptionResponse del Python (schemas.ts).
    if (!response.format) response.format = detected_format;
    json_response(res, 200, response);
  });
}
