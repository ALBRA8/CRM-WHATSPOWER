/**
 * KillSwitch — interruptor global de emergencia.
 * Activo => TODAS las acciones externas DENEGADAS (orden 1 del firewall).
 */

import type { ComponentHealth } from "../core/types.ts";
import { BaseComponent } from "../core/base.ts";

export class KillSwitch extends BaseComponent {
  readonly name = "kill_switch";
  active = false;
  reason: string | null = null;
  activated_at: string | null = null;

  /** Activa el kill switch (bloqueo global inmediato). */
  activate(reason: string): void {
    this.active = true;
    this.reason = reason;
    this.activated_at = new Date().toISOString();
  }

  deactivate(): void {
    this.active = false;
    this.reason = null;
    this.activated_at = null;
  }

  async health(): Promise<ComponentHealth> {
    return {
      // Un kill switch activo es "saludable" (funciona como debe); la razón
      // viaja en detail para el Doctor y el snapshot de health HTTP.
      healthy: true,
      implementation_status: "IMPLEMENTED",
      detail: this.active
        ? `ACTIVO desde ${this.activated_at}: ${this.reason}`
        : "inactivo",
    };
  }
}
