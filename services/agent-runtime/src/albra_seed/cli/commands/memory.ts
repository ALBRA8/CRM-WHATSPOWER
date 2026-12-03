/** `albra memory` — estadísticas de memoria por dominio (espejo de commands/memory.py). */

import type { MemoryManager } from "../../memory/manager.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "memory",
    help: "show memory stats",
    description: "Show counts of records per memory domain.",
    handler: run,
  });
}

export async function run(ctx: CLIContext, args: CommandArgs): Promise<number> {
  const fmt = new Formatter(ctx.formatter_name);
  const rows: Record<string, unknown>[] = [];
  // Espejo: Python itera runtime._memory_stores; el runtime Node gestiona UN
  // store único bajo el slot "memory" (MemoryManager).
  const domains: string[] = ctx.runtime.has_component("memory") ? ["memory"] : [];
  const domain_filter = args.flags["domain"];
  const filtered =
    typeof domain_filter === "string" ? domains.filter((d) => d === domain_filter) : domains;
  for (const d of filtered) {
    let count = -1;
    try {
      const manager = ctx.runtime.get_component<MemoryManager>("memory");
      // count() es asíncrono en el store Node (espejo del iscoroutine check).
      count = await manager.count();
    } catch {
      count = -1;
    }
    rows.push({ domain: d, records: count });
  }
  if (rows.length === 0) {
    fmt.render_kv({ memory: [], note: "no memory stores registered" });
    return 0;
  }
  fmt.render_table(rows, "memory stats");
  return 0;
}
