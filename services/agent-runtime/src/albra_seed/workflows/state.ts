/**
 * WorkflowState — posición de ejecución dentro de un WorkflowGraph.
 *
 * Espejo Node de `albra_seed/workflows/state.py`. Registra:
 *   - nodo actual (el step en ejecución o por ejecutar)
 *   - nodos visitados (steps ya completados)
 *   - outputs por step (step_id -> outputs)
 *   - estado de pausa + step HITL pendiente (cuando se interrumpe)
 *   - status global del run (PENDING / RUNNING / PAUSED / SUCCEEDED /
 *     FAILED / CANCELLED / AWAITING_RESUME)
 */

import { new_id } from "../core/types.ts";

export const WORKFLOW_RUN_STATUSES = [
  "pending",
  "running",
  "paused", // interrupt HITL
  "succeeded",
  "failed",
  "cancelled",
  "awaiting_resume",
] as const;

export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

export const TERMINAL_WORKFLOW_STATUSES = ["succeeded", "failed", "cancelled"] as const;

export class WorkflowState {
  workflow_name: string;
  run_id: string;
  status: WorkflowRunStatus;
  current_node: string | null;
  visited: string[];
  step_outputs: Record<string, Record<string, unknown>>;
  paused: boolean;
  hitl_pending: string | null; // step id esperando input humano
  hitl_inputs: Record<string, Record<string, unknown>>;
  errors: string[];
  warnings: string[];
  started_at: string;
  finished_at: string | null;
  metadata: Record<string, unknown>;

  constructor(opts: {
    workflow_name: string;
    run_id?: string;
    status?: WorkflowRunStatus;
  }) {
    this.workflow_name = opts.workflow_name;
    this.run_id = opts.run_id ?? new_id("wfrun");
    this.status = opts.status ?? "pending";
    this.current_node = null;
    this.visited = [];
    this.step_outputs = {};
    this.paused = false;
    this.hitl_pending = null;
    this.hitl_inputs = {};
    this.errors = [];
    this.warnings = [];
    this.started_at = new Date().toISOString();
    this.finished_at = null;
    this.metadata = {};
  }

  // ------------------------------------------------------------------
  // Mutadores
  // ------------------------------------------------------------------
  enter(step_id: string): void {
    this.current_node = step_id;
    this.status = "running";
  }

  complete(step_id: string, outputs?: Record<string, unknown> | null): void {
    if (!this.visited.includes(step_id)) this.visited.push(step_id);
    if (outputs !== undefined && outputs !== null) {
      this.step_outputs[step_id] = outputs;
    }
    this.current_node = null;
  }

  pause_for_hitl(step_id: string): void {
    this.paused = true;
    this.hitl_pending = step_id;
    this.status = "paused";
  }

  resume(human_input?: Record<string, unknown> | null): void {
    if (this.hitl_pending === null) return;
    if (human_input !== undefined && human_input !== null) {
      this.hitl_inputs[this.hitl_pending] = human_input;
    }
    this.paused = false;
    this.status = "awaiting_resume";
    this.hitl_pending = null;
  }

  fail(error: string): void {
    this.errors.push(error);
    this.status = "failed";
    this.finished_at = new Date().toISOString();
  }

  succeed(): void {
    this.status = "succeeded";
    this.finished_at = new Date().toISOString();
  }

  cancel(): void {
    this.status = "cancelled";
    this.finished_at = new Date().toISOString();
  }

  get is_terminal(): boolean {
    return (TERMINAL_WORKFLOW_STATUSES as readonly string[]).includes(this.status);
  }

  snapshot(): Record<string, unknown> {
    return {
      workflow_name: this.workflow_name,
      run_id: this.run_id,
      status: this.status,
      current_node: this.current_node,
      visited: [...this.visited],
      step_outputs: { ...this.step_outputs },
      paused: this.paused,
      hitl_pending: this.hitl_pending,
      hitl_inputs: { ...this.hitl_inputs },
      errors: [...this.errors],
      warnings: [...this.warnings],
      started_at: this.started_at,
      finished_at: this.finished_at,
      metadata: { ...this.metadata },
    };
  }
}
