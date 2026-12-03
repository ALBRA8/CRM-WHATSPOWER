/**
 * Configuración de la semilla (core inmutable).
 *
 * `SeedConfig` nunca exige credenciales externas: si no hay ninguna API key
 * configurada, la semilla arranca en modo CORE_ONLY con el proveedor Mock.
 */

import { DEFAULT_API_PORT, DEFAULT_DEV_TOKEN } from "./constants.ts";
import { ValidationError } from "./errors.ts";

export interface SeedConfigOptions {
  agent_name?: string;
  openai_api_key?: string | null;
  anthropic_api_key?: string | null;
  groq_api_key?: string | null;
  zai_api_key?: string | null;
  nvidia_api_key?: string | null;
  ollama_base_url?: string | null;
  /** Ruta SQLite de memoria (":memory:" = hermético para desarrollo). */
  memory_db_path: string;
  /** Ruta SQLite de aprobaciones HITL (opcional; si falla, startup falla). */
  approval_db_path?: string | null;
  /** Ruta del log de auditoría JSONL (opcional). */
  audit_log_path?: string | null;
  /** Token de desarrollo (solo development; nunca funciona en producción). */
  dev_token: string;
  /** Entorno: "development" | "production". */
  environment: "development" | "production";
  api_port: number;
  log_level: "debug" | "info" | "warn" | "error";
}

