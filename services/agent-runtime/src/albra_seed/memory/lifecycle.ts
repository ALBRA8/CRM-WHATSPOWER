/**
 * MemoryLifecycle — limpieza de memoria de trabajo (TTL) org-scoped.
 *
 * Fase 1: limpieza por dominio de trabajo ("session"). Las decisiones de
 * consolidación avanzadas llegan en fase 2 (ConsolidationPolicy).
 */

import type { MemoryRecord } from "../core/types.ts";
import type { MemoryManager } from "./manager.ts";

export interface LifecycleReport {
  scanned: number;
  removed: number;
}

export class MemoryLifecycle {
  private readonly manager: MemoryManager;

  constructor(manager: MemoryManager) {
    this.manager = manager;
  }

  /**
   * Limpia registros del dominio de trabajo de UNA org cuyo created_at sea
   * anterior a ttl_ms. Nunca toca registros de otra organización.
   */
  async cleanup_working_memory(org_id: string, ttl_ms: number): Promise<LifecycleReport> {
    const records = await this.manager.recall({ org_id, domain: "session", limit: 1000 });
    const cutoff = Date.now() - ttl_ms;
    let removed = 0;
    for (const record of records as MemoryRecord[]) {
      if (new Date(record.created_at).getTime() < cutoff) {
        if (await this.manager.delete(record.id, org_id)) removed += 1;
      }
    }
    return { scanned: records.length, removed };
  }
}
