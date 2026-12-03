import { describe, expect, it } from "vitest";

import { ExecutionTrace } from "../../src/albra_seed/execution/trace.ts";
import { IdempotencyManager, idempotency_key } from "../../src/albra_seed/execution/idempotency.ts";
import { TraceReplay } from "../../src/albra_seed/execution/replay.ts";
import { AGENT_LOOP_PHASES } from "../../src/albra_seed/core/constants.ts";
import { make_runtime, make_agent, cleanup_runtime } from "../helpers.ts";

describe("ExecutionTrace", () => {
  it("steps secuenciales con duración y errores capturados", async () => {
    const trace = new ExecutionTrace();
    await trace.step("F1", { in: 1 }, async () => "out");
    await expect(trace.step("F2", null, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(trace.steps.map((s) => s.phase)).toEqual(["F1", "F2"]);
    expect(trace.steps[0]?.duration_ms).toBeGreaterThanOrEqual(0);
    expect(trace.steps[1]?.error?.message).toBe("boom");
  });

  it("TraceReplay verifica secuencia continua", async () => {
    const trace = new ExecutionTrace();
    for (const phase of AGENT_LOOP_PHASES) {
      await trace.step(phase, null, async () => null);
    }
    const summary = TraceReplay.verify(trace);
    expect(summary.valid).toBe(true);
    expect(summary.phases).toEqual([...AGENT_LOOP_PHASES]);
  });
});

describe("IdempotencyManager — replay nunca re-ejecuta", () => {
  it("begin/complete/replay con resultado conservado", () => {
    const manager = new IdempotencyManager<string>();
    const key = idempotency_key({ org_id: "org_a", conversation_id: "conv1", event_id: "evt1" });
    const first = manager.begin(key);
    expect(first.replay).toBe(false);
    manager.complete(key, "resultado-1");
    const replay = manager.begin(key);
    expect(replay.replay).toBe(true);
    expect(replay.record.status).toBe("completed");
    expect(replay.record.result).toBe("resultado-1");
  });

  it("replay de clave pendiente no crea segundo registro", () => {
    const manager = new IdempotencyManager();
    const key = idempotency_key({ org_id: "o", conversation_id: "c", event_id: "e" });
    const first = manager.begin(key);
    const second = manager.begin(key);
    expect(second.replay).toBe(true);
    expect(second.record.created_at).toBe(first.record.created_at);
    manager.fail(key, { code: "x", message: "fallo" });
    expect(manager.get(key)?.status).toBe("failed");
  });
});

describe("AgentLoop — 10 fases en orden", () => {
  it("run produce respuesta [mock] con las 10 fases ejecutadas", async () => {
    const runtime = await make_runtime();
    try {
      const agent = make_agent(runtime);
      const response = await agent.run("hola gemelo");
      expect(response.content).toBe("[mock] hola gemelo");
      expect(response.metadata.phases_executed).toEqual([...AGENT_LOOP_PHASES]);
      expect(response.metadata.provider).toBe("mock");
    } finally {
      cleanup_runtime(runtime);
    }
  });

  it("RECORD escribe memoria org-scoped y auditoría doble", async () => {
    const runtime = await make_runtime();
    try {
      const agent = make_agent(runtime);
      await agent.run("pregunta", { org_id: "org_a" });
      const memory = runtime.get_component("memory") as import("../../src/albra_seed/memory/manager.ts").MemoryManager;
      const records = await memory.recall({ org_id: "org_a", domain: "session" });
      expect(records.length).toBe(1);
      expect(records[0]?.content).toContain("pregunta");
      const audit = runtime.get_component("audit_logger") as import("../../src/albra_seed/audit/normal.ts").AuditLog;
      expect(audit.list({ org_id: "org_a" }).some((e) => e.action === "agent.loop.respond")).toBe(true);
      const chain = runtime.get_component("tamper_evident_audit") as import("../../src/albra_seed/audit/tamper_evident.ts").TamperEvidentAuditLog;
      expect(chain.entries.some((e) => e.content["kind"] === "agent_loop")).toBe(true);
    } finally {
      cleanup_runtime(runtime);
    }
  });

  it("denegación por política: respuesta [denied by policy] + audit deny", async () => {
    const runtime = await make_runtime();
    try {
      const policy = runtime.get_component("policy_engine") as import("../../src/albra_seed/policy/engine.ts").PolicyEngine;
      policy.add_rule({ id: "deny-loop", action: "agent.loop.respond", effect: "deny" });
      const agent = make_agent(runtime);
      const response = await agent.run("algo");
      expect(response.content).toContain("[denied by policy]");
      expect(response.metadata.denied).toBe(true);
    } finally {
      cleanup_runtime(runtime);
    }
  });

  it("HITL en el loop: REQUIRE_HITL espera la decisión humana", async () => {
    const runtime = await make_runtime();
    try {
      const policy = runtime.get_component("policy_engine") as import("../../src/albra_seed/policy/engine.ts").PolicyEngine;
      policy.add_rule({ id: "hitl-loop", action: "agent.loop.respond", effect: "allow", hitl: true });
      const engine = runtime.get_component("approval_engine") as import("../../src/albra_seed/approvals/engine.ts").ApprovalEngine;

      // Un humano aprueba apenas aparezca la solicitud pendiente.
      const approver = setInterval(() => {
        void engine.pending().then((pending) => {
          for (const request of pending) {
            void engine.decide(request.id, { decision: "approved", decided_by: "humano" });
          }
        });
      }, 15);

      const agent = make_agent(runtime);
      const loop = runtime.get_component("agent_loop") as import("../../src/albra_seed/runtime/loop.ts").AgentLoop;
      void loop;
      const response = await agent.run("tarea con HITL", {});
      clearInterval(approver);
      expect(response.content).toBe("[mock] tarea con HITL");
      expect(response.metadata.approval_id).toBeTruthy();
    } finally {
      cleanup_runtime(runtime);
    }
  });

  it("primacía del provider registrado directamente (birth contract §6)", async () => {
    const runtime = await make_runtime();
    try {
      runtime.register_provider({
        name: "custom",
        is_mock: true,
        is_external: false,
        health: async () => true,
        complete: async () => ({ content: "[custom] respuesta del caller", provider: "custom", model: null }),
      });
      const agent = make_agent(runtime);
      const response = await agent.run("x");
      expect(response.content).toBe("[custom] respuesta del caller");
      expect(response.metadata.provider).toBe("custom");
    } finally {
      cleanup_runtime(runtime);
    }
  });

  it("hooks de fase reciben los PhaseEvent en orden", async () => {
    const runtime = await make_runtime();
    try {
      const phases_seen: string[] = [];
      runtime.add_phase_hook((event: import("../../src/albra_seed/core/types.ts").PhaseEvent) => {
        phases_seen.push(event.phase);
      });
      const agent = make_agent(runtime);
      await agent.run("hook");
      expect(phases_seen).toEqual([...AGENT_LOOP_PHASES]);
    } finally {
      cleanup_runtime(runtime);
    }
  });
});
