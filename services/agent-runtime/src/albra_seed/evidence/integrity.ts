/**
 * Integridad de evidencia — hashing SHA-256 para detección de manipulación
 * (espejo de evidence/integrity.py).
 *
 * Calcula un hash estable sobre el JSON canónico de los campos de la
 * evidencia. Detecta manipulación de content, source, confidence,
 * evidence_type o provenance.
 */

import { createHash } from "node:crypto";

import type { Evidence } from "./contract.ts";

/**
 * JSON canónico: claves ordenadas recursivamente, sin espacios
 * (equivalente a json.dumps(payload, sort_keys=True, separators=(",", ":"))).
 */
function canonical_json(value: unknown): string {
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical_json(item ?? null)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical_json(v ?? null)}`).join(",")}}`;
  }
  // no serializable => repr textual (equivalente a default=str en Python)
  return JSON.stringify(String(value));
}

/** Utilidad de integridad para registros Evidence. */
export class EvidenceIntegrity {
  private static _canonical(evidence: Evidence): string {
    const payload: Record<string, unknown> = {
      evidence_id: evidence.evidence_id,
      source: evidence.source,
      source_type: evidence.source_type,
      content: evidence.content,
      content_ref: evidence.content_ref,
      evidence_type: evidence.evidence_type,
      confidence: evidence.confidence,
      provenance: [...(evidence.provenance ?? [])].sort(),
      execution_id: evidence.execution_id,
    };
    return canonical_json(payload);
  }

  /** SHA-256 hex sobre el JSON canónico de la evidencia. */
  static compute_hash(evidence: Evidence): string {
    const canonical = EvidenceIntegrity._canonical(evidence);
    return createHash("sha256").update(canonical, "utf8").digest("hex");
  }

  /** Estampa el hash de integridad sobre la evidencia (mutación in-place). */
  static stamp(evidence: Evidence): Evidence {
    evidence.integrity_hash = EvidenceIntegrity.compute_hash(evidence);
    return evidence;
  }

  /** True sólo si el integrity_hash guardado coincide con el recalculado. */
  static verify(evidence: Evidence): boolean {
    if (!evidence.integrity_hash) return false;
    const recomputed = EvidenceIntegrity.compute_hash(evidence);
    // Comparación en tiempo constante.
    if (recomputed.length !== evidence.integrity_hash.length) return false;
    let result = 0;
    for (let i = 0; i < recomputed.length; i++) {
      result |= recomputed.charCodeAt(i) ^ evidence.integrity_hash.charCodeAt(i);
    }
    return result === 0;
  }

  /** Lanza si la evidencia fue manipulada. */
  static assert_intact(evidence: Evidence): void {
    if (!EvidenceIntegrity.verify(evidence)) {
      throw new Error(
        `evidence integrity violation: hash mismatch for ${evidence.evidence_id}`,
      );
    }
  }

  /** True sólo si la evidencia fue manipulada. */
  static detect_tampering(evidence: Evidence): boolean {
    return !EvidenceIntegrity.verify(evidence);
  }
}
