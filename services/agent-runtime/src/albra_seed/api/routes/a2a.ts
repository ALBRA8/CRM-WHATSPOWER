/**
 * Rutas A2A — POST /a2a/v1/ (JSON-RPC) + GET /.well-known/agent-card.json.
 *
 * Espejo Node de `albra_seed/api/routes/a2a.py`: monta el A2AServer
 * opcional del RequestContext. Sin a2a_server las rutas responden 404
 * (CORE_ONLY no expone A2A por HTTP). La semántica JSON-RPC vive en
 * a2a/exposition.ts (create_a2a_http_handler), esta ruta solo la monta.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { create_a2a_http_handler, type A2AHttpHandler } from "../../a2a/exposition.ts";
import type { RequestContext } from "../context.ts";
import type { Router } from "../router.ts";

/** Registra las rutas A2A sobre el router de la semilla. */
export function register_a2a_routes(router: Router, ctx: RequestContext): void {
  // El RequestContext guarda el A2AServer opcional; el handler de
  // exposition.ts acepta `null` para simular rutas no montadas.
  const handler: A2AHttpHandler = create_a2a_http_handler(
    (ctx.a2a_server ?? null) as Parameters<typeof create_a2a_http_handler>[0],
  );

  const well_known = "/.well-known/agent-card.json";
  router.get(well_known, (req: IncomingMessage, res: ServerResponse) => {
    // El handler discrimina por req.url: restauramos la URL canónica.
    req.url = well_known;
    return handler(req, res);
  });

  router.post("/a2a/v1", (req: IncomingMessage, res: ServerResponse) => {
    // El dispatcher despacha sin la barra final; la ruta JSON-RPC Python
    // es /a2a/v1/ — se restaura antes de delegar.
    req.url = "/a2a/v1/";
    return handler(req, res);
  });
}
