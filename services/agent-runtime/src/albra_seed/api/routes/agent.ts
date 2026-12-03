/**
 * Rutas públicas del agente — GET /api/v1/agent/info, /api/v1/agent/capabilities.
 *
 * Espejo Node de `albra_seed/api/routes/agent.py`: manifest público del
 * agente y capacidades declaradas.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { SEED_VERSION, RUNTIME_VERSION } from "../../core/constants.ts";
import type { RequestContext } from "../context.ts";
import type { Router } from "../router.ts";
import { json_response, send_error } from "../http_utils.ts";

/** Registra las rutas públicas del agente sobre el router de la semilla. */
export function register_agent_routes(router: Router, ctx: RequestContext): void {
  router.get("/api/v1/agent/info", (_req: IncomingMessage, res: ServerResponse) => {
    const runtime = ctx.runtime;
    const agent = ctx.default_agent();
    if (agent === null) {
      // Sin agente registrado — vista mínima de solo identidad (espejo
      // Python) conservando los campos Node históricos.
      json_response(res, 200, {
        agent_id: "seed",
        name: "albra-seed",
        version: "1.0.0",
        seed_version: SEED_VERSION,
        runtime_version: RUNTIME_VERSION,
        // Campos Node históricos (contrato asertado por los tests).
        environment: runtime.config.environment,
        core_only: runtime.config.is_core_only(),
        components: runtime.component_names(),
      });
      return;
    }
    const identity = agent.identity;
    json_response(res, 200, {
      agent_id: identity.name,
      name: identity.name,
      version: identity.version,
      seed_version: identity.seed_version,
      runtime_version: "1.0.0",
      specialization: identity.specialization,
      capabilities: [] as string[],
      permissions: [] as string[],
      autonomy_level: "L0_OBSERVE",
      risk_profile: "low",
      providers: [...identity.providers],
      tools: [] as string[],
      skills: [] as string[],
      memory_domains: [] as string[],
      interfaces: [] as string[],
      dependencies: [] as string[],
      constraints: [] as string[],
    });
  });

  router.get("/api/v1/agent/capabilities", (_req: IncomingMessage, res: ServerResponse) => {
    const runtime = ctx.runtime;
    const agent = ctx.default_agent();
    if (agent === null) {
      // El espejo Python responde 404 sin agente; la semilla Node histórica
      // responde con la lista del registro de infraestructura. Se conserva
      // el contrato Node (los tests de integración lo asertan) y se añade
      // `count` al estilo Python.
      const registry = runtime.try_get_component<{ list(): unknown[] }>("capabilities");
      const raw = registry?.list() ?? [];
      const capabilities = raw.map((row: unknown) =>
        typeof row === "string" ? { name: row } : row,
      );
      json_response(res, 200, { capabilities, count: capabilities.length });
      return;
    }
    const registry = runtime.try_get_component<{ list(): unknown[] }>("capabilities");
    const raw = registry?.list() ?? [];
    const capabilities =
      raw.length > 0
        ? raw.map((row: unknown) => (typeof row === "string" ? { name: row } : row))
        : agent.identity.providers.map((name) => ({ name }));
    json_response(res, 200, { capabilities, count: capabilities.length });
  });
}

/** Helper interno reutilizable para errores 404 de agente (espejo Python). */
export function agent_not_found(res: ServerResponse): void {
  send_error(res, 404, "not_found", "no agent registered with this runtime");
}
