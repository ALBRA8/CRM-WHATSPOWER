/**
 * ProviderRegistry — registro de proveedores con Mock inmutable.
 *
 * El constructor auto-registra MockProvider (garantía del birth contract) y
 * `unregister("mock")` es un no-op: Mock no se puede quitar jamás.
 */

import { MockProvider } from "./mock.ts";
import type { LLMProvider } from "./base.ts";

export class ProviderRegistry {
  private providers = new Map<string, LLMProvider>();

  constructor() {
    this.ensure_mock();
  }

  private ensure_mock(): void {
    if (!this.providers.has("mock")) {
      this.providers.set("mock", new MockProvider());
    }
  }

  register(provider: LLMProvider): void {
    this.providers.set(provider.name, provider);
  }

  get(name: string): LLMProvider | null {
    return this.providers.get(name) ?? null;
  }

  /** Mock no es eliminable (devuelve false, sin excepción). */
  unregister(name: string): boolean {
    if (name === "mock") return false;
    return this.providers.delete(name);
  }

  names(): string[] {
    return [...this.providers.keys()].sort();
  }

  list(): LLMProvider[] {
    return [...this.providers.values()];
  }

  /** Nombres de proveedores externos registrados (para birth snapshot). */
  external_names(): string[] {
    return this.list()
      .filter((p) => p.is_external)
      .map((p) => p.name)
      .sort();
  }
}
