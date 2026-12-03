/** `albra config` — configuración actual (SECRETOS REDACTADOS) (espejo de commands/config.py). */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ConfigValidator, type ConfigValidationReport } from "../../config/validator.ts";
import type { SeedConfig } from "../../core/config.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter, stable_stringify } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "config",
    help: "show current configuration (SECRETS REDACTED)",
    description:
      "Print the current SeedConfig + secrets map (with all secret values redacted).",
    handler: run,
  });
}

/** Claves de entorno de la config que son secretas (sólo se reporta is_set). */
const SECRET_ENV_KEYS = [
  "ALBRA_OPENAI_API_KEY",
  "ALBRA_ANTHROPIC_API_KEY",
  "ALBRA_GROQ_API_KEY",
  "ALBRA_ZAI_API_KEY",
  "ALBRA_NVIDIA_API_KEY",
  "ALBRA_DEV_TOKEN",
] as const;

/** Espejo de SecretsAdapter.redacted_snapshot(): {name: is_set}, NUNCA valores. */
function secrets_is_set(env: Record<string, string | undefined> = process.env): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const key of SECRET_ENV_KEYS) out[key] = Boolean(env[key]);
  return out;
}

/** Snapshot redactado (espejo de ConfigManager.redacted_snapshot() Node). */
function redacted_snapshot(ctx: CLIContext): Record<string, unknown> {
  return {
    seed: ctx.config.config.redacted(),
    secrets: secrets_is_set(),
    warnings: ctx.config.report.warnings,
  };
}

/** Espejo de ConfigManager.save(include_secrets=False): JSON redactado a disco. */
function save_redacted(config: SeedConfig, raw_path: string): string {
  const resolved = path.resolve(raw_path);
  mkdirSync(path.dirname(resolved), { recursive: true });
  writeFileSync(resolved, stable_stringify(config.redacted()), { mode: 0o600 });
  // Espejo del return de Python: la ruta tal como se pasó.
  return raw_path;
}

export function run(ctx: CLIContext, args: CommandArgs): number {
  const fmt = new Formatter(ctx.formatter_name);

  if (args.flags["validate"]) {
    // Espejo: correr el validador y reportar ok/errores/warnings.
    let report: ConfigValidationReport;
    try {
      report = new ConfigValidator().validate(ctx.config.config);
    } catch (error) {
      const details = (error as { details?: { errors?: string[] } }).details;
      report = {
        ok: false,
        errors: details?.errors ?? [error instanceof Error ? error.message : String(error)],
        warnings: [],
      };
    }
    fmt.render(report, "config validation");
    return report.ok ? 0 : 1;
  }

  const save_path = args.flags["save"];
  if (typeof save_path === "string") {
    const saved = save_redacted(ctx.config.config, save_path);
    fmt.render_kv({ saved, include_secrets: false });
    return 0;
  }

  fmt.render(redacted_snapshot(ctx), "current config (secrets redacted)");
  return 0;
}
