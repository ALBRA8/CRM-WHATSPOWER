/** `albra capabilities` — lista las capacidades (espejo de commands/capabilities.py). */

import type { CapabilityRegistry } from "../../capabilities/registry.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "capabilities",
    help: "list registered capabilities",
    description: "List capabilities from the runtime's capability registry.",
    handler: run,
  });
}

export function run(ctx: CLIContext, args: CommandArgs): number {
  const fmt = new Formatter(ctx.formatter_name);
  // La semilla Node registra el registry como "capabilities" (Python usa
  // "capability_registry"): se aceptan ambos slots.
  const cap_registry =
    ctx.runtime.try_get_component<CapabilityRegistry>("capability_registry") ??
    ctx.runtime.try_get_component<CapabilityRegistry>("capabilities");

  const rows: Record<string, unknown>[] = [];
  let title = "capabilities";
  if (cap_registry) {
    for (const cap of cap_registry.list()) {
      const row = cap as unknown as Record<string, unknown>;
      // Espejo: sin --disabled se ocultan las filas explícitamente deshabilitadas.
      if (!args.flags["disabled"] && row["enabled"] === false) continue;
      rows.push({
        name: cap.name,
        description: cap.description,
        components: cap.components.join(","),
      });
    }
  } else {
    // Fallback espejo: capacidades declaradas en la identidad. La identidad
    // Node no declara capacidades (solo providers), así que la lista es vacía.
    const agent = ctx.default_agent;
    const caps: string[] = agent ? [] : [];
    title = "capabilities (from identity)";
    for (const c of caps) rows.push({ name: c, enabled: true });
  }
  fmt.render_table(rows, title);
  return 0;
}
