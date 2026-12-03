import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { make_runtime, cleanup_runtime } from "../helpers.ts";
import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";

let runtime: Runtime;
let snapshot: Awaited<ReturnType<Runtime["birth"]>>;

beforeAll(async () => {
  runtime = await make_runtime({ memory: "sqlite", approval_db: true });
  snapshot = await runtime.birth();
});

afterAll(() => cleanup_runtime(runtime));

describe("Birth contract — snapshot CORE_ONLY", () => {
  it("los cuatro booleanos *_ok en true", () => {
    expect(snapshot.agent_loop_ok).toBe(true);
    expect(snapshot.memory_ok).toBe(true);
    expect(snapshot.audit_ok).toBe(true);
    expect(snapshot.mock_available).toBe(true);
  });

  it("runtime_ready + fase ready + bootstrap auto", () => {
    expect(snapshot.runtime_ready).toBe(true);
    expect(snapshot.phase).toBe("ready");
    expect(snapshot.bootstrap_source).toBe("auto");
  });

  it("sin proveedores externos en CORE_ONLY", () => {
    expect(snapshot.external_providers).toEqual([]);
  });

  it("la semilla se conoce a sí misma", () => {
    expect(snapshot.seed_version).toBe("ALBRA_SEED_NODE_V1.0");
    expect(snapshot.identity.name).toBe("albra-seed-node");
  });

  it("la respuesta del birth proviene del Mock (eco determinista)", async () => {
    const agent = new (await import("../../src/albra_seed/runtime/agent.ts")).Agent(
      snapshot.identity,
      runtime,
    );
    const response = await agent.run("birth");
    expect(response.content).toBe("[mock] birth");
  });

  it("la memoria del birth es durable (SQLite)", () => {
    const memory = runtime.get_component("memory") as { info: { backend: string; durable: boolean } };
    expect(memory.info.backend).toBe("sqlite");
    expect(memory.info.durable).toBe(true);
  });
});
