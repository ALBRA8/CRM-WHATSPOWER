/**
 * Tests de integración de /api/v1/provider/* (espejo del API de
 * provider_settings.py). Levanta un servidor API REAL con start_api_server
 * y registra las rutas vía el hook register_routes (contrato del módulo:
 * register_provider_settings_routes(router, ctx)).
 *
 * La base de settings apunta a un directorio temporal mediante
 * ALBRA_PROVIDER_CONFIG_DB (mecanismo que settings_store.ts soporta
 * directamente; sin necesidad de chdir).
 */

import { readFileSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RequestContext } from "../../src/albra_seed/api/context.ts";
import { register_provider_settings_routes } from "../../src/albra_seed/api/routes/provider_settings.ts";
import { start_api_server } from "../../src/albra_seed/api/server.ts";
import { api_call, cleanup_runtime, make_runtime, make_temp_dir, type TestServer } from "../helpers.ts";
import type { Runtime } from "../../src/albra_seed/runtime/runtime.ts";

// Token de prueba >= 32 caracteres (umbral del guard fail-closed).
const TOKEN = "provider-settings-test-token-0123456789abcdef";
const ENV_TOKEN = "ALBRA_PROVIDER_SETTINGS_TOKEN";
const ENV_KEY = "SETTINGS_ENCRYPTION_KEY";
const ENV_DB = "ALBRA_PROVIDER_CONFIG_DB";

const original_token = process.env[ENV_TOKEN];
const original_key = process.env[ENV_KEY];
const original_db = process.env[ENV_DB];

let runtime: Runtime;
let server: TestServer;
let temp_dir: string;
let db_path: string;

