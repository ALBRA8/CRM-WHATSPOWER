/**
 * Tests de los módulos menores "small gaps batch A":
 * policy/evaluator, memory/vector_store, execution/step,
 * provenance/tracker y observability/readiness.
 *
 * El espíritu de los homólogos Python:
 *  - evaluator: test_policy.py::test_policy_evaluator_external_dry_run_upgrade
 *    + degradación ALLOW→DENY por permiso faltante + first-match por prioridad.
 *  - tracker: test_provenance.py (cadena por padres, correlación, lookup por ref).
 *  - readiness: test_observability.py::test_readiness_probe_blocks_on_degraded.
 *  - vector_store y step: pruebas de contrato según el docstring/comportamiento
 *    de sus .py (vector_store es fail-closed sin backend vectorial).
 */

import { describe, expect, it } from "vitest";

import { StoreUnavailableError } from "../../src/albra_seed/core/errors.ts";
import { create_action_context, create_policy_rule, PolicyEvaluation, PolicyEvaluator, PolicyRuleSet } from "../../src/albra_seed/policy/evaluator.ts";
import { VectorMemoryStore } from "../../src/albra_seed/memory/vector_store.ts";
import { TraceStep } from "../../src/albra_seed/execution/step.ts";
import {
  InMemoryProvenanceStore,
  ProvenanceTracker,
} from "../../src/albra_seed/provenance/tracker.ts";
import {
  ReadinessProbe,
  type HealthMonitorLike,
  type HealthReportLike,
  type HealthState,
} from "../../src/albra_seed/observability/readiness.ts";

// =====================================================================
// PolicyEvaluator (policy/evaluator.py)
// =====================================================================

describe("PolicyEvaluator", () => {
  it("sin regla que aplique => DENY 'no_matching_policy_rule'", () => {
    const evaluator = new PolicyEvaluator(new PolicyRuleSet());
    const eval_ = evaluator.evaluate(
      create_action_context({ action_name: "tool.write.dataset", actor_id: "alice" }),
    );
    expect(eval_.decision).toBe("deny");
    expect(eval_.reasons).toContain("no_matching_policy_rule");
    expect(eval_.matched_rule_id).toBeNull();
    expect(eval_.context?.actor_id).toBe("alice");
    expect(eval_.evaluation_id.startsWith("poleval_")).toBe(true);
  });

  it("external no dry-run-capable: DRY_RUN => REQUIRE_HITL (test_policy.py)", () => {
    const evaluator = new PolicyEvaluator(new PolicyRuleSet());
    evaluator.rule_set.add(
      create_policy_rule({ action_pattern: "*", risk_threshold: "low", decision: "dry_run", priority: 10 }),
    );

    // Acción externa sin soporte de dry-run => REQUIRE_HITL.
    const ctx = create_action_context({
      action_name: "tool.external.x",
      actor_id: "alice",
      risk: "low",
      autonomy: "L2_EXECUTE_SAFE",
      has_permission: true,
      is_external: true,
      is_dry_run_capable: false,
    });
    const eval_ = evaluator.evaluate(ctx);
    expect(eval_.decision).toBe("require_hitl");
    expect(eval_.reasons).toContain("external_action_not_dry_run_capable");

    // Interna / dry-run-capable => DRY_RUN se conserva.
    const eval2 = evaluator.evaluate({ ...ctx, is_external: false });
    expect(eval2.decision).toBe("dry_run");

    const eval3 = evaluator.evaluate({ ...ctx, is_dry_run_capable: true });
    expect(eval3.decision).toBe("dry_run");
  });

  it("ALLOW con required_permission y sin permiso => DENY missing_permission", () => {
    const evaluator = new PolicyEvaluator(new PolicyRuleSet());
    evaluator.rule_set.add(
      create_policy_rule({
        action_pattern: "tool.external.*",
        risk_threshold: "low",
        required_permission: "tool.execute.external",
        decision: "allow",
        priority: 10,
      }),
    );
    const eval_ = evaluator.evaluate(
      create_action_context({
        action_name: "tool.external.http",
        actor_id: "alice",
        risk: "low",
        has_permission: false,
      }),
    );
    expect(eval_.decision).toBe("deny");
    expect(eval_.reasons).toContain("missing_permission:tool.execute.external");
  });

  it("REQUIRE_HITL con permiso faltante conserva la decisión y añade razón", () => {
    const evaluator = new PolicyEvaluator(new PolicyRuleSet());
    evaluator.rule_set.add(
      create_policy_rule({
        action_pattern: "tool.external.*",
        risk_threshold: "low",
        required_permission: "tool.execute.external",
        decision: "require_hitl",
        priority: 10,
      }),
    );
    const eval_ = evaluator.evaluate(
      create_action_context({
        action_name: "tool.external.http",
        actor_id: "alice",
        risk: "low",
        has_permission: false,
      }),
    );
    expect(eval_.decision).toBe("require_hitl");
    expect(eval_.reasons).toContain("missing_permission:tool.execute.external");
  });

  it("first match gana: prioridad alta primero, risk_threshold filtra", () => {
    const evaluator = new PolicyEvaluator(new PolicyRuleSet());
    const high_prio_deny = create_policy_rule({
      action_pattern: "tool.external.*",
      risk_threshold: "critical",
      decision: "deny",
      priority: 100,
      name: "deny_critical_externals",
    });
    const low_prio_allow = create_policy_rule({
      action_pattern: "tool.external.*",
      risk_threshold: "low",
      decision: "allow",
      priority: 10,
      name: "allow_externals",
    });
    evaluator.rule_set.add(low_prio_allow);
    evaluator.rule_set.add(high_prio_deny);

    const critical = evaluator.evaluate(
      create_action_context({
        action_name: "tool.external.http",
        actor_id: "a1",
        risk: "critical",
        autonomy: "L5_SELF_IMPROVE",
      }),
    );
    expect(critical.decision).toBe("deny");
    expect(critical.matched_rule_id).toBe(high_prio_deny.rule_id);

    const low = evaluator.evaluate(
      create_action_context({
        action_name: "tool.external.http",
        actor_id: "a1",
        risk: "low",
        autonomy: "L5_SELF_IMPROVE",
      }),
    );
    expect(low.decision).toBe("allow");
    expect(low.matched_rule_id).toBe(low_prio_allow.rule_id);
  });

  it("helpers allow/deny/require_hitl/dry_run mutan y deduplican razones", () => {
    const eval_ = new PolicyEvaluation();
    expect(eval_.decision).toBe("deny");
    eval_.allow();
    expect(eval_.decision).toBe("allow");
    eval_.deny("razón");
    eval_.deny("razón");
    expect(eval_.decision).toBe("deny");
    expect(eval_.reasons).toEqual(["razón"]);
    eval_.require_hitl("otra");
    expect(eval_.decision).toBe("require_hitl");
    eval_.dry_run("tercera");
    expect(eval_.decision).toBe("dry_run");
    expect(eval_.reasons).toEqual(["razón", "otra", "tercera"]);
  });
});

