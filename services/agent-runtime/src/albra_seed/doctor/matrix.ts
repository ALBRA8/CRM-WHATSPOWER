/**
 * DiagnosticMatrix — COMPONENT × STATUS × IMPLEMENTATION × TEST ×
 * DEPENDENCY × RISK × EVIDENCE × NOTES (espejo de doctor/matrix.py,
 * sección 69 de la especificación).
 *
 * Matriz plana y serializable que describe cada componente en ocho ejes
 * ortogonales. Es la respuesta canónica a "¿qué es real ahora mismo?".
 *
 * Está INTENCIONALMENTE separada de `DiagnosticReport` (que es la observación
 * por corrida). La matriz es la *especificación*; el reporte es la
 * *observación*.
 *
 * NOTA: el método `overlay_report_on_matrix` del Doctor Python vive aquí
 * como función independiente porque doctor.ts existe y no se puede tocar.
 */

import type { HealthState, ImplementationStatus } from "./report.ts";
import type { ComponentDiagnostic, DiagnosticReport } from "./report.ts";

/** Una fila de la matriz de diagnóstico. */
export interface MatrixRow {
  component: string;
  status: HealthState;
  implementation: ImplementationStatus;
  /** Qué test/ejercicio se usó para verificar. */
  test: string;
  /** Dependencia externa (si la hay). */
  dependency: string;
  /** low | medium | high | critical */
  risk: string;
  evidence: string[];
  notes: string;
}

function make_row(init: {
  component: string;
  status?: HealthState;
  implementation?: ImplementationStatus;
  test?: string;
  dependency?: string;
  risk?: string;
  evidence?: string[];
  notes?: string;
}): MatrixRow {
  return {
    component: init.component,
    status: init.status ?? "not_verified",
    implementation: init.implementation ?? "not_verified",
    test: init.test ?? "not run",
    dependency: init.dependency ?? "none",
    risk: init.risk ?? "low",
    evidence: [...(init.evidence ?? [])],
    notes: init.notes ?? "",
  };
}

export function matrix_row_to_dict(r: MatrixRow): Record<string, unknown> {
  return {
    component: r.component,
    status: r.status,
    implementation: r.implementation,
    test: r.test,
    dependency: r.dependency,
    risk: r.risk,
    evidence: [...r.evidence],
    notes: r.notes,
  };
}

/**
 * La matriz completa es deliberadamente una descripción ESTÁTICA de la
 * semilla. Se regenera en cada release. Los componentes EXTERNAL_DEPENDENCY
 * requieren paquetes opcionales que NO son necesarios en modo CORE_ONLY.
 */
