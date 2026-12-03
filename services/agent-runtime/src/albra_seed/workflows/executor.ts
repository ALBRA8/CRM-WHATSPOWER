/**
 * WorkflowExecutor — ejecuta un WorkflowGraph, soportando interrupt + resume.
 *
 * Espejo Node de `albra_seed/workflows/executor.py`. El ejecutor recorre
 * el grafo en orden topológico. Para cada step:
 *
 *   1. Busca el handler registrado para el id del step.
 *   2. Aplica reintento + timeout (via resilience/).
 *   3. Si `hitl_required` es true (o type == HITL), el ejecutor PAUSA,
 *      marca el estado `paused=true` y `hitl_pending=<step_id>`, y
 *      devuelve el estado parcial al llamador. El llamador reanuda luego
 *      con `resume(state, human_input=...)`.
 *   4. Si un step falla tras los reintentos y tiene un sucesor
 *      `fallback:`, la ejecución cae a ese sucesor; si no, el workflow
 *      falla.
 *   5. Las ramas (primitiva CONDITION) se evalúan tras el éxito del step;
 *      el primer target que matchea se convierte en el próximo paso.
 *
 * Los handlers son async: `(step, state, context) => Promise<outputs>`.
 * La SEMILLA no trae handlers de dominio — solo el eco genérico de tests.
 */

import { TimeoutError, with_timeout } from "../resilience/index.ts";
import type { RunContext } from "../core/types.ts";
import { new_id } from "../core/types.ts";
import type { WorkflowGraph } from "./graph.ts";
import { WorkflowState } from "./state.ts";
import type { WorkflowStepData } from "./step.ts";

export type StepHandler = (
  step: WorkflowStepData,
  state: WorkflowState,
  context: RunContext | null,
) => Promise<Record<string, unknown> | null>;

/** La ejecución pausó en un step HITL — manejado por el ejecutor. */
export class WorkflowExecutionInterrupted extends Error {
  readonly step_id: string;
  readonly state: WorkflowState;

  constructor(step_id: string, state: WorkflowState) {
    super(`workflow pausado en el step HITL '${step_id}'`);
    this.name = "WorkflowExecutionInterrupted";
    this.step_id = step_id;
    this.state = state;
  }
}

export class WorkflowExecutionFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowExecutionFailed";
  }
}

export interface WorkflowExecutorOptions {
  handlers?: Record<string, StepHandler>;
  default_handler?: StepHandler | null;
  default_timeout?: number;
}

export class WorkflowExecutor {
  private handlers: Map<string, StepHandler>;
  private default_handler: StepHandler | null;
  default_timeout: number;

  constructor(opts?: WorkflowExecutorOptions) {
    this.handlers = new Map(Object.entries(opts?.handlers ?? {}));
    this.default_handler = opts?.default_handler ?? null;
    this.default_timeout = opts?.default_timeout ?? 30.0;
  }

  register(step_id: string, handler: StepHandler): void {
    this.handlers.set(step_id, handler);
  }

  // ------------------------------------------------------------------
  // Ejecución (run completo, o parcial — pausa en HITL)
  // ------------------------------------------------------------------
  async execute(
    graph: WorkflowGraph,
    opts?: { context?: RunContext | null; state?: WorkflowState | null },
  ): Promise<WorkflowState> {
    let state = opts?.state ?? null;
    if (state === null) {
      state = new WorkflowState({ workflow_name: graph.name, run_id: new_id("wfrun") });
    }
    let context = opts?.context ?? null;
    if (context === null) {
      context = {
        execution_id: new_id("exec"),
        correlation_id: new_id("corr"),
        org_id: "",
        agent_id: "workflow-executor",
        task: graph.name,
        inputs: {},
        outputs: {},
        created_at: new Date().toISOString(),
      };
    }

    if (state.status === "paused") {
      // Reanudar: limpiar pausa; el loop re-entra al step actual.
      state.paused = false;
      state.status = "awaiting_resume";
    } else if (state.status === "awaiting_resume") {
      /* no-op: continúa */
    } else if (state.is_terminal) {
      return state;
    }

    const order = graph.topological_order();
    // Si reanuda, saltar los nodos ya visitados.
    let remaining = order.filter((sid) => !state.visited.includes(sid));

    state.status = "running";
    try {
      for (const step_id of remaining) {
        const step = graph.step(step_id);
        // Interrupt HITL: pausar + devolver el estado al llamador.
        if (step.hitl_required || step.type === "hitl") {
          if (!(step.id in state.hitl_inputs)) {
            state.pause_for_hitl(step.id);
            return state;
          }
          // HITL ya satisfecho por resume -> completar con el input humano
          // como outputs.
          state.complete(step.id, { human_input: state.hitl_inputs[step.id] });
          continue;
        }

        state.enter(step.id);
        const outputs = await this.run_step(step, state, context, graph);
        state.complete(step.id, outputs);

        // Ramificación: la primera condición que matchea gana.
        const next_target = this.eval_branches(step, outputs);
        if (next_target !== null) {
          // Saltar los pasos lineales restantes hasta el target.
          // (El orden topológico garantiza que el target aparece después.)
          const idx = remaining.indexOf(next_target);
          if (idx >= 0) {
            remaining = remaining.slice(idx);
          }
          // El target puede estar ya visitado (protección de ciclo): seguir.
        }
      }
      state.succeed();
    } catch (error) {
      if (error instanceof WorkflowExecutionFailed) {
        state.fail(error.message);
      } else {
        throw error;
      }
    }
    return state;
  }

