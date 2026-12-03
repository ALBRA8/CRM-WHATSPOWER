/**
 * Validador de configuración — segunda barrera además de SeedConfig.validate().
 * Devuelve warnings (no fatales) y errores (fatales) de forma explícita.
 */

import type { SeedConfig } from "../core/config.ts";
import { ValidationError } from "../core/errors.ts";

export interface ConfigValidationReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export class ConfigValidator {
  validate(config: SeedConfig): ConfigValidationReport {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Re-ejecuta la validación dura del core.
    try {
      config.validate();
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }

    if (config.environment === "production") {
      if (config.memory_db_path === ":memory:") {
        warnings.push(
          "memoria en :memory: en producción — los datos se pierden al reiniciar",
        );
      }
      if (!config.audit_log_path) {
        warnings.push("sin ALBRA_AUDIT_LOG_PATH la auditoría no es durable en disco");
      }
    }

    if (config.is_core_only() && config.environment === "production") {
      warnings.push(
        "modo CORE_ONLY en producción: todas las respuestas saldrán del proveedor Mock",
      );
    }

    if (errors.length > 0) {
      throw new ValidationError("configuración inválida", { errors });
    }

    return { ok: true, errors, warnings };
  }
}
