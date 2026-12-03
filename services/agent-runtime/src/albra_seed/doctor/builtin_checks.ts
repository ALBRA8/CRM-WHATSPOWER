/**
 * Checks diagnósticos builtin — universales, SIN conocimiento de dominio
 * (espejo de doctor/builtin_checks.py).
 *
 * Cada check es una función async que devuelve un `CheckResult`. Los checks
 * DEBEN ejecutar su sondeo de verdad (importar el módulo, instanciar la
 * clase, correr un roundtrip) antes de declarar un componente
 * healthy+implemented.
 */

import { CheckRegistry, CheckResult } from "./checks.ts";

/** El módulo no se pudo importar/instanciar => error + not_verified. */
function _import_err(name: string, exc: unknown): CheckResult {
  return new CheckResult({
    name,
    status: "error",
    implementation_status: "not_verified",
    details: `${name} module not importable: ${String(exc)}`,
  });
}

/** Sondea el runtime — importable + expone readiness/fase. */
export async function runtime_check(): Promise<CheckResult> {
  let RuntimeConstructor: (new () => import("../runtime/runtime.ts").Runtime) | null = null;
  try {
    const mod = await import("../runtime/runtime.ts");
    RuntimeConstructor = mod.Runtime;
  } catch (exc) {
    return _import_err("runtime", exc);
  }
  try {
    const rt = new RuntimeConstructor!();
    const ready = rt.readiness();
    return new CheckResult({
      name: "runtime",
      status: "healthy",
      implementation_status: "implemented",
      details: `runtime online; phase=${rt.lifecycle.phase} readiness=${ready}`,
      evidence: ["runtime.Runtime instantiated", "runtime.readiness() returned"],
    });
  } catch (exc) {
    return new CheckResult({
      name: "runtime",
      status: "error",
      implementation_status: "implemented",
      details: `runtime health probe raised: ${String(exc)}`,
    });
  }
}

/** Sondea memoria — roundtrip real contra el store en memoria. */
export async function memory_check(): Promise<CheckResult> {
  type ManagerLike = {
    write(input: Record<string, unknown>): Promise<{ id: string }>;
    recall(query: Record<string, unknown>): Promise<unknown[]>;
  };
  try {
    const { InMemoryMemoryStore } = await import("../memory/inmemory_store.ts");
    const { MemoryManager } = await import("../memory/manager.ts");
    const store = new InMemoryMemoryStore();
    const mgr = new MemoryManager(store) as unknown as ManagerLike;
    let rec_id: string;
    let hits: unknown[];
    try {
      const rec = await mgr.write({
        org_id: "",
        agent_id: "probe",
        domain: "probe",
        user_id: "probe",
        context_id: "probe",
        content: "probe",
      });
      rec_id = rec.id;
      hits = await mgr.recall({ org_id: "", agent_id: "probe", text: "probe", limit: 5 });
    } catch (exc) {
      return new CheckResult({
        name: "memory",
        status: "error",
        implementation_status: "implemented",
        details: `memory roundtrip raised: ${String(exc)}`,
      });
    }
    if (hits.length === 0) {
      return new CheckResult({
        name: "memory",
        status: "warning",
        implementation_status: "implemented",
        details: "memory store roundtrip returned no hits",
      });
    }
    return new CheckResult({
      name: "memory",
      status: "healthy",
      implementation_status: "implemented",
      details: `memory roundtrip OK; recalled ${hits.length} record(s)`,
      evidence: [`recorded id=${rec_id}`],
    });
  } catch (exc) {
    return _import_err("memory", exc);
  }
}

/** Sondea providers — Mock + Router utilizables. */
export async function providers_check(): Promise<CheckResult> {
  try {
    const { MockProvider } = await import("../providers/mock.ts");
    const { ProviderRegistry } = await import("../providers/registry.ts");
    const { ProviderRouter } = await import("../providers/router.ts");
    const reg = new ProviderRegistry();
    reg.register(new MockProvider());
    const router = new ProviderRouter(reg);
    const routes = router.registry.names();
    return new CheckResult({
      name: "providers",
      status: "healthy",
      implementation_status: "implemented",
      details: `provider router ready; routes=[${routes.join(", ")}]`,
      evidence: ["MockProvider registered", "ProviderRouter constructed"],
    });
  } catch (exc) {
    return _import_err("providers", exc);
  }
}

/** Sondea tools — ToolRegistry + tool noop utilizables. */
export async function tools_check(): Promise<CheckResult> {
  try {
    const { ToolRegistry } = await import("../tools/registry.ts");
    const { create_noop_tool } = await import("../tools/infra_tools.ts");
    const reg = new ToolRegistry();
    try {
      reg.register(create_noop_tool());
    } catch (exc) {
      return new CheckResult({
        name: "tools",
        status: "error",
        implementation_status: "implemented",
        details: `ToolRegistry.register raised: ${String(exc)}`,
      });
    }
    const avail = reg.names();
    return new CheckResult({
      name: "tools",
      status: "healthy",
      implementation_status: "implemented",
      details: `tool registry ready; available=[${avail.join(", ")}]`,
      evidence: ["noop tool registered"],
    });
  } catch (exc) {
    return _import_err("tools", exc);
  }
}

