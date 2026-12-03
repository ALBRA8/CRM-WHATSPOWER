/** `albra providers` — lista los proveedores LLM y su estado (espejo de commands/providers.py). */

import type { LLMProvider } from "../../providers/base.ts";
import type { ProviderRouter } from "../../providers/router.ts";
import type { ProviderHealth } from "../../providers/health.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "providers",
    help: "list registered LLM providers",
    description: "List LLM providers known to the runtime.",
    handler: run,
  });
}

/** health_for() si el registry lo expone (no en la fase 1 Node); si no, null. */
function health_for(registry: unknown, name: string): ProviderHealth | null {
  const maybe = (registry as { health_for?: (name: string) => ProviderHealth | null }).health_for;
  if (typeof maybe !== "function") return null;
  try {
    return maybe.call(registry, name) ?? null;
  } catch {
    return null;
  }
}

export function run(ctx: CLIContext, _args: CommandArgs): number {
  const fmt = new Formatter(ctx.formatter_name);
  // El registry canónico vive bajo el slot COMPONENT_PROVIDER_ROUTER.
  const router = ctx.runtime.try_get_component<ProviderRouter>("provider_router");
  const rows: Record<string, unknown>[] = [];
  if (router) {
    const registry = router.registry;
    for (const name of registry.names()) {
      const provider = registry.get(name);
      const health = health_for(registry, name);
      rows.push({
        name,
        state: health ? String(health.state) : "unknown",
        available: health ? health.is_available : false,
        is_mock: (provider as LLMProvider | null)?.is_mock ?? false,
        is_external: (provider as LLMProvider | null)?.is_external ?? false,
      });
    }
  } else {
    // Fallback espejo: proveedores registrados DIRECTAMENTE en el runtime
    // (equivalente Node de runtime._providers).
    for (const prov of ctx.runtime.direct_registered_providers()) {
      rows.push({
        name: prov.name,
        state: "unknown",
        available: true,
        is_mock: prov.is_mock,
        is_external: prov.is_external,
      });
    }
  }
  if (rows.length === 0) {
    fmt.render_kv({ providers: [], note: "no providers registered" });
    return 0;
  }
  fmt.render_table(rows, "providers");
  return 0;
}
