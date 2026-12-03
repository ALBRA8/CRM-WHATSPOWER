/** `albra doctor` / `albra diagnostics` — corre los checks de diagnóstico (espejo de commands/doctor.py). */

import { Doctor, type DiagnosticReport } from "../../doctor/doctor.ts";
import type { CheckStatus, ImplementationStatus } from "../../core/types.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "doctor",
    aliases: ["diagnostics"],
    help: "run diagnostic checks (Doctor)",
    description: "Run every registered Doctor check and print the report.",
    handler: run,
  });
}

/** Filas planas de componentes (equivalente de ComponentDiagnostic.to_dict()). */
function component_rows(report: DiagnosticReport): Record<string, unknown>[] {
  return report.checks.map((check) => ({
    name: check.name,
    status: check.status,
    implementation_status: check.implementation_status,
    detail: check.detail ?? "",
    duration_ms: check.duration_ms,
  }));
}

/** Resumen agregado (espejo de DiagnosticReport.summary()). */
function report_summary(
  overall_status: CheckStatus,
  components: Record<string, unknown>[],
): Record<string, unknown> {
  const status_counts: Record<string, number> = {};
  const impl_counts: Record<string, number> = {};
  for (const c of components) {
    const s = String(c["status"]);
    const i = String(c["implementation_status"]) as ImplementationStatus;
    status_counts[s] = (status_counts[s] ?? 0) + 1;
    impl_counts[i] = (impl_counts[i] ?? 0) + 1;
  }
  return {
    overall_status,
    component_count: components.length,
    status_counts,
    implementation_counts: impl_counts,
  };
}

export async function run(ctx: CLIContext, args: CommandArgs): Promise<number> {
  const fmt = new Formatter(ctx.formatter_name);
  // Espejo del lazy-import: Doctor del runtime si existe, uno nuevo si no.
  const doctor = ctx.runtime.try_get_component<Doctor>("doctor") ?? new Doctor();
  const report = await doctor.diagnose(ctx.runtime);

  let components = component_rows(report);
  const component_filter = args.flags["component"];
  if (typeof component_filter === "string") {
    components = components.filter((c) => c["name"] === component_filter);
  }
  const overall_status = report.overall;
  const payload = {
    generated_at: report.at,
    overall_status,
    summary: report_summary(overall_status, components),
    components,
  };
  fmt.render(payload, "diagnostics report");
  return 0;
}
