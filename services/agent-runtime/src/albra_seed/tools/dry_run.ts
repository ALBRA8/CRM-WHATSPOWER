/**
 * DryRunExecutor — simulación SIN efectos secundarios.
 * El resultado deja claro que NADA se ejecutó de verdad.
 */

import type { ToolContract, ToolExecutionContext } from "./contract.ts";

export interface DryRunResult {
  dry_run: true;
  tool: string;
  would_execute: unknown;
  verdict: "simulated_no_side_effect";
}

export class DryRunExecutor {
  /** Simula la ejecución validando el input contra el esquema. */
  simulate(tool: ToolContract, input: unknown, _tool_ctx: ToolExecutionContext): DryRunResult {
    const parsed = tool.input_schema.safeParse(input);
    return {
      dry_run: true,
      tool: tool.name,
      would_execute: parsed.success ? parsed.data : input,
      verdict: "simulated_no_side_effect",
    };
  }
}
