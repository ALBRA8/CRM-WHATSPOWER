import { describe, expect, it } from "vitest";

import { with_timeout, RetryExecutor, CircuitBreaker, run_fallback_chain, GracefulDegradation } from "../../src/albra_seed/resilience/index.ts";
import { RecoveryManager, ErrorClassifier, create_retry_strategy, create_degrade_strategy } from "../../src/albra_seed/recovery/manager.ts";
import { PermissionDeniedError, RateLimitedError } from "../../src/albra_seed/core/errors.ts";

describe("Resilience", () => {
  it("with_timeout lanza en exceder el límite", async () => {
    await expect(
      with_timeout(new Promise(() => undefined), 30, "lento"),
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("with_timeout limpia el timer al resolver", async () => {
    const value = await with_timeout(Promise.resolve("ok"), 1000);
    expect(value).toBe("ok");
  });

  it("RetryExecutor reintenta transitorios y gana", async () => {
    let attempts = 0;
    const executor = new RetryExecutor({ attempts: 4, backoff_ms: 1 });
    const result = await executor.run(async () => {
      attempts += 1;
      if (attempts < 3) throw new RateLimitedError("transitorio");
      return "ganó";
    });
    expect(result).toBe("ganó");
    expect(attempts).toBe(3);
  });

  it("RetryExecutor NO reintenta errores de seguridad", async () => {
    let attempts = 0;
    const executor = new RetryExecutor({ attempts: 5, backoff_ms: 1 });
    await expect(
      executor.run(async () => {
        attempts += 1;
        throw new PermissionDeniedError("no");
      }),
    ).rejects.toThrow(PermissionDeniedError);
    expect(attempts).toBe(1);
  });

  it("CircuitBreaker abre tras el umbral y re-bloquea", async () => {
    const breaker = new CircuitBreaker("cb", { threshold: 2, reset_ms: 50 });
    await expect(breaker.execute(async () => { throw new Error("fallo1"); })).rejects.toThrow("fallo1");
    await expect(breaker.execute(async () => { throw new Error("fallo2"); })).rejects.toThrow("fallo2");
    expect(breaker.state).toBe("open");
    await expect(breaker.execute(async () => "x")).rejects.toMatchObject({ code: "circuit_open" });
    // Tras reset_ms pasa a half_open y se cierra con éxito.
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await breaker.execute(async () => "recuperado")).toBe("recuperado");
    expect(breaker.state).toBe("closed");
  });

  it("run_fallback_chain usa el primero que funcione", async () => {
    const result = await run_fallback_chain([
      async () => { throw new Error("a"); },
      async () => { throw new Error("b"); },
      async () => "tercero",
    ]);
    expect(result).toBe("tercero");
    await expect(run_fallback_chain([])).rejects.toMatchObject({ code: "fallback_empty" });
  });

  it("GracefulDegradation cae al modo degradado", async () => {
    const degradation = new GracefulDegradation();
    degradation.register("componente", async () => "degradado");
    expect(await degradation.run_or_degrade("componente", async () => { throw new Error("primario"); })).toBe("degradado");
    await expect(degradation.run_or_degrade("sin_degradacion", async () => { throw new Error("x"); })).rejects.toThrow("x");
  });
});

describe("Recovery", () => {
  it("classifier mapea códigos a clases", () => {
    const classifier = new ErrorClassifier();
    expect(classifier.classify(new RateLimitedError("x"))).toBe("transient");
    expect(classifier.classify(new PermissionDeniedError("x"))).toBe("security");
    expect(classifier.classify(new Error("raras veces"))).toBe("unknown");
  });

  it("SECURITY/UNKNOWN jamás se auto-recuperan (requieren HITL)", async () => {
    const manager = new RecoveryManager();
    const security = await manager.handle(new PermissionDeniedError("x"), {});
    expect(security.recovered).toBe(false);
    expect(security.reason).toContain("HITL");
    const unknown = await manager.handle(new Error("misterio"), {});
    expect(unknown.recovered).toBe(false);
  });

  it("rechaza estrategias con nombres peligrosos", () => {
    const manager = new RecoveryManager();
    expect(() => manager.register({ name: "drop_table_y_rezar", handles: ["transient"], recover: async () => ({ recovered: true, action: "" }) })).toThrow();
    expect(() => manager.register({ name: "rm_rf_completo", handles: ["transient"], recover: async () => ({ recovered: true, action: "" }) })).toThrow();
    expect(() => manager.register(create_retry_strategy())).not.toThrow();
  });

  it("estrategia registrada recupera transitorios", async () => {
    const manager = new RecoveryManager();
    manager.register(create_retry_strategy());
    const attempt = await manager.handle(new RateLimitedError("x"), { attempt: 0 });
    expect(attempt.strategy).toBe("retry_once");
    expect(attempt.recovered).toBe(true);
  });

  it("estrategia de degradación para clase resource", async () => {
    const manager = new RecoveryManager();
    manager.register(create_degrade_strategy(async () => "fallback", { name: "degrade_memory" }));
    const attempt = await manager.handle(Object.assign(new Error("store"), { code: "store_unavailable" }), {});
    expect(attempt.recovered).toBe(true);
    expect(attempt.reason).toBe("degraded_mode");
  });
});
