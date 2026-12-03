/**
 * Scheduler — programa tareas futuras (one-shot y recurrentes).
 *
 * Espejo Node de `albra_seed/scheduler/scheduler.py`. El Scheduler es
 * universal: NO conoce dominios. Solo sabe computar el next_run de un
 * Trigger y despachar a un callback asíncrono suministrado por el
 * llamador. La programación persistente (across restarts) se deja a las
 * capas de especialización — el store en memoria basta para tests y el
 * modo CORE_ONLY.
 *
 * Métodos:
 *   schedule(target, when)              — one-shot en instante fijo
 *   schedule_recurring(target, interval) — recurrente cada N segundos
 *   schedule_with_trigger(target, trigger)
 *   cancel(task_id) / disable / enable
 *   list_scheduled() / get / count
 *   tick(now?)                          — despacha vencidas (# despachadas)
 *   start() / stop()                    — control del loop de fondo
 */

import { OneShotTrigger, IntervalTrigger, type Trigger } from "./trigger.ts";
import { ScheduledTask } from "./task.ts";

export type DispatchFn = (task: ScheduledTask) => Promise<unknown>;

export interface SchedulerOptions {
  dispatch_fn?: DispatchFn | null;
  tick_interval_seconds?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class Scheduler {
  private tasks = new Map<string, ScheduledTask>();
  private dispatch_fn: DispatchFn | null;
  tick_interval_seconds: number;
  private running = false;
  private loop_timer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts?: SchedulerOptions) {
    this.dispatch_fn = opts?.dispatch_fn ?? null;
    this.tick_interval_seconds = opts?.tick_interval_seconds ?? 0.5;
  }

  // ------------------------------------------------------------------
  // Programación
  // ------------------------------------------------------------------
  schedule(
    target: string,
    when: Date,
    opts?: { name?: string; target_type?: string; payload?: Record<string, unknown> },
  ): ScheduledTask {
    const trigger = new OneShotTrigger(when);
    const task = new ScheduledTask({
      id: undefined,
      name: opts?.name || `${target}@${when.toISOString()}`,
      target,
      target_type: opts?.target_type ?? "job",
      payload: opts?.payload ?? {},
      trigger,
    });
    task.recompute_next_run();
    this.tasks.set(task.id, task);
    return task;
  }

  schedule_recurring(
    target: string,
    interval_seconds: number,
    opts?: {
      name?: string;
      target_type?: string;
      payload?: Record<string, unknown>;
      start_at?: Date | null;
    },
  ): ScheduledTask {
    const trigger = new IntervalTrigger({
      interval_seconds,
      start_at: opts?.start_at ?? new Date(),
    });
    const task = new ScheduledTask({
      name: opts?.name || `${target}~every${Math.trunc(interval_seconds)}s`,
      target,
      target_type: opts?.target_type ?? "job",
      payload: opts?.payload ?? {},
      trigger,
    });
    task.recompute_next_run();
    this.tasks.set(task.id, task);
    return task;
  }

  schedule_with_trigger(
    target: string,
    trigger: Trigger,
    opts?: { name?: string; target_type?: string; payload?: Record<string, unknown> },
  ): ScheduledTask {
    const task = new ScheduledTask({
      name: opts?.name || target,
      target,
      target_type: opts?.target_type ?? "job",
      payload: opts?.payload ?? {},
      trigger,
    });
    task.recompute_next_run();
    this.tasks.set(task.id, task);
    return task;
  }

  // ------------------------------------------------------------------
  // Cancelación + listado
  // ------------------------------------------------------------------
  cancel(task_id: string): boolean {
    return this.tasks.delete(task_id);
  }

  disable(task_id: string): boolean {
    const task = this.tasks.get(task_id);
    if (task === undefined) return false;
    task.enabled = false;
    task.next_run = null;
    return true;
  }

  enable(task_id: string): boolean {
    const task = this.tasks.get(task_id);
    if (task === undefined) return false;
    task.enabled = true;
    task.recompute_next_run();
    return true;
  }

  list_scheduled(): ScheduledTask[] {
    return [...this.tasks.values()];
  }

  get(task_id: string): ScheduledTask | null {
    return this.tasks.get(task_id) ?? null;
  }

  count(): number {
    return this.tasks.size;
  }

  // ------------------------------------------------------------------
  // Loop de despacho
  // ------------------------------------------------------------------
  /** Despacha todas las tareas vencidas. Devuelve cuántas despachó. */
  async tick(now?: Date | null): Promise<number> {
    const now_at = now ?? new Date();
    const due: ScheduledTask[] = [];
    for (const task of this.tasks.values()) {
      if (!task.enabled || task.next_run === null) continue;
      if (task.next_run.getTime() <= now_at.getTime()) due.push(task);
    }
    let dispatched = 0;
    for (const task of due) {
      await this.dispatch_one(task);
      dispatched++;
    }
    return dispatched;
  }

  private async dispatch_one(task: ScheduledTask): Promise<void> {
    if (this.dispatch_fn !== null) {
      try {
        await this.dispatch_fn(task);
      } catch {
        // Los errores de despacho JAMÁS rompen el loop del scheduler
        // (misma política que el original Python).
      }
    }
    task.mark_run();
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const step = async (): Promise<void> => {
      if (!this.running) return;
      try {
        await this.tick();
      } catch {
        // El loop de fondo nunca muere por un error de tick.
      }
      if (this.running) {
        this.loop_timer = setTimeout(() => {
          void step();
        }, this.tick_interval_seconds * 1000);
      }
    };
    this.loop_timer = setTimeout(() => {
      void step();
    }, 0);
    await sleep(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.loop_timer !== null) {
      clearTimeout(this.loop_timer);
      this.loop_timer = null;
    }
  }
}
