/** `albra execution` — traza de la última ejecución (espejo de commands/execution.py). */

import type { ExecutionRunner } from "../../execution/runner.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "execution",
    help: "show last execution trace",
    description: "Show the last agent execution's phase trace.",
    handler: run,
  });
}

export function run(ctx: CLIContext, args: CommandArgs): number {
  const fmt = new Formatter(ctx.formatter_name);
  const agent = ctx.default_agent;
  if (!agent) {
    fmt.render_kv({
      execution: null,
      note: "no agent registered; cannot show trace",
    });
    return 0;
  }
  // Estado del agente en la semilla Node: AgentState único + trazas del runner.
  const state = ctx.runtime.state;
  const explicit_id = args.flags["execution-id"];
  const last_id = state.data.get("current_execution_id");
  const execution_id =
    (typeof explicit_id === "string" ? explicit_id : null) ??
    (typeof last_id === "string" ? last_id : null);
  if (!execution_id) {
    fmt.render_kv({
      execution: null,
      note: "no execution recorded yet",
    });
    return 0;
  }
  const limit = typeof args.flags["limit"] === "number" ? (args.flags["limit"] as number) : 10;
  const runner = ctx.runtime.try_get_component<ExecutionRunner>("execution_runner");
  const trace = runner?.get_trace(execution_id) ?? null;
  // Espejo: pasos de la traza (o resumen único si la traza no está disponible).
  let trace_rows: Record<string, unknown>[];
  if (trace && trace.steps.length > 0) {
    trace_rows = trace.steps.slice(-limit).map((step) => ({
      seq: step.seq,
      phase: step.phase,
      started_at: step.started_at,
      duration_ms: step.duration_ms,
      ...(step.error ? { error: step.error.message } : {}),
    }));
  } else {
    trace_rows = [
      {
        execution_id,
        status: "succeeded",
        note: "summary only — phase trace unavailable",
      },
    ];
  }
  const payload = {
    execution_id,
    agent_id: agent.identity.name,
    trace: trace_rows,
    count: trace_rows.length,
  };
  fmt.render(payload, "execution trace");
  return 0;
}