function restore_env(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/**
 * Escribe el proveedor directamente en la BD de settings para simular
 * estados que la propia API no permite guardar (proveedor desconocido).
 */
function poke_provider_in_db(provider: string): void {
  const sqlite = (
    process as unknown as {
      getBuiltinModule: (id: string) => {
        DatabaseSync: new (p: string) => {
          prepare: (sql: string) => { run: (...params: unknown[]) => unknown };
          close: () => void;
        };
      };
    }
  ).getBuiltinModule("node:sqlite");
  const conn = new sqlite.DatabaseSync(db_path);
  conn.prepare("UPDATE provider_config SET provider = ? WHERE id = 1").run(provider);
  conn.close();
}

beforeAll(async () => {
  temp_dir = make_temp_dir();
  db_path = path.join(temp_dir, "provider_config.db");
  process.env[ENV_DB] = db_path;
  process.env[ENV_KEY] = randomBytes(32).toString("base64url"); // formato Fernet
  delete process.env[ENV_TOKEN]; // el primer bloque de tests verifica el 503 fail-closed

  runtime = await make_runtime({ dev_token: TOKEN });
  const ctx = new RequestContext(runtime);
  const listening = await start_api_server(runtime, {
    install_dev_rules: true,
    port: 0,
    host: "127.0.0.1",
    register_routes: (router) => register_provider_settings_routes(router, ctx),
  });
  server = {
    base_url: `http://127.0.0.1:${listening.port}`,
    port: listening.port,
    stop: listening.stop,
  };
});

afterAll(async () => {
  await server.stop();
  cleanup_runtime(runtime);
  restore_env(ENV_TOKEN, original_token);
  restore_env(ENV_KEY, original_key);
  restore_env(ENV_DB, original_db);
  try {
    rmSync(temp_dir, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
});

describe("Fail-closed de autenticación (503)", () => {
  it("sin ALBRA_PROVIDER_SETTINGS_TOKEN => 503 en TODAS las rutas provider", async () => {
    delete process.env[ENV_TOKEN];
    try {
      const routes: Array<[string, string]> = [
        ["GET", "/api/v1/provider/config"],
        ["PUT", "/api/v1/provider/config"],
        ["PUT", "/api/v1/provider/api-key"],
        ["DELETE", "/api/v1/provider/api-key"],
        ["POST", "/api/v1/provider/test"],
        ["POST", "/api/v1/provider/reset"],
        ["GET", "/api/v1/provider/defaults"],
      ];
      for (const [method, route] of routes) {
        const { status, json } = await api_call(server.base_url, method, route, { token: TOKEN });
        expect(status, `${method} ${route}`).toBe(503);
        expect(json["error"]["code"]).toBe("service_unavailable");
        expect(json["error"]["message"]).toBe(
          "Provider settings authentication is not configured securely",
        );
      }
    } finally {
      process.env[ENV_TOKEN] = TOKEN;
    }
  });

  it("token configurado con menos de 32 caracteres => 503 fail-closed", async () => {
    process.env[ENV_TOKEN] = "demasiado-corto";
    try {
      const { status, json } = await api_call(server.base_url, "GET", "/api/v1/provider/config", {
        token: "demasiado-corto",
      });
      expect(status).toBe(503);
      expect(json["error"]["message"]).toBe(
        "Provider settings authentication is not configured securely",
      );
    } finally {
      process.env[ENV_TOKEN] = TOKEN;
    }
  });

  it("el token NUNCA se acepta por query ni por body (sólo bearer header)", async () => {
    delete process.env[ENV_TOKEN];
    try {
      // Token en query con env sin configurar => el guard corta antes (503).
      const query_unconfigured = await api_call(
        server.base_url,
        "GET",
        `/api/v1/provider/config?token=${encodeURIComponent(TOKEN)}`,
        { token: null },
      );
      expect(query_unconfigured.status).toBe(503);

      // Con env configurado, token en query pero SIN header => 401.
      process.env[ENV_TOKEN] = TOKEN;
      const query_no_header = await api_call(
        server.base_url,
        "GET",
        `/api/v1/provider/config?token=${encodeURIComponent(TOKEN)}`,
        { token: null },
      );
      expect(query_no_header.status).toBe(401);

      // Token en body pero sin header => 401.
      const by_body = await api_call(server.base_url, "POST", "/api/v1/provider/test", {
        token: null,
        body: { token: TOKEN },
      });
      expect(by_body.status).toBe(401);
    } finally {
      process.env[ENV_TOKEN] = TOKEN;
    }
  });
});

describe("Autenticación Bearer (401)", () => {
  it("sin bearer => 401 con WWW-Authenticate: Bearer", async () => {
    const { status, json, headers } = await api_call(
      server.base_url,
      "GET",
      "/api/v1/provider/config",
      { token: null },
    );
    expect(status).toBe(401);
    expect(json["error"]["code"]).toBe("unauthorized");
    expect(json["error"]["message"]).toBe("Valid bearer token required");
    expect(headers.get("www-authenticate")).toBe("Bearer");
  });

  it("bearer inválido => 401", async () => {
    const { status, json, headers } = await api_call(
      server.base_url,
      "GET",
      "/api/v1/provider/config",
      { token: "token-incorrecto" },
    );
    expect(status).toBe(401);
    expect(json["error"]["message"]).toBe("Valid bearer token required");
    expect(headers.get("www-authenticate")).toBe("Bearer");
  });

  it("bearer válido => 200", async () => {
    const { status } = await api_call(server.base_url, "GET", "/api/v1/provider/config", {
      token: TOKEN,
    });
    expect(status).toBe(200);
  });
});

describe("GET /provider/config", () => {
  it("devuelve defaults mock sin API key (sólo api_key_set)", async () => {
    const { status, json } = await api_call(server.base_url, "GET", "/api/v1/provider/config", {
      token: TOKEN,
    });
    expect(status).toBe(200);
    expect(json["provider"]).toBe("mock");
    expect(json["base_url"]).toBe("");
    expect(json["model"]).toBe("");
    expect(json["temperature"]).toBe(0.5);
    expect(json["top_p"]).toBe(1);
    expect(json["max_tokens"]).toBe(1024);
    expect(json["timeout"]).toBe(60);
    expect(json["stream"]).toBe(false);
    expect(json["api_key_set"]).toBe(false);
    expect(json["last_test_at"]).toBeNull();
    expect(json["last_test_ok"]).toBeNull();
    expect(json).not.toHaveProperty("api_key");
    expect(json).not.toHaveProperty("api_key_encrypted");
  });
});

describe("PUT /provider/config", () => {
  it("guarda la config y la refleja (sin tocar la API key)", async () => {
    const { status, json } = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: {
        provider: "mock",
        model: "mock-model",
        temperature: 0.7,
        top_p: 0.9,
        max_tokens: 512,
        timeout: 30,
        stream: true,
      },
    });
    expect(status).toBe(200);
    expect(json["provider"]).toBe("mock");
    expect(json["model"]).toBe("mock-model");
    expect(json["temperature"]).toBe(0.7);
    expect(json["top_p"]).toBe(0.9);
    expect(json["max_tokens"]).toBe(512);
    expect(json["timeout"]).toBe(30);
    expect(json["stream"]).toBe(true);
    expect(json["api_key_set"]).toBe(false);
  });

  it("temperature fuera de rango => 422 contract_violation", async () => {
    const { status, json } = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: { provider: "mock", temperature: 3.0 },
    });
    expect(status).toBe(422);
    expect(json["error"]["code"]).toBe("contract_violation");
  });

  it("sin provider (campo obligatorio) => 422", async () => {
    const { status } = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: { model: "x" },
    });
    expect(status).toBe(422);
  });

  it("max_tokens fuera de rango => 422", async () => {
    const { status } = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: { provider: "mock", max_tokens: 0 },
    });
    expect(status).toBe(422);
  });

  it("proveedor desconocido => 400 invalid_provider_config", async () => {
    const { status, json } = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: { provider: "openai" },
    });
    expect(status).toBe(400);
    expect(json["error"]["code"]).toBe("invalid_provider_config");
    expect(json["error"]["message"]).toContain("Unknown provider");
  });

  it("nvidia sin base_url => 400", async () => {
    const { status, json } = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: { provider: "nvidia", model: "z-ai/glm-5.3" },
    });
    expect(status).toBe(400);
    expect(json["error"]["message"]).toBe("base_url is required for nvidia provider");
  });

  it("nvidia con base_url fuera del allowlist => 400 (anti-SSRF)", async () => {
    const { status, json } = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: {
        provider: "nvidia",
        base_url: "https://evil.example.com/v1",
        model: "z-ai/glm-5.3",
      },
    });
    expect(status).toBe(400);
    expect(json["error"]["message"]).toContain("base_url must be");
  });

  it("nvidia válida => 200 y pasa a ser la config activa", async () => {
    const { status, json } = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: {
        provider: "nvidia",
        base_url: "https://integrate.api.nvidia.com/v1",
        model: "z-ai/glm-5.3",
        timeout: 1,
      },
    });
    expect(status).toBe(200);
    expect(json["provider"]).toBe("nvidia");
    expect(json["base_url"]).toBe("https://integrate.api.nvidia.com/v1");
    expect(json["model"]).toBe("z-ai/glm-5.3");
    expect(json["timeout"]).toBe(1);
  });
});

