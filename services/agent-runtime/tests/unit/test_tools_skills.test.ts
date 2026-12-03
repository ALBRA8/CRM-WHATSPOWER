import { describe, expect, it } from "vitest";

import { ToolRegistry } from "../../src/albra_seed/tools/registry.ts";
import { ToolExecutor } from "../../src/albra_seed/tools/executor.ts";
import { DryRunExecutor } from "../../src/albra_seed/tools/dry_run.ts";
import { create_echo_tool, create_noop_tool, create_timestamp_tool, register_infra_tools, INFRA_TOOL_NAMES } from "../../src/albra_seed/tools/infra_tools.ts";
import { PolicyEngine } from "../../src/albra_seed/policy/engine.ts";
import { AuditLog } from "../../src/albra_seed/audit/normal.ts";
import { SkillContract } from "../../src/albra_seed/skills/contract.ts";
import { SkillRegistry } from "../../src/albra_seed/skills/registry.ts";
import { SkillLifecycle } from "../../src/albra_seed/skills/lifecycle.ts";
import { SkillValidator } from "../../src/albra_seed/skills/validator.ts";
import { SkillExecutor } from "../../src/albra_seed/skills/executor.ts";
import { CapabilityRegistry, CapabilityResolver, register_seed_capabilities } from "../../src/albra_seed/capabilities/registry.ts";
import { ValidationError, FirewallDeniedError, ContractViolationError, NotFoundError } from "../../src/albra_seed/core/errors.ts";
import { make_runtime, cleanup_runtime } from "../helpers.ts";
import type { RunContext } from "../../src/albra_seed/core/types.ts";

function make_ctx(org_id = ""): RunContext {
  return {
    execution_id: "exec-1", correlation_id: "corr-1", org_id, agent_id: "agent",
    task: "t", inputs: {}, outputs: {}, created_at: new Date().toISOString(),
  };
}

describe("ToolRegistry + infra tools", () => {
  it("registra las 5 infra tools", () => {
    const registry = new ToolRegistry();
    register_infra_tools(registry);
    expect(registry.names()).toEqual([...INFRA_TOOL_NAMES].sort());
  });

  it("rechaza tools sin permiso o con nombre inválido", () => {
    const registry = new ToolRegistry();
    const bad = create_echo_tool();
    expect(() => registry.register({ ...bad, permission: "" })).toThrow(ValidationError);
    expect(() => registry.register({ ...bad, name: "con espacio" })).toThrow(ValidationError);
  });
});

describe("ToolExecutor — policy + dry-run + auditoría", () => {
  function make_executor(policy?: PolicyEngine): ToolExecutor {
    const registry = new ToolRegistry();
    register_infra_tools(registry);
    return new ToolExecutor({
      registry,
      policy_engine: policy ?? new PolicyEngine(),
      audit: new AuditLog(),
    });
  }

  it("sin regla de política: DENY (default deny)", async () => {
    const executor = make_executor();
    await expect(executor.execute({ name: "echo", input: { message: "hola" }, ctx: make_ctx() })).rejects.toThrow(FirewallDeniedError);
  });

  it("con regla allow: ejecuta y devuelve resultado", async () => {
    const policy = new PolicyEngine();
    policy.add_rule({ id: "tools", action: "tool.*", effect: "allow" });
    const executor = make_executor(policy);
    const result = (await executor.execute({ name: "echo", input: { message: "hola" }, ctx: make_ctx("org_a") })) as { echoed: string };
    expect(result.echoed).toBe("hola");
  });

  it("dry_run devuelve simulación sin efectos", async () => {
    const policy = new PolicyEngine();
    policy.add_rule({ id: "tools", action: "tool.*", effect: "allow" });
    const executor = make_executor(policy);
    const result = (await executor.execute({ name: "echo", input: { message: "x" }, ctx: make_ctx(), dry_run: true })) as { dry_run: boolean; verdict: string };
    expect(result.dry_run).toBe(true);
    expect(result.verdict).toBe("simulated_no_side_effect");
  });

  it("input inválido => ContractViolationError (422)", async () => {
    const policy = new PolicyEngine();
    policy.add_rule({ id: "tools", action: "tool.*", effect: "allow" });
    const executor = make_executor(policy);
    await expect(executor.execute({ name: "echo", input: { wrong: true }, ctx: make_ctx() })).rejects.toThrow(ContractViolationError);
  });

  it("tool desconocida => not_found", async () => {
    const executor = make_executor(new PolicyEngine());
    await expect(executor.execute({ name: "fantasma", input: {}, ctx: make_ctx() })).rejects.toThrow(NotFoundError);
  });
});

describe("DryRunExecutor directo", () => {
  it("simula con input validado", () => {
    const dry = new DryRunExecutor();
    const tool = create_echo_tool();
    const result = dry.simulate(tool, { message: "hola" }, { ctx: make_ctx() });
    expect(result).toEqual({ dry_run: true, tool: "echo", would_execute: { message: "hola" }, verdict: "simulated_no_side_effect" });
  });
});

