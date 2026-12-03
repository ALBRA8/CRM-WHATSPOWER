/** `albra health` — snapshot de salud del runtime (espejo de commands/health.py). */

import { REQUIRED_FOR_READINESS } from "../../core/constants.ts";
import type { Runtime } from "../../runtime/runtime.ts";
import type { ProviderRouter } from "../../providers/router.ts";
import type { ToolRegistry } from "../../tools/registry.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "health",
    help: "show runtime health (status, phase, components, sessions)",
    description: "Show the runtime health snapshot.",
    handler: run,
  });
}

/**
 * Snapshot de salud (espejo de Runtime.health() de Python adaptado a la
 * fachada Node: el runtime Node no expone health() ni sesiones aún).
 */
function runtime_health(rt: Runtime): Record<string, unknown> {
  const phase = rt.lifecycle.phase;
  // El grafo de fases Node no tiene fase ERROR: stopped/uninitialized => degraded.
  const stopped_like = phase === "stopped" || phase === "uninitialized";
  const missing_required = REQUIRED_FOR_READINESS.filter((name) => !rt.has_component(name));
  const status = stopped_like
    ? "degraded"
    : missing_required.length === 0
      ? "healthy"
      : "degraded";

  const components: Record<string, string> = {};
  for (const name of [
    "firewall",
    "policy_engine",
    "approval_engine",
    "provider_router",
    "tool_registry",
    "memory",
    "audit_logger",
    "evidence_manager",
  ]) {
    components[name] = rt.has_component(name) ? "configured" : "not_configured";
  }
  const tool_registry = rt.try_get_component<ToolRegistry>("tool_registry");
  const router = rt.try_get_component<ProviderRouter>("provider_router");
  components["tools"] = String(tool_registry?.names().length ?? 0);
  components["providers"] = String(router?.registry.names().length ?? 0);
  // La semilla Node (fase 1) no tiene ranura de guardrails.
  components["guardrails"] = "0";

  return {
    status,
    phase,
    core_only: rt.config.is_core_only(),
    components,
    // Sin registro de sesiones en la semilla Node (fase 1): 0 honesto.
    sessions: 0,
    // Aproximación honesta: el runtime Node no guarda started_at.
    uptime_seconds: phase === "uninitialized" ? 0 : Math.round(process.uptime() * 1000) / 1000,
  };
}

export function run(ctx: CLIContext, _args: CommandArgs): number {
  const fmt = new Formatter(ctx.formatter_name);
  const snap = runtime_health(ctx.runtime);
  fmt.render_kv(snap, "runtime health");
  return 0;
}
