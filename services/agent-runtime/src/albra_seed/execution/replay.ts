/**
 * TraceReplay — verificación y resumen de trazas (fase 1 honesta).
 *
 * verify(): la secuencia de pasos debe ser continua (1..n). Un replay real
 * de efectos externos llega en fase 2 junto al dispatch ledger durable.
 */

import { IntegrityError } from "../core/errors.ts";
import type { ExecutionTrace } from "./trace.ts";

export interface ReplaySummary {
  valid: boolean;
  total_steps: number;
  phases: string[];
  errors: { seq: number; code: string; message: string }[];
}

export class TraceReplay {
  static verify(trace: ExecutionTrace): ReplaySummary {
    for (let i = 0; i < trace.steps.length; i++) {
      const step = trace.steps[i]!;
      if (step.seq !== i + 1) {
        throw new IntegrityError("traza con secuencia rota", {
          expected: i + 1,
          found: step.seq,
        });
      }
    }
    return {
      valid: true,
      total_steps: trace.steps.length,
      phases: trace.phases(),
      errors: trace.steps
        .filter((s) => s.error)
        .map((s) => ({ seq: s.seq, code: s.error?.code ?? "error", message: s.error?.message ?? "" })),
    };
  }
}
