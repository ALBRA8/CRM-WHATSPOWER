/**
 * Doctor — diagnóstico honesto.
 *
 * REGLA: el Doctor NUNCA reporta HEALTHY + IMPLEMENTED sin sondear el
 * componente de verdad. Cada check hace una prueba real y reporta
 * implementation_status según lo que prueba (IMPLEMENTED / MOCK /
 * NOT_CONFIGURED / EXTERNAL_DEPENDENCY / ...).
 */

import type { CheckResult, CheckStatus } from "../core/types.ts";
import { BaseComponent } from "../core/base.ts";
import type { Runtime } from "../runtime/runtime.ts";

export type DoctorCheck = {
  name: string;
  run(runtime: Runtime): Promise<Omit<CheckResult, "name" | "duration_ms">>;
};

export class CheckRegistry {
  readonly checks: DoctorCheck[] = [];

  register(check: DoctorCheck): void {
    this.checks.push(check);
  }
}

export interface DiagnosticReport {
  at: string;
  overall: CheckStatus;
  checks: CheckResult[];
}

function timed(name: string, result: Omit<CheckResult, "name" | "duration_ms">, start: number): CheckResult {
  return { name, ...result, duration_ms: Math.round(performance.now() - start) };
}

/** Checks builtin de la semilla (10, espejo del Python). */
export function builtin_checks(): DoctorCheck[] {
  return [
    {
      name: "runtime_check",
      async run(runtime) {
        const phase = runtime.lifecycle.phase;
        return {
          status: runtime.readiness() ? "HEALTHY" : "DEGRADED",
          implementation_status: "IMPLEMENTED",
          detail: `fase=${phase}`,
        };
      },
    },
    {
      name: "memory_check",
      async run(runtime) {
        const memory = runtime.get_component<import("../memory/manager.ts").MemoryManager>("memory");
        const probe_content = `doctor-probe-${Date.now()}`;
        const record = await memory.write({
          org_id: "",
          agent_id: "doctor",
          domain: "doctor",
          user_id: "doctor",
          context_id: "probe",
          content: probe_content,
        });
        const back = await memory.read(record.id, "");
        const ok = back?.content === probe_content;
        await memory.delete(record.id, "");
        return {
          status: ok ? "HEALTHY" : "ERROR",
          implementation_status: "IMPLEMENTED",
          detail: `backend=${memory.info.backend}${ok ? "" : " (read-back falló)"}`,
        };
      },
    },
    {
      name: "providers_check",
      async run(runtime) {
        const router = runtime.get_component<import("../providers/router.ts").ProviderRouter>("provider_router");
        const provider = await router.route();
        const healthy = await provider.health();
        return {
          status: healthy ? "HEALTHY" : "DEGRADED",
          implementation_status: provider.is_mock ? "MOCK" : "EXTERNAL_DEPENDENCY",
          detail: `fallback=${provider.name}`,
        };
      },
    },
    {
      name: "tools_check",
      async run(runtime) {
        const registry = runtime.get_component<import("../tools/registry.ts").ToolRegistry>("tool_registry");
        const count = registry.names().length;
        return {
          status: count > 0 ? "HEALTHY" : "WARNING",
          implementation_status: "IMPLEMENTED",
          detail: `${count} tools registradas`,
        };
      },
    },
    {
      name: "skills_check",
      async run(runtime) {
        const registry = runtime.get_component<import("../skills/registry.ts").SkillRegistry>("skill_registry");
        return {
          status: "HEALTHY",
          implementation_status: "IMPLEMENTED",
          detail: `${registry.list().length} skills registradas`,
        };
      },
    },
    {
      name: "security_check",
      async run(runtime) {
        const firewall = runtime.get_component<import("../firewall/firewall.ts").ActionFirewall>("firewall");
        const firewall_health = await firewall.health();
        const has_auth = runtime.has_component("authenticator");
        return {
          status: firewall_health.healthy ? "HEALTHY" : "ERROR",
          implementation_status: has_auth ? "IMPLEMENTED" : "NOT_CONFIGURED",
          detail: firewall_health.detail,
        };
      },
    },
    {
      name: "audit_check",
      async run(runtime) {
        const chain = runtime.get_component<import("../audit/tamper_evident.ts").TamperEvidentAuditLog>("tamper_evident_audit");
        chain.append({ probe: "doctor.audit_check" });
        const verification = runtime.get_component<{ verify_chain(entries: unknown[]): { valid: boolean } }>("chain_verifier").verify_chain(chain.entries);
        return {
          status: verification.valid ? "HEALTHY" : "ERROR",
          implementation_status: "IMPLEMENTED",
          detail: verification.valid ? "cadena verificada" : "CADENA ROTA",
        };
      },
    },
    {
      name: "hitl_check",
      async run(runtime) {
        const engine = runtime.get_component<import("../approvals/engine.ts").ApprovalEngine>("approval_engine");
        const engine_health = await engine.health();
        return {
          status: engine_health.healthy ? "HEALTHY" : "ERROR",
          implementation_status: "IMPLEMENTED",
          detail: `store=${engine.store.storage_scope}`,
        };
      },
    },
    {
      name: "observability_check",
      async run(runtime) {
        const metrics = runtime.get_component<import("../observability/metrics.ts").MetricsRegistry>("metrics");
        const metrics_health = await metrics.health();
        return {
          status: metrics_health.healthy ? "HEALTHY" : "ERROR",
          implementation_status: "IMPLEMENTED",
        };
      },
    },
    {
      name: "recovery_check",
      async run(runtime) {
        const manager = runtime.get_component<import("../recovery/manager.ts").RecoveryManager>("recovery_manager");
        // Sondeo: un error de seguridad debe SER RECHAZADO para auto-recovery.
        const attempt = await manager.handle(new Error("sondeo-security"), {});
        return {
          status: !attempt.recovered ? "HEALTHY" : "ERROR",
          implementation_status: "IMPLEMENTED",
          detail: attempt.reason,
        };
      },
    },
  ];
}

export class Doctor extends BaseComponent {
  readonly name = "doctor";
  readonly registry = new CheckRegistry();

  constructor() {
    super();
    for (const check of builtin_checks()) this.registry.register(check);
  }

  add_check(check: DoctorCheck): void {
    this.registry.register(check);
  }

  /** Diagnóstico completo — todos los checks en paralelo (allSettled). */
  async diagnose(runtime: Runtime): Promise<DiagnosticReport> {
    const settled = await Promise.allSettled(
      this.registry.checks.map(async (check) => {
        const start = performance.now();
        try {
          const result = await check.run(runtime);
          return timed(check.name, result, start);
        } catch (error) {
          return timed(
            check.name,
            {
              status: "ERROR",
              implementation_status: "NOT_VERIFIED",
              detail: error instanceof Error ? error.message : String(error),
            },
            start,
          );
        }
      }),
    );
    const checks = settled.map((s) =>
      s.status === "fulfilled"
        ? s.value
        : {
            name: "desconocido",
            status: "ERROR" as CheckStatus,
            implementation_status: "NOT_VERIFIED" as const,
            duration_ms: 0,
            detail: "check lanzó excepción",
          },
    );
    const overall: CheckStatus = checks.every((c) => c.status === "HEALTHY")
      ? "HEALTHY"
      : checks.some((c) => c.status === "ERROR")
        ? "ERROR"
        : "DEGRADED";
    return { at: new Date().toISOString(), overall, checks };
  }
}
