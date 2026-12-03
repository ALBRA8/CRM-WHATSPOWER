/**
 * Rutas de settings de proveedor — /api/v1/provider/*
 * (espejo Node de `albra_seed/api/routes/provider_settings.py`).
 *
 * Endpoints:
 *   GET    /api/v1/provider/config   — config no sensible (NUNCA la API key)
 *   PUT    /api/v1/provider/config   — guarda la config no sensible
 *   PUT    /api/v1/provider/api-key  — guarda/reemplaza la key (cifrada en reposo)
 *   DELETE /api/v1/provider/api-key  — borra la key
 *   POST   /api/v1/provider/test     — prueba la conexión con el proveedor
 *   POST   /api/v1/provider/reset    — reset a los defaults Mock
 *   GET    /api/v1/provider/defaults — defaults por proveedor
 *
 * AUTENTICACIÓN (espejo EXACTO del Python):
 *   - Token server-side en ALBRA_PROVIDER_SETTINGS_TOKEN. Si falta o mide
 *     menos de 32 caracteres => 503 fail-closed.
 *   - Bearer ausente/inválido => 401 con header WWW-Authenticate: Bearer.
 *   - Comparación en tiempo constante: timingSafeEqual sobre el SHA-256 de
 *     ambos valores (igualación de longitudes sin filtrar el tamaño del
 *     secreto).
 *   - El token NUNCA se lee de query ni de body, sólo del header
 *     Authorization.
 *
 * DESVIACIÓN DOCUMENTADA: el Python distingue la rama `response.errors` del
 * proveedor (200 con ok:false y mensaje protegido). El proveedor Node
 * (OpenAICompatibleProvider) LANZA en lugar de devolver errores, así que esa
 * rama colapsa en la rama de excepción: ok:false + nombre del tipo de error,
 * sin detalles sensibles. Análogo: POST /test construye el cliente vía
 * OpenAICompatibleProvider(name="nvidia") para poder pasar el timeout acotado
 * a 30 s (min(cfg.timeout, 30)) que el Python pasa a NVIDIAProvider; el
 * comportamiento en el cable es idéntico (/chat/completions + Bearer).
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { z } from "zod";

import {
  DEFAULT_CONFIG,
  NVIDIA_DEFAULTS,
  ProviderConfigError,
  SettingsEncryptionError,
  clear_api_key,
  get_api_key,
  get_config,
  record_test_result,
  reset_to_defaults,
  save_api_key,
  save_config,
} from "../../config/settings_store.ts";
import { user_message } from "../../core/types.ts";
import { OpenAICompatibleProvider } from "../../providers/openai.ts";
import type { RequestContext } from "../context.ts";
import { json_response, read_json_body, send_error } from "../http_utils.ts";
import type { HttpHandler, Router } from "../router.ts";

// =====================================================================
// Contratos de cuerpo (espejo de los modelos pydantic)
// =====================================================================

/** PUT /provider/config — NO incluye la API key (endpoint separado). */
const provider_config_contract = z.object({
  provider: z.string(),
  base_url: z.string().max(2048).default(""),
  model: z.string().max(256).default(""),
  temperature: z.number().min(0.0).max(2.0).default(0.5),
  top_p: z.number().min(0.0).max(1.0).default(1.0),
  max_tokens: z.number().int().min(1).max(32768).default(1024),
  timeout: z.number().min(1.0).max(600.0).default(60.0),
  stream: z.boolean().default(false),
});

/** PUT /provider/api-key — la key se cifra en reposo y NUNCA se devuelve. */
const api_key_contract = z.object({
  api_key: z.string().min(1).max(4096),
});

// =====================================================================
// Autenticación fail-closed (espejo de require_provider_settings_token)
// =====================================================================

const _TOKEN_ENV = "ALBRA_PROVIDER_SETTINGS_TOKEN";
const _MIN_TOKEN_LENGTH = 32;

/** Comparación en tiempo constante con igualación de longitudes. */
function _constant_time_equals(a: string, b: string): boolean {
  const digest_a = createHash("sha256").update(a, "utf8").digest();
  const digest_b = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digest_a, digest_b);
}

/**
 * Guard de token (equivalente al Depends de FastAPI). Fail-closed si no hay
 * un token configurado de forma segura; 401 si el Bearer no coincide.
 * Devuelve true si la petición puede continuar.
 */
