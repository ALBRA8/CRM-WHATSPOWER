/**
 * Ruta INTERNA de diagnósticos — GET /internal/diagnostics.
 *
 * Espejo Node de `albra_seed/api/routes/diagnostics.py`: endpoint interno
 * para operadores/SRE. Exige principal Bearer verificado y permiso
 * diagnostics:read explícito; la restricción de red sigue siendo necesaria
 * como defensa en profundidad.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { Principal } from "../../core/types.ts";
import { has_permission } from "../../security/roles.ts";
import type { Runtime } from "../../runtime/runtime.ts";
import type { Doctor } from "../../doctor/doctor.ts";
import type { Authenticator } from "../../security/auth.ts";
import { json_response, parse_bearer, send_error } from "../http_utils.ts";
import type { Router } from "../router.ts";
import type { RequestContext } from "../context.ts";

/** Autenticación fail-closed (patrón del server.ts). */
async function authenticate(
  runtime: Runtime,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Principal | null> {
  const authenticator = runtime.try_get_component<Authenticator>("authenticator");
  const production =
    runtime.config.environment === "production" ||
    process.env["RENDER"] !== undefined ||
    process.env["DYNO"] !== undefined;
  const fail_closed =
    !authenticator ||
    authenticator.kind === "noop" ||
    (production && authenticator.kind === "dev");
  if (fail_closed) {
    send_error(
      res,
      503,
      "service_unavailable",
      "sin autenticador real configurado: endpoints autenticados denegados (fail-closed)",
    );
    return null;
  }
  const token = parse_bearer(req);
  if (!token) {
    send_error(res, 401, "unauthorized", "falta token Bearer");
    return null;
  }
  const principal = await authenticator.verify(token);
  if (!principal) {
    send_error(res, 401, "invalid_token", "token inválido o expirado");
    return null;
  }
  return principal;
}

/** Registra la ruta interna de diagnósticos sobre el router. */
export function register_diagnostics_routes(router: Router, ctx: RequestContext): void {
  router.get("/internal/diagnostics", async (req, res) => {
    const principal = await authenticate(ctx.runtime, req, res);
    if (principal === null) return;
    if (!has_permission(principal, "diagnostics:read")) {
      send_error(res, 403, "unauthorized_scope", "sin permiso diagnostics:read");
      return;
    }
    const doctor = ctx.runtime.get_component<Doctor>("doctor");
    const report = await doctor.diagnose(ctx.runtime);
    json_response(res, 200, report);
  });
}
