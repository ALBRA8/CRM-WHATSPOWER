/**
 * AuditLog (normal) — JSON estructurado append-only.
 *
 * NUNCA se conflaciona con TamperEvidentAuditLog: son dos clases distintas
 * con propósitos distintos (observabilidad vs integridad). Si se configura
 * audit_log_path, además se anexa a un archivo JSONL.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { AUDIT_MEMORY_CAPACITY } from "../core/constants.ts";
import type { AuditEntry } from "../core/types.ts";

export interface AuditAppendInput {
  actor: string;
  action: string;
  resource: string;
  outcome?: AuditEntry["outcome"];
  details?: Record<string, unknown>;
  correlation_id?: string | null;
  org_id?: string | null;
}

export class AuditLog {
  readonly entries: AuditEntry[] = [];
  private readonly file_path: string | null;

  constructor(file_path?: string | null) {
    this.file_path = file_path ?? null;
  }

  /** Anexa una entrada (append-only, jamás muta entradas previas). */
  append(input: AuditAppendInput): AuditEntry {
    const entry: AuditEntry = {
      id: randomUUID(),
      ts: new Date().toISOString(),
      actor: input.actor,
      action: input.action,
      resource: input.resource,
      outcome: input.outcome ?? "info",
      details: input.details ?? {},
      correlation_id: input.correlation_id ?? null,
      org_id: input.org_id ?? null,
    };
    this.entries.push(entry);
    if (this.entries.length > AUDIT_MEMORY_CAPACITY) {
      this.entries.splice(0, this.entries.length - AUDIT_MEMORY_CAPACITY);
    }
    if (this.file_path) {
      try {
        mkdirSync(path.dirname(path.resolve(this.file_path)), { recursive: true });
        appendFileSync(this.file_path, JSON.stringify(entry) + "\n", "utf8");
      } catch {
        // El archivo de auditoría no debe tumbar el runtime; el registro en
        // memoria sigue siendo la fuente visible. El Doctor lo reportará.
      }
    }
    return entry;
  }

  list(opts?: { limit?: number; org_id?: string; outcome?: AuditEntry["outcome"] }): AuditEntry[] {
    let result = [...this.entries].reverse();
    if (opts?.org_id) result = result.filter((e) => e.org_id === opts.org_id);
    if (opts?.outcome) result = result.filter((e) => e.outcome === opts.outcome);
    return result.slice(0, opts?.limit ?? 50);
  }
}
