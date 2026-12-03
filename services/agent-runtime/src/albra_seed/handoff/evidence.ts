/**
 * Evidencia de handoff — registro tamper-evident de una transferencia.
 *
 * Espejo Node de `albra_seed/handoff/evidence.py`.
 *
 * La evidencia es una cadena de hashes sobre el JSON canónico de
 * (request, response, hash previo). Alterar cualquier campo invalida la
 * cadena desde ese punto en adelante.
 */

import { createHash } from "node:crypto";

import { new_id } from "../core/types.ts";
import type { HandoffRequest, HandoffResponse } from "./contract.ts";
import { utc_now } from "./contract.ts";

/** Ordena claves recursivamente y coerciona valores no-JSON a string
 * (espejo de `json.dumps(..., sort_keys=True, default=str)`). */
function sort_keys_deep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sort_keys_deep);
  }
  if (value !== null && typeof value === "object") {
    if (value instanceof Date) return value.toISOString();
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) {
      out[key] = sort_keys_deep(src[key]);
    }
    return out;
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function") return String(value);
  return value;
}

/** Codificación JSON canónica determinista para hashear
 * (espejo interno de `_canonical_json`). */
function canonical_json(obj: unknown): string {
  return JSON.stringify(sort_keys_deep(obj));
}

/** sha256 hex de un payload UTF-8 (espejo interno de `_hash`). */
function hash_payload(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/** Instantánea JSON profunda de un modelo (espejo de `model_dump(mode="json")`). */
function json_snapshot(value: unknown): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(value, (_key, v) => (v instanceof Date ? v.toISOString() : v)),
  ) as Record<string, unknown>;
}

/**
 * Registro tamper-evident de una transacción de handoff.
 *
 * `record_hash` cubre el JSON canónico de (request, response, prev_hash,
 * captured_at). La cabeza de la cadena vive en `HandoffEvidenceChain`.
 */
export interface HandoffEvidence {
  evidence_id: string;
  execution_id: string;
  requester: string;
  target: string;
  request_snapshot: Record<string, unknown>;
  response_snapshot: Record<string, unknown>;
  status: string;
  captured_at: string;
  prev_hash: string;
  record_hash: string;
}

/** Hash del registro sobre su JSON canónico (espejo de `compute_hash`). */
export function compute_evidence_hash(entry: HandoffEvidence): string {
  const payload = canonical_json({
    evidence_id: entry.evidence_id,
    execution_id: entry.execution_id,
    requester: entry.requester,
    target: entry.target,
    request_snapshot: entry.request_snapshot,
    response_snapshot: entry.response_snapshot,
    status: entry.status,
    captured_at: entry.captured_at,
    prev_hash: entry.prev_hash,
  });
  return hash_payload(payload);
}

/** Sella el registro con `prev_hash` y fija `record_hash` (espejo de `seal`). */
export function seal_evidence(entry: HandoffEvidence, prev_hash = ""): string {
  entry.prev_hash = prev_hash;
  entry.record_hash = compute_evidence_hash(entry);
  return entry.record_hash;
}

/** Verifica que el hash sellado coincide con el contenido (espejo de `verify`). */
export function verify_evidence(entry: HandoffEvidence): boolean {
  if (!entry.record_hash) return false;
  return compute_evidence_hash(entry) === entry.record_hash;
}

/** Cadena append-only de registros `HandoffEvidence`. */
export class HandoffEvidenceChain {
  private _entries: HandoffEvidence[] = [];

  append(input: {
    evidence_id: string;
    request: HandoffRequest;
    response: HandoffResponse;
  }): HandoffEvidence {
    const prev_hash =
      this._entries.length > 0 ? this._entries[this._entries.length - 1].record_hash : "";
    const entry: HandoffEvidence = {
      evidence_id: input.evidence_id,
      execution_id: input.request.execution_id,
      requester: input.request.requester,
      target: input.request.target,
      request_snapshot: json_snapshot(input.request),
      response_snapshot: json_snapshot(input.response),
      status: input.response.status,
      captured_at: utc_now(),
      prev_hash: "",
      record_hash: "",
    };
    seal_evidence(entry, prev_hash);
    this._entries.push(entry);
    return entry;
  }

  /** La cadena es válida sólo si cada eslabón verifica y enlaza con el previo. */
  verify_chain(): boolean {
    let prev = "";
    for (const entry of this._entries) {
      if (entry.prev_hash !== prev) return false;
      if (!verify_evidence(entry)) return false;
      prev = entry.record_hash;
    }
    return true;
  }

  /** Copia de la lista de entradas (mismos objetos, como en Python). */
  entries(): HandoffEvidence[] {
    return [...this._entries];
  }

  /** Espejo de `__len__` de Python. */
  len(): number {
    return this._entries.length;
  }
}

/** Constructor de conveniencia para un registro suelto (no encadenado). */
export function build_evidence(
  request: HandoffRequest,
  response: HandoffResponse,
  evidence_id?: string,
): HandoffEvidence {
  const entry: HandoffEvidence = {
    evidence_id: evidence_id ?? new_id("h-ev"),
    execution_id: request.execution_id,
    requester: request.requester,
    target: request.target,
    request_snapshot: json_snapshot(request),
    response_snapshot: json_snapshot(response),
    status: response.status,
    captured_at: utc_now(),
    prev_hash: "",
    record_hash: "",
  };
  seal_evidence(entry, "");
  return entry;
}