const _DEFAULT_ROWS: ReadonlyArray<Record<string, string>> = [
  { component: "runtime", implementation: "IMPLEMENTED", test: "runtime_check", dependency: "none", risk: "low" },
  { component: "memory.inmemory", implementation: "IMPLEMENTED", test: "memory_check", dependency: "none", risk: "low" },
  { component: "memory.sqlite", implementation: "IMPLEMENTED", test: "import albra_seed.memory.sqlite_store", dependency: "node:sqlite", risk: "low" },
  { component: "memory.vector", implementation: "EXTERNAL_DEPENDENCY", test: "VectorMemoryStore import", dependency: "chromadb", risk: "medium" },
  { component: "providers.mock", implementation: "IMPLEMENTED", test: "providers_check", dependency: "none", risk: "low" },
  { component: "providers.openai", implementation: "EXTERNAL_DEPENDENCY", test: "OpenAIProvider import", dependency: "openai", risk: "medium" },
  { component: "providers.anthropic", implementation: "EXTERNAL_DEPENDENCY", test: "AnthropicProvider import", dependency: "anthropic", risk: "medium" },
  { component: "providers.router", implementation: "IMPLEMENTED", test: "providers_check", dependency: "none", risk: "low" },
  { component: "context.correlation", implementation: "IMPLEMENTED", test: "CorrelationTracker.snapshot", dependency: "none", risk: "low" },
  { component: "reasoning", implementation: "IMPLEMENTED", test: "DefaultReasoningEngine.decompose", dependency: "none", risk: "low" },
  { component: "tools.registry", implementation: "IMPLEMENTED", test: "tools_check", dependency: "none", risk: "low" },
  { component: "tools.executor", implementation: "IMPLEMENTED", test: "ToolExecutor dispatch", dependency: "none", risk: "low" },
  { component: "capabilities", implementation: "IMPLEMENTED", test: "CapabilityRegistry", dependency: "none", risk: "low" },
  { component: "skills", implementation: "IMPLEMENTED", test: "skills_check", dependency: "none", risk: "low" },
  { component: "plugins", implementation: "IMPLEMENTED", test: "PluginManager import", dependency: "none", risk: "medium" },
  { component: "security.permissions", implementation: "IMPLEMENTED", test: "security_check", dependency: "none", risk: "high" },
  { component: "security.secrets.env", implementation: "IMPLEMENTED", test: "EnvSecretsManager.get", dependency: "none", risk: "high" },
  { component: "security.secrets.vault", implementation: "EXTERNAL_DEPENDENCY", test: "VaultSecretsManager init", dependency: "hvac", risk: "high" },
  { component: "firewall", implementation: "IMPLEMENTED", test: "security_check", dependency: "none", risk: "high" },
  { component: "kill_switch", implementation: "IMPLEMENTED", test: "KillSwitch.activate", dependency: "none", risk: "critical" },
  { component: "policy.engine", implementation: "IMPLEMENTED", test: "PolicyEngine.evaluate", dependency: "none", risk: "high" },
  { component: "autonomy.manager", implementation: "IMPLEMENTED", test: "AutonomyManager.can_perform", dependency: "none", risk: "high" },
  { component: "approvals.engine", implementation: "IMPLEMENTED", test: "ApprovalEngine.request", dependency: "none", risk: "high" },
  { component: "approvals.evidence", implementation: "IMPLEMENTED", test: "ApprovalEvidenceStore.verify_chain", dependency: "none", risk: "high" },
  { component: "evidence.manager", implementation: "IMPLEMENTED", test: "EvidenceManager.collect", dependency: "none", risk: "high" },
  { component: "evidence.integrity", implementation: "IMPLEMENTED", test: "EvidenceIntegrity.verify", dependency: "none", risk: "high" },
  { component: "provenance.tracker", implementation: "IMPLEMENTED", test: "ProvenanceTracker.track", dependency: "none", risk: "medium" },
  { component: "execution.runner", implementation: "IMPLEMENTED", test: "ExecutionRunner.run", dependency: "none", risk: "medium" },
  { component: "execution.idempotency", implementation: "IMPLEMENTED", test: "IdempotencyManager", dependency: "none", risk: "medium" },
  { component: "execution.replay", implementation: "IMPLEMENTED", test: "TraceReplay", dependency: "none", risk: "medium" },
  { component: "workflows", implementation: "IMPLEMENTED", test: "WorkflowExecutor.execute", dependency: "none", risk: "medium" },
  { component: "jobs.manager", implementation: "IMPLEMENTED", test: "JobManager.submit", dependency: "none", risk: "medium" },
  { component: "scheduler", implementation: "IMPLEMENTED", test: "Scheduler.tick", dependency: "croniter (optional)", risk: "low" },
  { component: "resilience.retry", implementation: "IMPLEMENTED", test: "RetryExecutor", dependency: "none", risk: "low" },
  { component: "resilience.circuit_breaker", implementation: "IMPLEMENTED", test: "CircuitBreaker transitions", dependency: "none", risk: "low" },
  { component: "observability.logger", implementation: "IMPLEMENTED", test: "StructuredLogger emits JSON", dependency: "none", risk: "low" },
  { component: "observability.metrics", implementation: "IMPLEMENTED", test: "MetricsRegistry.snapshot", dependency: "none", risk: "low" },
  { component: "observability.tracer", implementation: "IMPLEMENTED", test: "Tracer.start_span/end_span", dependency: "none", risk: "low" },
  { component: "observability.health", implementation: "IMPLEMENTED", test: "HealthMonitor.snapshot", dependency: "none", risk: "low" },
  { component: "observability.readiness", implementation: "IMPLEMENTED", test: "ReadinessProbe.ready", dependency: "none", risk: "low" },
  { component: "audit.normal", implementation: "IMPLEMENTED", test: "AuditLog.record", dependency: "none", risk: "high" },
  { component: "audit.tamper_evident", implementation: "IMPLEMENTED", test: "TamperEvidentAuditLog.verify_chain", dependency: "none", risk: "high" },
  { component: "audit.verifier", implementation: "IMPLEMENTED", test: "ChainVerifier.detect_tampering", dependency: "none", risk: "high" },
  { component: "doctor", implementation: "IMPLEMENTED", test: "Doctor.diagnose", dependency: "none", risk: "medium" },
  { component: "recovery.manager", implementation: "IMPLEMENTED", test: "RecoveryManager.handle", dependency: "none", risk: "high" },
  { component: "mcp", implementation: "NOT_CONFIGURED", test: "import albra_seed.mcp", dependency: "optional", risk: "low" },
  { component: "communication", implementation: "NOT_CONFIGURED", test: "import albra_seed.communication", dependency: "optional", risk: "low" },
];

