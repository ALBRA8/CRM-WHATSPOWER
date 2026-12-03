/**
 * Rutas públicas de health — GET /api/v1/health.
 *
 * Espejo Node de `albra_seed/api/routes/health.py`: snapshot de salud del
 * runtime sin autenticación (endpoint público).
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { RequestContext } from "../context.ts";
import type { Router } from "../router.ts";
import { json_response } from "../http_utils.ts";

/** Registra la ruta pública de health sobre el router de la semilla. */
export function register_health_routes(router: Router, ctx: RequestContext): void {
  router.get("/api/v1/health", (_req: IncomingMessage, res: ServerResponse) => {
    const runtime = ctx.runtime;
    const monitor = runtime.try_get_component<{ snapshot(): unknown }>("health_monitor");
    const readiness = runtime.try_get_component<{ snapshot(): unknown }>("readiness");
    // Campos del espejo Python (HealthResponse) + los Node históricos.
    json_response(res, 200, {
      status: runtime.readiness() ? "ok" : "starting",
      seed_version: runtime.config.agent_name,
      phase: runtime.lifecycle.phase,
      runtime_ready: runtime.readiness(),
      readiness: readiness?.snapshot() ?? null,
      health: monitor?.snapshot() ?? null,
      core_only: runtime.config.is_core_only(),
      components: Object.fromEntries(
        runtime.component_names().map((name) => [name, "registered"]),
      ),
      sessions: 0,
      uptime_seconds: process.uptime(),
      at: new Date().toISOString(),
    });
  });
}
