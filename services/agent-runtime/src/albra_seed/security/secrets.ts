/**
 * SecretsManager (backend env) + helpers de redacción de salida.
 *
 * Los secretos NUNCA se loguean ni persisten en claro. La redacción profunda
 * vive en observability/logger.ts (is_sensitive_key / redact_secrets) y aquí
 * se re-exporta para el pilar security.
 */

import type { ComponentHealth } from "../core/types.ts";
import { BaseComponent } from "../core/base.ts";

export { is_sensitive_key, redact_secrets } from "../observability/logger.ts";

export class SecretsManager extends BaseComponent {
  readonly name = "secrets_manager";
  private readonly env: Record<string, string | undefined>;

  constructor(env: Record<string, string | undefined> = process.env) {
    super();
    this.env = env;
  }

  /** Lee un secreto de env por nombre lógico (ALBRA_SECRET_<NAME>). */
  get(name: string): string | null {
    const key = `ALBRA_SECRET_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
    const value = this.env[key]?.trim();
    return value ? value : null;
  }

  /** Valor enmascarado para vistas/diagnóstico (jamás el secreto real). */
  masked(name: string): string {
    return this.get(name) ? "[REDACTED]" : "(no configurado)";
  }

  async health(): Promise<ComponentHealth> {
    // Sondeo real: get() debe responder sin lanzar.
    const probe = this.get("health_probe");
    return {
      healthy: true,
      implementation_status: probe === null ? "NOT_CONFIGURED" : "IMPLEMENTED",
      detail: "backend env",
    };
  }
}
