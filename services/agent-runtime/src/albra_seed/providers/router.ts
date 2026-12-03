/**
 * ProviderRouter — enrutamiento con cadena de fallback que SIEMPRE termina
 * en Mock (CORE_ONLY safe).
 *
 * Orden: proveedor preferido explícito -> default -> externos registrados
 * (por salud) -> Mock.
 */

import type { ComponentHealth } from "../core/types.ts";
import { BaseComponent } from "../core/base.ts";
import type { LLMProvider, ProviderCompletion, ProviderRequest } from "./base.ts";
import { ProviderRegistry } from "./registry.ts";

export class ProviderRouter extends BaseComponent {
  readonly name = "provider_router";
  readonly registry: ProviderRegistry;
  default_provider: string | null = null;

  constructor(registry?: ProviderRegistry) {
    super();
    // Igual que en Python: si no pasan registry, se auto-crea con Mock.
    this.registry = registry ?? new ProviderRegistry();
  }

  /** Resuelve el proveedor según la cadena de fallback. */
  async route(preferred?: string | null): Promise<LLMProvider> {
    const candidates: string[] = [];
    if (preferred) candidates.push(preferred);
    if (this.default_provider) candidates.push(this.default_provider);
    for (const provider of this.registry.list()) {
      if (provider.is_external) candidates.push(provider.name);
    }
    candidates.push("mock");

    for (const name of candidates) {
      const provider = this.registry.get(name);
      if (!provider) continue;
      try {
        if (await provider.health()) return provider;
      } catch {
        // Salud falla -> siguiente candidato (nunca lanza hacia arriba).
      }
    }
    // Inalcanzable en la práctica: Mock está siempre registrado y sano.
    const mock = this.registry.get("mock");
    if (!mock) throw new Error("invariante rota: Mock ausente del registry");
    return mock;
  }

  async complete(req: ProviderRequest): Promise<ProviderCompletion> {
    const provider = await this.route(req.model ?? null);
    return provider.complete(req);
  }

  async health(): Promise<ComponentHealth> {
    const provider = await this.route();
    const ok = provider.name === "mock" || (await provider.health());
    return {
      healthy: ok,
      implementation_status: "IMPLEMENTED",
      detail: `fallback resuelto a ${provider.name}`,
    };
  }
}
