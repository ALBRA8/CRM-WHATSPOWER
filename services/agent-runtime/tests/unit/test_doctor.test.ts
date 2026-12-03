/**
 * Tests unitarios del subpaquete doctor (espejo de tests/unit/test_doctor.py).
 *
 * El Doctor Python expone Doctor.diagnose() + overlay sobre la matriz. En el
 * gemelo Node el Doctor ya existente (doctor/doctor.ts) queda intacto: estos
 * tests cubren los módulos SEPARADOS espejados (checks/builtin_checks/
 * matrix/report) con las mismas aserciones de espíritu.
 */

import { describe, expect, it } from "vitest";

import { CheckRegistry, CheckResult } from "../../src/albra_seed/doctor/checks.ts";
import { default_registry } from "../../src/albra_seed/doctor/builtin_checks.ts";
import {
  DiagnosticMatrix,
  overlay_report_on_matrix,
} from "../../src/albra_seed/doctor/matrix.ts";
import {
  DiagnosticReport,
  component_diagnostic,
} from "../../src/albra_seed/doctor/report.ts";

// =====================================================================
// El registro por defecto produce un DiagnosticReport
// =====================================================================

describe("DiagnosticReport (via default_registry)", () => {
  it("el reporte agregado tiene 10 componentes con ambos ejes y resumen", async () => {
    const reg = default_registry();
    const results = await reg.run_all();
    const report = new DiagnosticReport();
    for (const r of results) report.add(r.to_diagnostic());

    // El registro por defecto tiene 10 checks builtin.
    expect(report.components.length).toBe(10);
    for (const c of report.components) {
      expect(c.name).toBeTruthy();
      // status e implementation_status seteados (union types del espejo).
      expect([
        "healthy", "degraded", "warning", "error",
        "blocked", "not_configured", "not_verified",
      ]).toContain(c.status);
      expect([
        "implemented", "mock", "placeholder", "external_dependency",
        "not_configured", "not_verified",
      ]).toContain(c.implementation_status);
      expect(c.duration_ms).not.toBeNull();
      expect(c.duration_ms as number).toBeGreaterThanOrEqual(0);
    }
    // El resumen acumula conteos.
    const s = report.summary();
    expect(s.component_count).toBe(10);
    expect("status_counts" in s).toBe(true);
    expect("implementation_counts" in s).toBe(true);
  });
});

// =====================================================================
// MOCK vs IMPLEMENTED se distinguen
// =====================================================================

describe("CheckRegistry: MOCK != IMPLEMENTED", () => {
  it("un check MOCK nunca se reporta como IMPLEMENTED", async () => {
    const reg = new CheckRegistry();
    reg.register(
      "impl",
      async () =>
        new CheckResult({
          name: "impl",
          status: "healthy",
          implementation_status: "implemented",
          details: "real probe passed",
          evidence: ["probe ran"],
        }),
    );
    reg.register(
      "mock",
      async () =>
        new CheckResult({
          name: "mock",
          status: "healthy",
          implementation_status: "mock",
          details: "using mock implementation",
        }),
    );
    const report = new DiagnosticReport();
    for (const r of await reg.run_all()) report.add(r.to_diagnostic());
    const impl = report.get("impl");
    const mock = report.get("mock");
    expect(impl?.implementation_status).toBe("implemented");
    expect(mock?.implementation_status).toBe("mock");
    expect(impl?.implementation_status).not.toBe(mock?.implementation_status);
  });

  it("un check que lanza => ERROR + NOT_VERIFIED, sin crashear", async () => {
    const reg = new CheckRegistry();
    reg.register(
      "boom",
      async () => {
        throw new Error("boom");
      },
    );
    const report = new DiagnosticReport();
    for (const r of await reg.run_all()) report.add(r.to_diagnostic());
    const diag = report.get("boom");
    expect(diag?.status).toBe("error");
    expect(diag?.implementation_status).toBe("not_verified");
    expect(diag?.details).toContain("boom");
  });

  it("un check no registrado => not_configured (sin lanzar)", async () => {
    const reg = new CheckRegistry();
    const r = await reg.run("fantasma");
    expect(r.status).toBe("not_configured");
    expect(r.implementation_status).toBe("not_configured");
    expect(r.details).toContain("no check registered");
  });
});

