/**
 * Reasoning engine — base abstracta + salidas estructuradas (espejo de
 * reasoning/engine.py).
 *
 * El motor de razonamiento descompone tareas, planifica pasos, prioriza
 * ítems y valida resultados. Contiene CERO conocimiento de dominio: la
 * estrategia de descomposición, la plantilla de planificación y las reglas
 * de validación son genéricas. Las capas de especialización registran
 * ReasoningEngine de dominio si necesitan comportamiento más rico.
 *
 * Todos los métodos son async y devuelven modelos tipados para que los
 * llamadores puedan introspectar la estructura de forma determinista.
 */

import { new_id } from "../core/types.ts";

/** Un sub-tarea descompuesta. */
export interface DecomposedStep {
  step_id: string;
  title: string;
  description: string;
  depends_on: string[];
  order: number;
}

export function new_decomposed_step(init: {
  title: string;
  description?: string;
  depends_on?: string[];
  order?: number;
}): DecomposedStep {
  return {
    step_id: new_id("step"),
    title: init.title,
    description: init.description ?? "",
    depends_on: [...(init.depends_on ?? [])],
    order: init.order ?? 0,
  };
}

/** La salida de `decompose(task)`. */
export interface Decomposition {
  task: string;
  steps: DecomposedStep[];
  created_at: string;
  metadata: Record<string, unknown>;
}

export function new_decomposition(
  task: string,
  steps: DecomposedStep[],
  metadata: Record<string, unknown> = {},
): Decomposition {
  return {
    task,
    steps,
    created_at: new Date().toISOString(),
    metadata,
  };
}

/** Un paso de plan. */
export interface PlanStep {
  step_id: string;
  title: string;
  description: string;
  depends_on: string[];
  order: number;
  expected_output: string;
  is_optional: boolean;
}

export function new_plan_step(init: {
  title: string;
  description?: string;
  depends_on?: string[];
  order?: number;
  expected_output?: string;
  is_optional?: boolean;
  step_id?: string;
}): PlanStep {
  return {
    step_id: init.step_id ?? new_id("pstep"),
    title: init.title,
    description: init.description ?? "",
    depends_on: [...(init.depends_on ?? [])],
    order: init.order ?? 0,
    expected_output: init.expected_output ?? "",
    is_optional: init.is_optional ?? false,
  };
}

/** La salida de `plan(steps)` — un plan ejecutable ordenado por dependencias. */
export interface Plan {
  plan_id: string;
  steps: PlanStep[];
  created_at: string;
  metadata: Record<string, unknown>;
}

export function new_plan(
  steps: PlanStep[],
  metadata: Record<string, unknown> = {},
): Plan {
  return {
    plan_id: new_id("plan"),
    steps,
    created_at: new Date().toISOString(),
    metadata,
  };
}

/** Un ítem pasado a `prioritize(items)`. */
export interface PriorityItem {
  item_id: string;
  title: string;
  weight: number;
  metadata: Record<string, unknown>;
}

/** La salida de `prioritize(items)`. */
export interface Prioritization {
  /** item_ids en orden de prioridad */
  ordering: string[];
  rationale: string;
  created_at: string;
}

/** La salida de `validate(result)`. */
export interface ValidationResult {
  is_valid: boolean;
  confidence: number;
  errors: string[];
  warnings: string[];
  metadata: Record<string, unknown>;
}

/**
 * Base abstracta para motores de razonamiento.
 *
 * Las capas de especialización pueden sustituir una implementación de
 * dominio; la SEMILLA sólo trae el DefaultReasoningEngine genérico.
 */
export abstract class ReasoningEngine {
  abstract readonly name: string;

  /** Rompe una tarea en sub-pasos ordenados. */
  abstract decompose(task: string): Promise<Decomposition>;

  /** Convierte una descomposición en un Plan ejecutable. */
  abstract plan(decomposition: Decomposition): Promise<Plan>;

  /** Ordena ítems por prioridad. */
  abstract prioritize(items: PriorityItem[]): Promise<Prioritization>;

  /** Valida un resultado contra las reglas del motor. */
  abstract validate(result: unknown): Promise<ValidationResult>;
}
