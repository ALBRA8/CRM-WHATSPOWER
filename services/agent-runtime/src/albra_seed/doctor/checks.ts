/**
 * CheckRegistry + CheckResult — primitivas de checks diagnósticos
 * (espejo de doctor/checks.py).
 *
 * Un "check" es una función async que sondea UN componente y devuelve un
 * `CheckResult`. Los checks DEBEN ejecutar su sondeo de verdad — NO pueden
 * devolver healthy+implemented por simple inspección estructural. Esa es la
 * diferencia entre "el Doctor dice que funciona" y "el Doctor dice que está".
 *
 * Los 10 checks builtin viven en `doctor/builtin_checks.ts`.
 */

import type { HealthState, ImplementationStatus } from "./report.ts";
import { component_diagnostic, type ComponentDiagnostic } from "./report.ts";

/** Resultado de un check diagnóstico individual (dataclass en el Python). */
export class CheckResult {
  name: string;
  status: HealthState;
  implementation_status: ImplementationStatus;
  details = "";
  evidence: string[] = [];
  duration_ms: number | null = null;

  constructor(init: {
    name: string;
    status: HealthState;
    implementation_status: ImplementationStatus;
    details?: string;
    evidence?: string[];
    duration_ms?: number | null;
  }) {
    this.name = init.name;
    this.status = init.status;
    this.implementation_status = init.implementation_status;
    this.details = init.details ?? "";
    this.evidence = [...(init.evidence ?? [])];
    this.duration_ms = init.duration_ms ?? null;
  }

  to_diagnostic(): ComponentDiagnostic {
    return component_diagnostic({
      name: this.name,
      status: this.status,
      implementation_status: this.implementation_status,
      details: this.details,
      evidence: this.evidence,
      duration_ms: this.duration_ms,
    });
  }
}

/** Firma de un check: async, sin argumentos, devuelve CheckResult. */
export type CheckFn = () => Promise<CheckResult>;

function repr_like(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}(${JSON.stringify(error.message)})`;
  }
  return `${typeof error}(${JSON.stringify(String(error))})`;
}

/**
 * Registro de checks nombrados.
 *
 * El registro es síncrono — sólo `run` / `run_all` son async. Los checks se
 * guardan por nombre (uno por nombre); re-registrar sobreescribe.
 */
export class CheckRegistry {
  private _checks = new Map<string, CheckFn>();

  register(name: string, fn: CheckFn): void {
    this._checks.set(name, fn);
  }

  unregister(name: string): boolean {
    return this._checks.delete(name);
  }

  /** Nombres ordenados alfabéticamente. */
  names(): string[] {
    return [...this._checks.keys()].sort();
  }

  get(name: string): CheckFn | null {
    return this._checks.get(name) ?? null;
  }

  /**
   * Ejecuta un check por nombre. Si no existe: not_configured. Si lanza:
   * error + not_verified (el doctor jamás se cae por un check roto).
   */
  async run(name: string): Promise<CheckResult> {
    const fn = this._checks.get(name);
    if (!fn) {
      return new CheckResult({
        name,
        status: "not_configured",
        implementation_status: "not_configured",
        details: `no check registered for '${name}'`,
      });
    }
    const start = performance.now();
    try {
      const result = await fn();
      if (result.duration_ms === null) {
        result.duration_ms = performance.now() - start;
      }
      return result;
    } catch (error) {
      const elapsed = performance.now() - start;
      return new CheckResult({
        name,
        status: "error",
        implementation_status: "not_verified",
        details: `check raised: ${repr_like(error)}`,
        evidence: [],
        duration_ms: elapsed,
      });
    }
  }

  /** Ejecuta todos los checks (ordenados) en paralelo. */
  async run_all(): Promise<CheckResult[]> {
    if (this._checks.size === 0) return [];
    const names = this.names();
    return Promise.all(names.map((name) => this.run(name)));
  }
}