// =====================================================================
// Matriz de diagnóstico
// =====================================================================

describe("DiagnosticMatrix", () => {
  it("incluye todas las familias de componentes de la semilla", () => {
    const matrix = DiagnosticMatrix.default();
    const components = matrix.components();
    const required_prefixes = [
      "runtime", "memory", "providers", "tools",
      "security", "firewall", "kill_switch", "policy", "autonomy",
      "approvals", "evidence", "provenance", "execution",
      "workflows", "jobs", "scheduler", "resilience",
      "observability", "audit", "doctor", "recovery",
    ];
    for (const prefix of required_prefixes) {
      expect(
        components.some((c) => c === prefix || c.startsWith(prefix + ".")),
      ).toBe(true);
    }
    // Las filas quedan not_verified hasta que el Doctor las actualiza.
    for (const row of matrix.rows) {
      expect(row.status).toBe("not_verified");
    }
  });

  it("expone los 8 ejes y cada fila los tiene todos", () => {
    const matrix = DiagnosticMatrix.default();
    const d = matrix.to_dict() as {
      axes: string[];
      rows: Record<string, unknown>[];
    };
    const expected = new Set([
      "component", "status", "implementation", "test",
      "dependency", "risk", "evidence", "notes",
    ]);
    for (const axis of expected) {
      expect(d.axes).toContain(axis);
    }
    for (const row of d.rows) {
      for (const axis of expected) {
        expect(axis in row).toBe(true);
      }
    }
  });

  it("overlay_report_on_matrix copia status/evidencia del reporte", async () => {
    const reg = new CheckRegistry();
    reg.register(
      "runtime",
      async () =>
        new CheckResult({
          name: "runtime",
          status: "healthy",
          implementation_status: "implemented",
          details: "runtime ok",
          evidence: ["probe ran"],
        }),
    );
    const report = new DiagnosticReport();
    for (const r of await reg.run_all()) report.add(r.to_diagnostic());
    const matrix = DiagnosticMatrix.default();
    const overlay = overlay_report_on_matrix(matrix, report);
    const runtime_row = overlay.rows.find((r) => r.component === "runtime");
    expect(runtime_row?.status).toBe("healthy");
    expect(runtime_row?.implementation).toBe("implemented");
    const other_rows = overlay.rows.filter((r) => r.component !== "runtime");
    expect(other_rows.every((r) => r.status === "not_verified")).toBe(true);
  });

  it("component_diagnostic usa los defaults del Python", () => {
    const diag = component_diagnostic({ name: "algo" });
    expect(diag.status).toBe("not_verified");
    expect(diag.implementation_status).toBe("not_verified");
    expect(diag.details).toBe("");
    expect(diag.evidence).toEqual([]);
    expect(diag.duration_ms).toBeNull();
  });
});

// =====================================================================
// default_registry corre todos los checks
// =====================================================================

describe("default_registry", () => {
  it("10 checks registrados; run_all produce 10 resultados", async () => {
    const reg = default_registry();
    expect(reg.names().length).toBe(10);
    const results = await reg.run_all();
    expect(results.length).toBe(10);
    // Ningún check core debe quedar NOT_CONFIGURED/BLOCKED.
    const core_names = new Set([
      "runtime", "memory", "providers", "tools", "skills",
      "security", "audit", "observability",
    ]);
    for (const r of results) {
      if (core_names.has(r.name)) {
        expect(["healthy", "warning", "error"]).toContain(r.status);
      }
    }
  });
});
