/**
 * CapabilityResolver — verifica que los prerrequisitos de una capability
 * estén satisfechos.
 *
 * Espejo Node de `capabilities/resolver.py`. Una Capability exige tools,
 * providers y permissions; el resolver comprueba cada requisito contra los
 * conjuntos disponibles y devuelve una `Resolution` estructurada con
 * `satisfied` + `missing`.
 */

import { NotFoundError } from "../core/errors.ts";

/** Capability registrada (campos usados por el resolver; espejo de core/base.py). */
export interface RegisteredCapability {
  name: string;
  requires_tools: string[];
  requires_providers: string[];
  requires_permissions: string[];
}

/**
 * Contrato mínimo del registro que el resolver necesita (espejo de la API
 * de capabilities/registry.py: get/is_enabled/list). `get` lanza
 * CapabilityNotFoundError si la capability no está registrada.
 */
export interface CapabilityRegistryContract {
  get(name: string): RegisteredCapability;
  is_enabled(name: string): boolean;
  list(): string[];
}

/** La capability solicitada no existe en el registro (espejo de registry.py). */
export class CapabilityNotFoundError extends NotFoundError {
  constructor(name: string) {
    super(`capability '${name}' no registrada`, { name });
  }
}

/** Conjuntos disponibles iniciales del resolver. */
export interface CapabilityResolverOptions {
  available_tools?: Iterable<string>;
  available_providers?: Iterable<string>;
  available_permissions?: Iterable<string>;
}

/** Resultado de resolver los prerrequisitos de una capability (dataclass). */
export interface ResolutionInit {
  capability: string;
  satisfied: boolean;
  missing_tools?: string[];
  missing_providers?: string[];
  missing_permissions?: string[];
  reasons?: string[];
}

export class Resolution {
  capability: string;
  satisfied: boolean;
  missing_tools: string[];
  missing_providers: string[];
  missing_permissions: string[];
  reasons: string[];

  constructor(init: ResolutionInit) {
    this.capability = init.capability;
    this.satisfied = init.satisfied;
    this.missing_tools = [...(init.missing_tools ?? [])];
    this.missing_providers = [...(init.missing_providers ?? [])];
    this.missing_permissions = [...(init.missing_permissions ?? [])];
    this.reasons = [...(init.reasons ?? [])];
  }

  /** Serialización JSON (espejo de to_dict()). */
  to_dict(): Record<string, unknown> {
    return {
      capability: this.capability,
      satisfied: this.satisfied,
      missing: {
        tools: [...this.missing_tools],
        providers: [...this.missing_providers],
        permissions: [...this.missing_permissions],
      },
      reasons: [...this.reasons],
    };
  }
}

/**
 * Dada una capability deseada + conjuntos disponibles de tools/providers/
 * permissions, determina si la capability puede ejercerse.
 */
export class CapabilityResolver {
  readonly registry: CapabilityRegistryContract;
  available_tools: Set<string>;
  available_providers: Set<string>;
  available_permissions: Set<string>;

  constructor(registry: CapabilityRegistryContract, opts: CapabilityResolverOptions = {}) {
    this.registry = registry;
    this.available_tools = new Set(opts.available_tools ?? []);
    this.available_providers = new Set(opts.available_providers ?? []);
    this.available_permissions = new Set(opts.available_permissions ?? []);
  }

  /** Actualiza el conjunto de tools disponibles. */
  set_available_tools(tools: Iterable<string>): void {
    this.available_tools = new Set(tools);
  }

  /** Actualiza el conjunto de providers disponibles. */
  set_available_providers(providers: Iterable<string>): void {
    this.available_providers = new Set(providers);
  }

  /** Actualiza el conjunto de permissions disponibles. */
  set_available_permissions(permissions: Iterable<string>): void {
    this.available_permissions = new Set(permissions);
  }

  resolve(name: string): Resolution {
    let cap: RegisteredCapability;
    try {
      cap = this.registry.get(name);
    } catch (error) {
      if (error instanceof CapabilityNotFoundError) {
        return new Resolution({
          capability: name,
          satisfied: false,
          reasons: [`capability '${name}' not registered`],
        });
      }
      throw error;
    }

    if (!this.registry.is_enabled(name)) {
      return new Resolution({
        capability: name,
        satisfied: false,
        reasons: [`capability '${name}' is disabled`],
      });
    }

    const missing_tools = cap.requires_tools.filter((t) => !this.available_tools.has(t));
    const missing_providers = cap.requires_providers.filter(
      (p) => !this.available_providers.has(p),
    );
    const missing_permissions = cap.requires_permissions.filter(
      (p) => !this.available_permissions.has(p),
    );

    const satisfied =
      missing_tools.length === 0 &&
      missing_providers.length === 0 &&
      missing_permissions.length === 0;

    const reasons: string[] = [];
    if (missing_tools.length > 0) {
      reasons.push(`missing tools: ${JSON.stringify(missing_tools)}`);
    }
    if (missing_providers.length > 0) {
      reasons.push(`missing providers: ${JSON.stringify(missing_providers)}`);
    }
    if (missing_permissions.length > 0) {
      reasons.push(`missing permissions: ${JSON.stringify(missing_permissions)}`);
    }
    return new Resolution({
      capability: name,
      satisfied,
      missing_tools,
      missing_providers,
      missing_permissions,
      reasons,
    });
  }

  resolve_all(): Resolution[] {
    return this.registry.list().map((n) => this.resolve(n));
  }
}
