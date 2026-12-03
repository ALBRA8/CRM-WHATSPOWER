/**
 * MetricsRegistry — contadores y gauges en memoria con snapshot honesto.
 */

import type { ComponentHealth } from "../core/types.ts";
import { BaseComponent } from "../core/base.ts";

export interface MetricsSnapshot {
  counters: Record<string, number>;
  gauges: Record<string, number>;
  timers_ms: Record<string, { count: number; avg_ms: number; max_ms: number }>;
}

export class MetricsRegistry extends BaseComponent {
  readonly name = "metrics";
  private counters = new Map<string, number>();
  private gauges = new Map<string, number>();
  private timers = new Map<string, { total_ms: number; count: number; max_ms: number }>();

  /** Incrementa un contador (por defecto +1). */
  increment(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  /** Fija un gauge. */
  set_gauge(name: string, value: number): void {
    this.gauges.set(name, value);
  }

  /** Mide un bloque asíncrono; devuelve el valor producido. */
  async time<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try {
      return await fn();
    } finally {
      const elapsed = performance.now() - started;
      const entry = this.timers.get(name) ?? { total_ms: 0, count: 0, max_ms: 0 };
      entry.total_ms += elapsed;
      entry.count += 1;
      entry.max_ms = Math.max(entry.max_ms, elapsed);
      this.timers.set(name, entry);
    }
  }

  snapshot(): MetricsSnapshot {
    const timers_ms: MetricsSnapshot["timers_ms"] = {};
    for (const [name, entry] of this.timers) {
      timers_ms[name] = {
        count: entry.count,
        avg_ms: entry.count > 0 ? entry.total_ms / entry.count : 0,
        max_ms: entry.max_ms,
      };
    }
    return {
      counters: Object.fromEntries(this.counters),
      gauges: Object.fromEntries(this.gauges),
      timers_ms,
    };
  }

  async health(): Promise<ComponentHealth> {
    // Sondeo REAL: un counter debe poder incrementarse y leerse.
    const probe = "health.metrics.probe";
    this.increment(probe, 1);
    const ok = (this.counters.get(probe) ?? 0) >= 1;
    return {
      healthy: ok,
      implementation_status: "IMPLEMENTED",
      detail: ok ? undefined : "el contador de sondeo no se leyó",
    };
  }
}
