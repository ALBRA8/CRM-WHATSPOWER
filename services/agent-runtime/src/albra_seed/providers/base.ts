/**
 * Contrato base de proveedores LLM.
 *
 * Todos los proveedores externos (OpenAI/Z.AI/NVIDIA/Ollama) son de
 * importación perezosa: si no hay API key el constructor lanza
 * ProviderUnavailableError y el router cae a Mock — jamás bloquean el birth.
 */

import type { AgentResponse, Message } from "../core/types.ts";
import { ProviderUnavailableError } from "../core/errors.ts";

/**
 * Extensión AGNÓSTICA de tool-calling (estilo OpenAI, sin nombres de dominio):
 * cualquier especialización puede exponer herramientas a un proveedor
 * compatible y recibir `tool_calls` de vuelta. La semilla define la FORMA
 * (wire) del contrato; las herramientas concretas viven SIEMPRE fuera de
 * albra_seed.
 */
export interface ProviderToolSpec {
  type: "function";
  function: {
    name: string;
    description?: string;
    /** JSON Schema de los argumentos. */
    parameters?: Record<string, unknown>;
  };
}

export interface ProviderToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    /** Argumentos JSON en texto (sin validar: los valida el ejecutor). */
    arguments: string;
  };
}

/** Message de core + campos opcionales del wire de tool-calling. */
export interface ProviderChatMessage extends Message {
  /** role "tool": id del tool_call que este mensaje responde. */
  tool_call_id?: string;
  /** role "assistant": llamadas a herramientas solicitadas por el modelo. */
  tool_calls?: ProviderToolCall[];
}

export type ProviderToolChoice =
  | "auto"
  | "none"
  | { type: "function"; function: { name: string } };

export interface ProviderRequest {
  messages: Message[];
  model?: string;
  temperature?: number;
  max_tokens?: number;
  /** Herramientas expuestas al modelo (opcional; "auto" por defecto). */
  tools?: ProviderToolSpec[];
  /** Política de elección de herramienta del modelo. */
  tool_choice?: ProviderToolChoice;
  /** Metadatos por petición (p. ej. el tenant que cobra la llamada). */
  metadata?: Record<string, unknown>;
}

export interface ProviderCompletion {
  content: string;
  provider: string;
  model: string | null;
  usage?: Record<string, unknown>;
  /** Llamadas a herramientas pedidas por el modelo (vacío = respuesta final). */
  tool_calls?: ProviderToolCall[];
  metadata?: Record<string, unknown>;
}

export interface LLMProvider {
  readonly name: string;
  readonly is_mock: boolean;
  readonly is_external: boolean;
  health(): Promise<boolean>;
  complete(req: ProviderRequest): Promise<ProviderCompletion>;
}

/** Clase base compartida para proveedores HTTP compatibles con OpenAI. */
export abstract class BaseLLMProvider implements LLMProvider {
  abstract readonly name: string;
  abstract readonly is_mock: boolean;
  abstract readonly is_external: boolean;

  abstract health(): Promise<boolean>;
  abstract complete(req: ProviderRequest): Promise<ProviderCompletion>;

  /** Guarda común: construye la respuesta como AgentResponse mínima. */
  to_agent_response(completion: ProviderCompletion, execution_id: string, correlation_id: string): AgentResponse {
    return {
      content: completion.content,
      execution_id,
      correlation_id,
      metadata: {
        provider: completion.provider,
        model: completion.model ?? undefined,
      },
    };
  }
}

/** Helper: exige api_key o lanza ProviderUnavailableError (lazy-import real). */
export function require_api_key(api_key: string | null | undefined, provider: string): string {
  const key = api_key?.trim();
  if (!key) {
    throw new ProviderUnavailableError(
      `proveedor ${provider} no disponible: falta API key (el router caerá a Mock)`,
    );
  }
  return key;
}

/** Helper: exige base_url o lanza ProviderUnavailableError. */
export function require_base_url(base_url: string | null | undefined, provider: string): string {
  const url = base_url?.trim();
  if (!url) {
    throw new ProviderUnavailableError(
      `proveedor ${provider} no disponible: falta base_url`,
    );
  }
  return url.replace(/\/+$/, "");
}
