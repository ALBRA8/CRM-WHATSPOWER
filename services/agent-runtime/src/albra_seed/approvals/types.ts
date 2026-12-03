/**
 * ApprovalStore — interfaz de persistencia de aprobaciones HITL.
 * In-memory (default) y SQLite (durable, con schema version).
 */

import type { ApprovalRequest, ApprovalStatus } from "../core/types.ts";

export interface ApprovalStore {
  save(request: ApprovalRequest): Promise<void>;
  get(id: string): Promise<ApprovalRequest | null>;
  list_by_status(status?: ApprovalStatus, org_id?: string): Promise<ApprovalRequest[]>;
  update(request: ApprovalRequest): Promise<void>;
  /** "memory" | "sqlite" — se reporta tal cual en la API de pendientes. */
  readonly storage_scope: "memory" | "sqlite";
}
