/**
 * Rutas públicas de readiness — GET /api/v1/readiness.
 *
 * Espejo Node de `albra_seed/api/routes/readiness.py`: sonda booleana de
 * preparación sin autenticación.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { RequestContext } from "../context.ts";
import type { Router } from "../router.ts";
import { json_response } from "../http_utils.ts";

/** Registra la ruta pública de readiness sobre el router de la semilla. */
export function register_readiness_routes(router: Router, ctx: RequestContext): void {
  router.get("/api/v1/readiness", (_req: IncomingMessage, res: ServerResponse) => {
    json_response(res, 200, {
      ready: ctx.runtime.readiness(),
      phase: ctx.runtime.lifecycle.phase,
    });
  });
}
