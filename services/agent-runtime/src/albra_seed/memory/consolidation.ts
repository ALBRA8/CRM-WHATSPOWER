/**
 * Política de consolidación de memoria (espejo de memory/consolidation.py).
 *
 * Promueve episodic → semantic cuando confidence >= umbral.
 * NUNCA promueve UNKNOWN → FACT. La promoción sólo opera en el eje
 * EPISODIC → SEMANTIC. La promoción a FACT la gobierna el contrato de
 * evidencia, no la consolidación.
 *
 * Adaptación honesta al modelo Node: el MemoryRecord node no tiene columna
 * memory_type; el eje vive en `metadata["memory_type"]` con valor por
 * defecto "episodic" cuando está ausente.
 */

import type { MemoryRecord } from "../core/types.ts";

export type ConsolidationMemoryType = "episodic" | "semantic" | "decision";

export interface ConsolidationResult {
  promoted: boolean;
  record_id: string;
  old_type: ConsolidationMemoryType;
  new_type: ConsolidationMemoryType | null;
  reason: string;
}

export interface ConsolidationPolicyConfig {
  /** confianza mínima para promover (0..1, default 0.7) */
  confidence_threshold?: number;
  /** veces mínimo accedido (default 0) */
  min_access_count?: number;
  /** exige al menos un evidence id (default false) */
  require_evidence?: boolean;
  /** deshabilitado por diseño; FACT se gobierna en otro sitio */
  allow_fact_promotion?: boolean;
}

function memory_type_of(record: MemoryRecord): ConsolidationMemoryType {
  const t = record.metadata["memory_type"];
  if (t === "semantic" || t === "decision" || t === "episodic") return t;
  return "episodic";
}

export class ConsolidationPolicy {
  readonly confidence_threshold: number;
  readonly min_access_count: number;
  readonly require_evidence: boolean;
  /** Deshabilitado por diseño: FACT se gobierna vía el contrato de evidencia. */
  readonly allow_fact_promotion: boolean;

  constructor(config: ConsolidationPolicyConfig = {}) {
    const t = config.confidence_threshold ?? 0.7;
    if (t < 0 || t > 1) {
      throw new Error("confidence_threshold debe estar en [0, 1]");
    }
    const n = config.min_access_count ?? 0;
    if (n < 0) {
      throw new Error("min_access_count debe ser >= 0");
    }
    this.confidence_threshold = t;
    this.min_access_count = n;
    this.require_evidence = config.require_evidence ?? false;
    this.allow_fact_promotion = config.allow_fact_promotion ?? false;
  }

  should_consolidate(record: MemoryRecord): boolean {
    if (memory_type_of(record) !== "episodic") return false;
    if (record.confidence < this.confidence_threshold) return false;
    if (this.min_access_count > 0) {
      const accesses = record.metadata["access_count"];
      if (typeof accesses !== "number" || accesses < this.min_access_count) return false;
    }
    if (this.require_evidence) {
      const ev = record.metadata["evidence_ids"];
      if (!Array.isArray(ev) || ev.length === 0) return false;
    }
    // nunca se auto-promueve un registro marcado UNKNOWN a FACT (el flag
    // is_fact refleja la evidencia subyacente). Si is_fact es false no
    // podemos fabricarlo.
    return true;
  }

  consolidate(record: MemoryRecord): ConsolidationResult {
    if (!this.should_consolidate(record)) {
      return {
        promoted: false,
        record_id: record.id,
        old_type: memory_type_of(record),
        new_type: null,
        reason: "policy conditions not met",
      };
    }
    const old = memory_type_of(record);
    record.metadata["memory_type"] = "semantic";
    const prev = record.metadata["revision"];
    record.metadata["revision"] = (typeof prev === "number" ? prev : 1) + 1;
    // is_fact queda igual — la consolidación jamás auto-promueve a FACT
    return {
      promoted: true,
      record_id: record.id,
      old_type: old,
      new_type: "semantic",
      reason: "confidence threshold met",
    };
  }

  /** Compuerta dura: esta política nunca promueve nada a FACT.
   * La promoción a FACT debe pasar por el EvidenceContract. */
  can_promote_to_fact(_record: MemoryRecord): boolean {
    return false;
  }
}