function env_str(env: Record<string, string | undefined>, key: string): string | undefined {
  const v = env[key];
  if (v === undefined) return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

function env_bool_prod(env: Record<string, string | undefined>): boolean {
  // Render / Heroku / producción explícita — igual que la semilla Python.
  return (
    env["APP_ENV"] === "production" ||
    env["RENDER"] !== undefined ||
    env["DYNO"] !== undefined
  );
}

export class SeedConfig {
  readonly agent_name: string;
  readonly openai_api_key: string | null;
  readonly anthropic_api_key: string | null;
  readonly groq_api_key: string | null;
  readonly zai_api_key: string | null;
  readonly nvidia_api_key: string | null;
  readonly ollama_base_url: string | null;
  readonly memory_db_path: string;
  readonly approval_db_path: string | null;
  readonly audit_log_path: string | null;
  readonly dev_token: string;
  readonly environment: "development" | "production";
  readonly api_port: number;
  readonly log_level: "debug" | "info" | "warn" | "error";

  constructor(opts?: Partial<SeedConfigOptions>) {
    this.agent_name = opts?.agent_name ?? "albra-seed-node";
    this.openai_api_key = opts?.openai_api_key ?? null;
    this.anthropic_api_key = opts?.anthropic_api_key ?? null;
    this.groq_api_key = opts?.groq_api_key ?? null;
    this.zai_api_key = opts?.zai_api_key ?? null;
    this.nvidia_api_key = opts?.nvidia_api_key ?? null;
    this.ollama_base_url = opts?.ollama_base_url ?? null;
    this.memory_db_path = opts?.memory_db_path ?? ":memory:";
    this.approval_db_path = opts?.approval_db_path ?? null;
    this.audit_log_path = opts?.audit_log_path ?? null;
    this.dev_token = opts?.dev_token ?? DEFAULT_DEV_TOKEN;
    this.environment = opts?.environment ?? "development";
    this.api_port = opts?.api_port ?? DEFAULT_API_PORT;
    this.log_level = opts?.log_level ?? "info";
    this.validate();
  }

  /** Modo CORE_ONLY: sin NINGUNA credencial de proveedor externo. */
  is_core_only(): boolean {
    return (
      this.openai_api_key === null &&
      this.anthropic_api_key === null &&
      this.groq_api_key === null &&
      this.zai_api_key === null &&
      this.nvidia_api_key === null &&
      this.ollama_base_url === null
    );
  }

  /** Nombres de proveedores externos configurados (para snapshots honestos). */
  configured_external_providers(): string[] {
    const names: string[] = [];
    if (this.openai_api_key) names.push("openai");
    if (this.anthropic_api_key) names.push("anthropic");
    if (this.groq_api_key) names.push("groq");
    if (this.zai_api_key) names.push("zai");
    if (this.nvidia_api_key) names.push("nvidia");
    if (this.ollama_base_url) names.push("ollama");
    return names;
  }

  /** Validación dura: el token de desarrollo jamás opera en producción. */
  validate(): void {
    if (this.environment === "production" && this.dev_token === DEFAULT_DEV_TOKEN) {
      throw new ValidationError(
        "el token de desarrollo por defecto no puede usarse en producción",
      );
    }
    if (this.memory_db_path.length === 0) {
      throw new ValidationError("memory_db_path no puede ser vacío");
    }
    if (!Number.isInteger(this.api_port) || this.api_port < 0 || this.api_port > 65535) {
      throw new ValidationError("api_port fuera de rango", { api_port: this.api_port });
    }
  }

  /** Config con secretos REDACTADOS (para CLI / diagnostics). */
  redacted(): Record<string, unknown> {
    return {
      agent_name: this.agent_name,
      environment: this.environment,
      is_core_only: this.is_core_only(),
      memory_db_path: this.memory_db_path,
      approval_db_path: this.approval_db_path,
      audit_log_path: this.audit_log_path,
      api_port: this.api_port,
      log_level: this.log_level,
      configured_external_providers: this.configured_external_providers(),
      dev_token: "[REDACTED]",
      openai_api_key: this.openai_api_key ? "[REDACTED]" : null,
      anthropic_api_key: this.anthropic_api_key ? "[REDACTED]" : null,
      groq_api_key: this.groq_api_key ? "[REDACTED]" : null,
      zai_api_key: this.zai_api_key ? "[REDACTED]" : null,
      nvidia_api_key: this.nvidia_api_key ? "[REDACTED]" : null,
      ollama_base_url: this.ollama_base_url,
    };
  }

  /** Construye la config desde variables de entorno ALBRA_*. */
  static from_env(env: Record<string, string | undefined> = process.env): SeedConfig {
    const production = env_bool_prod(env);
    const environment = production ? "production" as const : "development" as const;
    // En producción, un token de desarrollo por defecto es un error duro.
    const dev_token =
      env_str(env, "ALBRA_DEV_TOKEN") ??
      (production
        ? (() => {
            throw new ValidationError(
              "ALBRA_DEV_TOKEN es obligatorio en producción (no se acepta el token de desarrollo)",
            );
          })()
        : DEFAULT_DEV_TOKEN);

    return new SeedConfig({
      agent_name: env_str(env, "ALBRA_AGENT_NAME") ?? "albra-seed-node",
      openai_api_key: env_str(env, "ALBRA_OPENAI_API_KEY") ?? null,
      anthropic_api_key: env_str(env, "ALBRA_ANTHROPIC_API_KEY") ?? null,
      groq_api_key: env_str(env, "ALBRA_GROQ_API_KEY") ?? null,
      zai_api_key: env_str(env, "ALBRA_ZAI_API_KEY") ?? null,
      nvidia_api_key: env_str(env, "ALBRA_NVIDIA_API_KEY") ?? null,
      ollama_base_url: env_str(env, "ALBRA_OLLAMA_BASE_URL") ?? null,
      memory_db_path: env_str(env, "ALBRA_MEMORY_DB") ?? ":memory:",
      approval_db_path: env_str(env, "ALBRA_APPROVAL_DB_PATH") ?? null,
      audit_log_path: env_str(env, "ALBRA_AUDIT_LOG_PATH") ?? null,
      dev_token,
      environment,
      api_port: Number(env_str(env, "ALBRA_PORT") ?? DEFAULT_API_PORT),
      log_level: (env_str(env, "ALBRA_LOG_LEVEL") as SeedConfigOptions["log_level"]) ?? "info",
    });
  }
}
