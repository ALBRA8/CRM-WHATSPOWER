/**
 * Tracer — trazas simples de spans para diagnóstico (fase 1: memoria en RAM).
 */

import { BaseComponent } from "../core/base.ts";
import type { ComponentHealth } from "../core/types.ts";

export interface Span {
  name: string;
  started_at: string;
  duration_ms: number | null;
  attributes?: Record<string, unknown>;
  error?: string | null;
}

export class Tracer extends BaseComponent {
  readonly name = "tracer";
  readonly spans: Span[] = [];

  start_span(name: string, attributes?: Record<string, unknown>): Span {
    const span: Span = {
      name,
      started_at: new Date().toISOString(),
      duration_ms: null,
      attributes,
      error: null,
    };
    this.spans.push(span);
    return span;
  }

  end_span(span: Span, error?: unknown): void {
    span.duration_ms = Date.now() - new Date(span.started_at).getTime();
    if (error) span.error = error instanceof Error ? error.message : String(error);
  }

  clear(): void {
    this.spans.length = 0;
  }

  async health(): Promise<ComponentHealth> {
    // Sondeo real: crear y cerrar un span.
    const span = this.start_span("health.tracer.probe");
    this.end_span(span);
    return {
      healthy: span.duration_ms !== null,
      implementation_status: "IMPLEMENTED",
    };
  }
}
