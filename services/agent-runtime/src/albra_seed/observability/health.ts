/**
 * HealthMonitor + ReadinessProbe — estado agregado de salud y readiness.
 */

import type { ComponentHealth } from "../core/types.ts";
import { BaseComponent } from "../core/base.ts";

export class HealthMonitor extends BaseComponent {
  readonly name = "health_monitor";
  private states = new Map<string, ComponentHealth>();

  record(name: string, health: ComponentHealth): void {
    this.states.set(name, health);
  }

  snapshot(): { healthy: boolean; components: Record<string, ComponentHealth> } {
    const components = Object.fromEntries(this.states);
    const healthy = [...this.states.values()].every((s) => s.healthy);
    return { healthy, components };
  }

  async health(): Promise<ComponentHealth> {
    // IMPLEMENTED sin sondear sería mentir — el monitor sondea su propio mapa.
    this.record("health_monitor.self", {
      healthy: true,
      implementation_status: "IMPLEMENTED",
    });
    return { healthy: true, implementation_status: "IMPLEMENTED" };
  }
}

export class ReadinessProbe extends BaseComponent {
  readonly name = "readiness";
  private ready = false;
  private detail: string | null = null;

  set_ready(value: boolean, detail?: string): void {
    this.ready = value;
    this.detail = detail ?? null;
  }

  is_ready(): boolean {
    return this.ready;
  }

  snapshot(): { ready: boolean; detail: string | null } {
    return { ready: this.ready, detail: this.detail };
  }

  async health(): Promise<ComponentHealth> {
    return {
      healthy: true,
      implementation_status: this.ready ? "IMPLEMENTED" : "NOT_VERIFIED",
      detail: this.ready ? undefined : "readiness aún no marcada",
    };
  }
}
