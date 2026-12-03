/**
 * CapabilityMatrix — mapa capability → requisitos + riesgo.
 *
 * Espejo Node de `capabilities/matrix.py`. Lo consume la capa de política para
 * saber qué exige cada capability (tools/providers/permissions) y su nivel de
 * riesgo, sin recorrer los objetos de capability en cada evaluación.
 */

import { z } from "zod";

import { ValidationError } from "../core/errors.ts";

/** Espejo del enum `RiskLevel` de core/types.py (unión de literales). */
export type RiskLevel = "low" | "medium" | "high" | "critical" | "unknown";

/** Valores de RiskLevel congelados para iteración/validación. */
export const RISK_LEVELS = ["low", "medium", "high", "critical", "unknown"] as const;

const RISK_LEVEL_SCHEMA = z.enum(RISK_LEVELS);

/**
 * Entrada del snapshot de un registro de capabilities (espejo del dict que
 * devuelve `CapabilityRegistry.snapshot()` en capabilities/registry.py).
 */
export interface CapabilityRegistrySnapshotEntry {
  name: string;
  version?: string;
  enabled?: boolean;
  requires_tools: string[];
  requires_providers: string[];
  requires_permissions: string[];
  risk_level: string;
  is_external: boolean;
}

/** Cualquier registro capaz de exponer un snapshot de capabilities. */
export interface CapabilitySnapshotSource {
  snapshot(): CapabilityRegistrySnapshotEntry[];
}

/** Entrada de la matriz (espejo del dataclass MatrixEntry). */
export interface MatrixEntryInit {
  capability: string;
  requires_tools?: string[];
  requires_providers?: string[];
  requires_permissions?: string[];
  risk_level?: RiskLevel;
  is_external?: boolean;
  extra?: Record<string, unknown>;
}

export class MatrixEntry {
  capability: string;
  requires_tools: string[];
  requires_providers: string[];
  requires_permissions: string[];
  risk_level: RiskLevel;
  is_external: boolean;
  extra: Record<string, unknown>;

  constructor(init: MatrixEntryInit) {
    this.capability = init.capability;
    this.requires_tools = [...(init.requires_tools ?? [])];
    this.requires_providers = [...(init.requires_providers ?? [])];
    this.requires_permissions = [...(init.requires_permissions ?? [])];
    this.risk_level = init.risk_level ?? "low";
    this.is_external = init.is_external ?? false;
    this.extra = { ...(init.extra ?? {}) };
  }

  /** Serialización JSON (espejo de to_dict()). */
  to_dict(): Record<string, unknown> {
    return {
      capability: this.capability,
      requires_tools: [...this.requires_tools],
      requires_providers: [...this.requires_providers],
      requires_permissions: [...this.requires_permissions],
      risk_level: this.risk_level,
      is_external: this.is_external,
      extra: { ...this.extra },
    };
  }
}

/** Opciones de alta manual en la matriz (espejo de los kwargs de add()). */
export interface MatrixAddOptions {
  requires_tools?: string[];
  requires_providers?: string[];
  requires_permissions?: string[];
  risk_level?: RiskLevel;
  is_external?: boolean;
  extra?: Record<string, unknown>;
}

/**
 * Tabla de consulta estática construida desde el registro. La capa de
 * política la usa para determinar autonomía/permisos requeridos sin
 * atravesar objetos de capability en cada evaluación.
 */
export class CapabilityMatrix {
  private _entries = new Map<string, MatrixEntry>();

  constructor(registry?: CapabilitySnapshotSource) {
    if (registry !== undefined) {
      this.load_from_registry(registry);
    }
  }

  /** Carga las entradas desde el snapshot del registro. */
  load_from_registry(registry: CapabilitySnapshotSource): void {
    for (const snap of registry.snapshot()) {
      // Espejo de RiskLevel(snap["risk_level"]): validación activa (ValueError).
      const parsed = RISK_LEVEL_SCHEMA.safeParse(snap.risk_level);
      if (!parsed.success) {
        throw new ValidationError(
          `risk_level inválido en snapshot de capabilities: '${snap.risk_level}'`,
          { capability: snap.name, risk_level: snap.risk_level },
        );
      }
      this._entries.set(
        snap.name,
        new MatrixEntry({
          capability: snap.name,
          requires_tools: snap.requires_tools,
          requires_providers: snap.requires_providers,
          requires_permissions: snap.requires_permissions,
          risk_level: parsed.data,
          is_external: snap.is_external,
        }),
      );
    }
  }

  /** Alta manual (o sobrescritura) de una entrada. */
  add(capability: string, opts: MatrixAddOptions = {}): MatrixEntry {
    const entry = new MatrixEntry({
      capability,
      requires_tools: opts.requires_tools ?? [],
      requires_providers: opts.requires_providers ?? [],
      requires_permissions: opts.requires_permissions ?? [],
      risk_level: opts.risk_level ?? "low",
      is_external: opts.is_external ?? false,
      extra: opts.extra ?? {},
    });
    this._entries.set(capability, entry);
    return entry;
  }

  get(capability: string): MatrixEntry | null {
    return this._entries.get(capability) ?? null;
  }

  requires_tools(capability: string): string[] {
    const entry = this._entries.get(capability);
    return entry ? [...entry.requires_tools] : [];
  }

  requires_providers(capability: string): string[] {
    const entry = this._entries.get(capability);
    return entry ? [...entry.requires_providers] : [];
  }

  requires_permissions(capability: string): string[] {
    const entry = this._entries.get(capability);
    return entry ? [...entry.requires_permissions] : [];
  }

  /** Riesgo de la capability; "unknown" si no existe. */
  risk_level(capability: string): RiskLevel {
    const entry = this._entries.get(capability);
    return entry ? entry.risk_level : "unknown";
  }

  is_external(capability: string): boolean {
    const entry = this._entries.get(capability);
    return entry ? entry.is_external : false;
  }

  all(): MatrixEntry[] {
    return [...this._entries.values()];
  }

  snapshot(): Record<string, unknown>[] {
    return [...this._entries.values()].map((e) => e.to_dict());
  }
}
