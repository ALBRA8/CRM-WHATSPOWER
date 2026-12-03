/**
 * AnthropicProvider — proveedor externo perezoso sobre la Messages API de
 * Anthropic (formato wire PROPIO, no compatible con OpenAI).
 *
 * Espejo Node de `albra_seed/providers/anthropic_provider.py`. El gemelo Node
 * no usa SDK: la llamada HTTP es fetch nativo con la misma forma wire que el
 * cliente `anthropic.AsyncAnthropic` del original (cabeceras x-api-key /
 * anthropic-version, bloques de contenido, system fuera de messages,
 * serialización vía message_serialization.ts). El constructor es PEREZOSO:
 * sin api_key lanza ProviderUnavailableError y el router cae a Mock.
 *
 * Semántica de errores espejada: `complete()` NUNCA lanza por fallos de
 * red/HTTP — devuelve una completion vacía con `metadata.errors`, igual que
 * el Python devuelve un AgentResponse con `errors`. `health()` nunca lanza.
 */

import { require_api_key, BaseLLMProvider } from "./base.ts";
import type { ProviderCompletion, ProviderRequest } from "./base.ts";
import { SeedError } from "../core/errors.ts";
import { serialize_anthropic_messages } from "./message_serialization.ts";

/** Base URL por defecto (equivale a la del SDK Python). */
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";
/** Versión de la API que fija el SDK Python por defecto. */
export const ANTHROPIC_VERSION = "2023-06-01";
export const ANTHROPIC_DEFAULT_MODEL = "claude-3-5-sonnet-latest";

export interface AnthropicProviderOptions {
  api_key?: string | null;
  model?: string;
  base_url?: string | null;
  timeout_ms?: number;
}

interface AnthropicContentBlock {
  type?: string;
  text?: string | null;
}

interface AnthropicMessagesWire {
  content?: AnthropicContentBlock[] | null;
  stop_reason?: string | null;
}

function _round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export class AnthropicProvider extends BaseLLMProvider {
  readonly name = "anthropic";
  readonly is_mock = false;
  readonly is_external = true;
  readonly api_key: string;
  readonly model: string;
  readonly base_url: string | null;
  readonly timeout_ms: number;

  constructor(opts: AnthropicProviderOptions = {}) {
    super();
    // Espejo del Python: api_key explícita o ANTHROPIC_API_KEY.
    this.api_key = require_api_key(opts.api_key ?? process.env.ANTHROPIC_API_KEY ?? null, "anthropic");
    this.model = opts.model ?? ANTHROPIC_DEFAULT_MODEL;
    this.base_url = opts.base_url ?? null;
    this.timeout_ms = opts.timeout_ms ?? 60000;
  }

  async complete(req: ProviderRequest): Promise<ProviderCompletion> {
    const model = req.model ?? this.model;
    const temperature = req.temperature ?? 0.2;
    const max_tokens = req.max_tokens ?? 2048;
    const started = performance.now();

    // Igual que en el Python: la serialización va FUERA del try — sus
    // ValidationError (imágenes) propagan en vez de convertirse en error.
    const { system_text, conversation } = serialize_anthropic_messages(req.messages);

    const body: Record<string, unknown> = {
      model,
      messages: conversation,
      max_tokens,
      temperature,
    };
    if (system_text) body["system"] = system_text;

    try {
      const response = await this._post(body);
      if (!response.ok) {
        throw new SeedError(
          "provider_http_error",
          `proveedor anthropic respondió ${response.status}`,
          { status: response.status, provider: this.name },
        );
      }
      const wire = (await response.json()) as AnthropicMessagesWire;
      let content = "";
      for (const block of wire.content ?? []) {
        const text = block.text;
        if (text) content += text;
      }

      const latency_ms = performance.now() - started;
      return {
        content,
        provider: this.name,
        model,
        metadata: {
          provider: this.name,
          model,
          latency_ms: _round2(latency_ms),
          stop_reason: wire.stop_reason ?? null,
        },
      };
    } catch (error) {
      return this._error_response(error, model);
    }
  }

  async health(): Promise<boolean> {
    try {
      // Sondeo ligero — Anthropic no expone list-models en todas las
      // versiones del SDK; el original manda un ping de 1 token.
      const response = await this._post({
        model: this.model,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /** POST /v1/messages con la forma wire del SDK Python (timeout incluido). */
  private async _post(body: Record<string, unknown>): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout_ms);
    try {
      return await fetch(`${this.base_url ?? ANTHROPIC_BASE_URL}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": this.api_key,
          "anthropic-version": ANTHROPIC_VERSION,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Espejo de _error_response: completion vacía marcada como fallida. */
  private _error_response(error: unknown, model: string | null): ProviderCompletion {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return {
      content: "",
      provider: this.name,
      model,
      metadata: { provider: this.name, failed: true, errors: [message] },
    };
  }
}
