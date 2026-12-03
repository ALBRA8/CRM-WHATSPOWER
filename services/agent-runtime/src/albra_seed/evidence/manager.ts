/**
 * EvidenceManager — disciplina de evidencia (principio 5 del README):
 *
 * - FACT exige confidence >= 0.9 Y source_type en {tool, external,
 *   verified_provider}.
 * - UNKNOWN NUNCA se promueve a FACT (bloqueado en código, verificado en
 *   tests).
 */

import { randomUUID } from "node:crypto";

import { FACT_MIN_CONFIDENCE, FACT_SOURCE_TYPES } from "../core/constants.ts";
import { ContractViolationError } from "../core/errors.ts";
import type { EvidenceRecord, EvidenceSourceTypeValue, EvidenceType } from "../core/types.ts";

export interface EvidenceInput {
  type?: EvidenceType;
  source_type: EvidenceSourceTypeValue | "reasoning" | "user" | "unknown";
  confidence: number;
  content: string;
  provenance?: string[];
}

export function is_fact_eligible(e: {
  type?: EvidenceType;
  source_type: string;
  confidence: number;
}): boolean {
  const source_ok = (FACT_SOURCE_TYPES as readonly string[]).includes(e.source_type);
  return source_ok && e.confidence >= FACT_MIN_CONFIDENCE;
}

export class EvidenceManager {
  private items = new Map<string, EvidenceRecord>();

  record(input: EvidenceInput): EvidenceRecord {
    const type: EvidenceType = input.type ?? (is_fact_eligible(input) ? "FACT" : "INFERENCE");
    const record: EvidenceRecord = {
      id: randomUUID(),
      type,
      source_type: input.source_type as EvidenceSourceTypeValue,
      confidence: input.confidence,
      content: input.content,
      provenance: input.provenance ?? [],
      created_at: new Date().toISOString(),
    };
    this.items.set(record.id, record);
    return record;
  }

  get(id: string): EvidenceRecord | null {
    return this.items.get(id) ?? null;
  }

  list(): EvidenceRecord[] {
    return [...this.items.values()];
  }

  /**
   * Promoción a FACT con las dos compuertas duras. UNKNOWN se rechaza
   * SIEMPRE, sin importar confidence ni source_type.
   */
  promote_to_fact(id: string): EvidenceRecord {
    const record = this.items.get(id);
    if (!record) throw new ContractViolationError("evidencia no encontrada", { id });
    if (record.type === "UNKNOWN") {
      throw new ContractViolationError(
        "UNKNOWN nunca se promueve a FACT (invariante de evidencia)",
        { id },
      );
    }
    if (record.confidence < FACT_MIN_CONFIDENCE) {
      throw new ContractViolationError(
        `FACT exige confidence >= ${FACT_MIN_CONFIDENCE}`,
        { id, confidence: record.confidence },
      );
    }
    if (!(FACT_SOURCE_TYPES as readonly string[]).includes(record.source_type)) {
      throw new ContractViolationError(
        `FACT exige source_type en {${FACT_SOURCE_TYPES.join(", ")}}`,
        { id, source_type: record.source_type },
      );
    }
    record.type = "FACT";
    return record;
  }
}
