/**
 * InMemoryProvenanceStore — persistencia de cadenas de provenance en RAM.
 * (El store SQLite llega en fase 2; fase 1 declara la interfaz honestamente.)
 */

import type { ProvenanceChainData } from "../core/types.ts";
import type { ProvenanceChain } from "./chain.ts";

export interface ProvenanceStore {
  save(chain: ProvenanceChain): Promise<void>;
  load(id: string): Promise<ProvenanceChainData | null>;
  list(): Promise<ProvenanceChainData[]>;
}

export class InMemoryProvenanceStore implements ProvenanceStore {
  private chains = new Map<string, ProvenanceChainData>();

  async save(chain: ProvenanceChain): Promise<void> {
    this.chains.set(chain.id, chain.to_data());
  }

  async load(id: string): Promise<ProvenanceChainData | null> {
    return this.chains.get(id) ?? null;
  }

  async list(): Promise<ProvenanceChainData[]> {
    return [...this.chains.values()];
  }
}
