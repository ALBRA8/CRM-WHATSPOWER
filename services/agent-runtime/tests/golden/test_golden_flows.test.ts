import { describe, expect, it } from "vitest";

import { make_runtime, make_agent, cleanup_runtime } from "../helpers.ts";
import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";
import { AGENT_LOOP_PHASES } from "../../src/albra_seed/core/constants.ts";
import { ChainVerifier } from "../../src/albra_seed/audit/verifier.ts";

/**
 * Golden flows: escenarios end-to-end de la semilla viva.
 */

async function with_runtime<T>(fn: (runtime: Runtime) => Promise<T>): Promise<T> {
  const runtime = await make_runtime();
  try {
    return await fn(runtime);
  } finally {
    cleanup_runtime(runtime);
  }
}

describe("Golden flow 1 — flujo mínimo del agente", () => {
  it("run('hola') responde por Mock con las 10 fases y memoria", async () => {
    await with_runtime(async (runtime) => {
      const agent = make_agent(runtime, "golden");
      const response = await agent.run("hola");
      expect(response.content).toBe("[mock] hola");
      expect(response.metadata.phases_executed).toEqual([...AGENT_LOOP_PHASES]);
      const memory = runtime.get_component("memory") as { recall(q: { org_id: string; domain: string }): Promise<{ content: string }[]> };
      const records = await memory.recall({ org_id: "", domain: "session" });
      expect(records.length).toBe(1);
    });
  });
});

describe("Golden flow 2 — firewall deniega acción externa sin regla", () => {
  it("ToolExecutor con policy sin reglas => FirewallDeniedError + audit deny", async () => {
    await with_runtime(async (runtime) => {
      const executor = runtime.get_component("tool_executor") as {
        execute(input: { name: string; input: unknown; ctx: unknown }): Promise<unknown>;
      };
      const ctx = {
        execution_id: "g2", correlation_id: "g2", org_id: "", agent_id: "a",
        task: "t", inputs: {}, outputs: {}, created_at: new Date().toISOString(),
      };
      await expect(executor.execute({ name: "echo", input: { message: "x" }, ctx })).rejects.toMatchObject({ code: "firewall_denied" });
      const audit = runtime.get_component("audit_logger") as { list(o?: { outcome?: string }): { outcome: string; action: string }[] };
      expect(audit.list({ outcome: "deny" }).some((e) => e.action === "tool.echo.execute")).toBe(true);
    });
  });
});

describe("Golden flow 3 — kill switch global", () => {
  it("kill switch activo deniega todas las acciones del firewall", async () => {
    await with_runtime(async (runtime) => {
      const firewall = runtime.get_component("firewall") as { kill_switch: { activate(reason: string): void }; evaluate(input: { action: string }): { verdict: string; reason: string } };
      firewall.kill_switch.activate("prueba-golden");
      const decision = firewall.evaluate({ action: "lo.que.sea" });
      expect(decision.verdict).toBe("DENY");
      expect(decision.reason).toContain("kill_switch_active");
    });
  });
});

describe("Golden flow 4 — auditoría tamper-evident end-to-end", () => {
  it("la cadena del runtime verifica y detecta manipulación", async () => {
    await with_runtime(async (runtime) => {
      const agent = make_agent(runtime);
      await agent.run("uno");
      await agent.run("dos");
      const chain = runtime.get_component("tamper_evident_audit") as { entries: { seq: number; ts: string; content: Record<string, unknown>; prev_hash: string; content_hash: string }[] };
      expect(chain.entries.length).toBeGreaterThanOrEqual(2);
      expect(ChainVerifier.verify_chain(chain.entries).valid).toBe(true);
      // Manipula el primer eslabón.
      (chain.entries[0]!.content as Record<string, unknown>)["kind"] = "FALSIFICADO";
      const result = ChainVerifier.verify_chain(chain.entries);
      expect(result.valid).toBe(false);
    });
  });
});

describe("Golden flow 5 — aislamiento de memoria entre organizaciones", () => {
  it("dos orgs no se ven mutuamente a través del agente", async () => {
    await with_runtime(async (runtime) => {
      const agent = make_agent(runtime);
      await agent.run("turno org_a", { org_id: "org_a" });
      await agent.run("turno org_b", { org_id: "org_b" });
      const memory = runtime.get_component("memory") as { recall(q: { org_id: string; domain: string }): Promise<{ content: string }[]> };
      const org_a = await memory.recall({ org_id: "org_a", domain: "session" });
      const org_b = await memory.recall({ org_id: "org_b", domain: "session" });
      expect(org_a.length).toBe(1);
      expect(org_a[0]!.content).toContain("org_a");
      expect(org_b.length).toBe(1);
      expect(org_b[0]!.content).not.toContain("org_a");
    });
  });
});
