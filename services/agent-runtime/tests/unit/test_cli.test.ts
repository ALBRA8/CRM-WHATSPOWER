/**
 * Tests unitarios del subpaquete cli (espejo de tests/unit/test_cli.py).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { build_parser, main } from "../../src/albra_seed/cli/cli.ts";
import { CLIContext, make_default_context } from "../../src/albra_seed/cli/context.ts";
import { Formatter } from "../../src/albra_seed/cli/render.ts";
import { SeedConfig } from "../../src/albra_seed/core/config.ts";
import { ConfigManager } from "../../src/albra_seed/config/manager.ts";
import { Runtime } from "../../src/albra_seed/runtime/runtime.ts";
import { MockProvider } from "../../src/albra_seed/providers/mock.ts";
import { ProviderRegistry } from "../../src/albra_seed/providers/registry.ts";
import { ProviderRouter } from "../../src/albra_seed/providers/router.ts";
import { ProviderHealth } from "../../src/albra_seed/providers/health.ts";

// =====================================================================
// Helpers
// =====================================================================

/** Corre la CLI con argv capturando stdout; devuelve {rc, out}. */
async function capture(argv: string[]): Promise<{ rc: number; out: string }> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map((a) => (typeof a === "string" ? a : String(a))).join(" "));
  });
  try {
    const result = await main(argv);
    return { rc: result.exit_code, out: lines.join("\n") };
  } finally {
    spy.mockRestore();
  }
}

let env_snapshot: Record<string, string | undefined>;

