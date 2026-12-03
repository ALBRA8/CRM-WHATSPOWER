/** `albra audit` — entradas recientes del log de auditoría (espejo de commands/audit.py). */

import { AUDIT_MEMORY_CAPACITY } from "../../core/constants.ts";
import type { AuditLog } from "../../audit/normal.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "audit",
    help: "show recent audit entries",
    description: "Show recent entries from the runtime's audit log.",
    handler: run,
  });
}

export function run(ctx: CLIContext, args: CommandArgs): number {
  const fmt = new Formatter(ctx.formatter_name);
  const audit_logger = ctx.runtime.try_get_component<AuditLog>("audit_logger");
  if (!audit_logger) {
    fmt.render_kv({
      audit: [],
      note: "no audit logger registered with the runtime",
    });
    return 0;
  }
  // Espejo de AuditLogger.filter(actor, action): la fachada Node (AuditLog)
  // no filtra por actor/action, se hace aquí sobre el listado completo.
  const limit = typeof args.flags["limit"] === "number" ? (args.flags["limit"] as number) : 20;
  const actor = args.flags["actor"];
  const action = args.flags["action"];
  const chronological = [...audit_logger.list({ limit: AUDIT_MEMORY_CAPACITY })].reverse();
  const filtered = chronological.filter(
    (e) =>
      (typeof actor !== "string" || e.actor === actor) &&
      (typeof action !== "string" || e.action === action),
  );
  // Últimas N entradas en orden cronológico (entries[-limit:] en Python).
  const entries = filtered.slice(-limit);
  const rows = entries.map((e) => ({
    timestamp: e.ts,
    action: e.action,
    actor: e.actor,
    tool: e.resource,
    result: e.outcome,
    correlation_id: e.correlation_id ?? "",
  }));
  fmt.render_table(rows, `audit log (${rows.length})`);
  return 0;
}
