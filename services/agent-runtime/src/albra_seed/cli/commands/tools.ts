/** `albra tools` — lista las tools registradas (espejo de commands/tools.py). */

import type { ToolRegistry } from "../../tools/registry.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "tools",
    help: "list registered tools",
    description: "List tools known to the runtime.",
    handler: run,
  });
}

export function run(ctx: CLIContext, _args: CommandArgs): number {
  const fmt = new Formatter(ctx.formatter_name);
  // Se prefiere el ToolRegistry registrado como componente.
  const tool_registry = ctx.runtime.try_get_component<ToolRegistry>("tool_registry");
  const rows: Record<string, unknown>[] = [];
  if (tool_registry) {
    // Espejo: rec.availability.value si el contrato la declara. Los
    // ToolContract Node no llevan disponibilidad: una tool registrada está
    // disponible.
    for (const tool of tool_registry.list()) {
      const rec = tool as unknown as Record<string, unknown>;
      const availability = rec["availability"];
      rows.push({
        name: tool.name,
        availability:
          availability !== null && availability !== undefined
            ? String(availability)
            : "available",
      });
    }
  }
  // Fallback espejo (runtime._tools): el runtime Node no expone ese mapa.
  if (rows.length === 0) {
    fmt.render_kv({ tools: [], note: "no tools registered" });
    return 0;
  }
  fmt.render_table(rows, "tools");
  return 0;
}
