import { describe, expect, it } from "vitest";

import { SeedConfig } from "../../src/albra_seed/core/config.ts";
import { ValidationError } from "../../src/albra_seed/core/errors.ts";
import { ConfigManager } from "../../src/albra_seed/config/manager.ts";
import { load_env_file } from "../../src/albra_seed/config/loader.ts";
import { create_default_identity, create_specialized_identity } from "../../src/albra_seed/core/identity.ts";

describe("SeedConfig (CORE_ONLY)", () => {
  it("nace en CORE_ONLY sin credenciales", () => {
    const config = new SeedConfig();
    expect(config.is_core_only()).toBe(true);
    expect(config.configured_external_providers()).toEqual([]);
    expect(config.memory_db_path).toBe(":memory:");
    expect(config.environment).toBe("development");
  });

  it("detecta proveedores externos configurados", () => {
    const config = new SeedConfig({ zai_api_key: "k" });
    expect(config.is_core_only()).toBe(false);
    expect(config.configured_external_providers()).toEqual(["zai"]);
  });

  it("rechaza el token de desarrollo por defecto en producción", () => {
    expect(() => new SeedConfig({ environment: "production" })).toThrow(ValidationError);
  });

  it("from_env lee variables ALBRA_*", () => {
    const config = SeedConfig.from_env({
      ALBRA_AGENT_NAME: "agente-x",
      ALBRA_MEMORY_DB: "/tmp/x.sqlite3",
      ALBRA_DEV_TOKEN: "tok",
    });
    expect(config.agent_name).toBe("agente-x");
    expect(config.memory_db_path).toBe("/tmp/x.sqlite3");
    expect(config.dev_token).toBe("tok");
  });

  it("from_env marca producción con APP_ENV=production", () => {
    const config = SeedConfig.from_env({ APP_ENV: "production", ALBRA_DEV_TOKEN: "tok-prod" });
    expect(config.environment).toBe("production");
  });

  it("from_env lanza si falta ALBRA_DEV_TOKEN en producción", () => {
    expect(() => SeedConfig.from_env({ APP_ENV: "production" })).toThrow(ValidationError);
  });

  it("redacted() nunca expone secretos", () => {
    const config = new SeedConfig({ zai_api_key: "super-secreto" });
    const view = JSON.stringify(config.redacted());
    expect(view).not.toContain("super-secreto");
    expect(view).toContain("[REDACTED]");
  });

  it("validate() rechaza puerto fuera de rango", () => {
    expect(() => new SeedConfig({ api_port: 99999 })).toThrow(ValidationError);
  });
});

describe("ConfigManager + loader", () => {
  it("valida config válida sin errores", () => {
    const manager = new ConfigManager(new SeedConfig());
    expect(manager.report.ok).toBe(true);
    expect(manager.redacted_view().config).toBeTruthy();
  });

  it("load_env_file no sobreescribe variables existentes", () => {
    const target: Record<string, string | undefined> = { ALBRA_EXISTENTE: "original" };
    load_env_file("/ruta/que/no/existe.env", target);
    expect(target["ALBRA_EXISTENTE"]).toBe("original");
  });
});

describe("AgentIdentity", () => {
  it("identidad semilla sin dominio", () => {
    const identity = create_default_identity();
    expect(identity.specialization).toBeNull();
    expect(identity.seed_version).toBe("ALBRA_SEED_NODE_V1.0");
  });

  it("identidad especializada declara su dominio", () => {
    const identity = create_specialized_identity("agente-ventas", "ventas");
    expect(identity.specialization).toBe("ventas");
  });
});
