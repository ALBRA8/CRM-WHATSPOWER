/**
 * ApprovalEngine — motor HITL.
 *
 * - request(): crea + persiste una solicitud pendiente.
 * - decide(): transición pending -> approved/rejected (idempotencia dura:
 *   una solicitud decidida NO se puede decidir otra vez).
 * - wait(): Promise que se resuelve al decidir (waiters nativos de Node).
 * - Expiración: get() marca expired si venció.
 */

import type { ApprovalRequest, ApprovalStatus } from "../core/types.ts";
import { NotFoundError, ValidationError } from "../core/errors.ts";
import { BaseComponent } from "../core/base.ts";
import { create_approval_request, type CreateApprovalInput } from "./request.ts";
import type { ApprovalStore } from "./types.ts";

export interface ApprovalEngineOptions {
  default_ttl_ms?: number;
}

interface Waiter {
  resolve: (request: ApprovalRequest) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export class ApprovalEngine extends BaseComponent {
  readonly name = "approval_engine";
  readonly store: ApprovalStore;
  private readonly default_ttl_ms: number;
  private waiters = new Map<string, Waiter>();

  constructor(store?: ApprovalStore, opts?: ApprovalEngineOptions) {
    super();
    this.store = store ?? {
      storage_scope: "memory",
      save: async () => undefined,
      update: async () => undefined,
      get: async () => null,
      list_by_status: async () => [],
    };
    this.default_ttl_ms = opts?.default_ttl_ms ?? 3600000;
  }

  /** Crea una solicitud pendiente (persistida antes de devolver). */
  async request(input: CreateApprovalInput): Promise<ApprovalRequest> {
    const request = create_approval_request({
      ...input,
      ttl_ms: input.ttl_ms ?? this.default_ttl_ms,
    });
    await this.store.save(request);
    return request;
  }

  /** Lee una solicitud; marca expired si venció y sigue pending. */
  async get(id: string): Promise<ApprovalRequest | null> {
    const request = await this.store.get(id);
    if (!request) return null;
    if (request.status === "pending" && new Date(request.expires_at).getTime() <= Date.now()) {
      request.status = "expired";
      await this.store.update(request);
      this.release_waiter(id);
    }
    return request;
  }

  /** Decide una solicitud pendiente. Re-decidir lanza ValidationError. */
  async decide(
    id: string,
    decision: { decision: "approved" | "rejected"; decided_by: string; reason?: string },
  ): Promise<ApprovalRequest> {
    const request = await this.get(id);
    if (!request) throw new NotFoundError("aprobación no encontrada", { id });
    if (request.status !== "pending") {
      throw new ValidationError(
        `la aprobación ya está decidida (status=${request.status})`,
        { id, status: request.status },
      );
    }
    request.status = decision.decision;
    request.decided_by = decision.decided_by;
    request.decided_at = new Date().toISOString();
    request.decision_reason = decision.reason ?? null;
    await this.store.update(request);

    const waiter = this.waiters.get(id);
    if (waiter) {
      if (waiter.timer) clearTimeout(waiter.timer);
      this.waiters.delete(id);
      waiter.resolve({ ...request });
    }
    return request;
  }

  /**
   * Espera la decisión (HITL nativo con Promises). Timeout => ApprovalTimeout.
   * Si ya está decidida, resuelve inmediatamente.
   */
  async wait(id: string, timeout_ms = 60000): Promise<ApprovalRequest> {
    const current = await this.get(id);
    if (!current) throw new NotFoundError("aprobación no encontrada", { id });
    if (current.status !== "pending") return current;

    return new Promise<ApprovalRequest>((resolve, reject) => {
      const timer =
        timeout_ms > 0
          ? setTimeout(() => {
              this.waiters.delete(id);
              reject(
                Object.assign(
                  new Error(`timeout esperando aprobación ${id} (${timeout_ms}ms)`),
                  { code: "approval_wait_timeout", approval_id: id, timeout_ms },
                ),
              );
            }, timeout_ms)
          : null;
      this.waiters.set(id, { resolve, reject, timer });
    });
  }

  private release_waiter(id: string): void {
    const waiter = this.waiters.get(id);
    if (!waiter) return;
    if (waiter.timer) clearTimeout(waiter.timer);
    this.waiters.delete(id);
    void this.get(id).then((expired) => {
      if (expired) waiter.resolve(expired);
    });
  }

  async list(opts?: { status?: ApprovalStatus; org_id?: string }): Promise<ApprovalRequest[]> {
    return this.store.list_by_status(opts?.status, opts?.org_id);
  }

  async pending(org_id?: string): Promise<ApprovalRequest[]> {
    return this.list({ status: "pending", org_id });
  }

  async health(): Promise<import("../core/types.ts").ComponentHealth> {
    // Sondeo real: request -> decide -> verificar persistencia.
    const probe = await this.request({
      action: "health.approvals.probe",
      actor: "doctor",
      reason: "sondeo de salud del ApprovalEngine",
      ttl_ms: 60000,
    });
    const decided = await this.decide(probe.id, {
      decision: "rejected",
      decided_by: "doctor",
      reason: "sondeo de salud",
    });
    const back = await this.get(probe.id);
    return {
      healthy:
        decided.status === "rejected" &&
        back !== null &&
        back.status === "rejected" &&
        back.decided_by === "doctor",
      implementation_status: "IMPLEMENTED",
    };
  }
}
