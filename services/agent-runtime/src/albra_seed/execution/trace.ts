/**
 * ExecutionTrace + TraceStep — traza paso a paso de una ejecución.
 */

import { randomUUID } from "node:crypto";

import type { TraceStep } from "../core/types.ts";

export class ExecutionTrace {
  readonly execution_id: string;
  readonly correlation_id: string;
  readonly steps: TraceStep[] = [];
  readonly started_at: string;
  principal_subject: string | null = null;
  org_id: string | null = null;

  constructor(execution_id?: string, correlation_id?: string) {
    this.execution_id = execution_id ?? randomUUID();
    this.correlation_id = correlation_id ?? this.execution_id;
    this.started_at = new Date().toISOString();
  }

  /** Abre un paso (input opcional). Devuelve el step para cerrarlo luego. */
  open_step(phase: string, input?: unknown): TraceStep {
    const step: TraceStep = {
      seq: this.steps.length + 1,
      phase,
      started_at: new Date().toISOString(),
      duration_ms: null,
      input,
      output: null,
      error: null,
    };
    this.steps.push(step);
    return step;
  }

  /** Cierra un paso con output y/o error. */
  close_step(step: TraceStep, output?: unknown, error?: unknown): void {
    step.duration_ms = Date.now() - new Date(step.started_at).getTime();
    if (output !== undefined) step.output = output;
    if (error) {
      step.error = {
        code: (error as { code?: string }).code ?? "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Utilidad: mide un bloque asíncrono como paso de traza. */
  async step<T>(phase: string, input: unknown, fn: () => Promise<T>): Promise<T> {
    const step = this.open_step(phase, input);
    try {
      const value = await fn();
      this.close_step(step, value);
      return value;
    } catch (error) {
      this.close_step(step, undefined, error);
      throw error;
    }
  }

  phases(): string[] {
    return this.steps.map((s) => s.phase);
  }

  to_summary(): {
    execution_id: string;
    correlation_id: string;
    total_steps: number;
    phases: string[];
    errors: number;
    started_at: string;
  } {
    return {
      execution_id: this.execution_id,
      correlation_id: this.correlation_id,
      total_steps: this.steps.length,
      phases: this.phases(),
      errors: this.steps.filter((s) => s.error).length,
      started_at: this.started_at,
    };
  }
}