function _require_provider_settings_token(req: IncomingMessage, res: ServerResponse): boolean {
  const expected = process.env[_TOKEN_ENV] ?? "";
  // Un valor corto no es un secreto significativo: fail-closed en vez de
  // aceptar una credencial admin adivinable.
  if (expected.length < _MIN_TOKEN_LENGTH) {
    send_error(
      res,
      503,
      "service_unavailable",
      "Provider settings authentication is not configured securely",
    );
    return false;
  }
  // Espejo de (authorization or "").partition(" ") del Python.
  const raw_header = req.headers["authorization"];
  const authorization =
    typeof raw_header === "string"
      ? raw_header
      : Array.isArray(raw_header)
        ? raw_header[0] ?? ""
        : "";
  const separator = authorization.indexOf(" ");
  const scheme = separator === -1 ? "" : authorization.slice(0, separator);
  const supplied = separator === -1 ? "" : authorization.slice(separator + 1);
  if (
    scheme.toLowerCase() !== "bearer" ||
    supplied.length === 0 ||
    !_constant_time_equals(supplied, expected)
  ) {
    res.setHeader("WWW-Authenticate", "Bearer");
    send_error(res, 401, "unauthorized", "Valid bearer token required");
    return false;
  }
  return true;
}

/** Envuelve un handler con el guard de token (dependency del Python). */
function _guarded(handler: HttpHandler): HttpHandler {
  return async (req, res, params) => {
    if (!_require_provider_settings_token(req, res)) return;
    await handler(req, res, params);
  };
}

// =====================================================================
// Helpers de cuerpo y errores
// =====================================================================

/** Nombre seguro del tipo de error (espejo de type(exc).__name__). */
function _error_type(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

type BodyRead = { ok: true; raw: unknown } | { ok: false };

/** Lee el JSON del cuerpo o responde 422/500 con el envelope estándar. */
async function _read_body_or_respond(req: IncomingMessage, res: ServerResponse): Promise<BodyRead> {
  try {
    return { ok: true, raw: await read_json_body(req) };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "empty_body" || code === "invalid_json" || code === "payload_too_large") {
      send_error(res, 422, code, error instanceof Error ? error.message : String(error));
      return { ok: false };
    }
    send_error(res, 500, "internal_error", error instanceof Error ? error.message : String(error));
    return { ok: false };
  }
}

/** Valida el cuerpo contra el contrato o responde 422 contract_violation. */
function _parse_contract<S extends z.ZodTypeAny>(
  schema: S,
  res: ServerResponse,
  raw: unknown,
): z.output<S> | null {
  const result = schema.safeParse(raw);
  if (!result.success) {
    send_error(
      res,
      422,
      "contract_violation",
      "cuerpo de la petición viola el contrato del endpoint",
      result.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    );
    return null;
  }
  return result.data as z.output<S>;
}

// =====================================================================
// Registro de rutas (contrato del módulo)
// =====================================================================

/**
 * Registra las rutas de settings de proveedor sobre el router de la API.
 * Todas las operaciones exigen el guard de token server-side; la API key
 * jamás se devuelve por ningún endpoint de lectura.
 */
