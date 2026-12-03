/**
 * ReadinessProbe — true solo cuando TODOS los componentes críticos están
 * sanos.
 *
 * Espejo Node de `observability/readiness.py`. Un componente "crítico" es
 * aquel registrado como tal; la sonda devuelve true si y solo si cada
 * componente crítico reporta HEALTHY (o WARNING, que se considera servible
 * aunque degradado). Estados NOT_CONFIGURED / NOT_VERIFIED / BLOCKED / ERROR
 * provocan readiness=false.
 *
 * NOTA: define su propio contrato del HealthMonitor (register/get con
 * HealthState, espejo de observability/health.py) porque
 * `observability/health.ts` ya declara otro monitor con otra forma y no se
 * toca.
 */

/** Espejo del enum HealthState de core/types.py. */
export type HealthState =
  | "healthy"
  | "degraded"
  | "warning"
  | "error"
  | "blocked"
  | "not_configured"
  | "not_verified";

/** Reporte de salud de un componente (espejo de HealthReport). */
export interface HealthReportLike {
  name: string;
  state: HealthState;
  message?: string | null;
  reported_at?: string;
}

/** Contrato mínimo del monitor que la sonda necesita (register/get). */
export interface HealthMonitorLike {
  register(name: string): void;
  get(name: string): HealthReportLike | null | undefined;
}

// Estados considerados "ready" para servir tráfico. WARNING cuenta como
// ready porque el componente sigue operacional, solo degradado.
const READY_STATES: ReadonlySet<HealthState> = new Set<HealthState>(["healthy", "warning"]);

export interface NotReadyReason {
  component: string;
  state: string;
  message: string;
}

export interface ReadinessSnapshot {
  ready: boolean;
  critical_components: string[];
  not_ready_reasons: NotReadyReason[];
}

/** Determina si el agente está listo para servir peticiones. */
export class ReadinessProbe {
  private readonly _monitor: HealthMonitorLike;
  private readonly _critical = new Set<string>();

  constructor(monitor: HealthMonitorLike) {
    this._monitor = monitor;
  }

  mark_critical(name: string): void {
    this._critical.add(name);
    // Garantiza que el componente exista en el monitor con default
    // NOT_CONFIGURED para que aparezca en los snapshots.
    this._monitor.register(name);
  }

  unmark_critical(name: string): void {
    this._critical.delete(name);
  }

  critical_components(): string[] {
    return [...this._critical].sort();
  }

  /** True si y solo si cada componente crítico está en un estado READY. */
  ready(): boolean {
    if (this._critical.size === 0) {
      // Sin componentes críticos declarados — por convención NOT ready,
      // porque el operador no nos dijo qué comprobar.
      return false;
    }
    for (const name of this._critical) {
      const report = this._monitor.get(name);
      if (!report) return false;
      if (!READY_STATES.has(report.state)) return false;
    }
    return true;
  }

  /** Lista {component, state, message} por cada crítico no listo. */
  not_ready_reasons(): NotReadyReason[] {
    const reasons: NotReadyReason[] = [];
    for (const name of this._critical) {
      const report = this._monitor.get(name);
      if (!report) {
        reasons.push({ component: name, state: "missing", message: "not registered" });
        continue;
      }
      if (!READY_STATES.has(report.state)) {
        reasons.push({
          component: name,
          state: report.state,
          message: report.message ?? "",
        });
      }
    }
    return reasons;
  }

  snapshot(): ReadinessSnapshot {
    return {
      ready: this.ready(),
      // Espejo fiel: orden de inserción (critical_components() sí ordena).
      critical_components: [...this._critical],
      not_ready_reasons: this.not_ready_reasons(),
    };
  }
}
