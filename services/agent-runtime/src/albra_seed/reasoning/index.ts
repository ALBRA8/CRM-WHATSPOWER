/**
 * Reasoning subpackage — motor de razonamiento genérico sin dominio
 * (espejo de reasoning/__init__.py).
 */

export {
  ReasoningEngine,
  new_decomposed_step,
  new_decomposition,
  new_plan,
  new_plan_step,
  type Decomposition,
  type DecomposedStep,
  type Plan,
  type PlanStep,
  type Prioritization,
  type PriorityItem,
  type ValidationResult,
} from "./engine.ts";
export { DefaultReasoningEngine, parse_steps } from "./default.ts";
export { Planner, CANONICAL_PLAN_SKELETON, type ExtraStep } from "./planner.ts";
export { PromptManager, BUILTIN_TEMPLATES } from "./prompts.ts";