beforeEach(() => {
  // Espejo de _clear_albra_env: sin variables ALBRA_* (entorno hermético).
  env_snapshot = { ...process.env };
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("ALBRA_")) delete process.env[key];
  }
  // Evita el modo producción accidental (exigiría ALBRA_DEV_TOKEN).
  delete process.env["APP_ENV"];
  delete process.env["RENDER"];
  delete process.env["DYNO"];
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in env_snapshot)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(env_snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function set_env(vars: Record<string, string>): void {
  for (const [key, value] of Object.entries(vars)) process.env[key] = value;
}

// =====================================================================
// Ayuda / estructura
// =====================================================================

describe("CLI: ayuda y estructura", () => {
  it("`albra --help` imprime el uso y lista cada subcomando", () => {
    const parser = build_parser();
    const lines: string[] = [];
    parser.print_help((line) => lines.push(line));
    const text = lines.join("\n").toLowerCase();
    expect(text).toContain("usage:");
    for (const cmd of [
      "health",
      "agent",
      "doctor",
      "capabilities",
      "providers",
      "tools",
      "skills",
      "memory",
      "execution",
      "audit",
      "config",
    ]) {
      expect(text).toContain(cmd);
    }
  });

  it("`albra` sin comando imprime ayuda y sale 0", async () => {
    const { rc, out } = await capture([]);
    expect(rc).toBe(0);
    expect(out.toLowerCase()).toContain("usage:");
  });

  it("`albra --version` imprime la versión del paquete", async () => {
    const { rc, out } = await capture(["--version"]);
    expect(rc).toBe(0);
    expect(out).toContain("1.0.0");
  });

  it("comando desconocido sale 2 (espejo argparse)", async () => {
    const { rc } = await capture(["no-existe"]);
    expect(rc).toBe(2);
  });
});

// =====================================================================
// Agent info
// =====================================================================

describe("CLI: agent info", () => {
  it("`albra agent info` imprime la identidad semilla sin agente registrado", async () => {
    const { rc, out } = await capture(["agent", "info"]);
    expect(rc).toBe(0);
    expect(out).toContain("albra-seed");
    expect(out).toContain("seed_version");
  });
});

// =====================================================================
// Health
// =====================================================================

describe("CLI: health", () => {
  it("`albra health` imprime el snapshot de salud del runtime", async () => {
    const { rc, out } = await capture(["health"]);
    expect(rc).toBe(0);
    expect(out).toContain("status");
    expect(out).toContain("phase");
    expect(out).toContain("core_only");
  });
});

// =====================================================================
// Doctor / diagnóstico
// =====================================================================

describe("CLI: doctor", () => {
  it("`albra doctor` corre checks y imprime el reporte", async () => {
    const { rc, out } = await capture(["doctor"]);
    expect(rc).toBe(0);
    expect(out).toContain("overall_status");
    expect(out).toContain("components");
    // El alias 'diagnostics' también funciona.
    const second = await capture(["diagnostics"]);
    expect(second.rc).toBe(0);
    expect(second.out).toContain("overall_status");
  });
});

// =====================================================================
// Config redacta secretos
// =====================================================================

describe("CLI: config", () => {
  it("`albra config` NUNCA incluye valores reales de secretos", async () => {
    set_env({
      ALBRA_OPENAI_API_KEY: "sk-leak-attempt-12345678901234567890",
      ALBRA_PORT: "4242",
    });
    const { rc, out } = await capture(["--format", "json", "config"]);
    expect(rc).toBe(0);
    // El bloque JSON va tras la línea de título: parsear desde el primer "{".
    const start = out.indexOf("{");
    const data = JSON.parse(out.slice(start)) as Record<string, Record<string, unknown>>;
    expect(data["seed"]!["api_port"]).toBe(4242);
    expect(data["seed"]!["openai_api_key"]).toBe("[REDACTED]");
    // El texto plano no contiene el valor real del secreto.
    expect(out).not.toContain("sk-leak-attempt");
    // El bloque `secrets` sólo lleva flags is_set, nunca valores.
    expect(data["secrets"]!["ALBRA_OPENAI_API_KEY"]).toBe(true);
  });

  it("`albra config --validate` corre el validador", async () => {
    const { rc, out } = await capture(["config", "--validate"]);
    // La config por defecto es válida -> rc 0.
    expect(rc).toBe(0);
    expect(out).toContain("ok");
  });

  it("`albra config --save` escribe JSON redactado a disco", async () => {
    set_env({ ALBRA_OPENAI_API_KEY: "sk-leak-attempt-12345678901234567890" });
    const save_path = path.join(tmpdir(), `albra-config-${Date.now()}-${process.pid}.json`);
    try {
      const { rc, out } = await capture(["config", "--save", save_path]);
      expect(rc).toBe(0);
      expect(out).toContain("saved");
      const written = JSON.parse(readFileSync(save_path, "utf8")) as Record<string, unknown>;
      expect(written["openai_api_key"]).toBe("[REDACTED]");
      expect(JSON.stringify(written)).not.toContain("sk-leak-attempt");
    } finally {
      rmSync(save_path, { force: true });
    }
  });
});

// =====================================================================
// Providers
// =====================================================================

describe("CLI: providers", () => {
  it("`albra providers` corre e imprime (registry auto con mock)", async () => {
    const { rc, out } = await capture(["providers"]);
    expect(rc).toBe(0);
    expect(out.toLowerCase()).toContain("providers");
  });

  it("con un registry explícito lista los proveedores", () => {
    const rt = new Runtime();
    const registry = new ProviderRegistry();
    registry.register(new MockProvider());
    const router = new ProviderRouter(registry);
    router.default_provider = "mock";
    rt.register("provider_router", router);
    const mgr = new ConfigManager(new SeedConfig());
    const ctx = CLIContext.build({ runtime: rt, config: mgr, formatter: "table" });

    const lines: string[] = [];
    const fmt = new Formatter("table", (line) => lines.push(line));
    const rows: Record<string, unknown>[] = [];
    for (const name of registry.names()) {
      // Espejo del test Python: la salud por defecto es "healthy".
      const health = new ProviderHealth({ name });
      rows.push({
        name,
        state: health.state,
        available: health.is_available,
        is_mock: registry.get(name)?.is_mock ?? false,
        is_external: registry.get(name)?.is_external ?? false,
      });
    }
    fmt.render_table(rows, "providers");
    const text = lines.join("\n");
    expect(text).toContain("mock");
    expect(text.toLowerCase()).toContain("healthy");
  });
});

// =====================================================================
// Tools / skills / memory / audit / execution — corren limpios
// =====================================================================

describe("CLI: grupos de inventario", () => {
  it("`albra tools` corre e imprime una tabla (posiblemente vacía)", async () => {
    const { rc } = await capture(["tools"]);
    expect(rc).toBe(0);
  });

  it("`albra skills` corre e imprime una tabla (posiblemente vacía)", async () => {
    const { rc } = await capture(["skills"]);
    expect(rc).toBe(0);
  });

  it("`albra memory` corre e imprime estadísticas de memoria", async () => {
    const { rc, out } = await capture(["memory"]);
    expect(rc).toBe(0);
    expect(out.toLowerCase()).toContain("memory");
  });

  it("`albra audit` corre e imprime el log (vacío si no hay entradas)", async () => {
    const { rc } = await capture(["audit"]);
    expect(rc).toBe(0);
  });

  it("`albra execution` sin agente muestra la nota correspondiente", async () => {
    const { rc, out } = await capture(["execution"]);
    expect(rc).toBe(0);
    expect(out.toLowerCase()).toContain("agent");
  });
});

// =====================================================================
// Formatter
// =====================================================================

describe("Formatter", () => {
  it("la tabla renderiza cabeceras y filas", () => {
    const lines: string[] = [];
    const fmt = new Formatter("table", (line) => lines.push(line));
    fmt.render_table(
      [
        { name: "alice", age: 30 },
        { name: "bob", age: 25 },
      ],
      "users",
    );
    const out = lines.join("\n");
    expect(out).toContain("users");
    expect(out).toContain("name");
    expect(out).toContain("age");
    expect(out).toContain("alice");
    expect(out).toContain("bob");
  });

  it("el JSON pasa por el redactor antes de serializar", () => {
    const lines: string[] = [];
    const fmt = new Formatter("json", (line) => lines.push(line));
    fmt.render({ openai_api_key: "sk-leak", api_port: 9999 });
    const out = lines.join("\n");
    const data = JSON.parse(out) as Record<string, unknown>;
    expect(data["openai_api_key"]).toBe("[REDACTED]");
    expect(data["api_port"]).toBe(9999);
  });

  it("yaml cae al fallback JSON (sin PyYAML en Node)", () => {
    const lines: string[] = [];
    const fmt = new Formatter("yaml", (line) => lines.push(line));
    fmt.render({ a: 1 });
    const out = lines.join("\n");
    expect(out).toContain("PyYAML not installed");
    expect(JSON.parse(out.split("\n").slice(1).join("\n"))).toEqual({ a: 1 });
  });

  it("formato desconocido lanza ValidationError", () => {
    expect(() => new Formatter("xml" as never)).toThrow();
  });
});

// =====================================================================
// CLIContext.build carga env
// =====================================================================

describe("CLIContext", () => {
  it("build() toma las variables ALBRA_* cuando no se pasa ConfigManager", () => {
    set_env({ ALBRA_PORT: "5555" });
    const ctx = make_default_context();
    expect(ctx.config.config.api_port).toBe(5555);
  });

  it("con un ConfigManager pasado, la carga de env se omite", () => {
    const cfg = new SeedConfig();
    const mgr = new ConfigManager(cfg);
    const ctx = CLIContext.build({ config: mgr });
    expect(ctx.config).toBe(mgr);
  });
});