  // ------------------------------------------------------------------
  // Reanudar tras una pausa HITL
  // ------------------------------------------------------------------
  async resume(
    graph: WorkflowGraph,
    state: WorkflowState,
    opts?: {
      human_input?: Record<string, unknown> | null;
      context?: RunContext | null;
    },
  ): Promise<WorkflowState> {
    state.resume(opts?.human_input ?? null);
    return this.execute(graph, { context: opts?.context ?? null, state });
  }

  // ------------------------------------------------------------------
  // Ejecución de un step (retry + timeout)
  // ------------------------------------------------------------------
  private async run_step(
    step: WorkflowStepData,
    state: WorkflowState,
    context: RunContext,
    graph: WorkflowGraph,
  ): Promise<Record<string, unknown>> {
    const handler = this.handlers.get(step.id) ?? this.default_handler;
    if (handler === null) {
      throw new WorkflowExecutionFailed(`no handler registrado para el step '${step.id}'`);
    }

    const attempts = step.retry_policy.max_retries + 1;
    const backoff = step.retry_policy.base_delay_seconds;
    const max_backoff = step.retry_policy.max_delay_seconds;
    let last_error: string | null = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const result = await with_timeout(
          handler(step, state, context),
          (step.timeout_seconds || this.default_timeout) * 1000,
          `step ${step.id}`,
        );
        return result ?? {};
      } catch (error) {
        if (error instanceof TimeoutError) {
          last_error = `step '${step.id}' agotó el timeout de ${step.timeout_seconds}s`;
        } else {
          last_error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        }
      }
      if (attempt < attempts) {
        const delay_ms = Math.min(backoff * 2 ** (attempt - 1), max_backoff) * 1000;
        await new Promise((resolve) => setTimeout(resolve, delay_ms));
      }
    }
    // Reintentos agotados — probar el sucesor de fallback.
    const fallback = this.find_fallback(step, graph);
    if (fallback !== null) {
      state.warnings.push(
        `step '${step.id}' falló (${last_error}); cayendo al fallback '${fallback.id}'`,
      );
      return { _fallback_from: step.id, _fallback_error: last_error };
    }
    throw new WorkflowExecutionFailed(
      `step '${step.id}' falló tras ${attempts} intento(s): ${last_error}`,
    );
  }

  // ------------------------------------------------------------------
  // Ramificación + fallback
  // ------------------------------------------------------------------
  private eval_branches(
    step: WorkflowStepData,
    outputs: Record<string, unknown>,
  ): string | null {
    for (const branch of step.branches) {
      const cond = branch.condition ?? null;
      const target = branch.target ?? branch.to ?? null;
      if (target === null) continue;
      if (cond === null) return target;
      // Formas de condición simples:
      //   {"status": "ok"}          -> outputs["status"] == "ok"
      //   {"output_eq": {"k": v}}   -> outputs["k"] == v
      if ("output_eq" in cond && typeof cond["output_eq"] === "object" && cond["output_eq"] !== null) {
        const eq = cond["output_eq"] as Record<string, unknown>;
        if (Object.entries(eq).every(([k, v]) => outputs[k] === v)) return target;
      } else {
        if (Object.entries(cond).every(([k, v]) => outputs[k] === v)) return target;
      }
      // La forma callable no está soportada en workflows serializables.
    }
    return null;
  }

  private find_fallback(step: WorkflowStepData, graph: WorkflowGraph): WorkflowStepData | null {
    // Fallback: un sucesor cuyo name empieza con `fallback:` O cuyo id
    // empieza con `fallback_`.
    for (const succ_id of graph.successors(step.id)) {
      const succ = graph.step(succ_id);
      if (succ.name.startsWith("fallback:") || succ.id.startsWith("fallback_")) {
        return succ;
      }
    }
    return null;
  }
}
