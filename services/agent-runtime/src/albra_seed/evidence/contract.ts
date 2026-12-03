/**
 * Contrato formal de evidencia — extiende Evidence con reglas de validación
 * (espejo de evidence/contract.py).
 *
 * Reglas (INNEGOCIABLES):
 *   - FACT exige confidence >= FACT_MIN_CONFIDENCE (0.9)
 *     Y source_type en FACT_ALLOWED_SOURCES = {tool, external, verified_provider}
 *   - INFERENCE nunca se auto-promueve a FACT
 *   - UNKNOWN nunca se auto-promueve a FACT
 *
 * NOTA: el tipo `Evidence` aquí es el espejo fiel de `core/types.py`
 * (EvidenceType con valores "fact"/"inference"/"assumption"/"unknown"). Es
 * SEPARADO del EvidenceRecord de core/types.ts / evidence/manager.ts, que no
 * se tocan.
 */

import { new_id } from "../core/types.ts";
import { ValidationError } from "../core/errors.ts";

export const FACT_MIN_CONFIDENCE: number = 0.9;

export const FACT_ALLOWED_SOURCES: ReadonlySet<string> = new Set([
  "tool",
  "external",
  "verified_provider",
]);

/** Espejo de EvidenceType de core/types.py (valores snake_case). */
export type EvidenceType = "fact" | "inference" | "assumption" | "unknown";

/** Lanzada cuando la evidencia viola el contrato. */
export class EvidenceValidationError extends ValidationError {
  constructor(message: string) {
    super(message);
    this.name = "EvidenceValidationError";
  }
}

/** Contrato de evidencia (espejo del modelo pydantic Evidence). */
export interface Evidence {
  evidence_id: string;
  source: string;
  /** tool | provider | user | agent | external */
  source_type: string;
  timestamp: string;
  content: unknown;
  /** Referencia URL/ruta/hash si el content es grande. */
  content_ref: string | null;
  evidence_type: EvidenceType;
  /** 0.0 .. 1.0 */
  confidence: number;
  /** Cadena de evidence_ids. */
  provenance: string[];
  execution_id: string | null;
  integrity_hash: string | null;
}

/** Fábrica con los defaults del modelo pydantic Evidence. */
export function create_evidence(init: {
  evidence_id?: string;
  source: string;
  source_type: string;
  content?: unknown;
  content_ref?: string | null;
  evidence_type?: EvidenceType;
  confidence?: number;
  provenance?: string[];
  execution_id?: string | null;
  integrity_hash?: string | null;
  timestamp?: string;
}): Evidence {
  return {
    evidence_id: init.evidence_id ?? new_id("ev"),
    source: init.source,
    source_type: init.source_type,
    timestamp: init.timestamp ?? new Date().toISOString(),
    content: init.content ?? null,
    content_ref: init.content_ref ?? null,
    evidence_type: init.evidence_type ?? "unknown",
    confidence: init.confidence ?? 0.0,
    provenance: [...(init.provenance ?? [])],
    execution_id: init.execution_id ?? null,
    integrity_hash: init.integrity_hash ?? null,
  };
}

/** Contrato formal de evidencia. */
export class EvidenceContract {
  min_confidence_for_fact: number;
  allowed_sources_for_fact: ReadonlySet<string>;

  constructor(init?: {
    min_confidence_for_fact?: number;
    allowed_sources_for_fact?: ReadonlySet<string>;
  }) {
    this.min_confidence_for_fact =
      init?.min_confidence_for_fact ?? FACT_MIN_CONFIDENCE;
    this.allowed_sources_for_fact =
      init?.allowed_sources_for_fact ?? FACT_ALLOWED_SOURCES;
  }

