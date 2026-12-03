/**
 * Servidor API de la semilla — node:http puro.
 *
 * Espejo Node de `albra_seed/api/app.py`: create_api_server(runtime) compone
 * el Router de la semilla a partir de los módulos de rutas bajo routes/
 * (health, readiness, agent, execution, diagnostics, provider_settings,
 * audio, a2a). Endpoints públicos bajo /api/v1/; internos bajo /internal/.
 *
 * Contrato del cable:
 * - GET  /api/v1/health                  público
 * - GET  /api/v1/readiness               público
 * - GET  /api/v1/agent/info              público
 * - GET  /api/v1/agent/capabilities      público
 * - POST /api/v1/execution               Bearer + execution:run (+firewall/policy; HITL => 202)
 * - GET  /api/v1/execution/:id           Bearer + execution:read (owner-scoped)
 * - GET  /api/v1/approvals/pending       Bearer + approval:list  -> {storage_scope, approvals}
 * - POST /api/v1/approvals/:id/decision  Bearer + approval:decide
 * - POST /api/v1/approvals/:id/resume    Bearer + approval:resume
 * - GET  /internal/diagnostics           Bearer + diagnostics:read
 * - *    /api/v1/provider/*              Bearer ALBRA_PROVIDER_SETTINGS_TOKEN
 * - POST /api/v1/audio/transcribe        Bearer + audio:transcribe
 * - *    /a2a/v1/ + /.well-known/...     A2AServer opcional (404 sin él)
 *
 * Fail-closed: sin autenticador real (o autenticador dev en producción),
 * TODOS los endpoints autenticados responden 503 — safe-by-default.
 * Errores con envelope congelado {"error":{code,message,details?}} (D-013).
 */

import http, { type IncomingMessage, type ServerResponse } from "node:http";

import type { Runtime } from "../runtime/runtime.ts";
import type { PolicyEngine } from "../policy/engine.ts";
import type { ActionFirewall } from "../firewall/firewall.ts";
import { send_error, request_id_of } from "./http_utils.ts";
import { Router } from "./router.ts";
import { RequestContext } from "./context.ts";
import type { Agent } from "../runtime/agent.ts";
import type { ConfigManager } from "../config/manager.ts";

// Rutas de la semilla (espejo de los routers FastAPI del Python).
import { register_health_routes } from "./routes/health.ts";
import { register_readiness_routes } from "./routes/readiness.ts";
import { register_agent_routes } from "./routes/agent.ts";
import { register_execution_routes } from "./routes/execution.ts";
import { register_diagnostics_routes } from "./routes/diagnostics.ts";
import { register_provider_settings_routes } from "./routes/provider_settings.ts";
import { register_audio_routes } from "./routes/audio.ts";
import { register_a2a_routes } from "./routes/a2a.ts";

export interface ApiServerOptions {
  install_dev_rules?: boolean;
  config?: ConfigManager;
  /** Agentes registrados (el primero es el default). */
  agents?: Agent[];
  /** A2AServer opcional: presente => se montan las rutas A2A. */
  a2a_server?: unknown;
  /**
   * Punto de extensión genérico (equivale al hook `extra_extensions` del
   * original Python): la especialización registra SUS rutas sobre el router
   * de la semilla sin que la semilla conozca el dominio. La dependencia
   * sigue siendo unidireccional (especialización -> semilla).
   */
  register_routes?: (router: Router) => void;
}

const SEED_RULES_PREFIX = "seed.";

/** Bootstrap de desarrollo (equivalente a render_app.py). */
export function install_dev_rules(runtime: Runtime): void {
  const firewall = runtime.get_component<ActionFirewall>("firewall");
  firewall.add_rule({
    id: "seed.dev.allow_all",
    action: "*",
    verdict: "allow",
    priority: 100,
    description: "SOLO desarrollo: permite todas las acciones (boot de dev)",
  });
  const policy = runtime.get_component<PolicyEngine>("policy_engine");
  policy.add_rule({
    id: "seed.dev.execution_run",
    action: "api.execution.run",
    effect: "allow",
    permission: "execution:run",
    description: "dev: ejecutar agentes con permiso execution:run",
  });
  policy.add_rule({
    id: "seed.dev.tools",
    action: "tool.*",
    effect: "allow",
    description: "dev: permitir tools de infraestructura",
  });
}

/** Construye el http.Server completo de la semilla (espejo de create_app). */
export function create_api_server(runtime: Runtime, opts?: ApiServerOptions): http.Server {
  if (opts?.install_dev_rules) install_dev_rules(runtime);

  // Contexto compartido de rutas (espejo de RequestContext en app.py).
  const ctx = new RequestContext(runtime, {
    config: opts?.config,
    a2a_server: opts?.a2a_server ?? null,
  });
  for (const agent of opts?.agents ?? []) ctx.register_agent(agent);

  const router = new Router();

  // ---------------------------------------------------------- rutas semilla
  register_health_routes(router, ctx);
  register_readiness_routes(router, ctx);
  register_agent_routes(router, ctx);
  register_execution_routes(router, ctx);
  register_diagnostics_routes(router, ctx);
  register_provider_settings_routes(router, ctx);
  register_audio_routes(router, ctx);
  register_a2a_routes(router, ctx);

  // Rutas de especialización (si el llamador pasó el hook).
  opts?.register_routes?.(router);

  // ---------------------------------------------------------------- dispatcher
  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const request_id = request_id_of(req);
    if (request_id) res.setHeader("x-request-id", request_id);
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const match = router.match(req.method ?? "GET", pathname);
    if (!match) {
      send_error(res, 404, "not_found", `ruta no encontrada: ${pathname}`);
      return;
    }
    try {
      await match.handler(req, res, match.params);
    } catch (error) {
      if (!res.headersSent) handle_error(res, error);
      else res.destroy();
    }
  });

  return server;
}

/** Mapa SeedError -> status HTTP del envelope congelado. */
function seed_error_status(code: string): number {
  switch (code) {
    case "validation_error":
    case "contract_violation":
    case "invalid_json":
    case "empty_body":
    case "payload_too_large":
      return 422;
    case "not_found":
      return 404;
    case "permission_denied":
    case "firewall_denied":
      return 403;
    case "rate_limited":
      return 429;
    case "approval_required":
      return 202;
    case "kill_switch_active":
      return 403;
    default:
      return 500;
  }
}

function handle_error(res: ServerResponse, error: unknown): void {
  const code = (error as { code?: string }).code;
  if (typeof code === "string" && code.length > 0) {
    send_error(
      res,
      seed_error_status(code),
      code,
      error instanceof Error ? error.message : String(error),
      (error as { details?: Record<string, unknown> }).details,
    );
    return;
  }
  send_error(res, 500, "internal_error", error instanceof Error ? error.message : String(error));
}

/** Arranca el servidor en host/puerto y devuelve una función de parada. */
export function start_api_server(
  runtime: Runtime,
  opts?: ApiServerOptions & { port?: number; host?: string },
): Promise<{ server: http.Server; port: number; stop: () => Promise<void> }> {
  const server = create_api_server(runtime, opts);
  const port = opts?.port ?? runtime.config.api_port;
  const host = opts?.host ?? "127.0.0.1";
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      const real_port = typeof address === "object" && address ? address.port : port;
      resolve({
        server,
        port: real_port,
        stop: () =>
          new Promise<void>((resolve_stop) => {
            server.close(() => resolve_stop());
          }),
      });
    });
  });
}

// Re-export del helper de contexto para llamadores que arman rutas propias.
export { RequestContext } from "./context.ts";
export type { Router } from "./router.ts";
export { SEED_RULES_PREFIX };