// =====================================================================
// VectorMemoryStore (memory/vector_store.py) — fail-closed
// =====================================================================

describe("VectorMemoryStore", () => {
  it("construcción fail-closed sin backend vectorial (espejo del ImportError)", () => {
    let error: unknown = null;
    try {
      new VectorMemoryStore({ collection_name: "albra_memories" });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(StoreUnavailableError);
    const err = error as StoreUnavailableError;
    expect(err.code).toBe("store_unavailable");
    expect(err.message).toContain("VectorMemoryStore");
    expect(err.message).toContain("chromadb");
    expect(err.message).toContain("InMemoryMemoryStore");
  });

  it("superficie de contrato: write/read/query/delete/count/search", () => {
    const proto = VectorMemoryStore.prototype as unknown as Record<string, unknown>;
    for (const method of ["write", "read", "query", "delete", "count", "search"]) {
      expect(typeof proto[method]).toBe("function");
    }
  });
});

// =====================================================================
// TraceStep (execution/step.py)
// =====================================================================

describe("TraceStep", () => {
  it("start + finish registra fase, duración y status", () => {
    const step = TraceStep.start("RECEIVE", { inputs: { msg: "hi" } });
    step.add_tool_call("echo", { result: "hi" });
    step.add_evidence("ev_1");
    const finished = step.finish({ outputs: { received: true }, status: "success" });

    expect(finished).toBe(step);
    expect(step.phase).toBe("RECEIVE");
    expect(step.tool_calls[0]).toEqual({ tool: "echo", result: "hi" });
    expect(step.evidence_ids).toEqual(["ev_1"]);
    expect(step.status).toBe("success");
    expect(step.finished_at).not.toBeNull();
    expect(step.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("add_provider_call / add_decision / add_error / add_warning", () => {
    const step = new TraceStep("EXECUTE");
    step.add_provider_call("mock", { model: "mock-1" });
    step.add_decision("allow", { rule_id: "r1" });
    step.add_error("boom");
    step.add_warning("cuidado");

    expect(step.provider_calls[0]).toEqual({ provider: "mock", model: "mock-1" });
    expect(step.decisions[0]).toEqual({ decision: "allow", rule_id: "r1" });
    expect(step.errors).toEqual(["boom"]);
    expect(step.warnings).toEqual(["cuidado"]);
    expect(step.status).toBe("success");
  });

  it("add_evidence deduplica y descarta vacíos", () => {
    const step = new TraceStep("EVIDENCE");
    step.add_evidence("ev_1");
    step.add_evidence("ev_1");
    step.add_evidence("");
    expect(step.evidence_ids).toEqual(["ev_1"]);
  });

  it("finish reemplaza outputs/errors/warnings solo si vienen", () => {
    const step = new TraceStep("PHASE", { inputs: { a: 1 } });
    step.add_error("previo");
    step.finish({ outputs: { y: 2 } });
    expect(step.inputs).toEqual({ a: 1 });
    expect(step.outputs).toEqual({ y: 2 });
    expect(step.errors).toEqual(["previo"]);
    expect(step.status).toBe("success");

    step.finish({ status: "failure", errors: ["nuevo"], warnings: ["w"] });
    expect(step.status).toBe("failure");
    expect(step.errors).toEqual(["nuevo"]);
    expect(step.warnings).toEqual(["w"]);
    expect(step.outputs).toEqual({ y: 2 });
  });

  it("to_dict serializa a JSON plano", () => {
    const step = TraceStep.start("PHASE", { inputs: { x: 1 } });
    step.finish({ outputs: { y: 2 }, status: "timeout" });
    const raw = JSON.parse(JSON.stringify(step.to_dict())) as Record<string, unknown>;
    expect(raw.phase).toBe("PHASE");
    expect(raw.inputs).toEqual({ x: 1 });
    expect(raw.outputs).toEqual({ y: 2 });
    expect(raw.status).toBe("timeout");
    expect(typeof raw.duration_ms).toBe("number");
    expect(Array.isArray(raw.tool_calls)).toBe(true);
  });
});

// =====================================================================
// ProvenanceTracker (provenance/tracker.py, espíritu de test_provenance.py)
// =====================================================================

describe("ProvenanceTracker", () => {
  it("encadena input → tool_call → evidence → output y permite lookup por ref", async () => {
    const tracker = new ProvenanceTracker(new InMemoryProvenanceStore());
    const p1 = await tracker.track_input({ source: "user", record_ref: "in-1", correlation_id: "corr-1" });
    const p2 = await tracker.track_tool_call({
      tool_name: "search",
      record_ref: "tc-1",
      parent_provenance_id: p1.provenance_id,
      correlation_id: "corr-1",
      execution_id: "exec-1",
    });
    const p3 = await tracker.track_evidence({
      source: "tool:search",
      source_type: "tool",
      record_ref: "ev-1",
      parent_provenance_id: p2.provenance_id,
      correlation_id: "corr-1",
    });
    const p4 = await tracker.track_output({
      source: "agent",
      record_ref: "out-1",
      parent_provenance_id: p3.provenance_id,
      correlation_id: "corr-1",
    });

    expect(p1.provenance_id.startsWith("prov_")).toBe(true);
    expect(p1.version).toBe(1);
    expect(p2.parent_provenance_id).toBe(p1.provenance_id);
    expect(p4.parent_provenance_id).toBe(p3.provenance_id);

    // lookup por record_kind/ref
    const by_output = await tracker.for_record("output", "out-1");
    expect(by_output).toHaveLength(1);
    expect(by_output[0]!.provenance_id).toBe(p4.provenance_id);
    const by_tool = await tracker.for_record("tool_call", "tc-1");
    expect(by_tool).toHaveLength(1);

    // children del store in-memory
    const kids = await tracker.store.children(p1.provenance_id);
    expect(kids.map((p) => p.provenance_id)).toContain(p2.provenance_id);
  });

  it("propaga correlation_id y permite lookup por correlación y ejecución", async () => {
    const tracker = new ProvenanceTracker();
    const corr = "corr-xyz";
    await tracker.track_input({ source: "user", record_ref: "i-1", correlation_id: corr });
    await tracker.track_output({ source: "agent", record_ref: "o-1", correlation_id: corr });
    await tracker.track_tool_call({
      tool_name: "search",
      record_ref: "t-1",
      correlation_id: corr,
      execution_id: "exec-1",
    });
    await tracker.track_decision({ decision: "d", record_ref: "d-1", correlation_id: "other" });

    const results = await tracker.for_correlation(corr);
    expect(results).toHaveLength(3);
    expect(results.every((p) => p.correlation_id === corr)).toBe(true);

    const exec_results = await tracker.for_execution("exec-1");
    expect(exec_results).toHaveLength(1);
    expect(exec_results[0]!.correlation_id).toBe(corr);
  });

  it("confidence se recorta a [0,1] y source_type fijo por builder", async () => {
    const tracker = new ProvenanceTracker();
    const high = await tracker.track_memory({ source: "agent", record_ref: "m-1", confidence: 7 });
    const low = await tracker.track_workflow({ workflow: "wf", record_ref: "w-1", confidence: -2 });
    const ev = await tracker.track_provider_call({ provider_name: "mock", record_ref: "pc-1" });

    expect(high.confidence).toBe(1.0);
    expect(high.source_type).toBe("agent");
    expect(low.confidence).toBe(0.0);
    expect(low.source_type).toBe("workflow");
    expect(ev.source).toBe("mock");
    expect(ev.source_type).toBe("provider");
  });

  it("constantes KIND_* espejo de tracker.py", () => {
    expect(ProvenanceTracker.KIND_INPUT).toBe("input");
    expect(ProvenanceTracker.KIND_OUTPUT).toBe("output");
    expect(ProvenanceTracker.KIND_MEMORY).toBe("memory");
    expect(ProvenanceTracker.KIND_EVIDENCE).toBe("evidence");
    expect(ProvenanceTracker.KIND_TOOL_CALL).toBe("tool_call");
    expect(ProvenanceTracker.KIND_PROVIDER_CALL).toBe("provider_call");
    expect(ProvenanceTracker.KIND_DECISION).toBe("decision");
    expect(ProvenanceTracker.KIND_WORKFLOW).toBe("workflow");
  });
});

// =====================================================================
// ReadinessProbe (observability/readiness.py, espíritu de test_observability.py)
// =====================================================================

/** Fixture espejo de HealthMonitor (observability/health.py). */
class HealthMonitorFixture implements HealthMonitorLike {
  private reports = new Map<string, HealthReportLike>();

  register(name: string): void {
    if (!this.reports.has(name)) {
      this.reports.set(name, { name, state: "not_configured", message: null });
    }
  }

  report(name: string, state: HealthState, message?: string | null): void {
    this.reports.set(name, { name, state, message: message ?? null });
  }

  get(name: string): HealthReportLike | null {
    return this.reports.get(name) ?? null;
  }

  clear(): void {
    this.reports.clear();
  }
}

describe("ReadinessProbe", () => {
  it("bloquea readiness si un componente crítico está degradado (test_observability.py)", () => {
    const hm = new HealthMonitorFixture();
    const probe = new ReadinessProbe(hm);
    probe.mark_critical("provider_router");
    probe.mark_critical("memory_store");

    hm.report("provider_router", "healthy");
    hm.report("memory_store", "degraded");

    expect(probe.ready()).toBe(false);
    const reasons = probe.not_ready_reasons();
    expect(reasons.some((r) => r.component === "memory_store")).toBe(true);

    hm.report("memory_store", "healthy");
    expect(probe.ready()).toBe(true);
  });

  it("WARNING cuenta como ready (degradado pero servible)", () => {
    const hm = new HealthMonitorFixture();
    const probe = new ReadinessProbe(hm);
    probe.mark_critical("memory_store");
    hm.report("memory_store", "warning", "degraded performance");
    expect(probe.ready()).toBe(true);
    expect(probe.not_ready_reasons()).toEqual([]);
  });

  it("sin componentes críticos declarados => NOT ready (convención)", () => {
    const probe = new ReadinessProbe(new HealthMonitorFixture());
    expect(probe.ready()).toBe(false);
  });

  it("mark_critical registra el componente con NOT_CONFIGURED por defecto", () => {
    const hm = new HealthMonitorFixture();
    const probe = new ReadinessProbe(hm);
    probe.mark_critical("provider_router");
    const report = hm.get("provider_router");
    expect(report?.state).toBe("not_configured");
    expect(probe.ready()).toBe(false);
    expect(probe.not_ready_reasons()[0]).toEqual({
      component: "provider_router",
      state: "not_configured",
      message: "",
    });
  });

  it("reporte faltante => razón 'missing' / 'not registered'", () => {
    const hm = new HealthMonitorFixture();
    const probe = new ReadinessProbe(hm);
    probe.mark_critical("memory_store");
    hm.clear();
    expect(probe.ready()).toBe(false);
    expect(probe.not_ready_reasons()[0]).toEqual({
      component: "memory_store",
      state: "missing",
      message: "not registered",
    });
  });

  it("unmark_critical + critical_components ordenados + snapshot", () => {
    const hm = new HealthMonitorFixture();
    const probe = new ReadinessProbe(hm);
    probe.mark_critical("memory_store");
    probe.mark_critical("provider_router");
    expect(probe.critical_components()).toEqual(["memory_store", "provider_router"]);

    hm.report("memory_store", "healthy");
    hm.report("provider_router", "healthy");
    const snap = probe.snapshot();
    expect(snap.ready).toBe(true);
    expect(snap.critical_components).toEqual(["memory_store", "provider_router"]);
    expect(snap.not_ready_reasons).toEqual([]);

    probe.unmark_critical("memory_store");
    expect(probe.critical_components()).toEqual(["provider_router"]);
  });
});
