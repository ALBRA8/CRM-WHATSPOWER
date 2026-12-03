/**
 * OpenAICompatibleProvider — proveedor externo genérico compatible con la
 * API /chat/completions de OpenAI. La llamada de red es fetch nativo de Node
 * (cero dependencias). El constructor es PEREZOSO: sin api_key lanza
 * ProviderUnavailableError y el router cae a Mock.
 */

import { require_api_key, require_base_url, BaseLLMProvider } from "./base.ts";
import type {
  ProviderChatMessage,
  ProviderCompletion,
  ProviderRequest,
  ProviderToolCall,
} from "./base.ts";
import { SeedError } from "../core/errors.ts";

export interface OpenAICompatibleOptions {
  name: string;
  base_url: string | null | undefined;
  api_key: string | null | undefined;
  model?: string;
  timeout_ms?: number;
}

interface ChatCompletionWire {
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: ProviderToolCall[];
    };
  }[];
  usage?: Record<string, unknown>;
}

/** Serializa un mensaje de chat (incluye role "tool" y tool_calls del wire). */
function to_wire_message(m: ProviderChatMessage): Record<string, unknown> {
  const item: Record<string, unknown> = { role: m.role, content: m.content };
  if (m.role === "tool" && m.tool_call_id) item["tool_call_id"] = m.tool_call_id;
  if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
    item["tool_calls"] = m.tool_calls;
  }
  return item;
}

export class OpenAICompatibleProvider extends BaseLLMProvider {
  readonly name: string;
  readonly is_mock = false;
  readonly is_external = true;
  readonly base_url: string;
  readonly api_key: string;
  readonly model: string;
  readonly timeout_ms: number;

  constructor(opts: OpenAICompatibleOptions) {
    super();
    this.name = opts.name;
    this.base_url = require_base_url(opts.base_url, opts.name);
    this.api_key = require_api_key(opts.api_key, opts.name);
    this.model = opts.model ?? "gpt-4o-mini";
    this.timeout_ms = opts.timeout_ms ?? 60000;
  }

  async health(): Promise<boolean> {
    // Honestidad: la presencia de credenciales NO prueba conectividad.
    // health() refleja configuración, el status queda EXTERNAL_DEPENDENCY.
    return true;
  }

  async complete(req: ProviderRequest): Promise<ProviderCompletion> {
    const model = req.model ?? this.model;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout_ms);
    try {
      // Tool-calling agnóstico: tools/tool_choice y mensajes con role "tool" /
      // tool_call_id / assistant.tool_calls viajan solo cuando existen.
      const body: Record<string, unknown> = {
        model,
        messages: req.messages.map(to_wire_message),
        temperature: req.temperature,
        max_tokens: req.max_tokens,
      };
      if (req.tools && req.tools.length > 0) {
        body["tools"] = req.tools;
        body["tool_choice"] = req.tool_choice ?? "auto";
      }
      const response = await fetch(`${this.base_url}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.api_key}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new SeedError("provider_http_error", `proveedor ${this.name} respondió ${response.status}`, {
          status: response.status,
          provider: this.name,
        });
      }
      const wire = (await response.json()) as ChatCompletionWire;
      const message = wire.choices?.[0]?.message;
      const tool_calls =
        message?.tool_calls && message.tool_calls.length > 0 ? message.tool_calls : undefined;
      return {
        content: message?.content ?? "",
        provider: this.name,
        model,
        usage: wire.usage,
        tool_calls,
      };
    } catch (error) {
      if (error instanceof SeedError) throw error;
      throw new SeedError("provider_network_error", `fallo de red con proveedor ${this.name}`, {
        cause: error instanceof Error ? error.message : String(error),
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
