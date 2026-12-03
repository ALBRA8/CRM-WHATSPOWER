/**
 * Punto de entrada local del servidor API (equivalente a render_app.py).
 *
 * - Carga .env, construye el Runtime, startup() + bootstrap dev (reglas).
 * - Expone ALBRA_PORT (default 8000).
 * - SIGINT/SIGTERM -> shutdown() ordenado.
 */

import { load_env_file } from "../config/loader.ts";
import { SeedConfig } from "../core/config.ts";
import { Runtime } from "../runtime/runtime.ts";
import { install_dev_rules, start_api_server } from "./server.ts";

async function main(): Promise<void> {
  load_env_file();
  const runtime = new Runtime(SeedConfig.from_env());
  await runtime.startup();
  // Bootstrap de desarrollo: reglas firewall/policy para uso local.
  // En producción esto se omite: default deny total hasta reglas explícitas.
  if (runtime.config.environment === "development") {
    install_dev_rules(runtime);
  }
  const birth = await runtime.birth();
  runtime.logger.info("seed.birth", { ...birth, identity: undefined, identity_name: birth.identity.name });

  const listening = await start_api_server(runtime, { port: runtime.config.api_port });
  console.error(`[albra-seed-node] API escuchando en http://127.0.0.1:${listening.port}`);
  console.error(`[albra-seed-node] health: GET /api/v1/health  (CORE_ONLY=${runtime.config.is_core_only()})`);

  const shutdown = async (): Promise<void> => {
    runtime.logger.info("seed.shutdown", {});
    await listening.stop();
    await runtime.shutdown();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((error) => {
  console.error("[albra-seed-node] fallo fatal:", error);
  process.exit(1);
});
