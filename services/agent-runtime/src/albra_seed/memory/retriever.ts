/**
 * MemoryRetriever — recall con límites duros y redacción de secretos.
 *
 * Límites: max_results acotado (cap 50) y redacción profunda de metadata
 * antes de devolver registros hacia capas superiores (UI/HTTP).
 */

import { redact_secrets } from "../observability/logger.ts";
import type { MemoryQuery, MemoryRecord } from "../core/types.ts";
import type { MemoryManager } from "./manager.ts";

export const MAX_RETRIEVAL_RESULTS = 50;

export class MemoryRetriever {
  private readonly manager: MemoryManager;

  constructor(manager: MemoryManager) {
    this.manager = manager;
  }

  /** Retrieve org-scoped: nunca expone registros de otra organización. */
  async retrieve(query: MemoryQuery): Promise<MemoryRecord[]> {
    const limit = Math.min(query.limit ?? 10, MAX_RETRIEVAL_RESULTS);
    const records = await this.manager.recall({ ...query, limit });
    return records.map((record) => ({
      ...record,
      metadata: (redact_secrets(record.metadata) ?? {}) as Record<string, unknown>,
    }));
  }
}
