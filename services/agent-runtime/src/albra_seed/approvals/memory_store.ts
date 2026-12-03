/**
 * InMemoryApprovalStore — store HITL volátil (default del birth contract).
 */

import type { ApprovalRequest, ApprovalStatus } from "../core/types.ts";
import type { ApprovalStore } from "./types.ts";

export class InMemoryApprovalStore implements ApprovalStore {
  readonly storage_scope = "memory" as const;
  private requests = new Map<string, ApprovalRequest>();

  async save(request: ApprovalRequest): Promise<void> {
    this.requests.set(request.id, { ...request });
  }

  async update(request: ApprovalRequest): Promise<void> {
    this.requests.set(request.id, { ...request });
  }

  async get(id: string): Promise<ApprovalRequest | null> {
    const request = this.requests.get(id);
    return request ? { ...request } : null;
  }

  async list_by_status(status?: ApprovalStatus, org_id?: string): Promise<ApprovalRequest[]> {
    let result = [...this.requests.values()];
    if (status) result = result.filter((r) => r.status === status);
    if (org_id) result = result.filter((r) => r.org_id === org_id);
    return result
      .map((r) => ({ ...r }))
      .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  }
}
