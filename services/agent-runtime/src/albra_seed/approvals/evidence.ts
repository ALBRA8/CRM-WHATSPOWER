/**
 * Evidence builder para aprobaciones HITL.
 * Adjunta trazas/inputs/diffs como evidencia auditable de la decisión.
 */

import type { ApprovalEvidence } from "../core/types.ts";

export function build_approval_evidence(
  kind: ApprovalEvidence["kind"],
  payload: unknown,
): ApprovalEvidence {
  return { kind, payload, created_at: new Date().toISOString() };
}

export function evidence_from_trace(trace: {
  execution_id: string;
  steps: unknown[];
}): ApprovalEvidence {
  return build_approval_evidence("trace", {
    execution_id: trace.execution_id,
    step_count: trace.steps.length,
  });
}
