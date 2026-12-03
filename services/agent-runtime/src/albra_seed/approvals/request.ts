/**
 * ApprovalRequest + ApprovalEvidence + fábrica de solicitudes HITL.
 */

import { randomUUID } from "node:crypto";

import type { ApprovalEvidence, ApprovalRequest } from "../core/types.ts";

export type { ApprovalEvidence };

export interface CreateApprovalInput {
  action: string;
  actor: string;
  org_id?: string;
  reason: string;
  risk?: "low" | "medium" | "high";
  ttl_ms?: number;
  evidence?: ApprovalEvidence;
}

export function create_approval_request(input: CreateApprovalInput): ApprovalRequest {
  const now = Date.now();
  return {
    id: randomUUID(),
    action: input.action,
    actor: input.actor,
    org_id: input.org_id ?? "",
    reason: input.reason,
    risk: input.risk ?? "medium",
    status: "pending",
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + (input.ttl_ms ?? 3600000)).toISOString(),
    evidence: input.evidence,
    decided_by: null,
    decided_at: null,
    decision_reason: null,
  };
}
