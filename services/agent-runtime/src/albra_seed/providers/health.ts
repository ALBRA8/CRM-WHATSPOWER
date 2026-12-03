/**
 * ProviderHealth — máquina de estados de salud por proveedor.
 *
 * Espejo Node de `albra_seed/providers/health.py`. Envuelve un ProviderMetrics
 * y expone un único valor derivado (`state`: healthy / degraded / error). Las
 * transiciones se DERIVAN de las métricas — nunca se fijan arbitrariamente.
 * Intencionalmente simple: guetea decisiones de enrutado, no implementa un
 * circuit-breaker completo (ver ProviderFallback para cadenas).
 *
 * Nota de traducción: `HealthState` vive en core/types.py como enum; core es
 * inmutable en Node, así que se espeja aquí como unión de strings.
 */

import { ProviderMetrics, utc_now } from "./metrics.ts";

/** Espejo del enum HealthState de core/types.py. */
export type HealthState =
  | "healthy"
  | "degraded"
  | "warning"
  | "error"
  | "blocked"
  | "not_configured"
  | "not_verified";

/**
 * Umbrales por defecto. Un proveedor se considera degraded cuando su tasa de
 * éxito baja de DEGRADED_SUCCESS_RATE, unhealthy (error) cuando baja de
 * UNHEALTHY_SUCCESS_RATE, o cuando acumula UNHEALTHY_ERROR_STREAK errores
 * consecutivos.
 */
export const DEGRADED_SUCCESS_RATE = 0.9;
export const UNHEALTHY_SUCCESS_RATE = 0.5;
export const UNHEALTHY_ERROR_STREAK = 5;
/** No juzgar a un proveedor antes de esta cantidad de llamadas. */
export const HEALTH_MIN_CALLS = 3;

export interface ProviderHealthOptions {
  name: string;
  degraded_success_rate?: number;
  unhealthy_success_rate?: number;
  unhealthy_error_streak?: number;
  health_min_calls?: number;
}

export class ProviderHealth {
  readonly name: string;
  readonly metrics: ProviderMetrics;
  private _override: HealthState | null = null;
  private _override_reason: string | null = null;
  private _override_at: string | null = null;
  private _error_streak = 0;
  readonly degraded_success_rate: number;
  readonly unhealthy_success_rate: number;
  readonly unhealthy_error_streak: number;
  readonly health_min_calls: number;

  constructor(opts: ProviderHealthOptions) {
    this.name = opts.name;
    this.metrics = new ProviderMetrics({ name: opts.name });
    this.degraded_success_rate = opts.degraded_success_rate ?? DEGRADED_SUCCESS_RATE;
    this.unhealthy_success_rate = opts.unhealthy_success_rate ?? UNHEALTHY_SUCCESS_RATE;
    this.unhealthy_error_streak = opts.unhealthy_error_streak ?? UNHEALTHY_ERROR_STREAK;
    this.health_min_calls = opts.health_min_calls ?? HEALTH_MIN_CALLS;
  }

  // ------------------------------------------------------------------
  // Registro
  // ------------------------------------------------------------------

  record_success(latency_ms: number): void {
    this.metrics.record_success(latency_ms);
    this._error_streak = 0;
    // Un éxito limpia cualquier override manual "degraded".
    if (this._override === "degraded") {
      this._clear_override();
    }
  }

  record_error(latency_ms: number, error: string): void {
    this.metrics.record_error(latency_ms, error);
    this._error_streak += 1;
  }

  // ------------------------------------------------------------------
  // Estado derivado
  // ------------------------------------------------------------------

  /** Devuelve el estado de salud actual, recalculado desde las métricas. */
  get state(): HealthState {
    if (this._override !== null) return this._override;
    if (this.metrics.calls < this.health_min_calls) return "healthy"; // optimista por defecto
    if (this._error_streak >= this.unhealthy_error_streak) return "error";
    if (this.metrics.success_rate < this.unhealthy_success_rate) return "error";
    if (this.metrics.success_rate < this.degraded_success_rate) return "degraded";
    return "healthy";
  }

  /** true si el proveedor puede enrutarse ahora mismo. */
  get is_available(): boolean {
    return this.state === "healthy" || this.state === "degraded";
  }

  // ------------------------------------------------------------------
  // Overrides manuales
  // ------------------------------------------------------------------

  mark_healthy(reason = "manual"): void {
    this._override = "healthy";
    this._override_reason = reason;
    this._override_at = utc_now();
    this._error_streak = 0;
    this.metrics.last_error = null;
  }

  mark_unhealthy(reason = "manual"): void {
    this._override = "error";
    this._override_reason = reason;
    this._override_at = utc_now();
  }

  private _clear_override(): void {
    this._override = null;
    this._override_reason = null;
    this._override_at = null;
  }

  // ------------------------------------------------------------------
  // Snapshot
  // ------------------------------------------------------------------

  snapshot(): Record<string, unknown> {
    return {
      name: this.name,
      state: this.state,
      available: this.is_available,
      override: this._override,
      override_reason: this._override_reason,
      error_streak: this._error_streak,
      metrics: this.metrics.snapshot(),
    };
  }
}
