/**
 * Contratos con esquemas Zod — el equivalente de pydantic en la semilla Node.
 *
 * Toda frontera externa (HTTP, stores, eventos) valida contra un Contract
 * registrado en el ContractRegistry. Violación => ContractViolationError con
 * envelope del catálogo congelado.
 */

import { z, type ZodType, type ZodTypeDef } from "zod";

import { ContractViolationError } from "../core/errors.ts";

export interface ContractParseSuccess<T> {
  ok: true;
  value: T;
}

export interface ContractParseFailure {
  ok: false;
  issues: { path: string; message: string }[];
}

export class Contract<T> {
  readonly name: string;
  readonly schema: ZodType<T, ZodTypeDef, any>;
  readonly version: string;

  constructor(name: string, schema: ZodType<T, ZodTypeDef, any>, version = "1.0.0") {
    this.name = name;
    this.schema = schema;
    this.version = version;
  }

  /** Parse estricto: lanza ContractViolationError con los issues. */
  parse(input: unknown): T {
    const result = this.schema.safeParse(input);
    if (!result.success) {
      const issues = result.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      }));
      throw new ContractViolationError(`contrato ${this.name} violado`, issues);
    }
    return result.data;
  }

  safe_parse(input: unknown): ContractParseSuccess<T> | ContractParseFailure {
    const result = this.schema.safeParse(input);
    if (result.success) return { ok: true, value: result.data };
    return {
      ok: false,
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
      })),
    };
  }

  describe(): { name: string; version: string } {
    return { name: this.name, version: this.version };
  }
}

/** Helper declarativo: new Contract("x", z.object({...})) */
export function define_contract<T>(
  name: string,
  schema: ZodType<T, ZodTypeDef, any>,
  version?: string,
): Contract<T> {
  return new Contract(name, schema, version);
}

/** Contrato base de esquema vacío (exportado para el checker de ADN). */
export const empty_object_schema = z.object({}).strict();
