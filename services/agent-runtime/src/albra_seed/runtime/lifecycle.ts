/**
 * LifecycleManager — grafo de fases con transiciones validadas.
 *
 * uninitialized → initializing → ready → running → stopping → stopped
 *                                     └──────────────↗
 * Transición inválida => LifecycleError (sin silencios).
 */

import type { LifecyclePhase } from "../core/types.ts";
import { LifecycleError } from "../core/errors.ts";

const TRANSITIONS: Record<LifecyclePhase, LifecyclePhase[]> = {
  uninitialized: ["initializing"],
  initializing: ["ready", "stopped"],
  ready: ["running", "stopping"],
  running: ["stopping", "ready"],
  stopping: ["stopped"],
  stopped: [],
};

export class LifecycleManager {
  private phase_value: LifecyclePhase = "uninitialized";
  readonly history: { from: LifecyclePhase; to: LifecyclePhase; at: string }[] = [];

  get phase(): LifecyclePhase {
    return this.phase_value;
  }

  can_transition(to: LifecyclePhase): boolean {
    return TRANSITIONS[this.phase_value].includes(to);
  }

  /** Transición validada + registro histórico. */
  transition(to: LifecyclePhase): LifecyclePhase {
    if (!this.can_transition(to)) {
      throw new LifecycleError(
        `transición inválida ${this.phase_value} -> ${to}`,
        { from: this.phase_value, to },
      );
    }
    const from = this.phase_value;
    this.phase_value = to;
    this.history.push({ from, to, at: new Date().toISOString() });
    return to;
  }

  is_ready_or_running(): boolean {
    return this.phase_value === "ready" || this.phase_value === "running";
  }
}
