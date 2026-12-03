import { describe, expect, it } from "vitest";

import { MockProvider } from "../../src/albra_seed/providers/mock.ts";
import { ProviderRegistry } from "../../src/albra_seed/providers/registry.ts";
import { ProviderRouter } from "../../src/albra_seed/providers/router.ts";
import { OpenAICompatibleProvider } from "../../src/albra_seed/providers/openai.ts";
import { ZAIProvider } from "../../src/albra_seed/providers/zai.ts";
import { ProviderUnavailableError } from "../../src/albra_seed/core/errors.ts";
import { user_message } from "../../src/albra_seed/core/types.ts";

describe("MockProvider (birth contract §4)", () => {
  it("eco determinista del último mensaje USER con prefijo [mock]", async () => {
    const provider = new MockProvider();
    const completion = await provider.complete({
      messages: [user_message("hola mundo")],
    });
    expect(completion.content).toBe("[mock] hola mundo");
    expect(completion.provider).toBe("mock");
  });

  it("health siempre true, is_external false", async () => {
    const provider = new MockProvider();
    expect(await provider.health()).toBe(true);
    expect(provider.is_mock).toBe(true);
    expect(provider.is_external).toBe(false);
  });
});

describe("ProviderRegistry (Mock ineliminable)", () => {
  it("auto-registra Mock en el constructor", () => {
    const registry = new ProviderRegistry();
    expect(registry.get("mock")).toBeInstanceOf(MockProvider);
    expect(registry.names()).toContain("mock");
  });

  it("unregister('mock') es un no-op", () => {
    const registry = new ProviderRegistry();
    expect(registry.unregister("mock")).toBe(false);
    expect(registry.get("mock")).not.toBeNull();
  });

  it("register sobreescribe y unregister elimina a los demás", () => {
    const registry = new ProviderRegistry();
    const custom = new MockProvider();
    registry.register(custom);
    expect(registry.unregister("mock")).toBe(false); // mock sigue protegido
    expect(registry.get("mock")).toBe(custom); // sobrescrito por el caller
  });
});

describe("ProviderRouter (fallback -> Mock)", () => {
  it("en CORE_ONLY resuelve siempre Mock", async () => {
    const router = new ProviderRouter();
    const provider = await router.route();
    expect(provider.is_mock).toBe(true);
  });

  it("route(preferred) con nombre inexistente cae a Mock", async () => {
    const router = new ProviderRouter();
    const provider = await router.route("no-existe");
    expect(provider.name).toBe("mock");
  });

  it("router completo() delega en el proveedor resuelto", async () => {
    const router = new ProviderRouter();
    const completion = await router.complete({ messages: [user_message("ping")] });
    expect(completion.content).toBe("[mock] ping");
  });
});

describe("Proveedores externos perezosos", () => {
  it("sin api_key lanzan ProviderUnavailableError", () => {
    expect(() => new OpenAICompatibleProvider({ name: "openai", base_url: "https://x/v1", api_key: null })).toThrow(ProviderUnavailableError);
    expect(() => new ZAIProvider({ api_key: null })).toThrow(ProviderUnavailableError);
  });

  it("con api_key se registran y el router los prefiere sobre Mock", async () => {
    const registry = new ProviderRegistry();
    const router = new ProviderRouter(registry);
    registry.register(new OpenAICompatibleProvider({ name: "openai", base_url: "https://x/v1", api_key: "k" }));
    const provider = await router.route();
    expect(provider.name).toBe("openai");
    expect(router.registry.external_names()).toEqual(["openai"]);
  });
});
