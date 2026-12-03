/**
 * Tipos del pilar Memory (MemoryDV).
 *
 * La interfaz MemoryStore es la MISMA para el store en RAM y el store
 * SQLite: todas las operaciones llevan `org_id` como PRIMER componente de
 * aislamiento y deniegan cross-org por defecto.
 */

import type { MemoryQuery, MemoryRecord, MemoryWriteInput } from "../core/types.ts";
import { PermissionDeniedError } from "../core/errors.ts";

export interface MemoryStore {
  /** Escribe un registro ya validado por el isolator/provenance. */
  write(record: MemoryRecord): Promise<MemoryRecord>;

  /**
   * Lee por id SIEMPRE acotado por org: registro de otra org => null si no
   * existe, PermissionDeniedError si existe pero pertenece a otra org.
   */
  read(id: string, org_id: string): Promise<MemoryRecord | null>;

  /** Recall org-scoped: cross-org devuelve 0 filas (jamás lanza). */
  recall(query: MemoryQuery): Promise<MemoryRecord[]>;

  /** Borra por id acotado por org (mismas reglas que read). */
  delete(id: string, org_id: string): Promise<boolean>;

  count(org_id?: string): Promise<number>;

  /** Limpieza de memoria de trabajo por dominio, org-scoped. */
  clear_domain(org_id: string, domain: string): Promise<number>;

  close?(): Promise<void>;
}

export interface MemoryStoreInfo {
  backend: "memory" | "sqlite" | "custom";
  durable: boolean;
}

/** Helper compartido: filtro org + dimensiones + scoring de texto simple. */
export function matches_query(record: MemoryRecord, query: MemoryQuery): boolean {
  if (record.org_id !== query.org_id) return false;
  if (query.agent_id && record.agent_id !== query.agent_id) return false;
  if (query.domain && record.domain !== query.domain) return false;
  if (query.user_id && record.user_id !== query.user_id) return false;
  if (query.context_id && record.context_id !== query.context_id) return false;
  return true;
}

/** Scoring simple: coincidencias de términos (mayúsculas ignoradas). */
export function score_record(record: MemoryRecord, text: string): number {
  if (!text) return 1;
  const haystack = `${record.content} ${JSON.stringify(record.metadata)}`.toLowerCase();
  const terms = text.toLowerCase().split(/\s+/).filter((t) => t.length > 0);
  if (terms.length === 0) return 1;
  let score = 0;
  for (const term of terms) {
    if (haystack.includes(term)) score += 1;
  }
  return score / terms.length;
}

/** Verificación dura para operaciones por-id (read/delete). */
export function assert_same_org(record_org: string, request_org: string, id: string): void {
  if (record_org !== request_org) {
    throw new PermissionDeniedError(
      "operación de memoria cross-org denegada (org_id es la primera clave de aislamiento)",
      { record_org, request_org, id },
    );
  }
}
