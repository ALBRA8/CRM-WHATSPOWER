/**
 * GroqProvider — proveedor externo perezoso sobre la API de Groq.
 *
 * Espejo Node de `albra_seed/providers/groq_provider.py`. Groq expone una API
 * compatible con OpenAI, así que se modela como especialización de
 * OpenAICompatibleProvider apuntando a su base URL (misma estrategia que
 * ZAI/NVIDIA en la infraestructura Node). El constructor es PEREZOSO: sin
 * api_key lanza ProviderUnavailableError y el router cae a Mock.
 *
 * Fidelidad al Python: el constructor resuelve `api_key` explícita o la
 * variable de entorno GROQ_API_KEY.
 */

import { OpenAICompatibleProvider } from "./openai.ts";

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const GROQ_DEFAULT_MODEL = "llama-3.3-70b-versatile";

export interface GroqProviderOptions {
  api_key?: string | null;
  base_url?: string;
  model?: string;
  timeout_ms?: number;
}

export class GroqProvider extends OpenAICompatibleProvider {
  constructor(opts: GroqProviderOptions = {}) {
    super({
      name: "groq",
      base_url: opts.base_url ?? GROQ_BASE_URL,
      // Espejo del Python: api_key explícita o GROQ_API_KEY.
      api_key: opts.api_key ?? process.env.GROQ_API_KEY ?? null,
      model: opts.model ?? GROQ_DEFAULT_MODEL,
      timeout_ms: opts.timeout_ms ?? 60000,
    });
  }
}
