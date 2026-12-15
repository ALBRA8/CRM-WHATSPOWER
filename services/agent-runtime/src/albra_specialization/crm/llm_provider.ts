/**
 * CrmLlmProvider — el ÚNICO proveedor LLM del runtime del agente (036/D-003).
 *
 * Implementa LLMProvider enviando cada llamada al proxy del CRM:
 *
 *   POST {ALBRA_CRM_BOT_API_URL}/api/bot/llm/chat/completions
 *   Authorization: Bearer <ALBRA_CRM_BOT_API_KEY>
 *   X-Org-Id: <organización del turno>
 *
 * La llave de IA NUNCA vive aquí: el CRM la pone en Ajustes → IA y decide con
 * qué modelo piensa (`llm.model` del perfil). Sin bot API configurada este
 * proveedor no se registra (serve_main.ts) — sin fallbacks locales: el
 * runtime jamás usa llaves propias fuera del CRM. Compatible con OpenAI
 * (el proxy del CRM pasa el cuerpo tal cual al proveedor del negocio), con
 * soporte agnóstico de tools/tool_choice/tool_calls de la semilla.
 */

import { BaseLLMProvider } from "../../albra_seed/providers/base.ts";
import type { ProviderChatMessage, ProviderCompletion, ProviderRequest } from "../../albra_seed/providers/base.ts";
import { MockProvider } from "../../albra_seed/providers/mock.ts";
import { ProviderRouter } from "../../albra_seed/providers/router.ts";
import { SeedError } from "../../albra_seed/core/errors.ts";
import type { Runtime } from "../../albra_seed/runtime/runtime.ts";
import type { BotApiConfig } from "./turn_executor.ts";
import { llm_timeout_ms, type AbortLogger } from "./timeouts.ts";

interface ChatCompletionWire {
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: ProviderCompletion["tool_calls"];
    };
  }[];
  usage?: Record<string, unknown>;
}

/** Serializa un mensaje al wire OpenAI (role tool, tool_call_id, tool_calls). */
function to_wire_message(m: ProviderChatMessage): Record<string, unknown> {
  const item: Record<string, unknown> = { role: m.role, content: m.content };
  if (m.role === "tool" && m.tool_call_id) item["tool_call_id"] = m.tool_call_id;
  if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
    item["tool_calls"] = m.tool_calls;
  }
  return item;
}

/**
 * Registra el `provider_router` del runtime con CrmLlmProvider como único
 * proveedor externo (Birth Contract §2). Debe llamarse ANTES de
 * `runtime.startup()` para que el default de la semilla (sólo Mock) no lo
 * pise. Sin bot API (development dry) NO registra nada: queda el router de
 * la semilla con Mock — jamás llaves locales.
 */
export function register_crm_provider_router(runtime: Runtime, bot_api: BotApiConfig | null): void {
  if (!bot_api) return;
  const router = new ProviderRouter();
  router.registry.register(new CrmLlmProvider(bot_api, runtime.logger));
  runtime.register("provider_router", router);
}

export class CrmLlmProvider extends BaseLLMProvider {
  readonly name = "crm_proxy";
  readonly is_mock = false;
  readonly is_external = true;
  readonly bot_api: BotApiConfig;
  /** Mock de la semilla: sólo para llamadas SIN model (probes de birth). */
  private readonly probe_fallback: MockProvider;
  private readonly log: AbortLogger | null;

  constructor(bot_api: BotApiConfig, log?: AbortLogger | null) {
    super();
    if (!bot_api.base_url || !bot_api.api_key) {
      throw new SeedError("config_invalid", "CrmLlmProvider exige ALBRA_CRM_BOT_API_URL y ALBRA_CRM_BOT_API_KEY");
    }
    this.bot_api = bot_api;
    this.probe_fallback = new MockProvider();
    this.log = log ?? null;
  }

  async health(): Promise<boolean> {
    // Honestidad: la presencia de credenciales NO prueba conectividad — igual
    // que los proveedores externos de la semilla, health refleja configuración.
    return true;
  }

  async complete(req: ProviderRequest): Promise<ProviderCompletion> {
    const model = req.model ?? null;
    if (!model) {
      // Sin model NO hay turno real (el executor siempre trae profile.llm.model;
      // la hidratación aborta si el negocio no tiene llave de IA). Quien llega
      // aquí sin modelo es una SONDA (Runtime.birth / agent info): se responde
      // con el Mock de la semilla — jamás una llamada real sin modelo.
      return this.probe_fallback.complete(req);
    }
    const org_id = typeof req.metadata?.["org_id"] === "string" ? (req.metadata["org_id"] as string) : null;
    const controller = new AbortController();
    const url = new URL("/api/bot/llm/chat/completions", this.bot_api.base_url);
    const timeout_ms = llm_timeout_ms(this.bot_api.timeout_ms);
    const iniciado = Date.now();
    const timer = setTimeout(() => controller.abort(), timeout_ms);
    try {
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
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.bot_api.api_key}`,
          ...(org_id ? { "x-org-id": org_id } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new SeedError(
          "provider_http_error",
          `el proxy LLM del CRM respondió ${response.status}`,
          { status: response.status, provider: this.name },
        );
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
      // 2026-12-14 — Un aborto deja rastro con URL y ms transcurridos.
      if ((error as { name?: string } | null)?.name === "AbortError") {
        this.log?.warn("crm.llm_abort", {
          url: url.toString(),
          attempt: 1,
          elapsed_ms: Date.now() - iniciado,
          timeout_ms,
          model,
          org_id,
        });
      }
      if (error instanceof SeedError) throw error;
      throw new SeedError("provider_network_error", "fallo de red con el proxy LLM del CRM", {
        cause: error instanceof Error ? error.message : String(error),
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
