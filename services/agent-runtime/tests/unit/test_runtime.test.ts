import { describe, expect, it } from "vitest";

import { Runtime } from "../../src/albra_seed/runtime/runtime.ts";
import { LifecycleManager } from "../../src/albra_seed/runtime/lifecycle.ts";
import { LifecycleError, NotFoundError } from "../../src/albra_seed/core/errors.ts";
import { make_runtime, cleanup_runtime } from "../helpers.ts";
import { Doctor } from "../../src/albra_seed/doctor/doctor.ts";

describe("LifecycleManager", () => {
  it("transiciones válidas del grafo", () => {
    const lifecycle = new LifecycleManager();
    expect(lifecycle.phase).toBe("uninitialized");
    lifecycle.transition("initializing");
    lifecycle.transition("ready");
    lifecycle.transition("running");
    lifecycle.transition("stopping");
    lifecycle.transition("stopped");
    expect(lifecycle.history.length).toBe(5);
  });

  it("transición inválida => LifecycleError", () => {
    const lifecycle = new LifecycleManager();
    expect(() => lifecycle.transition("ready")).toThrow(LifecycleError);
    expect(() => lifecycle.transition("stopped")).toThrow(LifecycleError);
  });

  it("is_ready_or_running", () => {
    const lifecycle = new LifecycleManager();
    lifecycle.transition("initializing");
    expect(lifecycle.is_ready_or_running()).toBe(false);
    lifecycle.transition("ready");
    expect(lifecycle.is_ready_or_running()).toBe(true);
  });
});

describe("Runtime — slots y readiness", () => {
  it("get_component de slot ausente => NotFoundError", async () => {
    const runtime = new Runtime();
    expect(() => runtime.get_component("fantasma")).toThrow(NotFoundError);
  });

  it("readiness false antes de startup y true después", async () => {
    const runtime = new Runtime();
    expect(runtime.readiness()).toBe(false);
    await runtime.startup();
    expect(runtime.readiness()).toBe(true);
    expect(runtime.lifecycle.phase).toBe("ready");
    await runtime.shutdown();
    expect(runtime.readiness()).toBe(false);
    expect(runtime.lifecycle.phase).toBe("stopped");
  });

  it("el registro EXPLÍCITO del llamador gana (birth contract §5)", async () => {
    const runtime = new Runtime();
    const router_custom = {
      name: "custom_router",
      registry: { external_names: () => ["custom"] },
      route: async () => ({ is_mock: true, name: "mock", health: async () => true }),
      complete: async () => ({ content: "[caller] x", provider: "custom", model: null }),
    };
    runtime.register("provider_router", router_custom);
    await runtime.startup();
    expect(runtime.get_component("provider_router")).toBe(router_custom);
    // bootstrap_source debe ser "caller" en el birth.
    const snapshot = await runtime.birth();
    expect(snapshot.bootstrap_source).toBe("caller");
    await runtime.shutdown();
  });

  it("sqlite en producción configurable no rompe el startup", async () => {
    const runtime = await make_runtime({ memory: "sqlite", approval_db: true });
    try {
      expect(runtime.readiness()).toBe(true);
      const engine = runtime.get_component("approval_engine") as { store: { storage_scope: string } };
      expect(engine.store.storage_scope).toBe("sqlite");
      const memory = runtime.get_component("memory") as { info: { backend: string } };
      expect(memory.info.backend).toBe("sqlite");
    } finally {
      cleanup_runtime(runtime);
    }
  });
});

describe("Doctor — diagnóstico honesto", () => {
  it("10 checks builtin, todos HEALTHY en runtime sano", async () => {
    const runtime = await make_runtime();
    try {
      const doctor = runtime.get_component("doctor") as Doctor;
      const report = await doctor.diagnose(runtime);
      expect(report.checks.length).toBe(10);
      expect(report.overall).toBe("HEALTHY");
      const providers_check = report.checks.find((c) => c.name === "providers_check");
      // Honestidad: el provider es Mock, el status debe decirlo.
      expect(providers_check?.implementation_status).toBe("MOCK");
      const audit_check = report.checks.find((c) => c.name === "audit_check");
      expect(audit_check?.status).toBe("HEALTHY");
    } finally {
      cleanup_runtime(runtime);
    }
  });

  it("check fallido se captura como ERROR sin tumbar el diagnóstico", async () => {
    const runtime = await make_runtime();
    try {
      const doctor = runtime.get_component("doctor") as Doctor;
      doctor.add_check({
        name: "check_que_explota",
        async run() {
          throw new Error("explotó");
        },
      });
      const report = await doctor.diagnose(runtime);
      const failed = report.checks.find((c) => c.name === "check_que_explota");
      expect(failed?.status).toBe("ERROR");
    } finally {
      cleanup_runtime(runtime);
    }
  });
});
