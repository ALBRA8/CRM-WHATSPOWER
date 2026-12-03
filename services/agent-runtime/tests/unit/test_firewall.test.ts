import { describe, expect, it } from "vitest";

import { ActionFirewall } from "../../src/albra_seed/firewall/firewall.ts";
import { RateLimiter } from "../../src/albra_seed/firewall/rate_limit.ts";
import { CooldownManager } from "../../src/albra_seed/firewall/cooldown.ts";
import { KillSwitch } from "../../src/albra_seed/firewall/kill_switch.ts";
import { rule_matches } from "../../src/albra_seed/firewall/rules.ts";

describe("ActionFirewall — DEFAULT DENY", () => {
  it("sin reglas: DENY no_matching_rule", () => {
    const firewall = new ActionFirewall();
    const decision = firewall.evaluate({ action: "cualquier.cosa" });
    expect(decision.verdict).toBe("DENY");
    expect(decision.reason).toContain("no_matching_rule");
  });

  it("regla exacta permite; prefijo con * aplica", () => {
    const firewall = new ActionFirewall();
    firewall.add_rule({ id: "r1", action: "tool.echo.execute", verdict: "allow", priority: 1 });
    firewall.add_rule({ id: "r2", action: "tool.*", verdict: "allow", priority: 0 });
    expect(firewall.evaluate({ action: "tool.echo.execute" }).verdict).toBe("ALLOW");
    expect(firewall.evaluate({ action: "tool.otra.execute" }).verdict).toBe("ALLOW");
    expect(firewall.evaluate({ action: "otra.cosa" }).verdict).toBe("DENY");
  });

  it("prioridad: la regla de mayor prioridad gana", () => {
    const firewall = new ActionFirewall();
    firewall.add_rule({ id: "low", action: "*", verdict: "deny", priority: 0 });
    firewall.add_rule({ id: "high", action: "accion.x", verdict: "allow", priority: 10 });
    expect(firewall.evaluate({ action: "accion.x" }).rule_id).toBe("high");
  });

  it("veredictos require_hitl y dry_run se mapean a la decisión", () => {
    const firewall = new ActionFirewall();
    firewall.add_rule({ id: "hitl", action: "a.hitl", verdict: "require_hitl", priority: 1 });
    firewall.add_rule({ id: "dry", action: "a.dry", verdict: "dry_run", priority: 1 });
    expect(firewall.evaluate({ action: "a.hitl" }).verdict).toBe("REQUIRE_HITL");
    expect(firewall.evaluate({ action: "a.dry" }).verdict).toBe("DRY_RUN");
  });
});

describe("KillSwitch (orden 1 del firewall)", () => {
  it("activo bloquea TODO antes que las reglas", () => {
    const kill_switch = new KillSwitch();
    const firewall = new ActionFirewall({ kill_switch });
    firewall.add_rule({ id: "allow-all", action: "*", verdict: "allow", priority: 100 });
    kill_switch.activate("emergencia");
    const decision = firewall.evaluate({ action: "cualquier.cosa" });
    expect(decision.verdict).toBe("DENY");
    expect(decision.reason).toContain("kill_switch_active");
    kill_switch.deactivate();
    expect(firewall.evaluate({ action: "cualquier.cosa" }).verdict).toBe("ALLOW");
  });
});

describe("CooldownManager (orden 2)", () => {
  it("acción en cooldown se deniega", () => {
    const cooldown = new CooldownManager();
    const firewall = new ActionFirewall({ cooldown });
    firewall.add_rule({ id: "allow-all", action: "*", verdict: "allow", priority: 100 });
    cooldown.trigger("accion.x", 60);
    const decision = firewall.evaluate({ action: "accion.x" });
    expect(decision.verdict).toBe("DENY");
    expect(decision.reason).toContain("cooldown_active");
    cooldown.clear();
    expect(firewall.evaluate({ action: "accion.x" }).verdict).toBe("ALLOW");
  });
});

describe("RateLimiter (orden 3)", () => {
  it("ventana fija por clave: excede el límite y se resetea", () => {
    const limiter = new RateLimiter(2, 100);
    const firewall = new ActionFirewall({ rate_limiter: limiter });
    firewall.add_rule({ id: "allow-all", action: "*", verdict: "allow", priority: 100 });
    expect(firewall.evaluate({ action: "x", org_id: "org_a" }).verdict).toBe("ALLOW");
    expect(firewall.evaluate({ action: "x", org_id: "org_a" }).verdict).toBe("ALLOW");
    const decision = firewall.evaluate({ action: "x", org_id: "org_a" });
    expect(decision.verdict).toBe("DENY");
    expect(decision.reason).toContain("rate_limited");
    // Otra organización NO comparte ventana (aislamiento por org).
    expect(firewall.evaluate({ action: "x", org_id: "org_b" }).verdict).toBe("ALLOW");
  });

  it("consume/peek/reset funcionan por clave", () => {
    const limiter = new RateLimiter(1, 1000);
    expect(limiter.consume("k").allowed).toBe(true);
    expect(limiter.peek("k").allowed).toBe(false);
    limiter.reset("k");
    expect(limiter.peek("k").allowed).toBe(true);
  });
});

describe("rule_matches", () => {
  it("exacto, prefijo con *, y global", () => {
    expect(rule_matches({ id: "x", action: "a.b", verdict: "allow", priority: 0 }, "a.b")).toBe(true);
    expect(rule_matches({ id: "x", action: "a.*", verdict: "allow", priority: 0 }, "a.b")).toBe(true);
    expect(rule_matches({ id: "x", action: "*", verdict: "allow", priority: 0 }, "lo.que.sea")).toBe(true);
    expect(rule_matches({ id: "x", action: "a.b", verdict: "allow", priority: 0 }, "a.c")).toBe(false);
  });
});

describe("health del firewall (sondeo real)", () => {
  it("el sondeo verifica el mecanismo (sin reglas => probe DENY)", async () => {
    const firewall = new ActionFirewall();
    const health = await firewall.health();
    expect(health.healthy).toBe(true);
    expect(health.detail).toContain("probe=DENY");
  });

  it("el sondeo es coherente con reglas dev allow-all", async () => {
    const firewall = new ActionFirewall();
    firewall.add_rule({ id: "dev", action: "*", verdict: "allow", priority: 100 });
    const health = await firewall.health();
    expect(health.healthy).toBe(true);
    expect(health.detail).toContain("probe=ALLOW");
  });

  it("con kill switch activo el sondeo es DENY", async () => {
    const firewall = new ActionFirewall();
    firewall.kill_switch.activate("prueba");
    const health = await firewall.health();
    expect(health.healthy).toBe(true);
    expect(health.detail).toContain("ACTIVO");
  });
});
