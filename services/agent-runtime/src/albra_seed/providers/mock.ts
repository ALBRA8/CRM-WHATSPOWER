/**
 * MockProvider — el proveedor del birth contract.
 *
 * - is_mock = true, is_external = false.
 * - health() siempre true.
 * - complete() devuelve eco determinista del último mensaje USER con
 *   prefijo "[mock] ". Sin aleatoriedad, sin red.
 * - El registry NO permite eliminarlo: CORE_ONLY siempre tiene fallback.
 */

import type { ComponentHealth } from "../core/types.ts";
import type { LLMProvider, ProviderCompletion, ProviderRequest } from "./base.ts";

export class MockProvider implements LLMProvider {
  readonly name = "mock";
  readonly is_mock = true;
  readonly is_external = false;

  async health(): Promise<boolean> {
    return true;
  }

  async complete(req: ProviderRequest): Promise<ProviderCompletion> {
    const last_user = [...req.messages].reverse().find((m) => m.role === "user");
    const content = last_user
      ? `[mock] ${last_user.content}`
      : "[mock] (sin mensaje de usuario)";
    return {
      content,
      provider: this.name,
      model: "mock-1",
      metadata: { deterministic: true },
    };
  }

  /** Salud como componente (para el Doctor): status honesto MOCK. */
  async component_health(): Promise<ComponentHealth> {
    return { healthy: true, implementation_status: "MOCK" };
  }
}
