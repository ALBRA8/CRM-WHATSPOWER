/**
 * ConfigManager — fachada de configuración: carga .env, construye SeedConfig,
 * valida y expone una vista redactada (sin secretos) para CLI/diagnóstico.
 */

import { SeedConfig } from "../core/config.ts";
import { load_env_file } from "./loader.ts";
import { ConfigValidator, type ConfigValidationReport } from "./validator.ts";

export class ConfigManager {
  private readonly validator = new ConfigValidator();

  report: ConfigValidationReport = { ok: true, errors: [], warnings: [] };
  config: SeedConfig;

  constructor(config?: SeedConfig) {
    if (config) {
      this.config = config;
    } else {
      const load = load_env_file();
      if (load.loaded) {
        // Nota honesta: .env cargado — las claves se listan sin valores.
        process.env["ALBRA_ENV_FILE_LOADED"] = load.path ?? "";
      }
      this.config = SeedConfig.from_env();
    }
    this.report = this.validator.validate(this.config);
  }

  /** Vista para humanos SIN secretos. */
  redacted_view(): Record<string, unknown> {
    return {
      config: this.config.redacted(),
      warnings: this.report.warnings,
    };
  }
}
