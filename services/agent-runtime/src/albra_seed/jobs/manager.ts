/**
 * JobManager — encola, ejecuta, reintenta, cancela y persiste jobs.
 *
 * Espejo Node de `albra_seed/jobs/manager.py`. Envuelve un JobQueue + un
 * JobHistory. La ejecución se delega a handlers asíncronos suministrados
 * por el llamador, indexados por `job.type`. Los reintentos respetan
 * `max_retries` con backoff exponencial.
 *
 * Nota honesta de la plataforma: Python interrumpe el job en vuelo con
 * `asyncio.Task.cancel()`. Node NO cancela promesas: la cancelación se
 * observa en el próximo límite de intento (y un handler cooperativo puede
 * consultar `manager.is_cancelled(id)` dentro de su propio cuerpo).
 */

import { TimeoutError, with_timeout } from "../resilience/index.ts";
import { Job, type JobStatus } from "./job.ts";
import { InMemoryJobQueue, type JobQueue } from "./queue.ts";
import { InMemoryJobHistory, type JobHistory } from "./history.ts";

export type JobHandler = (job: Job) => Promise<unknown>;

export interface JobManagerOptions {
  queue?: JobQueue;
  history?: JobHistory;
  handlers?: Record<string, JobHandler>;
  default_timeout_seconds?: number;
  base_retry_delay_seconds?: number;
  max_retry_delay_seconds?: number;
}

export class JobManager {
  queue: JobQueue;
  history: JobHistory;
  default_timeout_seconds: number;
  base_retry_delay_seconds: number;
  max_retry_delay_seconds: number;
  private handlers: Map<string, JobHandler>;
  private cancelled = new Set<string>();

  constructor(opts?: JobManagerOptions) {
    this.queue = opts?.queue ?? new InMemoryJobQueue();
    this.history = opts?.history ?? new InMemoryJobHistory();
    this.handlers = new Map(Object.entries(opts?.handlers ?? {}));
    this.default_timeout_seconds = opts?.default_timeout_seconds ?? 60.0;
    this.base_retry_delay_seconds = opts?.base_retry_delay_seconds ?? 0.05;
    this.max_retry_delay_seconds = opts?.max_retry_delay_seconds ?? 2.0;
  }

  // ------------------------------------------------------------------
  // Registro de handlers
  // ------------------------------------------------------------------
  register_handler(job_type: string, handler: JobHandler): void {
    this.handlers.set(job_type, handler);
  }

  // ------------------------------------------------------------------
  // Envío + estado
  // ------------------------------------------------------------------
  submit(opts: {
    type: string;
    payload?: Record<string, unknown>;
    max_retries?: number;
    execution_id?: string | null;
  }): Job {
    const job = new Job({
      type: opts.type,
      payload: opts.payload ?? {},
      max_retries: opts.max_retries ?? 0,
      execution_id: opts.execution_id ?? null,
    });
    this.queue.enqueue(job);
    return job;
  }

  status(job_id: string): JobStatus | null {
    const job = this.get(job_id);
    return job ? job.status : null;
  }

  get(job_id: string): Job | null {
    const queued = this.queue.get(job_id);
    if (queued !== null) return queued;
    return this.history.get(job_id);
  }

  /** ¿El job fue marcado para cancelación? (para handlers cooperativos). */
  is_cancelled(job_id: string): boolean {
    return this.cancelled.has(job_id);
  }

  // ------------------------------------------------------------------
  // Ejecución
  // ------------------------------------------------------------------
  /** Dequeue del próximo job pendiente y ejecución. Devuelve el job en
   * estado terminal, o null si la cola está vacía. */
  async run_one(): Promise<Job | null> {
    const job = this.queue.dequeue();
    if (job === null) return null;
    await this.execute_with_retries(job);
    return job;
  }

  /** Drena la cola. Devuelve la cantidad de jobs ejecutados. */
  async run_until_empty(opts?: { max_iterations?: number }): Promise<number> {
    const max = opts?.max_iterations ?? 1000;
    let n = 0;
    for (let i = 0; i < max; i++) {
      const job = await this.run_one();
      if (job === null) break;
      n++;
    }
    return n;
  }

  private async sleep(seconds: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, seconds * 1000)));
  }

  private async execute_with_retries(job: Job): Promise<Job> {
    const handler = this.handlers.get(job.type);
    if (handler === undefined) {
      job.mark_failed(`no handler registered for job type '${job.type}'`);
      this.queue.update(job);
      this.history.record(job);
      return job;
    }

    const attempts = job.max_retries + 1;
    for (;;) {
      if (this.cancelled.has(job.id)) {
        job.mark_cancelled();
        this.queue.update(job);
        this.history.record(job);
        return job;
      }
      job.mark_running();
      this.queue.update(job);
      try {
        const result = await with_timeout(
          handler(job),
          this.default_timeout_seconds * 1000,
          `job ${job.id}`,
        );
        job.mark_succeeded(result);
        this.queue.update(job);
        this.history.record(job);
        return job;
      } catch (error) {
        if (error instanceof TimeoutError) {
          job.mark_timeout();
        } else {
          job.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
          job.status = "failed";
          job.finished_at = null; // aún no terminal: puede reintentar
        }
      }

      const attempts_left = attempts - (job.retries + 1);
      if (attempts_left <= 0) {
        // Fallo final — registrar terminal.
        if (job.status === "failed") {
          job.finished_at = job.finished_at ?? job.last_attempt_at;
        }
        this.queue.update(job);
        this.history.record(job);
        return job;
      }

      job.increment_retry();
      job.status = "pending"; // re-encolar para reintento
      this.queue.update(job);
      const backoff = Math.min(
        this.base_retry_delay_seconds * 2 ** (job.retries - 1),
        this.max_retry_delay_seconds,
      );
      await this.sleep(backoff);
    }
  }

  // ------------------------------------------------------------------
  // Cancelación
  // ------------------------------------------------------------------
  /** Marca un job encolado/en vuelo para cancelación. La transición real
   * ocurre en la siguiente iteración del ejecutor. */
  cancel(job_id: string): boolean {
    const job = this.queue.get(job_id);
    if (job === null) return false;
    if (job.is_terminal) return false;
    this.cancelled.add(job_id);
    return true;
  }

  // ------------------------------------------------------------------
  // Introspección
  // ------------------------------------------------------------------
  pending_count(): number {
    return this.queue.count_pending();
  }
}
