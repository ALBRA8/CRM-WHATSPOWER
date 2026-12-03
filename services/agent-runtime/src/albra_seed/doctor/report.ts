/**
 * DiagnosticReport — resultado de diagnóstico por componente
 * (espejo de doctor/report.py).
 *
 * Cada componente se describe en DOS ejes ortogonales:
 *
 *  1. `status` (HealthState):
 *       healthy / degraded / warning / error / blocked / not_configured /
 *       not_verified.
 *  2. `implementation_status` (ImplementationStatus):
 *       implemented / mock / placeholder / external_dependency /
 *       not_configured / not_verified.
 *
 * REGLA CRÍTICA (la fuerza el Doctor, no aquí): un componente NO puede
 * reportarse HEALTHY+IMPLEMENTED si sólo está implementado estructuralmente.
 * El Doctor DEBE ejecutar el check de verdad antes de declarar healthy.
 *
 * NOTA: estos tipos son el espejo del report.py Python (valores lowercase).
 * El DiagnosticReport de doctor.ts existente es un módulo SEPARADO que no se
 * toca; los nombres iguales en módulos distintos coexisten.
 */

/** Estado de salud (espejo de HealthState de core/types.py). */
export type HealthState =
  | "healthy"
  | "degraded"
  | "warning"
  | "error"
  | "blocked"
  | "not_configured"
  | "not_verified";

/** Qué tan completo está el cableado de un componente, independiente de la salud. */
export type ImplementationStatus =
  | "implemented"
  | "mock"
  | "placeholder"
  | "external_dependency"
  | "not_configured"
  | "not_verified";

/** Entrada de diagnóstico por componente. */
export interface ComponentDiagnostic {
  name: string;
  status: HealthState;
  implementation_status: ImplementationStatus;
  details: string;
  evidence: string[];
  checked_at: string;
  duration_ms: number | null;
}

function new_diagnostic(init: {
  name: string;
  status?: HealthState;
  implementation_status?: ImplementationStatus;
  details?: string;
  evidence?: string[];
  duration_ms?: number | null;
}): ComponentDiagnostic {
  return {
    name: init.name,
    status: init.status ?? "not_verified",
    implementation_status: init.implementation_status ?? "not_verified",
    details: init.details ?? "",
    evidence: [...(init.evidence ?? [])],
    checked_at: new Date().toISOString(),
    duration_ms: init.duration_ms ?? null,
  };
}

/** Reporte de diagnóstico agregado (clase mutable, como el pydantic Python). */
export class DiagnosticReport {
  generated_at: string;
  components: ComponentDiagnostic[];
  overall_status: HealthState;

  constructor(init?: {
    generated_at?: string;
    components?: ComponentDiagnostic[];
    overall_status?: HealthState;
  }) {
    this.generated_at = init?.generated_at ?? new Date().toISOString();
    this.components = init?.components ?? [];
    this.overall_status = init?.overall_status ?? "not_verified";
  }

  /** Añade un diagnóstico y recalcula el estado global. */
  add(diag: ComponentDiagnostic): void {
    this.components.push(diag);
    this._recompute_overall();
  }

  get(name: string): ComponentDiagnostic | null {
    for (const c of this.components) {
      if (c.name === name) return c;
    }
    return null;
  }

  /** Resumen con conteos por status / implementation_status. */
  summary(): {
    overall_status: string;
    component_count: number;
    status_counts: Record<string, number>;
    implementation_counts: Record<string, number>;
  } {
    const status_counts: Record<string, number> = {};
    const impl_counts: Record<string, number> = {};
    for (const c of this.components) {
      status_counts[c.status] = (status_counts[c.status] ?? 0) + 1;
      impl_counts[c.implementation_status] =
        (impl_counts[c.implementation_status] ?? 0) + 1;
    }
    return {
      overall_status: this.overall_status,
      component_count: this.components.length,
      status_counts,
      implementation_counts: impl_counts,
    };
  }

  to_dict(): Record<string, unknown> {
    return {
      generated_at: this.generated_at,
      overall_status: this.overall_status,
      summary: this.summary(),
      components: this.components.map((c) => diagnostic_to_dict(c)),
    };
  }

  /** El peor estado gana (rank mayor = peor). */
  private _recompute_overall(): void {
    const rank: Record<HealthState, number> = {
      healthy: 0,
      warning: 1,
      degraded: 2,
      not_verified: 3,
      not_configured: 4,
      blocked: 5,
      error: 6,
    };
    let worst: HealthState = "healthy";
    for (const c of this.components) {
      if (rank[c.status] > rank[worst]) worst = c.status;
    }
    this.overall_status = worst;
  }
}

/** Construye un ComponentDiagnostic con los defaults del Python. */
export function component_diagnostic(init: {
  name: string;
  status?: HealthState;
  implementation_status?: ImplementationStatus;
  details?: string;
  evidence?: string[];
  duration_ms?: number | null;
}): ComponentDiagnostic {
  return new_diagnostic(init);
}

export function diagnostic_to_dict(c: ComponentDiagnostic): Record<string, unknown> {
  return {
    name: c.name,
    status: c.status,
    implementation_status: c.implementation_status,
    details: c.details,
    evidence: [...c.evidence],
    checked_at: c.checked_at,
    duration_ms: c.duration_ms,
  };
}
