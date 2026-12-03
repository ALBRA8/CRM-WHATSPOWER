/** `albra skills` — lista las skills registradas (espejo de commands/skills.py). */

import type { SkillRegistry } from "../../skills/registry.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "skills",
    help: "list registered skills",
    description: "List skills known to the runtime.",
    handler: run,
  });
}

export function run(ctx: CLIContext, _args: CommandArgs): number {
  const fmt = new Formatter(ctx.formatter_name);
  const skill_registry = ctx.runtime.try_get_component<SkillRegistry>("skill_registry");
  const rows: Record<string, unknown>[] = [];
  if (skill_registry) {
    for (const name of skill_registry.list()) {
      rows.push({ name, enabled: skill_registry.is_enabled(name) });
    }
  }
  // Fallback espejo (runtime._skills): el runtime Node no expone ese mapa.
  if (rows.length === 0) {
    fmt.render_kv({ skills: [], note: "no skills registered" });
    return 0;
  }
  fmt.render_table(rows, "skills");
  return 0;
}