describe("POST /provider/test", () => {
  it("nvidia sin api_key => 400 y registra last_test_ok=false", async () => {
    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/provider/test", {
      token: TOKEN,
    });
    expect(status).toBe(400);
    expect(json["error"]["message"]).toBe(
      "API key not configured. Set it via PUT /provider/api-key",
    );
    const cfg = await api_call(server.base_url, "GET", "/api/v1/provider/config", { token: TOKEN });
    expect(cfg.json["last_test_ok"]).toBe(false);
    expect(typeof cfg.json["last_test_at"]).toBe("string");
  });

  it("nvidia con api_key y red no disponible => 200 ok:false (fallo controlado, nunca éxito simulado)", async () => {
    // Key falsa: sin red la llamada falla; con red la key inválida también
    // es rechazada. En ambos casos el resultado es ok:false.
    const put = await api_call(server.base_url, "PUT", "/api/v1/provider/api-key", {
      token: TOKEN,
      body: { api_key: "nvapi-bogus-key-for-test" },
    });
    expect(put.status).toBe(200);

    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/provider/test", {
      token: TOKEN,
    });
    expect(status).toBe(200);
    expect(json["ok"]).toBe(false);
    expect(String(json["message"])).toMatch(/^Connection failed:/);
    expect(json["latency_ms"]).toBeNull();

    const cfg = await api_call(server.base_url, "GET", "/api/v1/provider/config", { token: TOKEN });
    expect(cfg.json["last_test_ok"]).toBe(false);
  });

  it("mock => 200 ok:true latency 0 y registra last_test_ok=true", async () => {
    const put = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: { provider: "mock" },
    });
    expect(put.status).toBe(200);

    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/provider/test", {
      token: TOKEN,
    });
    expect(status).toBe(200);
    expect(json["ok"]).toBe(true);
    expect(json["message"]).toBe("Mock provider is always available (offline mode)");
    expect(json["latency_ms"]).toBe(0);

    const cfg = await api_call(server.base_url, "GET", "/api/v1/provider/config", { token: TOKEN });
    expect(cfg.json["last_test_ok"]).toBe(true);
    expect(typeof cfg.json["last_test_at"]).toBe("string");
  });

  it("proveedor desconocido (inyectado en BD) => 400 Unknown provider", async () => {
    poke_provider_in_db("openai");
    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/provider/test", {
      token: TOKEN,
    });
    expect(status).toBe(400);
    expect(json["error"]["message"]).toBe("Unknown provider: 'openai'. Supported: mock, nvidia.");
  });
});

