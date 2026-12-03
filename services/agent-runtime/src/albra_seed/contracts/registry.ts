/**
 * ContractRegistry — registro central de contratos de la semilla.
 */

import type { Contract } from "./base.ts";

export class ContractRegistry {
  private contracts = new Map<string, Contract<unknown>>();

  register(contract: Contract<unknown>): void {
    if (this.contracts.has(contract.name)) {
      // Re-registrar sobreescribe (igual que Runtime.register de slots).
      this.contracts.delete(contract.name);
    }
    this.contracts.set(contract.name, contract);
  }

  get(name: string): Contract<unknown> | null {
    return this.contracts.get(name) ?? null;
  }

  require(name: string): Contract<unknown> {
    const contract = this.get(name);
    if (!contract) {
      throw new Error(`contrato no registrado: ${name}`);
    }
    return contract;
  }

  names(): string[] {
    return [...this.contracts.keys()].sort();
  }

  list(): { name: string; version: string }[] {
    return [...this.contracts.values()].map((c) => c.describe());
  }
}

/** Contratos de frontera registrados por defecto en el startup. */
export function create_default_contract_registry(): ContractRegistry {
  // Los esquemas concretos de HTTP viven en api/schemas.ts; el registro base
  // solo expone el mecanismo. Se crea vacío para no acoplar la semilla a HTTP.
  return new ContractRegistry();
}
