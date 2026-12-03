/**
 * SkillExecutor — ejecuta una skill registrada por id (espejo de
 * skills/executor.py).
 *
 * Envuelve la ejecución con:
 *   - chequeo de estado (la skill debe estar ACTIVE)
 *   - chequeo de permisos (el llamador debe poseer TODOS los permisos)
 *   - validación de entrada contra el input_schema (SkillValidator)
 *   - timeout duro del handler
 *   - captura de traza (adjunta al output y al RunContext.outputs)
 *   - hook de evidencia (callback opcional)
 *   - registro best-effort en el SkillEvolutionManager (GAP-4)
 *
 * Las skills son procedurales: se ejecutan pasando argumentos a un handler
 * registrado junto al contrato. La SEMILLA no trae handlers: los registran
 * las capas de especialización.
 */

import { new_id } from "../core/types.ts";
import type { RunContext } from "../core/types.ts";
import type { SkillContract } from "./contract.ts";
import { SkillLifecycle } from "./lifecycle.ts";
import { SkillValidator } from "./validator.ts";

export type SkillHandler = (
  args: Record<string, unknown>,
  context: RunContext | null,
) => Promise<Record<string, unknown>>;

export interface SkillExecutionTrace {
  skill_id: string;
  skill_name: string;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  timed_out: boolean;
  errors: string[];
  permission_checked: boolean;
  input_validated: boolean;
}

export function trace_to_dict(t: SkillExecutionTrace): Record<string, unknown> {
  return {
    skill_id: t.skill_id,
    skill_name: t.skill_name,
    started_at: t.started_at,
    finished_at: t.finished_at,
    duration_ms: t.duration_ms,
    timed_out: t.timed_out,
    errors: [...t.errors],
    permission_checked: t.permission_checked,
    input_validated: t.input_validated,
  };
}

/** Resultado universal de ejecución (espejo del ToolResult Python). */
export interface SkillToolResult {
  call_id: string;
  success: boolean;
  output: Record<string, unknown> | null;
  error: string | null;
  duration_ms: number | null;
}

function tool_result(
  success: boolean,
  output: Record<string, unknown> | null,
  error: string | null,
): SkillToolResult {
  return { call_id: new_id("skillcall"), success, output, error, duration_ms: null };
}

export type SkillEvidenceSink = (
  result: SkillToolResult,
  trace: SkillExecutionTrace,
  contract: SkillContract,
  context: RunContext | null,
) => Promise<void> | void;

export interface SkillEvolutionRecorder {
  record_execution(
    skill_id: string,
    success: boolean,
    duration_ms: number,
    error?: string | null,
  ): Promise<unknown> | unknown;
}

export class SkillNotActiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillNotActiveError";
  }
}

export class SkillPermissionDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillPermissionDeniedError";
  }
}

export class SkillValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillValidationError";
  }
}

export class SkillTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillTimeoutError";
  }
}

export interface SkillExecutorDeps {
  validator?: SkillValidator;
  lifecycle?: SkillLifecycle;
  evidence_sink?: SkillEvidenceSink | null;
  /** Gestor de evolución opcional (GAP-4). Un manager ausente o roto
   * NUNCA rompe la ejecución real de la skill. */
  evolution_manager?: SkillEvolutionRecorder | null;
}

export class SkillExecutor {
  private readonly validator: SkillValidator;
  private readonly lifecycle: SkillLifecycle;
  private readonly evidence_sink: SkillEvidenceSink | null;
  private readonly evolution_manager: SkillEvolutionRecorder | null;

  constructor(deps: SkillExecutorDeps = {}) {
    this.validator = deps.validator ?? new SkillValidator();
    this.lifecycle = deps.lifecycle ?? new SkillLifecycle();
    this.evidence_sink = deps.evidence_sink ?? null;
    this.evolution_manager = deps.evolution_manager ?? null;
  }

