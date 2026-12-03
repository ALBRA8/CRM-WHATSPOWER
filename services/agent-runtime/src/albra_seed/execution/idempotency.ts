/**
 * IdempotencyManager — ledger de idempotencia.
 *
 * Clave canónica: (org_id, conversation_id, event_id) — la misma que usará
 * el puente de dispatch de la especialización en fase 2. begin() devuelve replay=true si la clave ya fue
 * vista (con su resultado si completó), garantizando que un replay NO
 * re-ejecuta efectos.
 */

import type { IdempotencyRecord } from "../core/types.ts";

export interface IdempotencyKeyParts {
  org_id: string;
  conversation_id: string;
  event_id: string;
}

export function idempotency_key(parts: IdempotencyKeyParts): string {
  return JSON.stringify([parts.org_id, parts.conversation_id, parts.event_id]);
}

export interface BeginResult<K> {
  replay: boolean;
  record: IdempotencyRecord<K>;
}

export class IdempotencyManager<K = unknown> {
  private records = new Map<string, IdempotencyRecord<K>>();

  /**
   * Marca el inicio de procesamiento para la clave. Si la clave ya existe,
   * NO crea nada nuevo (replay=true) y devuelve el registro previo.
   */
  begin(key: string): BeginResult<K> {
    const existing = this.records.get(key);
    if (existing) return { replay: true, record: existing };
    const record: IdempotencyRecord<K> = {
      key,
      status: "pending",
      created_at: new Date().toISOString(),
    };
    this.records.set(key, record);
    return { replay: false, record };
  }

  complete(key: string, result: K): IdempotencyRecord<K> {
    const record = this.records.get(key);
    if (!record) throw new Error(`clave de idempotencia no iniciada: ${key}`);
    record.status = "completed";
    record.result = result;
    record.completed_at = new Date().toISOString();
    return record;
  }

  fail(key: string, error: { code: string; message: string }): IdempotencyRecord<K> {
    const record = this.records.get(key);
    if (!record) throw new Error(`clave de idempotencia no iniciada: ${key}`);
    record.status = "failed";
    record.error = error;
    return record;
  }

  get(key: string): IdempotencyRecord<K> | null {
    return this.records.get(key) ?? null;
  }

  size(): number {
    return this.records.size;
  }
}
