/**
 * Interfaces e implementaciones de proveedores ASR (transcripción).
 *
 * Espejo de `audio/provider.py`: soporta endpoints REST compatibles con
 * OpenAI/Whisper/Groq, motores locales y mock determinista para pruebas.
 * Fail-closed: sin credenciales y con endpoint remoto lanza
 * ASRNotConfiguredError — JAMÁS simula éxito sin proveedor real. Los
 * secretos quedan estrictamente fuera de los errores y de la metadata.
 */

import { performance } from "node:perf_hooks";

import { BaseComponent, component_health } from "../core/base.ts";
import type { ComponentHealth } from "../core/types.ts";
import {
  ASRAuthError,
  ASRNotConfiguredError,
  ASRRemoteError,
  ASRTimeoutError,
} from "./exceptions.ts";
import { create_transcription_response } from "./schemas.ts";
import type { TranscriptionResponse } from "./schemas.ts";

/** Convierte a float de forma defensiva; null si no es numérico (espejo de float() con try/except). */
function parse_float(value: unknown): number | null {
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Extra el subtipo del content_type ('audio/ogg' → 'ogg'). */
function format_from_content_type(content_type: string): string {
  return content_type.includes("/") ? (content_type.split("/").pop() ?? content_type) : content_type;
}

/** Proveedor ASR abstracto (componente registrable ante el runtime). */
export abstract class ASRProvider extends BaseComponent {
  abstract transcribe(
    audio_bytes: Uint8Array,
    filename?: string,
    content_type?: string,
    language?: string,
    prompt?: string | null,
  ): Promise<TranscriptionResponse>;
}

/** Opciones del proveedor REST (espejo de los kwargs del constructor Python). */
export interface RestASRProviderOptions {
  base_url?: string | null;
  api_key?: string | null;
  model?: string | null;
  timeout_seconds?: number;
}

/**
 * Proveedor ASR REST compatible con OpenAI/Whisper/Groq.
 *
 * Conecta a endpoints HTTP POST estándar que aceptan multipart/form-data
 * con los campos file, model y language. La llamada de red es fetch nativo
 * de Node (cero dependencias).
 */
export class RestASRProvider extends ASRProvider {
  readonly name = "rest";
  private readonly _endpoint_url: string;
  private readonly _api_key: string | null;
  private readonly _model: string;
  private readonly _timeout_seconds: number;

  constructor(opts: RestASRProviderOptions = {}) {
    super();
    const raw_url = (
      opts.base_url ||
      process.env.ASR_BASE_URL ||
      process.env.OPENAI_BASE_URL ||
      "https://api.openai.com/v1"
    ).replace(/\/+$/, "");
    this._endpoint_url = raw_url.endsWith("/audio/transcriptions")
      ? raw_url
      : `${raw_url}/audio/transcriptions`;

    this._api_key =
      opts.api_key || process.env.ASR_API_KEY || process.env.OPENAI_API_KEY || null;
    this._model = opts.model || process.env.ASR_MODEL || "whisper-1";
    this._timeout_seconds = Number(opts.timeout_seconds ?? 30.0);
  }

  get endpoint_url(): string {
    return this._endpoint_url;
  }

  get model(): string {
    return this._model;
  }

  /** ¿Endpoint local? (los endpoints locales no exigen API key). */
  private _is_local_endpoint(): boolean {
    return this._endpoint_url.includes("127.0.0.1") || this._endpoint_url.includes("localhost");
  }

  /**
   * Salud honesta como componente: sin credenciales en endpoint remoto es
   * NOT_CONFIGURED; con ellas es EXTERNAL_DEPENDENCY (las credenciales no
   * prueban conectividad).
   */
  async health(): Promise<ComponentHealth> {
    if (!this._api_key && !this._is_local_endpoint()) {
      return component_health(false, "NOT_CONFIGURED", "falta ASR API key y el endpoint no es local");
    }
    return component_health(true, "EXTERNAL_DEPENDENCY", `endpoint=${this._endpoint_url}`);
  }

  async transcribe(
    audio_bytes: Uint8Array,
    filename: string = "audio.ogg",
    content_type: string = "audio/ogg",
    language: string = "es",
    prompt: string | null = null,
  ): Promise<TranscriptionResponse> {
    // Fail-closed: sin credenciales y con endpoint remoto, no se intenta nada.
    if (!this._api_key && !this._is_local_endpoint()) {
      throw new ASRNotConfiguredError("ASR API key is missing and target endpoint is not local.");
    }

    const headers: Record<string, string> = {};
    if (this._api_key) headers["Authorization"] = `Bearer ${this._api_key}`;

    const form = new FormData();
    form.set("model", this._model);
    form.set("language", language);
    form.set("response_format", "verbose_json");
    if (prompt) form.set("prompt", prompt);
    form.set("file", new File([audio_bytes], filename, { type: content_type }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this._timeout_seconds * 1000);
    const start = performance.now();
    let response: Response;
    try {
      response = await fetch(this._endpoint_url, {
        method: "POST",
        headers,
        body: form,
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) {
        throw new ASRTimeoutError(
          `ASR transcription request timed out after ${this._timeout_seconds} seconds.`,
        );
      }
      throw new ASRRemoteError("Failed to connect to remote ASR service.");
    } finally {
      clearTimeout(timer);
    }
    const latency_ms = (performance.now() - start) * 1000.0;

    if (response.status === 401 || response.status === 403) {
      throw new ASRAuthError("Remote ASR service rejected credentials (401/403).");
    }
    if (!response.ok) {
      throw new ASRRemoteError(`Remote ASR service returned HTTP error status ${response.status}.`);
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new ASRRemoteError("Remote ASR service returned malformed non-JSON response.");
    }

    if (typeof data !== "object" || data === null || !("text" in data)) {
      throw new ASRRemoteError("Remote ASR service response missing expected 'text' field.");
    }
    const payload = data as Record<string, unknown>;

    // Validación estricta del campo 'text' — debe ser string no vacío.
    const raw_field = payload["text"];
    let raw_text: string;
    if (typeof raw_field === "string") {
      raw_text = raw_field.trim();
    } else {
      // Algunos proveedores devuelven listas/objetos — normalización defensiva.
      raw_text = String(raw_field).trim();
    }
    if (!raw_text) {
      throw new ASRRemoteError("Remote ASR service returned empty 'text' field.");
    }

    // Confianza aproximada con no_speech_prob del primer segmento (si existe).
    let confidence: number | null = null;
    const segments = payload["segments"];
    const first_segment =
      Array.isArray(segments) && segments.length > 0 ? segments[0] : null;
    if (typeof first_segment === "object" && first_segment !== null) {
      const no_speech = (first_segment as Record<string, unknown>)["no_speech_prob"];
      if (no_speech !== undefined && no_speech !== null) {
        const value = parse_float(no_speech);
        confidence = value === null ? null : Math.max(0.0, Math.min(1.0, 1.0 - value));
      }
    }

    // Duración defensiva — algunos proveedores devuelven strings.
    const duration_raw = payload["duration"];
    const parsed_duration =
      duration_raw !== undefined && duration_raw !== null ? parse_float(duration_raw) : null;

    const provided_language = payload["language"];
    const response_language =
      typeof provided_language === "string" && provided_language ? provided_language : language;

    return create_transcription_response({
      text: raw_text,
      language: response_language,
      duration: parsed_duration,
      latency_ms: Math.round(latency_ms * 100) / 100,
      format: format_from_content_type(content_type),
      provider: "rest",
      model: this._model,
      confidence,
      // Sólo el host se expone en metadata — nunca la URL completa (podría
      // filtrar credenciales en la query) ni la API key.
      metadata: { endpoint: (this._endpoint_url.split("//").pop() ?? "").split("/")[0] },
    });
  }
}

/** Opciones del proveedor mock (espejo de los kwargs del constructor Python). */
export interface MockASRProviderOptions {
  transcription_text?: string;
  language?: string;
  duration?: number;
  confidence?: number;
  error_to_raise?: Error | null;
}

/** Proveedor ASR mock determinista para pruebas unitarias y de integración. */
export class MockASRProvider extends ASRProvider {
  readonly name = "mock";
  transcription_text: string;
  language: string;
  duration: number;
  confidence: number;
  error_to_raise: Error | null;

  constructor(opts: MockASRProviderOptions = {}) {
    super();
    this.transcription_text = opts.transcription_text ?? "Transcripción simulada para prueba.";
    this.language = opts.language ?? "es";
    this.duration = opts.duration ?? 2.5;
    this.confidence = opts.confidence ?? 0.95;
    this.error_to_raise = opts.error_to_raise ?? null;
  }

  /** Salud como componente: status honesto MOCK. */
  async health(): Promise<ComponentHealth> {
    return component_health(true, "MOCK", "proveedor ASR simulado determinista");
  }

  async transcribe(
    audio_bytes: Uint8Array,
    filename: string = "audio.ogg",
    content_type: string = "audio/ogg",
    language: string = "es",
    prompt: string | null = null,
  ): Promise<TranscriptionResponse> {
    if (this.error_to_raise !== null) throw this.error_to_raise;

    return create_transcription_response({
      text: this.transcription_text,
      language: language || this.language,
      duration: this.duration,
      latency_ms: 1.5,
      format: format_from_content_type(content_type),
      provider: "mock",
      model: "mock-asr-v1",
      confidence: this.confidence,
      metadata: { bytes_received: audio_bytes.length, filename },
    });
  }
}

/** Resuelve el proveedor ASR por defecto desde el entorno; null si no hay nada configurado. */
export function get_default_asr_provider(): ASRProvider | null {
  const provider_type = (process.env.ASR_PROVIDER ?? "").toLowerCase().trim();
  if (provider_type === "mock") return new MockASRProvider();
  if (provider_type === "none") return null;

  // Configuración ASR explícita (URL o clave).
  const asr_key = process.env.ASR_API_KEY;
  const asr_url = process.env.ASR_BASE_URL;
  if (asr_key || asr_url) {
    return new RestASRProvider({ base_url: asr_url, api_key: asr_key });
  }

  return null;
}
