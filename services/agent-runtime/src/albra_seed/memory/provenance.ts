/**
 * MemoryProvenance — regla FACT unificada de memoria (BLOQ-MEM).
 *
 * Un registro de memoria SOLO puede nacer con is_fact=true si la evidencia
 * que lo respalda pasa la doble compuerta (confianza >= 0.9 Y source_type
 * {tool, external, verified_provider}). UNKNOWN jamás se convierte en FACT.
 */

import { FACT_MIN_CONFIDENCE, FACT_SOURCE_TYPES } from "../core/constants.ts";
import { ContractViolationError } from "../core/errors.ts";
import type { EvidenceRecord, MemoryRecord, MemoryWriteInput } from "../core/types.ts";
import { is_fact_eligible } from "../evidence/manager.ts";

export interface MemoryEvidenceRef {
  type?: EvidenceRecord["type"];
  source_type: string;
  confidence: number;
}

export class MemoryProvenance {
  /**
   * ¿Puede este input escribirse como FACT? Reutiliza la compuerta del
   * EvidenceManager para que la regla viva en UN solo lugar.
   */
  static can_be_fact(e: MemoryEvidenceRef): boolean {
    return is_fact_eligible({ source_type: e.source_type, confidence: e.confidence });
  }

  /** Aplica evidencia a un input de escritura (is_fact + confidence). */
  static apply_evidence(input: MemoryWriteInput, evidence?: MemoryEvidenceRef): MemoryWriteInput {
    if (!evidence) {
      return { ...input, is_fact: false, confidence: input.confidence ?? 0.5 };
    }
    if (!MemoryProvenance.can_be_fact(evidence)) {
      return { ...input, is_fact: false, confidence: Math.min(evidence.confidence, input.confidence ?? evidence.confidence) };
    }
    return { ...input, is_fact: true, confidence: evidence.confidence };
  }

  /** Verificación dura sobre un registro ya escrito (para tests/auditoría). */
  static assert_fact(record: MemoryRecord): void {
    if (!record.is_fact) {
      throw new ContractViolationError("el registro no está marcado como FACT", { id: record.id });
    }
    if (record.confidence < FACT_MIN_CONFIDENCE) {
      throw new ContractViolationError("FACT exige confidence >= 0.9", {
        id: record.id,
        confidence: record.confidence,
      });
    }
    const source = (record.metadata["source_type"] as string | undefined) ?? "unknown";
    if (!(FACT_SOURCE_TYPES as readonly string[]).includes(source)) {
      throw new ContractViolationError("FACT exige source_type verificable", {
        id: record.id,
        source_type: source,
      });
    }
  }
}
