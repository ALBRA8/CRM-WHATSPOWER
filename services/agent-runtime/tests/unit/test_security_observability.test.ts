import { describe, expect, it } from "vitest";

import { DevTokenAuthenticator, NoopAuthenticator, timing_safe_equal_str } from "../../src/albra_seed/security/auth.ts";
import { SecretsManager } from "../../src/albra_seed/security/secrets.ts";
import { can_read_audit } from "../../src/albra_seed/security/audit_acl.ts";
import { redact_secrets, is_sensitive_key } from "../../src/albra_seed/observability/logger.ts";
import { StructuredLogger } from "../../src/albra_seed/observability/logger.ts";
import { MetricsRegistry } from "../../src/albra_seed/observability/metrics.ts";
import { Tracer } from "../../src/albra_seed/observability/tracer.ts";

describe("Auth", () => {
  it("timing_safe_equal_str correcto", () => {
    expect(timing_safe_equal_str("abc", "abc")).toBe(true);
    expect(timing_safe_equal_str("abc", "abd")).toBe(false);
    expect(timing_safe_equal_str("abc", "abcd")).toBe(false);
    expect(timing_safe_equal_str("", "")).toBe(true);
  });

  it("DevTokenAuthenticator verifica el token (timing-safe)", async () => {
    const auth = new DevTokenAuthenticator("tok-secreto");
    expect(await auth.verify("tok-secreto")).toMatchObject({ subject: "dev-user", roles: ["admin"] });
    expect(await auth.verify("tok-malo")).toBeNull();
    expect(await auth.verify(null)).toBeNull();
  });

  it("DevTokenAuthenticator con rol revisor (principal custom)", async () => {
    const auth = new DevTokenAuthenticator("t", { roles: ["reviewer"], subject: "rev" });
    const principal = await auth.verify("t");
    expect(principal?.roles).toEqual(["reviewer"]);
    expect(can_read_audit(principal)).toBe(true);
  });

  it("NoopAuthenticator jamás autentica", async () => {
    expect(await new NoopAuthenticator().verify("cualquier-cosa")).toBeNull();
  });
});

describe("Secretos y redacción", () => {
  it("SecretsManager lee ALBRA_SECRET_* y enmascara", () => {
    const manager = new SecretsManager({ ALBRA_SECRET_API_KEY: "valor" });
    expect(manager.get("api_key")).toBe("valor");
    expect(manager.masked("api_key")).toBe("[REDACTED]");
    expect(manager.masked("no_esta")).toBe("(no configurado)");
  });

  it("redact_secrets profunda en objetos y arrays", () => {
    const input = {
      api_key: "k1",
      nested: { Authorization: "Bearer x", safe: 1, list: [{ password: "p", ok: true }] },
    };
    const output = redact_secrets(input) as any;
    expect(output["api_key"]).toBe("[REDACTED]");
    expect(output["nested"]["Authorization"]).toBe("[REDACTED]");
    expect(output["nested"]["safe"]).toBe(1);
    expect(output["nested"]["list"][0]["password"]).toBe("[REDACTED]");
    expect(output["nested"]["list"][0]["ok"]).toBe(true);
  });

  it("is_sensitive_key detecta patrones", () => {
    expect(is_sensitive_key("openai_api_key")).toBe(true);
    expect(is_sensitive_key("X-Signature")).toBe(true);
    expect(is_sensitive_key("contenido")).toBe(false);
  });

  it("StructuredLogger escribe JSON con secretos redactados", () => {
    const chunks: string[] = [];
    const logger = new StructuredLogger({ stream: { write: (s: string) => chunks.push(s) } as unknown as NodeJS.WritableStream });
    logger.info("evento", { user: "x", token: "secreto-123", n: 5 });
    const line = JSON.parse(chunks[0]!) as Record<string, unknown>;
    expect(line["event"]).toBe("evento");
    expect((line as any)["token"]).toBe("[REDACTED]");
    expect((line as any)["user"]).toBe("x");
  });
});

describe("Metrics + Tracer", () => {
  it("contadores, gauges y timers", async () => {
    const metrics = new MetricsRegistry();
    metrics.increment("runs");
    metrics.increment("runs", 2);
    metrics.set_gauge("queue", 7);
    await metrics.time("op", async () => 1);
    const snapshot = metrics.snapshot();
    expect(snapshot.counters["runs"]).toBe(3);
    expect(snapshot.gauges["queue"]).toBe(7);
    expect(snapshot.timers_ms["op"]?.count).toBe(1);
  });

  it("tracer crea y cierra spans", () => {
    const tracer = new Tracer();
    const span = tracer.start_span("op");
    tracer.end_span(span);
    expect(span.duration_ms).toBeGreaterThanOrEqual(0);
    expect(tracer.spans.length).toBe(1);
  });
});