describe("Skills (modelo formal)", () => {
  it("registry valida el contrato, instala y ejecuta la skill con tools", async () => {
    const registry = new SkillRegistry();
    const bad = new SkillContract({ name: "", objective: "x" });
    const res_bad = registry.register(bad, async () => ({}));
    expect(res_bad.valid).toBe(false);
    expect(() => registry.get("fantasma")).toThrow(NotFoundError);

    const contract = new SkillContract({
      name: "saludo",
      objective: "saluda con echo",
      dependencies: ["echo"],
    });
    registry.register(contract, async (args) => ({ saludo: `hola ${String(args["nombre"] ?? "?")}` }));
    expect(registry.list()).toEqual(["saludo"]);
    expect(registry.is_enabled("saludo")).toBe(true);

    const runtime = await make_runtime();
    try {
      // La policy del runtime exige regla explícita para tools (default deny).
      (runtime.get_component("policy_engine") as PolicyEngine).add_rule({ id: "tools-skill", action: "tool.*", effect: "allow" });
      const executor = new SkillExecutor({
        lifecycle: registry.lifecycle_component,
        validator: registry.validator_component,
      });
      const result = await executor.execute(
        registry.get("saludo"),
        registry.get_handler("saludo"),
        { nombre: "gemelo" },
        { context: make_ctx("org_a") },
      );
      expect(result.success).toBe(true);
      expect((result.output as Record<string, unknown>)["saludo"]).toBe("hola gemelo");
    } finally {
      cleanup_runtime(runtime);
    }
  });

  it("lifecycle: máquina de estados con historial reproducible", () => {
    const lc = new SkillLifecycle();
    lc.install("s1", "1.0.0");
    expect(lc.state("s1")).toBe("pending");
    lc.activate("s1");
    lc.deactivate("s1");
    lc.activate("s1");
    lc.deprecate("s1");
    lc.remove("s1");
    expect(lc.state("s1")).toBe("removed");
    expect(lc.history_for("s1").length).toBe(6);
    // removed es terminal
    expect(() => lc.activate("s1")).toThrow();
    // transición inválida
    lc.install("s2");
    expect(() => lc.deprecate("s2")).toThrow();
  });

  it("executor: permisos, validación de input y timeout", async () => {
    const lc = new SkillLifecycle();
    lc.install("s", "1.0.0");
    lc.activate("s");
    const executor = new SkillExecutor({ lifecycle: lc });

    const contract = new SkillContract({
      name: "s",
      objective: "test",
      permissions: ["secret:read"],
      max_duration_seconds: 1,
      input_schema: { type: "object", required: ["x"], properties: { x: { type: "string" } } },
    });
    const handler = async () => ({ ok: true });

    // skill inactiva (pending tras install)
    const contract2 = new SkillContract({ skill_id: "s2", name: "s2", objective: "test" });
    lc.install("s2");
    const r_inactive = await executor.execute(contract2, handler, {});
    expect(r_inactive.success).toBe(false);
    expect(r_inactive.error).toContain("not active");

    // permiso faltante
    const r_perm = await executor.execute(contract, handler, { x: "1" }, { caller_permissions: [] });
    expect(r_perm.success).toBe(false);
    expect(r_perm.error).toContain("permission denied");

    // input inválido
    const r_input = await executor.execute(contract, handler, { wrong: 1 }, { caller_permissions: ["secret:read"] });
    expect(r_input.success).toBe(false);
    expect(r_input.error).toContain("invalid input");

    // timeout (handler más lento que max_duration_seconds)
    const slow_contract = new SkillContract({
      name: "slow",
      objective: "test",
      max_duration_seconds: 1,
    });
    const slow = async () => {
      await new Promise((r) => setTimeout(r, 1200));
      return {};
    };
    const r_timeout = await executor.execute(slow_contract, slow, {});
    expect(r_timeout.success).toBe(false);
    expect(r_timeout.error).toContain("timeout");
  });
});

describe("Capabilities", () => {
  it("7 capacidades semilla registradas y resueltas", async () => {
    const registry = new CapabilityRegistry();
    register_seed_capabilities(registry);
    expect(registry.list().length).toBe(7);
    const runtime = await make_runtime();
    try {
      const resolver = new CapabilityResolver(registry);
      const resolved = resolver.resolve(runtime);
      expect(resolved.map((c) => c.name)).toContain("agent_loop");
    } finally {
      cleanup_runtime(runtime);
    }
  });

  it("timestamp tool responde ISO", async () => {
    const policy = new PolicyEngine();
    policy.add_rule({ id: "tools", action: "tool.*", effect: "allow" });
    const registry = new ToolRegistry();
    registry.register(create_timestamp_tool());
    registry.register(create_noop_tool());
    const executor = new ToolExecutor({ registry, policy_engine: policy, audit: null });
    const result = (await executor.execute({ name: "timestamp", input: {}, ctx: make_ctx() })) as { iso: string };
    expect(new Date(result.iso).toString()).not.toBe("Invalid Date");
  });
});

describe("ToolExecutor dentro del runtime", () => {
  it("describe_tools lista las infra tools", async () => {
    const runtime = await make_runtime();
    try {
      const executor = runtime.get_component("tool_executor") as ToolExecutor;
      const tools = executor.describe_tools();
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["echo", "noop", "timestamp", "status", "health"]));
    } finally {
      cleanup_runtime(runtime);
    }
  });
});