  async execute(
    contract: SkillContract,
    handler: SkillHandler,
    args: Record<string, unknown>,
    opts: {
      caller_permissions?: Iterable<string> | null;
      context?: RunContext | null;
    } = {},
  ): Promise<SkillToolResult> {
    const trace: SkillExecutionTrace = {
      skill_id: contract.skill_id,
      skill_name: contract.name,
      started_at: new Date().toISOString(),
      finished_at: "",
      duration_ms: 0,
      timed_out: false,
      errors: [],
      permission_checked: false,
      input_validated: false,
    };
    const t0 = performance.now();
    const context = opts.context ?? null;

    // --- chequeo de estado ---
    const state = this.lifecycle.state(contract.skill_id);
    if (state !== null && state !== "active") {
      const err = `skill '${contract.name}' is not active (state=${state})`;
      trace.errors.push(err);
      return tool_result(false, { _trace: trace_to_dict(trace) }, err);
    }

    // --- chequeo de permisos ---
    const caller_permissions = new Set(opts.caller_permissions ?? []);
    const required_permissions = new Set(contract.permissions);
    if (required_permissions.size > 0) {
      const missing = [...required_permissions].filter((p) => !caller_permissions.has(p)).sort();
      if (missing.length > 0) {
        const err = `permission denied: missing ${JSON.stringify(missing)}`;
        trace.errors.push(err);
        return tool_result(
          false,
          { _trace: trace_to_dict(trace), missing_permissions: missing },
          err,
        );
      }
    }
    trace.permission_checked = true;

    // --- validación de entrada ---
    const vres = this.validator.validate_input(contract, args);
    if (!vres.valid) {
      const err = `invalid input: ${JSON.stringify(vres.errors)}`;
      trace.errors.push(err);
      return tool_result(false, { _trace: trace_to_dict(trace) }, err);
    }
    trace.input_validated = true;

    // --- ejecución con timeout duro ---
    let output: Record<string, unknown>;
    try {
      output = await this.run_with_timeout(handler(args, context), contract.max_duration_seconds, trace);
    } catch (exc) {
      if (exc instanceof SkillTimeoutError) {
        trace.timed_out = true;
        trace.errors.push(`timeout after ${contract.max_duration_seconds}s`);
      } else {
        trace.errors.push(`handler_error: ${exc instanceof Error ? exc.message : String(exc)}`);
      }
      const err = trace.errors[trace.errors.length - 1] ?? "handler error";
      const result = tool_result(false, { _trace: trace_to_dict(trace) }, err);
      this.finalize(trace, result, t0, context, contract);
      await this.record_evolution(contract, result, trace);
      return result;
    }

    // --- éxito ---
    const result = tool_result(true, output, null);
    this.finalize(trace, result, t0, context, contract);
    await this.record_evolution(contract, result, trace);
    return result;
  }

  private run_with_timeout(
    p: Promise<Record<string, unknown>>,
    seconds: number,
    trace: SkillExecutionTrace,
  ): Promise<Record<string, unknown>> {
    const timeout_ms = Math.max(0, seconds) * 1000;
    // Sin timeout (0/negativo) la espera es indefinida, como en el original.
    if (timeout_ms <= 0) return p;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout_p = new Promise<Record<string, unknown>>((_, reject) => {
      timer = setTimeout(
        () => reject(new SkillTimeoutError(`timeout after ${seconds}s`)),
        timeout_ms,
      );
    });
    return Promise.race([p, timeout_p]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  private async record_evolution(
    contract: SkillContract,
    result: SkillToolResult,
    trace: SkillExecutionTrace,
  ): Promise<void> {
    /** Best-effort: notifica al SkillEvolutionManager opcional (GAP-4).
     * Un manager ausente o roto NUNCA rompe la ejecución real. */
    try {
      const mgr = this.evolution_manager;
      if (mgr === null || typeof mgr.record_execution !== "function") return;
      await mgr.record_execution(
        contract.skill_id,
        Boolean(result.success),
        Number(trace.duration_ms),
        trace.errors.length > 0 ? trace.errors[trace.errors.length - 1] : null,
      );
    } catch {
      // La métrica de evolución jamás rompe la ejecución real.
    }
  }

  private finalize(
    trace: SkillExecutionTrace,
    result: SkillToolResult,
    t0: number,
    context: RunContext | null,
    contract: SkillContract,
  ): void {
    trace.finished_at = new Date().toISOString();
    trace.duration_ms = performance.now() - t0;
    // Adjunta la traza al output (SkillToolResult no tiene campo metadata).
    const existing = result.output;
    result.output = existing === null
      ? { _trace: trace_to_dict(trace) }
      : { ...existing, _trace: trace_to_dict(trace) };
    result.duration_ms = trace.duration_ms;

    if (context !== null) {
      const bucket = context.outputs as Record<string, unknown>;
      const traces = Array.isArray(bucket.skill_traces)
        ? (bucket.skill_traces as unknown[])
        : [];
      traces.push(trace_to_dict(trace));
      bucket.skill_traces = traces;
    }

    if (this.evidence_sink !== null && contract.evidence_required && result.success) {
      // Fire-and-forget: el sink de evidencia jamás rompe la ejecución.
      try {
        void Promise.resolve(this.evidence_sink(result, trace, contract, context)).catch(() => {});
      } catch {
        // ignorado deliberadamente
      }
    }
  }
}
