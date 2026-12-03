/**
 * Lógica arrancable del puente de dispatch (sin efectos al importar).
 *
 * `serve.ts` es el ejecutable fino que llama a `start_crm_bridge_serve()`;
 * este módulo también permite incrustar el arranque desde la especialización
 * (scripts/arrancar-ecosistema.mjs usa el proceso hijo de serve.ts).
 *
 * Autenticación (endurecida): Bearer `AGENT_API_KEY` timing-safe en
 * development Y production. Fallback a `dev_token` SOLO en development sin
 * `AGENT_API_KEY`. En production sin `AGENT_API_KEY` o sin
 * `ALBRA_CRM_HMAC_SECRET` el puente queda fail-closed (503 en el dispatch y
 * en todo endpoint autenticado — nunca se sirve sin perímetro).
 *
 * LLM exclusivo del CRM (Birth Contract §2): el `provider_router` se registra
 * ANTES de `runtime.startup()` con `CrmLlmProvider` (proxy `/api/bot/llm` del
 * CRM), de modo que el default de la semilla (cadenas externas + Mock) jamás
 * lo pise y el runtime NO tenga llaves de IA propias.
 */

import { load_env_file } from "../../albra_seed/config/loader.ts";
import { SeedConfig } from "../../albra_seed/core/config.ts";
import { Runtime } from "../../albra_seed/runtime/runtime.ts";
import { DevTokenAuthenticator } from "../../albra_seed/security/auth.ts";
import { install_crm_dispatch, type CrmInstallResult } from "./bridge.ts";
import { SharedSecretAuthenticator } from "./auth.ts";
import { register_crm_provider_router } from "./llm_provider.ts";
import type { BotApiConfig } from "./turn_executor.ts";

const DEFAULT_BRIDGE_PORT = 3005;

function bot_api_de_entorno(): BotApiConfig | null {
  const base_url = process.env["ALBRA_CRM_BOT_API_URL"];
  const api_key = process.env["ALBRA_CRM_BOT_API_KEY"];
  return base_url && api_key ? { base_url, api_key } : null;
}

/** Boot completo: birth + reglas dev + puente en AGENT_RUNTIME_PORT. */
export async function start_crm_bridge_serve(): Promise<void> {
  load_env_file();
  const config = SeedConfig.from_env();
  const runtime = new Runtime(config);
  const is_dev = config.environment === "development";

  const agent_api_key = process.env["AGENT_API_KEY"]?.trim() ?? null;
  const hmac_secret = process.env["ALBRA_CRM_HMAC_SECRET"] ?? null;
  const bot_api = bot_api_de_entorno();

  // ---- Autenticación Bearer (development Y production) --------------------
  if (agent_api_key) {
    runtime.register(
      "authenticator",
      new SharedSecretAuthenticator(agent_api_key, {
        subject: process.env["ALBRA_CRM_GATEWAY_SUBJECT"] ?? "crm-gateway",
        roles: ["reviewer"],
        permissions: ["crm:dispatch", "execution:read:any", "approval:list", "approval:decide"],
      }),
    );
  } else if (is_dev) {
    // Fallback SOLO desarrollo: token compartido de la semilla.
    // Primacía del registro explícito (birth contract §5): el principal del
    // gateway con el grant crm:dispatch — default-deny sin él.
    runtime.register(
      "authenticator",
      new DevTokenAuthenticator(config.dev_token, {
        subject: process.env["ALBRA_CRM_GATEWAY_SUBJECT"] ?? "crm-gateway",
        roles: ["reviewer"],
        permissions: ["crm:dispatch", "execution:read:any", "approval:list", "approval:decide"],
      }),
    );
  } else {
    // Production sin AGENT_API_KEY: fail-closed. Sin autenticador registrado
    // el dispatch y los endpoints autenticados responden 503.
    runtime.logger.error("crm_bridge.auth_fail_closed", {
      reason: "AGENT_API_KEY ausente en production: dispatch y endpoints autenticados responden 503",
    });
  }

  if (!is_dev && !hmac_secret) {
    runtime.logger.error("crm_bridge.hmac_fail_closed", {
      reason: "ALBRA_CRM_HMAC_SECRET ausente en production: el dispatch responde 503 (fail-closed)",
    });
  }

  // ---- LLM exclusivo del CRM (Birth Contract §2) --------------------------
  if (!bot_api && !is_dev) {
    runtime.logger.error("crm_bridge.llm_fail_closed", {
      reason: "ALBRA_CRM_BOT_API_URL/KEY ausentes en production: sin LLM propio (el puente 503 igualmente)",
    });
  }
  register_crm_provider_router(runtime, bot_api);
  // Sin bot API en development NO se registra proveedor: el router de la
  // semilla queda con Mock (modo dry honesto, sin llaves locales).

  await runtime.startup();
  const birth = await runtime.birth();
  runtime.logger.info("crm_bridge.birth", {
    seed_version: birth.seed_version,
    runtime_ready: birth.runtime_ready,
    core_only: config.is_core_only(),
  });

  const listening: CrmInstallResult = await install_crm_dispatch(runtime, {
    port: Number(process.env["AGENT_RUNTIME_PORT"] ?? DEFAULT_BRIDGE_PORT),
    host: process.env["AGENT_RUNTIME_HOST"] ?? "127.0.0.1",
    // install_dev_rules por defecto: true en development (reglas de la
    // semilla + regla allow del firewall para el dispatch), false en prod.
    hmac_secret,
    bot_api,
    // La especialización instala SU regla de firewall para la acción del
    // dispatch: bearer + HMAC + contrato + tenant + rate limit la preceden
    // (sin ella, production quedaría en default-deny eterno).
    add_firewall_rule: true,
  });

  console.error(`[albra-crm-bridge] API + dispatch escuchando en http://127.0.0.1:${listening.port}`);
  console.error(`[albra-crm-bridge] health:   GET  /api/v1/health`);
  console.error(
    `[albra-crm-bridge] dispatch: POST /crm/dispatch  (HMAC=${listening.bridge.hmac_configured ? "configurado" : "SIN SECRETO -> 503"})`,
  );
  console.error(
    `[albra-crm-bridge] bot API:  ${listening.bridge.executor.bot_configured ? "configurada" : "NO configurada (dev: entrega dry)"}`,
  );
  console.error(
    `[albra-crm-bridge] LLM:      ${bot_api ? "crm_proxy (via /api/bot/llm del CRM)" : "mock (development sin bot API)"}`,
  );
  console.error(`[albra-crm-bridge] auth:     ${agent_api_key ? "AGENT_API_KEY (dev+prod)" : is_dev ? "dev_token (SOLO desarrollo)" : "FAIL-CLOSED 503 (production sin AGENT_API_KEY)"}`);
  console.error(`[albra-crm-bridge] BRAIN_DISPATCH_URL=http://127.0.0.1:${listening.port}/crm/dispatch`);
  console.error(`[albra-crm-bridge] BRAIN_HEALTH_URL=http://127.0.0.1:${listening.port}/api/v1/health`);

  const shutdown = async (): Promise<void> => {
    runtime.logger.info("crm_bridge.shutdown", {});
    await listening.bridge.pending_work();
    await listening.stop();
    await runtime.shutdown();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}
