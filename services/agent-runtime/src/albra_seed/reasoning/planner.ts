/**
 * Planner — convierte tarea + contexto en un Plan (espejo de
 * reasoning/planner.py).
 *
 * Planificación genérica sin dominio. El plan por defecto sigue las fases
 * canónicas del agente ALBRA (gather context → analyze → synthesize →
 * respond) pero admite pasos extra. El planner acepta un LLMProvider
 * opcional (via registry/router) para descomposición más rica; en modo
 * CORE_ONLY cae a una descomposición basada en reglas que no llama a
 * ningún LLM.
 */

import type { RunContext } from "../core/types.ts";
import {
  new_decomposed_step,
  new_decomposition,
  new_plan,
  new_plan_step,
  type Decomposition,
  type DecomposedStep,
  type Plan,
  type PlanStep,
} from "./engine.ts";

/**
 * Esqueleto canónico del plan sin dominio. Las capas de especialización
 * pueden extenderlo; la SEMILLA sólo trae esta plantilla genérica.
 */
export const CANONICAL_PLAN_SKELETON: readonly (readonly [string, string, readonly string[]])[] = [
  ["gather_context", "Collect relevant context for the task", []],
  ["analyze", "Analyse the gathered context", ["gather_context"]],
  ["synthesize", "Synthesize a candidate response", ["analyze"]],
  ["respond", "Produce the final response", ["synthesize"]],
] as const;

export interface ExtraStep {
  title?: string;
  description?: string;
  depends_on?: string[];
  order?: number;
}

export class Planner {
  private readonly extra_steps: ExtraStep[];

  constructor(extra_steps: ExtraStep[] = []) {
    this.extra_steps = [...extra_steps];
  }

  /** Descompone una tarea en el esqueleto canónico + pasos extra. */
  async decompose(task: string, _context?: RunContext | null): Promise<Decomposition> {
    const steps: DecomposedStep[] = [];
    for (let idx = 0; idx < CANONICAL_PLAN_SKELETON.length; idx++) {
      const [title, desc, deps] = CANONICAL_PLAN_SKELETON[idx];
      steps.push(new_decomposed_step({ title, description: desc, depends_on: [...deps], order: idx }));
    }
    // Los pasos extra (de especialización) se añaden tras el esqueleto
    // canónico con `synthesize` como dependencia por defecto.
    for (const ext of this.extra_steps) {
      steps.push(
        new_decomposed_step({
          title: ext.title ?? "extra",
          description: ext.description ?? "",
          depends_on: ext.depends_on ?? ["synthesize"],
          order: ext.order ?? steps.length,
        }),
      );
    }
    return new_decomposition(task, steps);
  }

  /** Produce un Plan para la tarea dada. */
  async plan(
    task: string,
    context?: RunContext | null,
    opts: { decomposition?: Decomposition | null } = {},
  ): Promise<Plan> {
    const decomp = opts.decomposition ?? (await this.decompose(task, context));
    const plan_steps: PlanStep[] = [];
    // Orden topológico por depends_on (estable si no hay ciclos).
    const resolved = new Set<string>();
    const remaining = [...decomp.steps];
    let order_counter = 0;
    while (remaining.length > 0) {
      let progressed = false;
      for (const step of [...remaining]) {
        if (step.depends_on.every((dep) => resolved.has(dep))) {
          plan_steps.push(
            new_plan_step({
              step_id: step.step_id,
              title: step.title,
              description: step.description,
              depends_on: [...step.depends_on],
              order: order_counter,
              expected_output: `completed:${step.title}`,
            }),
          );
          resolved.add(step.step_id);
          order_counter += 1;
          remaining.splice(remaining.indexOf(step), 1);
          progressed = true;
        }
      }
      if (!progressed) {
        // Ciclo detectado — se rompe ordenando el resto por su `order`
        // declarado para mantener el plan finito.
        for (const step of remaining) {
          plan_steps.push(
            new_plan_step({
              step_id: step.step_id,
              title: step.title,
              description: step.description,
              depends_on: step.depends_on.filter((d) => resolved.has(d)),
              order: order_counter,
              expected_output: `completed:${step.title}`,
            }),
          );
          order_counter += 1;
        }
        break;
      }
    }

    return new_plan(plan_steps, {
      task,
      decomposition_id: decomp.task,
      context_execution_id: context ? context.execution_id : null,
      created_at: new Date().toISOString(),
    });
  }
}
