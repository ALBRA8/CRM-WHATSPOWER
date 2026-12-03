/**
 * Correlación — equivalente Node de `contextvars` en Python.
 *
 * AsyncLocalStorage propaga execution_id / correlation_id / org_id a través
 * de TODO el árbol de promesas de una ejecución: memoria, auditoría, tools,
 * providers y hooks de fase leen el frame sin pasarlo por parámetro.
 */

import { AsyncLocalStorage } from "node:async_hooks";

export interface CorrelationFrame {
  execution_id: string;
  correlation_id: string;
  parent_execution_id?: string | null;
  org_id?: string | null;
  agent_id?: string | null;
}

export class CorrelationTracker {
  private readonly als = new AsyncLocalStorage<CorrelationFrame>();

  /** Ejecuta `fn` con el frame dado (contexto aislado). */
  run<T>(frame: CorrelationFrame, fn: () => Promise<T> | T): Promise<T> | T {
    return this.als.run(frame, fn);
  }

  /** Frame actual o null fuera de cualquier ejecución. */
  current(): CorrelationFrame | null {
    return this.als.getStore() ?? null;
  }

  /** Deriva un frame hijo (nueva ejecución que hereda correlación). */
  derive(frame: CorrelationFrame, overrides: Partial<CorrelationFrame>): CorrelationFrame {
    return { ...frame, ...overrides };
  }

  /** Correlation_id actual (null fuera de una ejecución). */
  current_correlation_id(): string | null {
    return this.current()?.correlation_id ?? null;
  }
}

/** Instancia global — espejo del módulo `contextvars` compartido. */
export const correlation = new CorrelationTracker();
