/**
 * WorkflowEngine — fachada de alto nivel sobre WorkflowGraph + WorkflowExecutor.
 *
 * Espejo Node de `albra_seed/workflows/engine.py`. Soporta:
 *   - steps, dependencias, ramificación, condiciones
 *   - reintentos, timeout, cancelación, fallo, recuperación (fallback)
 *   - interrupt HITL + resume
 *   - traza de ejecución (integración ExecutionTrace)
 *
 * Diferencia honesta con Python: `run()`/`resume()` devuelven un objeto
 * `{ state, trace }` en vez de una tupla, y el estado de cada step en la
 * traza se deriva de `visited`/outputs del WorkflowState (la traza Node no
 * tiene campo `status` por step).
 */

import { randomUUID } from "node:crypto";

import type { RunContext } from "../core/types.ts";
import { ExecutionTrace } from "../execution/trace.ts";
import { WorkflowExecutor, WorkflowExecutionFailed, type StepHandler } from "./executor.ts";
import { WorkflowGraph, type WorkflowDefinition } from "./graph.ts";
import { WorkflowState } from "./state.ts";

export interface WorkflowEngineOptions {
  executor?: WorkflowExecutor;
  graphs?: Record<string, WorkflowGraph>;
  handlers?: Record<string, StepHandler>;
}

export interface WorkflowRunResult {
  state: WorkflowState;
  trace: ExecutionTrace;
}

export class WorkflowEngine {
  executor: WorkflowExecutor;
  private graphs = new Map<string, WorkflowGraph>();

  constructor(opts?: WorkflowEngineOptions) {
    this.executor = opts?.executor ?? new WorkflowExecutor();
    for (const [name, graph] of Object.entries(opts?.graphs ?? {})) {
      this.graphs.set(name, graph);
    }
    if (opts?.handlers) {
      for (const [sid, handler] of Object.entries(opts.handlers)) {
        this.executor.register(sid, handler);
      }
    }
  }

  // ------------------------------------------------------------------
  // Registro
  // ------------------------------------------------------------------
  register_workflow(wf: WorkflowDefinition): WorkflowGraph {
    const graph = WorkflowGraph.from_workflow(wf);
    this.graphs.set(graph.name, graph);
    return graph;
  }

  register_graph(graph: WorkflowGraph): void {
    this.graphs.set(graph.name, graph);
  }

  register_handler(step_id: string, handler: StepHandler): void {
    this.executor.register(step_id, handler);
  }

  get_graph(name: string): WorkflowGraph | null {
    return this.graphs.get(name) ?? null;
  }

  // ------------------------------------------------------------------
  // Ejecución
  // ------------------------------------------------------------------
  async run(
    name: string,
    opts?: { context?: RunContext | null; state?: WorkflowState | null },
  ): Promise<WorkflowRunResult> {
    const graph = this.graphs.get(name);
    if (graph === undefined) {
      throw new WorkflowExecutionFailed(`el workflow '${name}' no está registrado`);
    }
    let state = opts?.state ?? null;
    if (state === null) {
      state = new WorkflowState({ workflow_name: name, run_id: randomUUID() });
    }

    const trace = new ExecutionTrace(
      opts?.context?.execution_id ?? randomUUID(),
      opts?.context?.correlation_id ?? randomUUID(),
    );

    // Recorrer el orden topológico para registrar los steps en la traza.
    const order = graph.topological_order();
    const open_steps = order.map((step_id) => {
      const step = graph.step(step_id);
      return trace.open_step(step_id, { ...step.inputs });
    });

    try {
      state = await this.executor.execute(graph, { context: opts?.context ?? null, state });
    } catch (error) {
      if (error instanceof WorkflowExecutionFailed) {
        state.fail(error.message);
      } else {
        throw error;
      }
    }

    // Actualizar la traza desde el estado.
    for (let i = 0; i < order.length; i++) {
      const step_id = order[i];
      const tstep = open_steps[i];
      const outputs = state.step_outputs[step_id];
      if (outputs !== undefined) {
        trace.close_step(tstep, outputs);
      } else if (state.visited.includes(step_id)) {
        trace.close_step(tstep, {});
      } else {
        trace.close_step(tstep, { skipped: true });
      }
    }

    return { state, trace };
  }

  async resume(
    name: string,
    state: WorkflowState,
    opts?: {
      human_input?: Record<string, unknown> | null;
      context?: RunContext | null;
    },
  ): Promise<WorkflowRunResult> {
    const graph = this.graphs.get(name);
    if (graph === undefined) {
      throw new WorkflowExecutionFailed(`el workflow '${name}' no está registrado`);
    }
    state = await this.executor.resume(graph, state, {
      human_input: opts?.human_input ?? null,
      context: opts?.context ?? null,
    });
    // Re-corre con el estado actualizado para registrar completitud + traza.
    return this.run(name, { context: opts?.context ?? null, state });
  }
}
