/**
 * Tests extra del paquete providers — espeja el espíritu de
 * tests/unit/test_providers.py (Python) para los módulos que faltaban en
 * Node: AnthropicProvider, GroqProvider, ProviderFallback, ProviderHealth y
 * ProviderMetrics. NVIDIA/Mock/registry/router ya están cubiertos por la
 * suite Node existente. Sin SDKs ni credenciales reales: fetch se stubbea.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AnthropicProvider,
  ANTHROPIC_BASE_URL,
} from "../../src/albra_seed/providers/anthropic_provider.ts";
import {
  GroqProvider,
  GROQ_BASE_URL,
  GROQ_DEFAULT_MODEL,
} from "../../src/albra_seed/providers/groq_provider.ts";
import { ProviderFallback } from "../../src/albra_seed/providers/fallback.ts";
import {
  ProviderHealth,
  DEGRADED_SUCCESS_RATE,
  HEALTH_MIN_CALLS,
  UNHEALTHY_ERROR_STREAK,
  UNHEALTHY_SUCCESS_RATE,
} from "../../src/albra_seed/providers/health.ts";
import { ProviderMetrics } from "../../src/albra_seed/providers/metrics.ts";
import { ProviderRegistry } from "../../src/albra_seed/providers/registry.ts";
import type { LLMProvider, ProviderCompletion, ProviderRequest } from "../../src/albra_seed/providers/base.ts";
import { ProviderUnavailableError, ValidationError } from "../../src/albra_seed/core/errors.ts";
import { user_message } from "../../src/albra_seed/core/types.ts";

// =====================================================================
// Dobles de prueba (espejo de test_providers.py)
// =====================================================================

class _FailingProvider implements LLMProvider {
  readonly name = "failing";
  readonly is_mock = false;
  readonly is_external = false;
  async health(): Promise<boolean> {
    return false;
  }
  async complete(_req: ProviderRequest): Promise<ProviderCompletion> {
    return { content: "", provider: this.name, model: null, metadata: { errors: ["always fails"] } };
  }
}

class _GoodProvider implements LLMProvider {
  readonly name = "good";
  readonly is_mock = false;
  readonly is_external = false;
  async health(): Promise<boolean> {
    return true;
  }
  async complete(_req: ProviderRequest): Promise<ProviderCompletion> {
    return { content: "good-response", provider: this.name, model: null };
  }
}

class _ThrowingProvider implements LLMProvider {
  readonly name = "throwing";
  readonly is_mock = false;
  readonly is_external = false;
  async health(): Promise<boolean> {
    return false;
  }
  async complete(_req: ProviderRequest): Promise<ProviderCompletion> {
    throw new Error("kaput");
  }
}

// =====================================================================
// Limpieza de entorno (espejo del fixture autouse _scrub_env)
// =====================================================================

beforeEach(() => {
  delete process.env.GROQ_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
});

// =====================================================================
// GroqProvider — compatible OpenAI, perezoso
// =====================================================================

describe("GroqProvider", () => {
  it("sin api_key lanza ProviderUnavailableError en construcción", () => {
    expect(() => new GroqProvider({ api_key: null })).toThrow(ProviderUnavailableError);
    expect(() => new GroqProvider({})).toThrow(ProviderUnavailableError);
  });

  it("resuelve GROQ_API_KEY del entorno (fidelidad al Python)", () => {
    process.env.GROQ_API_KEY = "env-key";
    const provider = new GroqProvider();
    expect(provider.api_key).toBe("env-key");
  });

  it("la api_key explícita gana sobre la variable de entorno", () => {
    process.env.GROQ_API_KEY = "env-key";
    const provider = new GroqProvider({ api_key: "explicit-key" });
    expect(provider.api_key).toBe("explicit-key");
  });

  it("valores por defecto espejados del Python", () => {
    const provider = new GroqProvider({ api_key: "k" });
    expect(provider.name).toBe("groq");
    expect(provider.is_mock).toBe(false);
    expect(provider.is_external).toBe(true);
    expect(provider.model).toBe(GROQ_DEFAULT_MODEL);
    expect(provider.model).toBe("llama-3.3-70b-versatile");
    expect(provider.base_url).toBe(GROQ_BASE_URL);
    expect(provider.base_url).toBe("https://api.groq.com/openai/v1");
    expect(provider.timeout_ms).toBe(60000);
  });

  it("respeta base_url personalizada (sin barra final)", () => {
    const provider = new GroqProvider({ api_key: "k", base_url: "https://proxy.example/v1/" });
    expect(provider.base_url).toBe("https://proxy.example/v1");
  });
});

// =====================================================================
// AnthropicProvider — formato Messages API propio, fetch nativo
// =====================================================================

interface FetchCall {
  url: string;
  init: RequestInit;
}

function stub_fetch(handler: (init: RequestInit) => unknown): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  vi.stubGlobal("fetch", (_url: string | URL, init?: RequestInit) => {
    const captured = init ?? {};
    calls.push({ url: String(_url), init: captured });
    return handler(captured);
  });
  return { calls };
}

describe("AnthropicProvider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sin api_key lanza ProviderUnavailableError en construcción", () => {
    expect(() => new AnthropicProvider({ api_key: null })).toThrow(ProviderUnavailableError);
    expect(() => new AnthropicProvider({})).toThrow(ProviderUnavailableError);
  });

  it("resuelve ANTHROPIC_API_KEY del entorno; la explícita gana", () => {
    process.env.ANTHROPIC_API_KEY = "env-key";
    expect(new AnthropicProvider().api_key).toBe("env-key");
    expect(new AnthropicProvider({ api_key: "explicit-key" }).api_key).toBe("explicit-key");
  });

  it("valores por defecto espejados del Python", () => {
    const provider = new AnthropicProvider({ api_key: "k" });
    expect(provider.name).toBe("anthropic");
    expect(provider.is_mock).toBe(false);
    expect(provider.is_external).toBe(true);
    expect(provider.model).toBe("claude-3-5-sonnet-latest");
    expect(provider.base_url).toBeNull();
    expect(provider.timeout_ms).toBe(60000);
  });

  it("complete() une los bloques de texto y saca system de los messages", async () => {
    const { calls } = stub_fetch(() => ({
      ok: true,
      status: 200,
      json: async () => ({
        content: [{ type: "text", text: "Hola " }, { type: "text", text: "mundo" }],
        stop_reason: "end_turn",
      }),
    }));
    const provider = new AnthropicProvider({ api_key: "k-secret" });
    const completion = await provider.complete({
      messages: [
        { role: "system", content: "sé conciso" },
        { role: "user", content: "hola" },
      ],
    });

    expect(completion.content).toBe("Hola mundo");
    expect(completion.provider).toBe("anthropic");
    expect(completion.metadata?.["provider"]).toBe("anthropic");
    expect(completion.metadata?.["model"]).toBe("claude-3-5-sonnet-latest");
    expect(completion.metadata?.["stop_reason"]).toBe("end_turn");
    expect(typeof completion.metadata?.["latency_ms"]).toBe("number");
    expect(completion.metadata?.["errors"]).toBeUndefined();

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${ANTHROPIC_BASE_URL}/v1/messages`);
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(body["system"]).toBe("sé conciso");
    expect(body["messages"]).toEqual([{ role: "user", content: "hola" }]);
    expect(body["model"]).toBe("claude-3-5-sonnet-latest");
    expect(body["temperature"]).toBe(0.2);
    expect(body["max_tokens"]).toBe(2048);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("k-secret");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
  });

  it("complete() ante error HTTP no lanza: devuelve completion fallida sin secretos", async () => {
    stub_fetch(() => ({ ok: false, status: 500, json: async () => ({}) }));
    const provider = new AnthropicProvider({ api_key: "k-secret" });
    const completion = await provider.complete({ messages: [user_message("hola")] });

    expect(completion.content).toBe("");
    expect(completion.metadata?.["failed"]).toBe(true);
    const errors = completion.metadata?.["errors"] as string[];
    expect(errors.length).toBe(1);
    expect(String(errors[0])).toContain("500");
    expect(String(errors[0])).not.toContain("k-secret");
  });

  it("complete() ante fallo de red devuelve completion fallida", async () => {
    stub_fetch(() => {
      throw new Error("connection refused");
    });
    const provider = new AnthropicProvider({ api_key: "k" });
    const completion = await provider.complete({ messages: [user_message("hola")] });

    expect(completion.content).toBe("");
    expect(completion.metadata?.["failed"]).toBe(true);
    const errors = completion.metadata?.["errors"] as string[];
    expect(String(errors[0])).toContain("connection refused");
  });

  it("health() es el ping de 1 token del original: true/false sin lanzar", async () => {
    const ok = stub_fetch(() => ({
      ok: true,
      status: 200,
      json: async () => ({ content: [{ type: "text", text: "ok" }] }),
    }));
    const provider = new AnthropicProvider({ api_key: "k" });
    expect(await provider.health()).toBe(true);
    const body = JSON.parse(String(ok.calls[0].init.body)) as Record<string, unknown>;
    expect(body["max_tokens"]).toBe(1);
    expect(body["messages"]).toEqual([{ role: "user", content: "ping" }]);

    stub_fetch(() => {
      throw new Error("connection refused");
    });
    expect(await provider.health()).toBe(false);
  });
});

// =====================================================================
// ProviderMetrics — estadísticas derivadas (espejo TEST 7 de test_providers.py)
// =====================================================================

describe("ProviderMetrics", () => {
  it("calcula success_rate y mean_latency_ms correctamente", () => {
    const metrics = new ProviderMetrics({ name: "m" });
    expect(metrics.success_rate).toBe(1.0); // sin llamadas aún
    metrics.record_success(100.0);
    metrics.record_success(200.0);
    metrics.record_error(50.0, "boom");
    expect(metrics.calls).toBe(3);
    expect(metrics.successes).toBe(2);
    expect(metrics.errors).toBe(1);
    expect(metrics.mean_latency_ms).toBeCloseTo(116.666, 2);
    expect(metrics.success_rate).toBeCloseTo(2 / 3, 4);
    const snap = metrics.snapshot();
    expect(snap["last_error"]).toBe("boom");
  });

  it("reset() vuelve a cero con started_at nuevo", () => {
    const metrics = new ProviderMetrics({ name: "m" });
    metrics.record_success(120.0);
    metrics.record_error(10.0, "x");
    metrics.reset();
    expect(metrics.calls).toBe(0);
    expect(metrics.successes).toBe(0);
    expect(metrics.errors).toBe(0);
    expect(metrics.total_latency_ms).toBe(0.0);
    expect(metrics.last_error).toBeNull();
    expect(metrics.last_call_at).toBeNull();
    expect(metrics.success_rate).toBe(1.0);
    expect(metrics.error_rate).toBe(0.0);
    expect(metrics.started_at).toBeTruthy();
  });

  it("la latencia negativa se recorta a 0 en el total pero no en last_latency_ms", () => {
    const metrics = new ProviderMetrics({ name: "m" });
    metrics.record_error(-5, "neg");
    expect(metrics.total_latency_ms).toBe(0.0);
    expect(metrics.last_latency_ms).toBe(-5);
    expect(metrics.snapshot()["mean_latency_ms"]).toBe(0.0);
  });
});

// =====================================================================
// ProviderHealth — transiciones derivadas (espejo TEST 4 de test_providers.py)
// =====================================================================

describe("ProviderHealth", () => {
  it("transita HEALTHY -> ERROR -> HEALTHY según las métricas", () => {
    const health = new ProviderHealth({ name: "x", health_min_calls: 1 });
    expect(health.state).toBe("healthy"); // optimista sin llamadas
    health.record_success(10.0);
    expect(health.state).toBe("healthy");
    // Racha de errores -> ERROR.
    for (let i = 0; i < 5; i += 1) health.record_error(5.0, "boom");
    expect(health.state).toBe("error");
    // La recuperación exige que la tasa acumulada suba de 0.9; un éxito NO basta.
    health.record_success(8.0);
    expect(health.state).toBe("error");
    // 5 errores, umbral 0.9 -> hacen falta ~45 éxitos (45/50 = 0.9).
    for (let i = 0; i < 45; i += 1) health.record_success(8.0);
    expect(health.state).toBe("healthy");
    const snap = health.metrics.snapshot();
    expect(snap["calls"]).toBe(52); // 1 + 5 + 1 + 45
    expect(snap["successes"]).toBe(47);
    expect(snap["errors"]).toBe(5);
    expect(snap["last_error"]).toBe("boom");
  });

  it("usa los umbrales por defecto del módulo", () => {
    expect(DEGRADED_SUCCESS_RATE).toBe(0.9);
    expect(UNHEALTHY_SUCCESS_RATE).toBe(0.5);
    expect(UNHEALTHY_ERROR_STREAK).toBe(5);
    expect(HEALTH_MIN_CALLS).toBe(3);
    const health = new ProviderHealth({ name: "y" });
    // Por debajo de HEALTH_MIN_CALLS no se juzga (optimista).
    health.record_error(1.0, "e1");
    health.record_error(1.0, "e2");
    expect(health.state).toBe("healthy");
    health.record_error(1.0, "e3");
    expect(health.state).toBe("error");
  });

  it("DEGRADED sigue estando disponible", () => {
    const health = new ProviderHealth({ name: "z", health_min_calls: 1 });
    for (let i = 0; i < 8; i += 1) health.record_success(5.0);
    for (let i = 0; i < 2; i += 1) health.record_error(5.0, "flaky");
    expect(health.metrics.success_rate).toBeCloseTo(0.8, 4);
    expect(health.state).toBe("degraded");
    expect(health.is_available).toBe(true);
  });

  it("los overrides manuales ganan hasta que las métricas los limpian", () => {
    const health = new ProviderHealth({ name: "w", health_min_calls: 1 });
    for (let i = 0; i < 5; i += 1) health.record_error(1.0, "boom");
    expect(health.state).toBe("error");

    health.mark_unhealthy("circuit-open");
    expect(health.state).toBe("error");
    expect(health.is_available).toBe(false);
    const snap = health.snapshot();
    expect(snap["override"]).toBe("error");
    expect(snap["override_reason"]).toBe("circuit-open");
    expect(snap["error_streak"]).toBe(5);

    // El override "error" NO se limpia con un éxito (sólo el "degraded").
    health.record_success(2.0);
    expect(health.state).toBe("error");

    health.mark_healthy("recovered");
    expect(health.state).toBe("healthy");
    expect(health.is_available).toBe(true);
    expect(health.metrics.last_error).toBeNull();
    expect(health.snapshot()["override_reason"]).toBe("recovered");
  });
});

// =====================================================================
// ProviderFallback — orden de cadena (espejo TEST 6 de test_providers.py)
// =====================================================================

describe("ProviderFallback", () => {
  it("prueba el primero y cae al siguiente cuando falla", async () => {
    const registry = new ProviderRegistry();
    registry.register(new _FailingProvider());
    registry.register(new _GoodProvider());

    const chain = new ProviderFallback(["failing", "good"], registry, "test-chain");
    const context: { providers_used?: string[] } = { providers_used: [] };
    const completion = await chain.complete({ messages: [user_message("go")] }, context);

    expect(completion.content).toBe("good-response");
    // La cadena registró la transición del primer proveedor.
    expect(chain.transitions).toHaveLength(1);
    expect(chain.transitions[0]["provider"]).toBe("failing");
    expect(chain.transitions[0]["kind"]).toBe("error");
    expect(chain.transitions[0]["error"]).toBe("always fails");
    expect(chain.transitions[0]["chain_index"]).toBe(0);
    // El contexto registra que 'good' fue el usado.
    expect(context.providers_used).toEqual(["good"]);
    // describe() espeja nombre, cadena (con Mock implícito) y transiciones.
    const described = chain.describe();
    expect(described["name"]).toBe("test-chain");
    expect(described["chain"]).toEqual(["failing", "good", "mock"]);
  });

  it("una cadena vacía lanza ValidationError", () => {
    const registry = new ProviderRegistry();
    expect(() => new ProviderFallback([], registry)).toThrow(ValidationError);
    expect(() => new ProviderFallback([], registry)).toThrow(/at least one provider/);
  });

  it("Mock queda implícito al final y rescata la cadena", async () => {
    const registry = new ProviderRegistry();
    registry.register(new _FailingProvider());

    const chain = new ProviderFallback(["failing"], registry);
    const completion = await chain.complete({ messages: [user_message("go")] });
    expect(completion.content).toBe("[mock] go");
    expect(chain.chain).toEqual(["failing", "mock"]);
    expect(chain.transitions).toHaveLength(1);
    expect(chain.transitions[0]["provider"]).toBe("failing");
  });

  it("salta los nombres que no están registrados", async () => {
    const registry = new ProviderRegistry();
    registry.register(new _GoodProvider());

    const chain = new ProviderFallback(["fantasma", "good"], registry);
    const completion = await chain.complete({ messages: [user_message("go")] });
    expect(completion.content).toBe("good-response");
    expect(chain.transitions).toHaveLength(0);
  });

  it("registra kind 'exception' si el proveedor lanza", async () => {
    const registry = new ProviderRegistry();
    registry.register(new _ThrowingProvider());
    registry.register(new _GoodProvider());

    const chain = new ProviderFallback(["throwing", "good"], registry);
    const completion = await chain.complete({ messages: [user_message("go")] });
    expect(completion.content).toBe("good-response");
    expect(chain.transitions[0]["kind"]).toBe("exception");
    expect(String(chain.transitions[0]["error"])).toContain("kaput");
  });

  it("alimenta la salud de cada proveedor de la cadena", async () => {
    const registry = new ProviderRegistry();
    registry.register(new _FailingProvider());
    registry.register(new _GoodProvider());

    const chain = new ProviderFallback(["failing", "good"], registry);
    await chain.complete({ messages: [user_message("go")] });

    expect(chain.health_for("failing")?.metrics.snapshot()["errors"]).toBe(1);
    expect(chain.health_for("good")?.metrics.snapshot()["successes"]).toBe(1);
    // Mock nace sano ("always-on"), igual que en el registry Python.
    expect(chain.health_for("mock")?.state).toBe("healthy");
    expect(chain.health_for("no-existe")).toBeNull();
  });
});
