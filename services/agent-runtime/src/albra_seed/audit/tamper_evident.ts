/**
 * TamperEvidentAuditLog — cadena hash encadenada (prev_hash + content_hash).
 *
 * Entrada N: content_hash = sha256(json({seq, ts, content, prev_hash})).
 * Cualquier mutación retroactiva rompe la cadena y ChainVerifier lo detecta.
 * Clase SEPARADA de AuditLog — jamás se mezclan.
 */

import { createHash } from "node:crypto";

import { AUDIT_GENESIS_HASH } from "../core/constants.ts";
import type { TamperEvidentEntry } from "../core/types.ts";

export function compute_content_hash(entry: {
  seq: number;
  ts: string;
  content: Record<string, unknown>;
  prev_hash: string;
}): string {
  const canonical = JSON.stringify({
    seq: entry.seq,
    ts: entry.ts,
    content: entry.content,
    prev_hash: entry.prev_hash,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export class TamperEvidentAuditLog {
  readonly entries: TamperEvidentEntry[] = [];

  /** Anexa contenido a la cadena y devuelve la entrada encadenada. */
  append(content: Record<string, unknown>): TamperEvidentEntry {
    const prev = this.entries[this.entries.length - 1];
    const entry: TamperEvidentEntry = {
      seq: this.entries.length + 1,
      ts: new Date().toISOString(),
      content,
      prev_hash: prev?.content_hash ?? AUDIT_GENESIS_HASH,
      content_hash: "",
    };
    entry.content_hash = compute_content_hash(entry);
    this.entries.push(entry);
    return entry;
  }

  last_hash(): string {
    return this.entries[this.entries.length - 1]?.content_hash ?? AUDIT_GENESIS_HASH;
  }
}
