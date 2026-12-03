/**
 * SkillContract — modelo formal de una skill (espejo de skills/contract.py).
 *
 * Una `Skill` describe un procedimiento de forma declarativa. El
 * `SkillContract` añade:
 *   - schemas JSON explícitos de entrada/salida
 *   - permisos requeridos (se suman a la lista base `permissions`)
 *   - lista de tests (referenciados por id)
 *   - criterios de aceptación (descripciones textuales)
 *
 * Las skills registradas en el SkillRegistry DEBEN estar envueltas en un
 * SkillContract para que el SkillValidator pueda validar entradas, salidas,
 * permisos y tests. La SEMILLA no registra skills: lo hacen las capas de
 * especialización sin tocar el núcleo.
 */

import { new_id } from "../core/types.ts";

export type SkillRiskLevel = "low" | "medium" | "high" | "critical";

export interface SkillContractInit {
  skill_id?: string;
  name: string;
  version?: string;
  objective: string;
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  permissions?: string[];
  dependencies?: string[];
  risk_level?: SkillRiskLevel;
  evidence_required?: boolean;
  tests?: string[];
  acceptance_criteria?: string[];
  max_duration_seconds?: number;
  is_idempotent?: boolean;
}

export class SkillContract {
  readonly skill_id: string;
  readonly name: string;
  version: string;
  readonly objective: string;
  readonly input_schema: Record<string, unknown>;
  readonly output_schema: Record<string, unknown>;
  readonly permissions: string[];
  readonly dependencies: string[];
  readonly risk_level: SkillRiskLevel;
  readonly evidence_required: boolean;
  readonly tests: string[];
  readonly acceptance_criteria: string[];
  readonly max_duration_seconds: number;
  readonly is_idempotent: boolean;

  constructor(init: SkillContractInit) {
    // Validación estructural mínima — la validación semántica (presencia y
    // valores) vive en el SkillValidator para poder reportar errores con
    // mensajes apropiados en lugar de romper la construcción.
    if (typeof init.input_schema !== "undefined" && (init.input_schema === null || typeof init.input_schema !== "object" || Array.isArray(init.input_schema))) {
      throw new TypeError("input_schema debe ser un objeto");
    }
    if (typeof init.output_schema !== "undefined" && (init.output_schema === null || typeof init.output_schema !== "object" || Array.isArray(init.output_schema))) {
      throw new TypeError("output_schema debe ser un objeto");
    }
    if (!Array.isArray(init.permissions ?? [])) {
      throw new TypeError("permissions debe ser una lista");
    }
    if (!Array.isArray(init.dependencies ?? [])) {
      throw new TypeError("dependencies debe ser una lista");
    }
    if (!Array.isArray(init.tests ?? [])) {
      throw new TypeError("tests debe ser una lista");
    }
    if (!Array.isArray(init.acceptance_criteria ?? [])) {
      throw new TypeError("acceptance_criteria debe ser una lista");
    }

    this.skill_id = init.skill_id ?? new_id("skill");
    this.name = init.name;
    this.version = init.version ?? "1.0.0";
    this.objective = init.objective;
    this.input_schema = init.input_schema ? { ...init.input_schema } : {};
    this.output_schema = init.output_schema ? { ...init.output_schema } : {};
    this.permissions = [...(init.permissions ?? [])];
    this.dependencies = [...(init.dependencies ?? [])];
    this.risk_level = init.risk_level ?? "low";
    this.evidence_required = init.evidence_required ?? false;
    this.tests = [...(init.tests ?? [])];
    this.acceptance_criteria = [...(init.acceptance_criteria ?? [])];
    this.max_duration_seconds = init.max_duration_seconds ?? 120;
    this.is_idempotent = init.is_idempotent ?? false;
  }

  requires_permissions(): string[] {
    return [...this.permissions];
  }

  requires_tools(): string[] {
    return [...this.dependencies];
  }

  to_dict(): Record<string, unknown> {
    return {
      skill_id: this.skill_id,
      name: this.name,
      version: this.version,
      objective: this.objective,
      input_schema: { ...this.input_schema },
      output_schema: { ...this.output_schema },
      permissions: [...this.permissions],
      dependencies: [...this.dependencies],
      risk_level: this.risk_level,
      evidence_required: this.evidence_required,
      tests: [...this.tests],
      acceptance_criteria: [...this.acceptance_criteria],
      max_duration_seconds: this.max_duration_seconds,
      is_idempotent: this.is_idempotent,
    };
  }

  /** Copia con campos actualizados (espejo de model_copy(update=...)). */
  with_updates(update: Partial<SkillContractInit>): SkillContract {
    return new SkillContract({
      skill_id: this.skill_id,
      name: this.name,
      version: this.version,
      objective: this.objective,
      input_schema: this.input_schema,
      output_schema: this.output_schema,
      permissions: this.permissions,
      dependencies: this.dependencies,
      risk_level: this.risk_level,
      evidence_required: this.evidence_required,
      tests: this.tests,
      acceptance_criteria: this.acceptance_criteria,
      max_duration_seconds: this.max_duration_seconds,
      is_idempotent: this.is_idempotent,
      ...update,
    });
  }
}
