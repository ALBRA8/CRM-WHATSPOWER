/**
 * AgentState — estado mutable del agente por sesión (fase 1: en RAM).
 */

import type { LifecyclePhase } from "../core/types.ts";

export class AgentState {
  phase: LifecyclePhase = "uninitialized";
  org_id: string | null = null;
  last_task: string | null = null;
  data = new Map<string, unknown>();
  updated_at = new Date().toISOString();

  touch(): void {
    this.updated_at = new Date().toISOString();
  }

  snapshot(): Record<string, unknown> {
    return {
      phase: this.phase,
      org_id: this.org_id,
      last_task: this.last_task,
      updated_at: this.updated_at,
      data: Object.fromEntries(this.data),
    };
  }
}
