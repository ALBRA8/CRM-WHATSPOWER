/**
 * WorkflowStep — un nodo individual de un WorkflowGraph.
 *
 * Espejo Node de `albra_seed/workflows/step.py`. Un step tiene id, name,
 * un tipo (action/tool/skill/decision/handoff/wait/hitl), inputs/outputs
 * declarados como diccionarios libres, dependencias (otros ids de step que
 * deben correr primero), una política de reintento opcional, un timeout, y
 * banderas HITL (Human-In-The-Loop) y de evidencia.
 */

export const WORKFLOW_STEP_TYPES = [
  "action",
  "tool",
  "skill",
  "decision",
  "handoff",
  "wait",
  "hitl", // interrupt + espera de input humano
] as const;

export type WorkflowStepType = (typeof WORKFLOW_STEP_TYPES)[number];

export type WorkflowRiskLevel = "low" | "medium" | "high";

/** Política de reintento por step (se compone con resilience/). */
export interface RetryPolicy {
  max_retries: number;
  base_delay_seconds: number;
  max_delay_seconds: number;
  /** Subcadenas de error que reintentan; vacío = cualquiera. */
  retry_on: string[];
}

/** Rama condicional: `condition` nulo = siempre; `target`/`to` = destino. */
export interface WorkflowBranch {
  condition?: Record<string, unknown> | null;
  target?: string;
  to?: string;
}

export interface WorkflowStepData {
  id: string;
  name: string;
  type: WorkflowStepType;
  description: string;
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
  dependencies: string[];
  retry_policy: RetryPolicy;
  timeout_seconds: number;
  hitl_required: boolean;
  evidence_required: boolean;
  risk_level: WorkflowRiskLevel;
  permissions: string[];
  branches: WorkflowBranch[];
}

const DEFAULT_RETRY_POLICY: RetryPolicy = {
  max_retries: 0,
  base_delay_seconds: 0.1,
  max_delay_seconds: 5.0,
  retry_on: [],
};

/**
 * Normaliza un step crudo aplicando los defaults (el rol de los defaults
 * pydantic del original). No lanza por campos extra: se conservan fuera
 * del tipo estructural.
 */
export function normalize_step(
  raw: Partial<WorkflowStepData> & { id?: string; name?: string },
): WorkflowStepData {
  if (!raw.id && !raw.name) {
    throw new TypeError("el step no tiene id ni name");
  }
  const id = raw.id ?? (raw.name as string);
  const type = WORKFLOW_STEP_TYPES.includes(raw.type as WorkflowStepType)
    ? (raw.type as WorkflowStepType)
    : "action";
  const risk = ["low", "medium", "high"].includes(raw.risk_level as string)
    ? (raw.risk_level as WorkflowRiskLevel)
    : "low";
  return {
    id,
    name: raw.name ?? id,
    type,
    description: raw.description ?? "",
    inputs: raw.inputs ?? {},
    outputs: raw.outputs ?? {},
    dependencies: raw.dependencies ?? [],
    retry_policy: {
      ...DEFAULT_RETRY_POLICY,
      ...(raw.retry_policy ?? {}),
    },
    timeout_seconds: raw.timeout_seconds ?? 30.0,
    hitl_required: raw.hitl_required ?? false,
    evidence_required: raw.evidence_required ?? false,
    risk_level: risk,
    permissions: raw.permissions ?? [],
    branches: raw.branches ?? [],
  };
}

export function step_is_decision(step: WorkflowStepData): boolean {
  return step.type === "decision" || step.branches.length > 0;
}
