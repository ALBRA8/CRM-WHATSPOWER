import { describe, expect, it } from "vitest";

import { PolicyEngine } from "../../src/albra_seed/policy/engine.ts";
import { create_rule_set } from "../../src/albra_seed/policy/rules.ts";
import { AutonomyManager } from "../../src/albra_seed/autonomy/manager.ts";
import { AutonomyMatrix } from "../../src/albra_seed/autonomy/matrix.ts";
import { AutonomyProfile } from "../../src/albra_seed/autonomy/profile.ts";
import { AutonomyLevel } from "../../src/albra_seed/autonomy/levels.ts";
import { has_permission } from "../../src/albra_seed/security/roles.ts";
import type { Principal } from "../../src/albra_seed/core/types.ts";

const admin: Principal = { subject: "admin", roles: ["admin"] };
const reviewer: Principal = { subject: "rev", roles: ["reviewer"] };
const nobody: Principal = { subject: "n", roles: [] };

describe("PolicyEngine", () => {
  it("acción externa sin reglas => DENY (default deny)", () => {
    const engine = new PolicyEngine();
    const decision = engine.evaluate({ action: "api.execution.run", principal: admin });
    expect(decision.verdict).toBe("DENY");
  });

  it("acción interna del loop permitida por defecto (birth contract)", () => {
    const engine = new PolicyEngine();
    const decision = engine.evaluate({
      action: "agent.loop.respond",
      principal: { subject: "agent:x", roles: ["agent"] },
    });
    expect(decision.verdict).toBe("ALLOW");
  });

  it("deny explícito gana sobre allow", () => {
    const engine = new PolicyEngine(
      create_rule_set("test", [
        { id: "allow", action: "a.b", effect: "allow" },
        { id: "deny", action: "a.b", effect: "deny" },
      ]),
    );
    expect(engine.evaluate({ action: "a.b", principal: admin }).verdict).toBe("DENY");
  });

  it("allow con permiso exige RBAC", () => {
    const engine = new PolicyEngine(
      create_rule_set("test", [
        { id: "allow-exec", action: "api.execution.run", effect: "allow", permission: "execution:run" },
      ]),
    );
    expect(engine.evaluate({ action: "api.execution.run", principal: admin }).verdict).toBe("ALLOW");
    const denied = engine.evaluate({ action: "api.execution.run", principal: nobody });
    expect(denied.verdict).toBe("DENY");
    expect(denied.reason).toContain("execution:run");
  });

  it("allow con hitl:true => REQUIRE_HITL", () => {
    const engine = new PolicyEngine(
      create_rule_set("test", [
        { id: "hitl", action: "a.risky", effect: "allow", hitl: true },
      ]),
    );
    expect(engine.evaluate({ action: "a.risky", principal: admin }).verdict).toBe("REQUIRE_HITL");
  });
});

describe("Autonomy (autonomía ≠ permiso)", () => {
  const matrix = new AutonomyMatrix();
  const manager = new AutonomyManager(matrix);

  it("L2 + permiso ejecuta tool_safe/low", () => {
    const profile = new AutonomyProfile(AutonomyLevel.L2_EXECUTE_SAFE, ["tool.echo.execute"]);
    const decision = manager.evaluate(profile, "tool.echo.execute", "tool_safe", "low");
    expect(decision.allowed).toBe(true);
  });

  it("nivel insuficiente => DENY aunque tenga permiso", () => {
    const profile = new AutonomyProfile(AutonomyLevel.L1_ANSWER, ["*"]);
    const decision = manager.evaluate(profile, "*", "external", "high");
    expect(decision.allowed).toBe(false);
    expect(decision.require_hitl).toBe(false);
    expect(decision.reason).toContain("autonomía insuficiente");
  });

  it("nivel OK sin permiso => REQUIRE_HITL", () => {
    const profile = new AutonomyProfile(AutonomyLevel.L3_EXECUTE_RISKY, []);
    const decision = manager.evaluate(profile, "tool.risky.execute", "tool_risky", "low");
    expect(decision.allowed).toBe(false);
    expect(decision.require_hitl).toBe(true);
  });

  it("matriz: external/high exige L5 (conservador)", () => {
    expect(matrix.required_level("external", "high")).toBe(5);
    expect(matrix.required_level("observe", "low")).toBe(0);
    expect(matrix.required_level("desconocido" as never, "low")).toBe(5);
  });
});

describe("RBAC has_permission", () => {
  it("admin wildcard", () => {
    expect(has_permission(admin, "execution:run")).toBe(true);
    expect(has_permission(admin, "lo.que.sea")).toBe(true);
  });

  it("reviewer grants específicos", () => {
    expect(has_permission(reviewer, "approval:list")).toBe(true);
    expect(has_permission(reviewer, "execution:run")).toBe(false);
  });

  it("grants directos del principal", () => {
    const direct: Principal = { subject: "s", roles: [], permissions: ["execution:run"] };
    expect(has_permission(direct, "execution:run")).toBe(true);
    expect(has_permission(direct, "audit:read")).toBe(false);
  });
});
