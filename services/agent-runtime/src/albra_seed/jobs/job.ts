/**
 * Job — unidad de trabajo asíncrona enviada por workflows o llamadores.
 *
 * Espejo Node de `albra_seed/jobs/job.py`. Ciclo de vida bien definido:
 *
 *     PENDING → RUNNING → SUCCEEDED | FAILED | CANCELLED | TIMEOUT
 *
 * Los reintentos incrementan `retries` (tope `max_retries`). En la
 * transición terminal se sella `finished_at`. El `execution_id` opcional
 * ata el job a la traza del ExecutionRunner que lo ejecutó.
 */

import { new_id } from "../core/types.ts";

export const JOB_STATUSES = [
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "timeout",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export const TERMINAL_JOB_STATUSES = [
  "succeeded",
  "failed",
  "cancelled",
  "timeout",
] as const;

/** Datos serializables de un job (lo que persiste el store). */
export interface JobData {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  retries: number;
  max_retries: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  last_attempt_at: string | null;
  result: unknown;
  error: string | null;
  execution_id: string | null;
  metadata: Record<string, unknown>;
}

export class Job {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  retries: number;
  max_retries: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  last_attempt_at: string | null;
  result: unknown;
  error: string | null;
  execution_id: string | null;
  metadata: Record<string, unknown>;

  constructor(data?: Partial<JobData>) {
    this.id = data?.id ?? new_id("job");
    this.type = data?.type ?? "generic";
    this.payload = data?.payload ?? {};
    this.status = data?.status ?? "pending";
    this.retries = data?.retries ?? 0;
    this.max_retries = data?.max_retries ?? 0;
    this.created_at = data?.created_at ?? new Date().toISOString();
    this.started_at = data?.started_at ?? null;
    this.finished_at = data?.finished_at ?? null;
    this.last_attempt_at = data?.last_attempt_at ?? null;
    this.result = data?.result ?? null;
    this.error = data?.error ?? null;
    this.execution_id = data?.execution_id ?? null;
    this.metadata = data?.metadata ?? {};
  }

  // ------------------------------------------------------------------
  // Ciclo de vida
  // ------------------------------------------------------------------
  mark_running(): void {
    this.status = "running";
    this.started_at = new Date().toISOString();
    this.last_attempt_at = this.started_at;
  }

  mark_succeeded(result?: unknown): void {
    if (result !== undefined && result !== null) this.result = result;
    this.status = "succeeded";
    this.finished_at = new Date().toISOString();
  }

  mark_failed(error: string): void {
    this.error = error;
    this.status = "failed";
    this.finished_at = new Date().toISOString();
  }

  mark_cancelled(): void {
    this.status = "cancelled";
    this.finished_at = new Date().toISOString();
  }

  mark_timeout(): void {
    this.status = "timeout";
    this.finished_at = new Date().toISOString();
  }

  increment_retry(): number {
    this.retries += 1;
    this.last_attempt_at = new Date().toISOString();
    return this.retries;
  }

  get is_terminal(): boolean {
    return (TERMINAL_JOB_STATUSES as readonly string[]).includes(this.status);
  }

  get can_retry(): boolean {
    return (
      (this.status === "failed" || this.status === "timeout") &&
      this.retries < this.max_retries
    );
  }

  to_dict(): JobData {
    return {
      id: this.id,
      type: this.type,
      payload: this.payload,
      status: this.status,
      retries: this.retries,
      max_retries: this.max_retries,
      created_at: this.created_at,
      started_at: this.started_at,
      finished_at: this.finished_at,
      last_attempt_at: this.last_attempt_at,
      result: this.result,
      error: this.error,
      execution_id: this.execution_id,
      metadata: this.metadata,
    };
  }

  static from_dict(data: JobData): Job {
    return new Job(data);
  }
}