/** Sondea skills — SkillRegistry importable. */
export async function skills_check(): Promise<CheckResult> {
  try {
    await import("../skills/registry.ts");
  } catch (exc) {
    return _import_err("skills", exc);
  }
  return new CheckResult({
    name: "skills",
    status: "healthy",
    implementation_status: "implemented",
    details: "SkillRegistry importable",
    evidence: ["imported albra_seed.skills.registry.SkillRegistry"],
  });
}

/** Sondea seguridad — PermissionRegistry + Firewall construibles. */
export async function security_check(): Promise<CheckResult> {
  try {
    const { PermissionRegistry } = await import("../security/permissions.ts");
    const { ActionFirewall } = await import("../firewall/firewall.ts");
    new PermissionRegistry();
    new ActionFirewall();
  } catch (exc) {
    return _import_err("security", exc);
  }
  return new CheckResult({
    name: "security",
    status: "healthy",
    implementation_status: "implemented",
    details: "permission registry + firewall constructed",
    evidence: ["PermissionRegistry()", "ActionFirewall()"],
  });
}

/** Sondea auditoría — log NORMAL + log tamper-evident con append+verify. */
export async function audit_check(): Promise<CheckResult> {
  let normal_count: number;
  let te_count: number;
  let valid: boolean;
  try {
    const { AuditLog } = await import("../audit/normal.ts");
    const { TamperEvidentAuditLog } = await import("../audit/tamper_evident.ts");
    const { ChainVerifier } = await import("../audit/verifier.ts");
    const normal = new AuditLog();
    normal.append({ actor: "doctor", action: "doctor.probe", resource: "audit" });
    const te = new TamperEvidentAuditLog();
    te.append({ action: "doctor.probe", actor: "doctor" });
    te.append({ action: "doctor.probe2", actor: "doctor" });
    const vr = ChainVerifier.verify_chain(te.entries);
    normal_count = normal.entries.length;
    te_count = te.entries.length;
    valid = vr.valid;
    if (!valid) {
      return new CheckResult({
        name: "audit",
        status: "error",
        implementation_status: "implemented",
        details: "tamper-evident chain invalid",
      });
    }
  } catch (exc) {
    return _import_err("audit", exc);
  }
  return new CheckResult({
    name: "audit",
    status: "healthy",
    implementation_status: "implemented",
    details: `audit log OK; normal=${normal_count} te=${te_count}`,
    evidence: [`normal entries=${normal_count}`, `te entries=${te_count}`],
  });
}

/** Sondea observabilidad — metrics + health utilizables. */
export async function observability_check(): Promise<CheckResult> {
  let counters: number;
  try {
    const { MetricsRegistry } = await import("../observability/metrics.ts");
    const { HealthMonitor } = await import("../observability/health.ts");
    const m = new MetricsRegistry();
    m.increment("doctor.probe");
    const snap = m.snapshot();
    const hm = new HealthMonitor();
    hm.record("doctor", { healthy: true, implementation_status: "IMPLEMENTED" });
    counters = Object.keys(snap.counters).length;
  } catch (exc) {
    return _import_err("observability", exc);
  }
  return new CheckResult({
    name: "observability",
    status: "healthy",
    implementation_status: "implemented",
    details: `metrics + health OK; counters=${counters}`,
    evidence: ["MetricsRegistry.increment()", "HealthMonitor.record()"],
  });
}

/** Sondea MCP — presente si se puede importar; not_configured si falta. */
export async function mcp_check(): Promise<CheckResult> {
  try {
    await import("../mcp/index.ts");
  } catch {
    return new CheckResult({
      name: "mcp",
      status: "not_configured",
      implementation_status: "not_configured",
      details: "albra_seed.mcp not present (optional)",
    });
  }
  return new CheckResult({
    name: "mcp",
    status: "healthy",
    implementation_status: "implemented",
    details: "albra_seed.mcp importable",
  });
}

/** Sondea el módulo de comunicación — presente si se puede importar. */
export async function comm_check(): Promise<CheckResult> {
  try {
    await import("../communication/registry.ts");
  } catch {
    return new CheckResult({
      name: "communication",
      status: "not_configured",
      implementation_status: "not_configured",
      details: "albra_seed.communication not present (optional)",
    });
  }
  return new CheckResult({
    name: "communication",
    status: "healthy",
    implementation_status: "implemented",
    details: "albra_seed.communication importable",
  });
}

/** Registro pre-poblado con los checks builtin. */
export function default_registry(): CheckRegistry {
  const reg = new CheckRegistry();
  reg.register("runtime", runtime_check);
  reg.register("memory", memory_check);
  reg.register("providers", providers_check);
  reg.register("tools", tools_check);
  reg.register("skills", skills_check);
  reg.register("security", security_check);
  reg.register("audit", audit_check);
  reg.register("observability", observability_check);
  reg.register("mcp", mcp_check);
  reg.register("communication", comm_check);
  return reg;
}
