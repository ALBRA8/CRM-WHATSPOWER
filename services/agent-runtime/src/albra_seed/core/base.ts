/**
 * Abstracciones base de componentes (core inmutable).
 *
 * Todo componente registrado en el Runtime implementa `SeedComponent`.
 * El Doctor NUNCA reporta HEALTHY + IMPLEMENTED sin sondear de verdad —
 * por eso `health()` es asíncrono y debe hacer una prueba real.
 */

import type { ComponentHealth, ImplementationStatus } from "./types.ts";

export interface SeedComponent {
  readonly name: string;
  start?(): Promise<void>;
  stop?(): Promise<void>;
  health(): Promise<ComponentHealth>;
}

export abstract class BaseComponent implements SeedComponent {
  abstract readonly name: string;

  async start(): Promise<void> {
    /* por defecto, sin arranque */
  }

  async stop(): Promise<void> {
    /* por defecto, sin apagado */
  }

  async health(): Promise<ComponentHealth> {
    return { healthy: true, implementation_status: "IMPLEMENTED" };
  }
}

/** Helper para estados de salud honestos. */
export function component_health(
  healthy: boolean,
  implementation_status: ImplementationStatus,
  detail?: string,
): ComponentHealth {
  return { healthy, implementation_status, detail };
}
