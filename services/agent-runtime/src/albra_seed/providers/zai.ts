/**
 * Proveedores externos concretos — todos perezosos (exigen su credencial en
 * el constructor o lanzan ProviderUnavailableError; el router cae a Mock).
 *
 * - ZAIProvider  -> API paas v4 de Z.AI
 * - NVIDIAProvider -> integrate.api.nvidia.com (compatible OpenAI)
 * - OllamaProvider -> servidor local (exige base_url)
 */

import { OpenAICompatibleProvider } from "./openai.ts";

export interface ZAIProviderOptions {
  api_key: string | null | undefined;
  base_url?: string;
  model?: string;
}

export class ZAIProvider extends OpenAICompatibleProvider {
  constructor(opts: ZAIProviderOptions) {
    super({
      name: "zai",
      base_url: opts.base_url ?? "https://api.z.ai/api/paas/v4",
      api_key: opts.api_key,
      model: opts.model ?? "glm-4-flash",
    });
  }
}

export interface NVIDIAProviderOptions {
  api_key: string | null | undefined;
  base_url?: string;
  model?: string;
}

export class NVIDIAProvider extends OpenAICompatibleProvider {
  constructor(opts: NVIDIAProviderOptions) {
    super({
      name: "nvidia",
      base_url: opts.base_url ?? "https://integrate.api.nvidia.com/v1",
      api_key: opts.api_key,
      model: opts.model ?? "nvidia/llama-3.1-nemotron-70b-instruct",
    });
  }
}

export interface OllamaProviderOptions {
  base_url: string | null | undefined;
  model?: string;
  api_key?: string | null;
}

export class OllamaProvider extends OpenAICompatibleProvider {
  constructor(opts: OllamaProviderOptions) {
    super({
      name: "ollama",
      base_url: opts.base_url,
      api_key: opts.api_key ?? "ollama",
      model: opts.model ?? "llama3.1",
    });
  }
}
