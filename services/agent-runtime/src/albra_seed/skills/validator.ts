/**
 * SkillValidator — valida contratos de skill antes del registro
 * (espejo de skills/validator.py).
 *
 * Valida:
 *   - forma de los schemas JSON de entrada/salida
 *   - permisos declarados
 *   - lista de tests referenciada
 *   - dependencias (ids de tools) presentes
 *   - acceptance_criteria presentes (advertencia si faltan)
 */

import type { SkillContract } from "./contract.ts";

export interface SkillValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

function result(valid: boolean, errors: string[], warnings: string[]): SkillValidationResult {
  return { valid, errors, warnings };
}

export class SkillValidator {
  known_tool_ids: Set<string>;

  constructor(known_tool_ids?: Iterable<string>) {
    this.known_tool_ids = new Set(known_tool_ids ?? []);
  }

  set_known_tool_ids(tool_ids: Iterable<string>): void {
    this.known_tool_ids = new Set(tool_ids);
  }

  validate(contract: SkillContract): SkillValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    // --- campos base ---
    if (!contract.name) errors.push("name is required");
    if (!contract.objective) errors.push("objective is required");
    if (!contract.version) errors.push("version is required");

    // --- input schema ---
    if (contract.input_schema === null || typeof contract.input_schema !== "object") {
      errors.push("input_schema must be a dict");
    } else if (Object.keys(contract.input_schema).length > 0) {
      const t = (contract.input_schema as Record<string, unknown>).type;
      if (t !== undefined && t !== null && t !== "object") {
        errors.push("input_schema.type must be 'object' if specified");
      }
    }

    // --- output schema ---
    if (contract.output_schema === null || typeof contract.output_schema !== "object") {
      errors.push("output_schema must be a dict");
    } else if (Object.keys(contract.output_schema).length > 0) {
      const t = (contract.output_schema as Record<string, unknown>).type;
      if (t !== undefined && t !== null && t !== "object") {
        errors.push("output_schema.type must be 'object' if specified");
      }
    }

    // --- permisos ---
    if ((contract.risk_level === "high" || contract.risk_level === "critical") && contract.permissions.length === 0) {
      errors.push(
        `high/critical risk skills must declare permissions (risk=${contract.risk_level})`,
      );
    }

    // --- dependencias / tools ---
    if (this.known_tool_ids.size > 0) {
      const missing = contract.dependencies.filter((d) => !this.known_tool_ids.has(d));
      if (missing.length > 0) {
        errors.push(`unknown tool dependencies: ${JSON.stringify(missing)}`);
      }
    }

    // --- tests ---
    if (contract.tests.length === 0) {
      warnings.push("skill has no tests declared");
    }

    // --- criterios de aceptación ---
    if (contract.acceptance_criteria.length === 0) {
      warnings.push("skill has no acceptance_criteria declared");
    }

    // --- idempotencia ---
    if (contract.is_idempotent && contract.max_duration_seconds <= 0) {
      errors.push("idempotent skill must have max_duration_seconds > 0");
    }

    return result(errors.length === 0, errors, warnings);
  }

  validate_input(contract: SkillContract, args: Record<string, unknown>): SkillValidationResult {
    /** Validación runtime: argumentos provistos contra input_schema. */
    const errors: string[] = [];
    const schema = contract.input_schema ?? {};
    const props = (schema.properties ?? {}) as Record<string, { type?: string }>;
    const required = (schema.required ?? []) as string[];
    for (const r of required) {
      if (!(r in args)) errors.push(`missing required input '${r}'`);
    }
    for (const [k, v] of Object.entries(args)) {
      if (k in props) {
        const expected = props[k]?.type;
        if (expected && !matches_type(v, expected)) {
          errors.push(`input '${k}' expected type ${expected}`);
        }
      }
    }
    return result(errors.length === 0, errors, []);
  }
}

export function matches_type(value: unknown, t: string): boolean {
  switch (t) {
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value) && !Number.isNaN(value);
    case "number":
      return typeof value === "number" && !Number.isNaN(value);
    case "boolean":
      return typeof value === "boolean";
    default:
      return true;
  }
}