/** Matriz de diagnóstico (espejo del modelo pydantic DiagnosticMatrix). */
export class DiagnosticMatrix {
  rows: MatrixRow[];

  constructor(init?: { rows?: MatrixRow[] }) {
    this.rows = init?.rows ?? [];
  }

  /**
   * Construye la matriz por defecto desde _DEFAULT_ROWS.
   *
   * status queda en not_verified porque la matriz es una especificación
   * ESTÁTICA — sólo el Doctor (ejecutando checks) puede subir una fila a
   * healthy+implemented.
   */
  static default(): DiagnosticMatrix {
    const rows: MatrixRow[] = [];
    for (const r of _DEFAULT_ROWS) {
      const impl_str = r.implementation ?? "NOT_VERIFIED";
      const impl = (
        [
          "implemented",
          "mock",
          "placeholder",
          "external_dependency",
          "not_configured",
          "not_verified",
        ] as const
      ).includes(impl_str.toLowerCase() as ImplementationStatus)
        ? (impl_str.toLowerCase() as ImplementationStatus)
        : "not_verified";
      rows.push(
        make_row({
          component: r.component,
          status: "not_verified",
          implementation: impl,
          test: r.test ?? "",
          dependency: r.dependency ?? "none",
          risk: r.risk ?? "low",
          evidence: [],
          notes: r.notes ?? "",
        }),
      );
    }
    return new DiagnosticMatrix({ rows });
  }

  to_dict(): Record<string, unknown> {
    return {
      axes: [
        "component",
        "status",
        "implementation",
        "test",
        "dependency",
        "risk",
        "evidence",
        "notes",
      ],
      rows: this.rows.map((r) => matrix_row_to_dict(r)),
      row_count: this.rows.length,
    };
  }

  components(): string[] {
    return this.rows.map((r) => r.component);
  }
}

/**
 * Espejo del `Doctor.overlay_report_on_matrix`: copia el estado/evidencia por
 * componente del reporte sobre una COPIA de la matriz. La búsqueda es por
 * nombre exacto y luego por prefijo (p. ej. fila "memory.inmemory" vs check
 * "memory").
 */
export function overlay_report_on_matrix(
  matrix: DiagnosticMatrix,
  report: DiagnosticReport,
): DiagnosticMatrix {
  const new_matrix = new DiagnosticMatrix({
    rows: matrix.rows.map((r) => ({
      ...r,
      evidence: [...r.evidence],
    })),
  });
  const by_name = new Map<string, ComponentDiagnostic>();
  for (const c of report.components) by_name.set(c.name, c);
  for (const row of new_matrix.rows) {
    let diag = by_name.get(row.component) ?? null;
    if (diag === null) {
      const prefix = row.component.split(".")[0]!;
      diag = by_name.get(prefix) ?? null;
    }
    if (diag !== null) {
      row.status = diag.status;
      row.implementation = diag.implementation_status;
      row.evidence = [...diag.evidence];
      row.notes = diag.details;
    }
  }
  return new_matrix;
}
