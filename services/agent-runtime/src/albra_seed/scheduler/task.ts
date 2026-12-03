/**
 * ScheduledTask — modelo de tarea programada.
 *
 * Espejo Node de `albra_seed/scheduler/task.py`. Una ScheduledTask ata un
 * Trigger a un target (nombre de workflow/job/skill) más un payload. Registra
 * `enabled`, `last_run` y `next_run`.
 */

import { new_id } from "../core/types.ts";
import { OneShotTrigger, type Trigger } from "./trigger.ts";

export interface ScheduledTaskData {
  id: string;
  name: string;
  target: string;
  target_type: string; // job | workflow | skill
  payload: Record<string, unknown>;
  trigger: Record<string, unknown>;
  enabled: boolean;
  last_run: string | null;
  next_run: string | null;
  created_at: string;
  run_count: number;
}

export class ScheduledTask {
  id: string;
  name: string;
  target: string;
  target_type: string;
  payload: Record<string, unknown>;
  trigger: Trigger;
  enabled: boolean;
  last_run: Date | null;
  next_run: Date | null;
  created_at: Date;
  run_count: number;

  constructor(opts: {
    id?: string;
    name?: string;
    target: string;
    target_type?: string;
    payload?: Record<string, unknown>;
    trigger: Trigger;
    enabled?: boolean;
  }) {
    this.id = opts.id ?? new_id("sched");
    this.name = opts.name ?? "";
    this.target = opts.target;
    this.target_type = opts.target_type ?? "job";
    this.payload = opts.payload ?? {};
    this.trigger = opts.trigger;
    this.enabled = opts.enabled ?? true;
    this.last_run = null;
    this.next_run = null;
    this.created_at = new Date();
    this.run_count = 0;
  }

  recompute_next_run(after?: Date | null): void {
    if (!this.enabled) {
      this.next_run = null;
      return;
    }
    this.next_run = this.trigger.next_run(after ?? undefined);
  }

  mark_run(when?: Date | null): void {
    this.last_run = when ?? new Date();
    this.run_count += 1;
    if (this.trigger instanceof OneShotTrigger) {
      this.trigger.mark_fired();
      this.next_run = null;
    } else {
      this.recompute_next_run(this.last_run);
    }
  }

  to_dict(): ScheduledTaskData {
    return {
      id: this.id,
      name: this.name,
      target: this.target,
      target_type: this.target_type,
      payload: this.payload,
      trigger: this.trigger.to_dict(),
      enabled: this.enabled,
      last_run: this.last_run ? this.last_run.toISOString() : null,
      next_run: this.next_run ? this.next_run.toISOString() : null,
      created_at: this.created_at.toISOString(),
      run_count: this.run_count,
    };
  }
}
