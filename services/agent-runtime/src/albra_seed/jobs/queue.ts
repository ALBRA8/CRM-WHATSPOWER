/**
 * JobQueue — interfaz + InMemoryJobQueue.
 *
 * Espejo Node de `albra_seed/jobs/queue.py`. La interfaz es
 * intencionalmente mínima:
 *
 *   enqueue(job)       -> agrega al conjunto pendiente
 *   dequeue()          -> saca el próximo job pendiente (FIFO)
 *   peek()             -> mira el próximo sin sacarlo
 *   update(job)        -> upsert de un job existente por id
 *   get(id)            -> busca por id
 *   list(status?)      -> lista jobs (filtro opcional por status)
 *   remove(id)         -> borra por id
 *   count_pending()    -> # pendientes aún en la cola
 *
 * Node es single-threaded: no se necesitan locks (a diferencia del
 * `threading.Lock` de Python); la atomicidad la da el event loop.
 */

import { Job, type JobStatus } from "./job.ts";

export interface JobQueue {
  enqueue(job: Job): void;
  dequeue(): Job | null;
  peek(): Job | null;
  update(job: Job): void;
  get(job_id: string): Job | null;
  list(status?: JobStatus | null): Job[];
  remove(job_id: string): boolean;
  count_pending(): number;
}

/** FIFO en memoria + índice de búsqueda. Deque con índice de cabeza (O(1)). */
export class InMemoryJobQueue implements JobQueue {
  private pending: string[] = [];
  private head = 0;
  private jobs = new Map<string, Job>();

  private compact(): void {
    if (this.head > 512 && this.head * 2 > this.pending.length) {
      this.pending = this.pending.slice(this.head);
      this.head = 0;
    }
  }

  enqueue(job: Job): void {
    this.jobs.set(job.id, job);
    this.pending.push(job.id);
  }

  dequeue(): Job | null {
    while (this.head < this.pending.length) {
      const jid = this.pending[this.head++];
      this.compact();
      const job = this.jobs.get(jid);
      if (job === undefined || job.status !== "pending") continue;
      return job;
    }
    return null;
  }

  peek(): Job | null {
    for (let i = this.head; i < this.pending.length; i++) {
      const job = this.jobs.get(this.pending[i]);
      if (job && job.status === "pending") return job;
    }
    return null;
  }

  update(job: Job): void {
    this.jobs.set(job.id, job);
  }

  get(job_id: string): Job | null {
    return this.jobs.get(job_id) ?? null;
  }

  list(status?: JobStatus | null): Job[] {
    const jobs = [...this.jobs.values()];
    if (status === undefined || status === null) return jobs;
    return jobs.filter((j) => j.status === status);
  }

  remove(job_id: string): boolean {
    const existed = this.jobs.delete(job_id);
    if (existed) {
      const idx = this.pending.indexOf(job_id, this.head);
      if (idx >= 0) {
        this.pending.splice(idx, 1);
        this.compact();
      }
    }
    return existed;
  }

  count_pending(): number {
    // Jobs aún en la cola pendiente (no dequeued) cuyo status sigue PENDING.
    let n = 0;
    for (let i = this.head; i < this.pending.length; i++) {
      const job = this.jobs.get(this.pending[i]);
      if (job && job.status === "pending") n++;
    }
    return n;
  }
}