export function register_provider_settings_routes(router: Router, ctx: RequestContext): void {
  void ctx; // espejo del Python: la firma recibe el contexto pero no lo usa

  // GET /config — config no sensible; NUNCA la API key (sólo api_key_set).
  router.get("/api/v1/provider/config", _guarded(async (_req, res) => {
    let cfg: Record<string, unknown>;
    try {
      cfg = get_config();
    } catch (error) {
      send_error(res, 500, "internal_error", `failed to read config: ${_error_type(error)}`);
      return;
    }
    json_response(res, 200, cfg);
  }));

  // PUT /config — guarda la config no sensible; NO toca la API key: si ya
  // hay una key guardada, se preserva.
  router.add("PUT", "/api/v1/provider/config", _guarded(async (req, res) => {
    const read = await _read_body_or_respond(req, res);
    if (!read.ok) return;
    const body = _parse_contract(provider_config_contract, res, read.raw);
    if (body === null) return;
    try {
      save_config({
        provider: body.provider,
        base_url: body.base_url,
        model: body.model,
        temperature: body.temperature,
        top_p: body.top_p,
        max_tokens: body.max_tokens,
        timeout: body.timeout,
        stream: body.stream,
      });
    } catch (error) {
      if (error instanceof ProviderConfigError) {
        send_error(res, 400, "invalid_provider_config", error.message);
        return;
      }
      if (error instanceof SettingsEncryptionError) {
        send_error(
          res,
          500,
          "encryption_unavailable",
          "Secure settings encryption is unavailable or misconfigured",
        );
        return;
      }
      send_error(res, 500, "internal_error", `failed to save config: ${_error_type(error)}`);
      return;
    }
    json_response(res, 200, get_config());
  }));

  // PUT /api-key — cifra (SETTINGS_ENCRYPTION_KEY) y guarda la key. Sin la
  // env var => 500 con mensaje claro (fail-closed).
  router.add("PUT", "/api/v1/provider/api-key", _guarded(async (req, res) => {
    const read = await _read_body_or_respond(req, res);
    if (!read.ok) return;
    const body = _parse_contract(api_key_contract, res, read.raw);
    if (body === null) return;
    try {
      save_api_key(body.api_key);
    } catch (error) {
      if (error instanceof SettingsEncryptionError) {
        send_error(res, 500, "encryption_unavailable", error.message);
        return;
      }
      if (error instanceof ProviderConfigError) {
        send_error(res, 400, "invalid_provider_config", error.message);
        return;
      }
      send_error(res, 500, "internal_error", `failed to save api key: ${_error_type(error)}`);
      return;
    }
    json_response(res, 200, { ok: true, message: "API key saved (encrypted at rest)" });
  }));

  // DELETE /api-key — elimina la key del store; la config no sensible se
  // preserva.
  router.add("DELETE", "/api/v1/provider/api-key", _guarded(async (_req, res) => {
    try {
      clear_api_key();
    } catch (error) {
      send_error(res, 500, "internal_error", `failed to clear api key: ${_error_type(error)}`);
      return;
    }
    json_response(res, 200, { ok: true, message: "API key cleared" });
  }));

  // POST /test — prueba la conexión con una petición de completion mínima.
  // NO ejecuta una tarea real ni activa tools. Registra el resultado con
  // record_test_result. Devuelve ok:false con mensaje seguro si falla.
  router.post("/api/v1/provider/test", _guarded(async (_req, res) => {
    const cfg = get_config();
    const provider = String(cfg["provider"] ?? "");

    if (provider === "mock") {
      record_test_result(true);
      json_response(res, 200, {
        ok: true,
        message: "Mock provider is always available (offline mode)",
        latency_ms: 0,
      });
      return;
    }

    if (provider === "nvidia") {
      const base_url = String(cfg["base_url"] ?? "");
      const model = String(cfg["model"] ?? "");
      if (!base_url || !model) {
        record_test_result(false);
        send_error(
          res,
          400,
          "invalid_provider_config",
          "Provider not fully configured: base_url and model are required",
        );
        return;
      }

      const api_key = get_api_key();
      if (!api_key) {
        record_test_result(false);
        send_error(
          res,
          400,
          "invalid_provider_config",
          "API key not configured. Set it via PUT /provider/api-key",
        );
        return;
      }

      const timeout_seconds = Number(cfg["timeout"] ?? 60.0);
      const t0 = performance.now();
      try {
        // Espejo del Python (NVIDIAProvider con timeout=min(timeout, 30)):
        // se construye el cliente compatible OpenAI con name "nvidia"
        // porque NVIDIAProviderOptions no expone el timeout (NVIDIAProvider
        // es OpenAICompatibleProvider con defaults; aquí base_url y model
        // son siempre explícitos y validados).
        const provider_client = new OpenAICompatibleProvider({
          name: "nvidia",
          base_url,
          api_key,
          model,
          timeout_ms: Math.round(Math.min(timeout_seconds, 30.0) * 1000),
        });
        await provider_client.complete({
          messages: [user_message("ping")],
          temperature: 0.0,
          max_tokens: 1,
        });
      } catch (error) {
        record_test_result(false);
        // Los errores del SDK pueden contener URLs o credenciales: mensaje
        // fijo en vez de intentar redactar un conjunto abierto de formatos.
        json_response(res, 200, {
          ok: false,
          message: `Connection failed: ${_error_type(error)} (see server logs for details)`,
          latency_ms: null,
        });
        return;
      }
      const latency_ms = Math.round((performance.now() - t0) * 100) / 100;
      record_test_result(true);
      json_response(res, 200, {
        ok: true,
        message: "Connection successful — provider responded to a minimal request",
        latency_ms,
      });
      return;
    }

    record_test_result(false);
    send_error(
      res,
      400,
      "invalid_provider_config",
      `Unknown provider: '${provider}'. Supported: mock, nvidia.`,
    );
  }));

  // POST /reset — reset a defaults Mock; limpia también la API key.
  router.post("/api/v1/provider/reset", _guarded(async (_req, res) => {
    try {
      reset_to_defaults();
    } catch (error) {
      send_error(res, 500, "internal_error", `failed to reset: ${_error_type(error)}`);
      return;
    }
    json_response(res, 200, {
      ok: true,
      message: "Config reset to Mock defaults; API key cleared",
    });
  }));

  // GET /defaults — defaults no sensibles por proveedor; sin API keys.
  router.get("/api/v1/provider/defaults", _guarded(async (_req, res) => {
    json_response(res, 200, { mock: DEFAULT_CONFIG, nvidia: NVIDIA_DEFAULTS });
  }));
}
