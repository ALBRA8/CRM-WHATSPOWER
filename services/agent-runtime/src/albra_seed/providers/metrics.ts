/**
 * ProviderMetrics — modelo de datos puro con métricas agregadas por proveedor.
 *
 * Espejo Node de `albra_seed/providers/metrics.py` (modelo pydantic). Captura
 * llamadas, éxitos, errores y estadísticas de latencia. No sabe CÓMO los
 * proveedores producen completions, sólo QUÉ pasó. Sin conocimiento de dominio.
 *
 * Nota de traducción: el original Python es un modelo pydantic independiente
 * que NO reutiliza el registry de métricas de observability — este espejo
 * tampoco lo reutiliza.
 */

/** Reloj UTC en ISO-8601 (espejo de utc_now() de core/types.py). */
export function utc_now(): string {
  return new Date().toISOString();
}

function _round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export interface ProviderMetricsOptions {
  name: string;
  calls?: number;
  successes?: number;
  errors?: number;
  total_latency_ms?: number;
  last_latency_ms?: number;
  last_error?: string | null;
  last_call_at?: string | null;
  started_at?: string;
  extra?: Record<string, unknown>;
}

export class ProviderMetrics {
  /** Identificador del proveedor — coincide con `LLMProvider.name`. */
  readonly name: string;
  /** Total de invocaciones a complete() intentadas. */
  calls: number;
  /** Subconjunto de `calls` que terminó sin error y con respuesta. */
  successes: number;
  /** Llamadas que lanzaron excepción o devolvieron un payload de error. */
  errors: number;
  /** Latencia acumulada; dividir por `calls` para la media. */
  total_latency_ms: number;
  /** Latencia de la última llamada (útil para detectar colas). */
  last_latency_ms: number;
  /** Representación textual del último error (si lo hubo). */
  last_error: string | null;
  /** Timestamp ISO de la última llamada. */
  last_call_at: string | null;
  /** Momento de creación (init del proveedor). */
  started_at: string;
  /** Bolsa libre de extensión por proveedor (p. ej. tokens in/out). */
  extra: Record<string, unknown>;

  constructor(opts: ProviderMetricsOptions) {
    this.name = opts.name;
    this.calls = opts.calls ?? 0;
    this.successes = opts.successes ?? 0;
    this.errors = opts.errors ?? 0;
    this.total_latency_ms = opts.total_latency_ms ?? 0.0;
    this.last_latency_ms = opts.last_latency_ms ?? 0.0;
    this.last_error = opts.last_error ?? null;
    this.last_call_at = opts.last_call_at ?? null;
    this.started_at = opts.started_at ?? utc_now();
    this.extra = { ...(opts.extra ?? {}) };
  }

  /** Registra una llamada exitosa. */
  record_success(latency_ms: number): void {
    this.calls += 1;
    this.successes += 1;
    this._record_latency(latency_ms);
  }

  /** Registra una llamada fallida. */
  record_error(latency_ms: number, error: string): void {
    this.calls += 1;
    this.errors += 1;
    this.last_error = error;
    this._record_latency(latency_ms);
  }

  /** Reinicia todos los contadores (usado al recuperar salud). */
  reset(): void {
    this.calls = 0;
    this.successes = 0;
    this.errors = 0;
    this.total_latency_ms = 0.0;
    this.last_latency_ms = 0.0;
    this.last_error = null;
    this.last_call_at = null;
    this.started_at = utc_now();
  }

  /** Tasa de éxito en [0.0, 1.0]. 1.0 si no hubo llamadas. */
  get success_rate(): number {
    if (this.calls === 0) return 1.0;
    return this.successes / this.calls;
  }

  /** Tasa de error en [0.0, 1.0]. */
  get error_rate(): number {
    if (this.calls === 0) return 0.0;
    return this.errors / this.calls;
  }

  /** Latencia media en ms. 0.0 si no hubo llamadas. */
  get mean_latency_ms(): number {
    if (this.calls === 0) return 0.0;
    return this.total_latency_ms / this.calls;
  }

  /** Snapshot JSON-serializable de las métricas actuales. */
  snapshot(): Record<string, unknown> {
    return {
      name: this.name,
      calls: this.calls,
      successes: this.successes,
      errors: this.errors,
      success_rate: _round(this.success_rate, 4),
      error_rate: _round(this.error_rate, 4),
      mean_latency_ms: _round(this.mean_latency_ms, 2),
      last_latency_ms: _round(this.last_latency_ms, 2),
      last_error: this.last_error,
      last_call_at: this.last_call_at,
      started_at: this.started_at,
      extra: { ...this.extra },
    };
  }

  private _record_latency(latency_ms: number): void {
    this.total_latency_ms += Math.max(0.0, latency_ms);
    this.last_latency_ms = latency_ms;
    this.last_call_at = utc_now();
  }
}