describe("API key (PUT/DELETE /provider/api-key)", () => {
  it("sin SETTINGS_ENCRYPTION_KEY => 500 fail-closed con mensaje claro", async () => {
    const saved = process.env[ENV_KEY];
    delete process.env[ENV_KEY];
    try {
      const { status, json } = await api_call(
        server.base_url,
        "PUT",
        "/api/v1/provider/api-key",
        { token: TOKEN, body: { api_key: "nvapi-otra-key" } },
      );
      expect(status).toBe(500);
      expect(json["error"]["code"]).toBe("encryption_unavailable");
      expect(json["error"]["message"]).toContain("SETTINGS_ENCRYPTION_KEY is not set");
    } finally {
      restore_env(ENV_KEY, saved);
    }
  });

  it("PUT guarda cifrada; GET /config sólo expone api_key_set (sin fuga en body ni en la BD)", async () => {
    const secret = "nvapi-fake-secret-0123456789abcdef";
    const put = await api_call(server.base_url, "PUT", "/api/v1/provider/api-key", {
      token: TOKEN,
      body: { api_key: secret },
    });
    expect(put.status).toBe(200);
    expect(put.json).toEqual({ ok: true, message: "API key saved (encrypted at rest)" });

    const get = await api_call(server.base_url, "GET", "/api/v1/provider/config", { token: TOKEN });
    expect(get.status).toBe(200);
    expect(get.json["api_key_set"]).toBe(true);
    expect(JSON.stringify(get.json)).not.toContain(secret);
    expect(get.json).not.toHaveProperty("api_key");
    expect(get.json).not.toHaveProperty("api_key_encrypted");

    // La BD en reposo no contiene la key en claro (cifrada con AES-256-GCM).
    const db_bytes = readFileSync(db_path, "latin1");
    expect(db_bytes.includes(secret)).toBe(false);
  });

  it("PUT /config posterior PRESERVA la API key ya guardada", async () => {
    const put = await api_call(server.base_url, "PUT", "/api/v1/provider/config", {
      token: TOKEN,
      body: { provider: "mock", model: "otro-model" },
    });
    expect(put.status).toBe(200);
    expect(put.json["api_key_set"]).toBe(true);
    expect(put.json["model"]).toBe("otro-model");
  });

  it("cuerpos inválidos => 422", async () => {
    const missing = await api_call(server.base_url, "PUT", "/api/v1/provider/api-key", {
      token: TOKEN,
      body: {},
    });
    expect(missing.status).toBe(422);
    const empty = await api_call(server.base_url, "PUT", "/api/v1/provider/api-key", {
      token: TOKEN,
      body: { api_key: "" },
    });
    expect(empty.status).toBe(422);
    const too_long = await api_call(server.base_url, "PUT", "/api/v1/provider/api-key", {
      token: TOKEN,
      body: { api_key: "x".repeat(4097) },
    });
    expect(too_long.status).toBe(422);
  });

  it("DELETE borra la key y preserva la config no sensible", async () => {
    const del = await api_call(server.base_url, "DELETE", "/api/v1/provider/api-key", {
      token: TOKEN,
    });
    expect(del.status).toBe(200);
    expect(del.json).toEqual({ ok: true, message: "API key cleared" });

    const get = await api_call(server.base_url, "GET", "/api/v1/provider/config", { token: TOKEN });
    expect(get.json["api_key_set"]).toBe(false);
    expect(get.json["provider"]).toBe("mock");
    expect(get.json["model"]).toBe("otro-model");
  });
});

describe("POST /provider/reset", () => {
  it("reset a defaults Mock y limpieza de la API key", async () => {
    const { status, json } = await api_call(server.base_url, "POST", "/api/v1/provider/reset", {
      token: TOKEN,
    });
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true, message: "Config reset to Mock defaults; API key cleared" });

    const get = await api_call(server.base_url, "GET", "/api/v1/provider/config", { token: TOKEN });
    expect(get.json["provider"]).toBe("mock");
    expect(get.json["model"]).toBe("");
    expect(get.json["api_key_set"]).toBe(false);
    expect(get.json["last_test_ok"]).toBeNull();
    expect(get.json["last_test_at"]).toBeNull();
  });
});

describe("GET /provider/defaults", () => {
  it("devuelve defaults por proveedor sin ninguna API key", async () => {
    const { status, json } = await api_call(server.base_url, "GET", "/api/v1/provider/defaults", {
      token: TOKEN,
    });
    expect(status).toBe(200);
    expect(json["mock"]).toEqual({
      provider: "mock",
      base_url: "",
      model: "",
      temperature: 0.5,
      top_p: 1,
      max_tokens: 1024,
      timeout: 60,
      stream: false,
    });
    expect(json["nvidia"]["provider"]).toBe("nvidia");
    expect(json["nvidia"]["base_url"]).toBe("https://integrate.api.nvidia.com/v1");
    expect(json["nvidia"]["model"]).toBe("z-ai/glm-5.3");
    expect(JSON.stringify(json)).not.toContain("api_key");
  });
});
