/**
 * ProvenanceChain + ProvenanceTracker — linaje de datos.
 *
 * Cada decisión/escritura relevante encadena pasos (actor, acción, recurso)
 * correlacionados. El chain verifica que la secuencia sea continua.
 */

import { randomUUID } from "node:crypto";

import { IntegrityError } from "../core/errors.ts";
import type { ProvenanceChainData, ProvenanceStep } from "../core/types.ts";

export class ProvenanceChain {
  readonly id: string;
  readonly steps: ProvenanceStep[] = [];
  readonly created_at: string;

  constructor(id?: string) {
    this.id = id ?? randomUUID();
    this.created_at = new Date().toISOString();
  }

  append(step: Omit<ProvenanceStep, "seq" | "at"> & { at?: string }): ProvenanceStep {
    const full: ProvenanceStep = {
      seq: this.steps.length + 1,
      actor: step.actor,
      action: step.action,
      resource: step.resource ?? null,
      at: step.at ?? new Date().toISOString(),
      correlation_id: step.correlation_id ?? null,
    };
    this.steps.push(full);
    return full;
  }

  /** Verificación de continuidad de la secuencia (1..n sin huecos). */
  verify(): { valid: boolean; broken_at: number | null } {
    for (let i = 0; i < this.steps.length; i++) {
      if (this.steps[i]!.seq !== i + 1) {
        return { valid: false, broken_at: i + 1 };
      }
    }
    return { valid: true, broken_at: null };
  }

  to_data(): ProvenanceChainData {
    return { id: this.id, steps: [...this.steps], created_at: this.created_at };
  }
}

export class ProvenanceTracker {
  private chains = new Map<string, ProvenanceChain>();

  /** Inicia una cadena y devuelve su id. */
  start(): string {
    const chain = new ProvenanceChain();
    this.chains.set(chain.id, chain);
    return chain.id;
  }

  track(
    chain_id: string,
    step: { actor: string; action: string; resource?: string; correlation_id?: string },
  ): ProvenanceStep {
    const chain = this.chains.get(chain_id);
    if (!chain) throw new IntegrityError("cadena de provenance no encontrada", { chain_id });
    return chain.append(step);
  }

  get(chain_id: string): ProvenanceChain | null {
    return this.chains.get(chain_id) ?? null;
  }

  list(): ProvenanceChainData[] {
    return [...this.chains.values()].map((c) => c.to_data());
  }
}