  /**
   * Valida una evidencia contra el contrato. Devuelve la evidencia SIN
   * cambios. Lanza EvidenceValidationError si hay violación.
   */
  validate(evidence: Evidence): Evidence {
    if (evidence.confidence < 0.0 || evidence.confidence > 1.0) {
      throw new EvidenceValidationError(
        `confidence must be in [0,1]; got ${evidence.confidence}`,
      );
    }
    if (evidence.evidence_type === "fact") {
      if (evidence.confidence < this.min_confidence_for_fact) {
        throw new EvidenceValidationError(
          `FACT requires confidence >= ${this.min_confidence_for_fact}; ` +
            `got ${evidence.confidence}`,
        );
      }
      if (!this.allowed_sources_for_fact.has(evidence.source_type)) {
        const sorted = [...this.allowed_sources_for_fact].sort();
        throw new EvidenceValidationError(
          `FACT requires source_type in [${sorted.join(", ")}]; ` +
            `got '${evidence.source_type}'`,
        );
      }
    }
    return evidence;
  }

  /**
   * True sólo si esta evidencia cumple TODOS los requisitos de FACT.
   * Aun cuando sea true, el llamador debe pedir la promoción explícitamente;
   * el contrato jamás promueve en silencio a INFERENCE o UNKNOWN.
   */
  can_promote_to_fact(evidence: Evidence): boolean {
    if (evidence.evidence_type === "fact") return true;
    if (evidence.confidence < this.min_confidence_for_fact) return false;
    if (!this.allowed_sources_for_fact.has(evidence.source_type)) return false;
    return true;
  }

  /**
   * Compuerta de promoción EXPLÍCITA.
   *
   * Sólo evidencia INFERENCE de una fuente y confianza cualificantes puede
   * promoverse — y el llamador debe invocar esto. UNKNOWN jamás se promueve.
   */
  promote_to_fact(evidence: Evidence): Evidence {
    if (evidence.evidence_type === "unknown") {
      throw new EvidenceValidationError(
        "UNKNOWN evidence cannot be promoted to FACT (contract hard rule)",
      );
    }
    if (evidence.evidence_type === "fact") {
      return this.validate(evidence);
    }
    if (!this.can_promote_to_fact(evidence)) {
      throw new EvidenceValidationError(
        "evidence does not meet FACT requirements: " +
          `confidence=${evidence.confidence} source_type='${evidence.source_type}'`,
      );
    }
    evidence.evidence_type = "fact";
    evidence.timestamp = new Date().toISOString();
    return this.validate(evidence);
  }

  /** Crea una evidencia FACT validada. */
  new_fact(init: {
    source: string;
    source_type: string;
    content?: unknown;
    content_ref?: string | null;
    confidence?: number;
    execution_id?: string | null;
    evidence_ids?: string[] | null;
  }): Evidence {
    const ev = create_evidence({
      source: init.source,
      source_type: init.source_type,
      content: init.content,
      content_ref: init.content_ref ?? null,
      evidence_type: "fact",
      confidence: init.confidence ?? 1.0,
      provenance: [...(init.evidence_ids ?? [])],
      execution_id: init.execution_id ?? null,
    });
    return this.validate(ev);
  }

  /** Crea una evidencia INFERENCE validada. */
  new_inference(init: {
    source: string;
    source_type?: string;
    content?: unknown;
    confidence?: number;
    execution_id?: string | null;
  }): Evidence {
    const ev = create_evidence({
      source: init.source,
      source_type: init.source_type ?? "agent",
      content: init.content,
      evidence_type: "inference",
      confidence: init.confidence ?? 0.5,
      execution_id: init.execution_id ?? null,
    });
    return this.validate(ev);
  }

  /** Crea una evidencia UNKNOWN validada (confianza 0). */
  new_unknown(init: {
    source: string;
    source_type?: string;
    content?: unknown;
    execution_id?: string | null;
  }): Evidence {
    const ev = create_evidence({
      source: init.source,
      source_type: init.source_type ?? "agent",
      content: init.content,
      evidence_type: "unknown",
      confidence: 0.0,
      execution_id: init.execution_id ?? null,
    });
    return this.validate(ev);
  }
}
