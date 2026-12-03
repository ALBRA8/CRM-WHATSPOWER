/**
 * ContextManager — crea RunContext universales con ids de correlación.
 */

import { randomUUID } from "node:crypto";

import { correlation, type CorrelationFrame } from "./correlation.ts";
import type { RunContext } from "../core/types.ts";

export interface RunContextOptions {
  org_id?: string;
  agent_id?: string;
  parent_execution_id?: string | null;
  inputs?: Record<string, unknown>;
}

export class ContextManager {
  /**
   * Crea un RunContext. No lo registra en el tracker (eso lo hace el loop
   * con `run_in_context`), para que el llamador controle el scope exacto.
   */
  create_context(task: string, opts?: RunContextOptions): RunContext {
    const execution_id = randomUUID();
    const parent = correlation.current();
    return {
      execution_id,
      correlation_id: parent?.correlation_id ?? execution_id,
      parent_execution_id: opts?.parent_execution_id ?? parent?.execution_id ?? null,
      org_id: opts?.org_id ?? "",
      agent_id: opts?.agent_id ?? "albra-seed-node",
      task,
      inputs: opts?.inputs ?? {},
      outputs: {},
      created_at: new Date().toISOString(),
    };
  }

  /** Ejecuta `fn` dentro del frame de correlación del contexto dado. */
  async run_in_context<T>(ctx: RunContext, fn: () => Promise<T> | T): Promise<T> {
    const frame: CorrelationFrame = {
      execution_id: ctx.execution_id,
      correlation_id: ctx.correlation_id,
      parent_execution_id: ctx.parent_execution_id,
      org_id: ctx.org_id,
      agent_id: ctx.agent_id,
    };
    return (await correlation.run(frame, fn)) as T;
  }
}
