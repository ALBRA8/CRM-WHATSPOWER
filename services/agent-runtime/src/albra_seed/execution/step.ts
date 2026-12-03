/**
 * TraceStep — una entrada de fase dentro de una traza de ejecución.
 *
 * Espejo Node de `execution/step.py`. Cada paso registra la fase, timings,
 * inputs/outputs, las tool/provider calls emitidos durante la fase, las
 * decisiones de las capas de política/firewall, errores y warnings
 * producidos y los identificadores de evidencia capturados. Es serializable
 * a JSON para auditoría / replay.
 *
 * NOTA: es un TraceStep distinto del de core/types.ts (que usa
 * execution/trace.ts); no se toca trace.ts.
 */

function utc_now(): string {
  return new Date().toISOString();
}

export interface TraceStepOptions {
  started_at?: string;
  inputs?: Record<string, unknown>;
}

export interface TraceStepFinishOptions {
  outputs?: Record<string, unknown>;
  /** success | failure | timeout | skipped | blocked (str libre en Python). */
  status?: string;
  errors?: string[];
  warnings?: string[];
}

/** Una entrada de fase en una traza de ejecución. */
export class TraceStep {
  phase: string;
  started_at: string;
  finished_at: string | null = null;
  duration_ms = 0.0;

  inputs: Record<string, unknown> = {};
  outputs: Record<string, unknown> = {};

  tool_calls: Record<string, unknown>[] = [];
  provider_calls: Record<string, unknown>[] = [];
  decisions: Record<string, unknown>[] = [];

  errors: string[] = [];
  warnings: string[] = [];

  evidence_ids: string[] = [];

  status = "success";

  constructor(phase: string, opts: TraceStepOptions = {}) {
    this.phase = phase;
    this.started_at = opts.started_at ?? utc_now();
    if (opts.inputs) this.inputs = { ...opts.inputs };
  }

  /** Helper de construcción: abre un paso con inputs y started_at fresco. */
  static start(phase: string, opts: { inputs?: Record<string, unknown> } = {}): TraceStep {
    return new TraceStep(phase, { inputs: opts.inputs, started_at: utc_now() });
  }

  /** Cierra el paso: fija finished_at, duration_ms, outputs y status. */
  finish(opts: TraceStepFinishOptions = {}): this {
    this.finished_at = utc_now();
    if (this.started_at !== null && this.finished_at !== null) {
      const delta_s =
        (new Date(this.finished_at).getTime() - new Date(this.started_at).getTime()) / 1000.0;
      this.duration_ms = delta_s * 1000.0;
    }
    if (opts.outputs !== undefined) {
      this.outputs = { ...opts.outputs };
    }
    this.status = opts.status ?? "success";
    if (opts.errors !== undefined) {
      this.errors = [...opts.errors];
    }
    if (opts.warnings !== undefined) {
      this.warnings = [...opts.warnings];
    }
    return this;
  }

  // ------------------------------------------------------------------
  // Helpers de mutación
  // ------------------------------------------------------------------

  add_tool_call(tool_name: string, info: Record<string, unknown> = {}): void {
    const rec: Record<string, unknown> = { tool: tool_name, ...info };
    this.tool_calls.push(rec);
  }

  add_provider_call(provider_name: string, info: Record<string, unknown> = {}): void {
    const rec: Record<string, unknown> = { provider: provider_name, ...info };
    this.provider_calls.push(rec);
  }

  add_decision(decision: string, info: Record<string, unknown> = {}): void {
    const rec: Record<string, unknown> = { decision, ...info };
    this.decisions.push(rec);
  }

  add_error(error: string): void {
    this.errors.push(error);
  }

  add_warning(warning: string): void {
    this.warnings.push(warning);
  }

  /** Añade evidencia sin duplicados; vacío se ignora. */
  add_evidence(evidence_id: string): void {
    if (evidence_id && !this.evidence_ids.includes(evidence_id)) {
      this.evidence_ids.push(evidence_id);
    }
  }

  // ------------------------------------------------------------------
  // Serialización
  // ------------------------------------------------------------------

  /** Serialización JSON plana (espejo de model_dump(mode="json")). */
  to_dict(): Record<string, unknown> {
    return {
      phase: this.phase,
      started_at: this.started_at,
      finished_at: this.finished_at,
      duration_ms: this.duration_ms,
      inputs: { ...this.inputs },
      outputs: { ...this.outputs },
      tool_calls: this.tool_calls.map((c) => ({ ...c })),
      provider_calls: this.provider_calls.map((c) => ({ ...c })),
      decisions: this.decisions.map((c) => ({ ...c })),
      errors: [...this.errors],
      warnings: [...this.warnings],
      evidence_ids: [...this.evidence_ids],
      status: this.status,
    };
  }
}
