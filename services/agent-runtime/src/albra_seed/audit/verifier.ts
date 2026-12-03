/**
 * ChainVerifier — verificación de integridad de la cadena tamper-evident.
 */

import { compute_content_hash } from "./tamper_evident.ts";
import { AUDIT_GENESIS_HASH } from "../core/constants.ts";
import type { ChainVerificationResult, TamperEvidentEntry } from "../core/types.ts";

export class ChainVerifier {
  /** Recalcula la cadena completa; reporta el PRIMER eslabón roto. */
  static verify_chain(entries: TamperEvidentEntry[]): ChainVerificationResult {
    let prev_hash = AUDIT_GENESIS_HASH;
    for (const entry of entries) {
      if (entry.prev_hash !== prev_hash) {
        return {
          valid: false,
          broken_at: entry.seq,
          expected_hash: prev_hash,
          actual_hash: entry.prev_hash,
        };
      }
      const expected = compute_content_hash(entry);
      if (entry.content_hash !== expected) {
        return {
          valid: false,
          broken_at: entry.seq,
          expected_hash: expected,
          actual_hash: entry.content_hash,
        };
      }
      prev_hash = entry.content_hash;
    }
    return { valid: true, broken_at: null };
  }
}
