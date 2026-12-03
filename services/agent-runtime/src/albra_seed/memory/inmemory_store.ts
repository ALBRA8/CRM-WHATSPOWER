/**
 * InMemoryMemoryStore — store volátil (default del birth contract).
 * Mismas garantías de aislamiento que el store SQLite.
 */

import { randomUUID } from "node:crypto";

import type { MemoryQuery, MemoryRecord } from "../core/types.ts";
import { assert_same_org, matches_query, score_record, type MemoryStore } from "./types.ts";

export class InMemoryMemoryStore implements MemoryStore {
  readonly info: MemoryStoreInfoLike = { backend: "memory", durable: false };
  private records = new Map<string, MemoryRecord>();

  async write(record: MemoryRecord): Promise<MemoryRecord> {
    this.records.set(record.id, record);
    return record;
  }

  async read(id: string, org_id: string): Promise<MemoryRecord | null> {
    const record = this.records.get(id);
    if (!record) return null;
    assert_same_org(record.org_id, org_id, id);
    return record;
  }

  async recall(query: MemoryQuery): Promise<MemoryRecord[]> {
    const limit = query.limit ?? 10;
    const scored: { record: MemoryRecord; score: number }[] = [];
    for (const record of this.records.values()) {
      if (!matches_query(record, query)) continue;
      scored.push({ record, score: score_record(record, query.text ?? "") });
    }
    scored.sort((a, b) => b.score - a.score || (a.record.created_at < b.record.created_at ? 1 : -1));
    return scored.filter((s) => s.score > 0 || !query.text).slice(0, limit).map((s) => s.record);
  }

  async delete(id: string, org_id: string): Promise<boolean> {
    const record = this.records.get(id);
    if (!record) return false;
    assert_same_org(record.org_id, org_id, id);
    return this.records.delete(id);
  }

  async count(org_id?: string): Promise<number> {
    if (org_id === undefined) return this.records.size;
    let n = 0;
    for (const record of this.records.values()) {
      if (record.org_id === org_id) n += 1;
    }
    return n;
  }

  async clear_domain(org_id: string, domain: string): Promise<number> {
    let removed = 0;
    for (const [id, record] of this.records) {
      if (record.org_id === org_id && record.domain === domain) {
        this.records.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

type MemoryStoreInfoLike = { backend: "memory" | "sqlite" | "custom"; durable: boolean };

export { randomUUID as memory_uuid };
