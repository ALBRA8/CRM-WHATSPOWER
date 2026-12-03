import { describe, expect, it } from "vitest";

import { PluginManifest } from "../../src/albra_seed/plugins/manifest.ts";
import { PluginValidator, is_package_installed } from "../../src/albra_seed/plugins/validator.ts";
import { PluginLoader, loaderResultOk } from "../../src/albra_seed/plugins/loader.ts";
import {
  PluginManager,
  PluginAlreadyRegisteredError,
  PluginValidationError,
} from "../../src/albra_seed/plugins/manager.ts";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function valid_manifest(overrides: Record<string, unknown> = {}): PluginManifest {
  return new PluginManifest({
    name: "plugin-a",
    version: "1.0.0",
    description: "plugin de prueba",
    contributes_tools: ["tool_x"],
    ...overrides,
  });
}

describe("PluginManifest", () => {
  it("construye con contribuciones y resumen", () => {
    const m = valid_manifest();
    expect(m.contributes_anything()).toBe(true);
    const summary = m.to_summary() as Record<string, unknown>;
    expect(summary["name"]).toBe("plugin-a");
    expect((summary["contributes"] as Record<string, unknown>)["tools"]).toEqual(["tool_x"]);
  });

  it("rechaza manifest sin nombre", () => {
    expect(() => new PluginManifest({ name: "" })).toThrow(TypeError);
  });

  it("manifest sin contribuciones ni entrypoints reporta contributes_anything=false", () => {
    const m = new PluginManifest({ name: "vacio", version: "1.0.0" });
    expect(m.contributes_anything()).toBe(false);
  });
});

describe("PluginValidator", () => {
  it("valida un manifest correcto", () => {
    const v = new PluginValidator({ check_packages: false });
    const res = v.validate(valid_manifest());
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it("rechaza plugin que no contribuye nada", () => {
    const v = new PluginValidator({ check_packages: false });
    const res = v.validate(new PluginManifest({ name: "nulo", version: "1.0.0" }));
    expect(res.valid).toBe(false);
    expect(res.errors.join(" ")).toContain("contributes nothing");
  });

  it("detecta dependencias de plugins faltantes", () => {
    const v = new PluginValidator({ check_packages: false });
    const res = v.validate(valid_manifest({ depends_on_plugins: ["no-instalado"] }));
    expect(res.valid).toBe(false);
    expect(res.errors.join(" ")).toContain("missing plugin dependencies");
  });

  it("acepta dependencias de plugins instalados", () => {
    const v = new PluginValidator({ installed_plugins: ["base"], check_packages: false });
    const res = v.validate(valid_manifest({ depends_on_plugins: ["base"] }));
    expect(res.valid).toBe(true);
  });

  it("entrypoint no resoluble => error", () => {
    const v = new PluginValidator({ check_packages: false });
    const res = v.validate(valid_manifest({ tools_entrypoint: "no/existe.js" }));
    expect(res.valid).toBe(false);
    expect(res.errors.join(" ")).toContain("unresolvable entry point");
  });

  it("is_package_installed reconoce builtins de node", () => {
    expect(is_package_installed("node:sqlite")).toBe(true);
    expect(is_package_installed("paquete-fantasma-xyz")).toBe(false);
  });
});

describe("PluginLoader", () => {
  it("descubre manifest.json en raíz y subdirectorios", () => {
    const dir = mkdtempSync(join(tmpdir(), "plugins-"));
    try {
      writeFileSync(join(dir, "manifest.json"), JSON.stringify(valid_manifest()));
      mkdirSync(join(dir, "plugin-b"));
      writeFileSync(
        join(dir, "plugin-b", "plugin.json"),
        JSON.stringify(valid_manifest({ name: "plugin-b" })),
      );
      const res = new PluginLoader().discover(dir);
      expect(loaderResultOk(res)).toBe(true);
      expect(res.discovered.map((d) => d.manifest.name).sort()).toEqual(["plugin-a", "plugin-b"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("manifest corrupto produce placeholder con errores", () => {
    const dir = mkdtempSync(join(tmpdir(), "plugins-bad-"));
    try {
      writeFileSync(join(dir, "manifest.json"), "{ no-json");
      const res = new PluginLoader().discover(dir);
      expect(res.discovered.length).toBe(1);
      expect(res.discovered[0].errors.length).toBe(1);
      expect(res.discovered[0].manifest.version).toBe("0.0.0-error");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("raíz inexistente devuelve error", () => {
    const res = new PluginLoader().discover("/ruta/fantasma/xyz");
    expect(res.errors.length).toBe(1);
    expect(res.discovered).toEqual([]);
  });
});

describe("PluginManager", () => {
  it("ciclo completo register → enable → disable → upgrade", () => {
    const mgr = new PluginManager();
    const res = mgr.register(valid_manifest());
    expect(res.valid).toBe(true);
    expect(mgr.list()).toEqual(["plugin-a"]);
    expect(mgr.is_enabled("plugin-a")).toBe(false);

    mgr.enable("plugin-a");
    expect(mgr.is_enabled("plugin-a")).toBe(true);
    expect(mgr.list_enabled()).toEqual(["plugin-a"]);

    mgr.disable("plugin-a");
    expect(mgr.is_enabled("plugin-a")).toBe(false);

    mgr.upgrade("plugin-a", valid_manifest({ version: "2.0.0" }));
    expect(mgr.version("plugin-a")).toBe("2.0.0");
  });

  it("registro duplicado lanza PluginAlreadyRegisteredError", () => {
    const mgr = new PluginManager();
    mgr.register(valid_manifest());
    expect(() => mgr.register(valid_manifest())).toThrow(PluginAlreadyRegisteredError);
  });

  it("plugin inválido se registra deshabilitado con health=invalid", () => {
    const mgr = new PluginManager();
    const res = mgr.register(new PluginManifest({ name: "nulo", version: "1.0.0" }));
    expect(res.valid).toBe(false);
    expect(mgr.is_enabled("nulo")).toBe(false);
    expect(() => mgr.enable("nulo")).toThrow(PluginValidationError);
    const snap = mgr.snapshot() as Record<string, unknown>[];
    expect(snap[0]["health"]).toBe("invalid");
  });

  it("enable exige dependencias habilitadas; disable deshabilita dependientes", () => {
    const mgr = new PluginManager();
    mgr.register(valid_manifest({ name: "base" }));
    mgr.register(valid_manifest({ name: "hijo", depends_on_plugins: ["base"] }));
    expect(() => mgr.enable("hijo")).toThrow(PluginValidationError);

    mgr.enable("base");
    mgr.enable("hijo");
    expect(mgr.is_enabled("hijo")).toBe(true);

    mgr.disable("base");
    expect(mgr.is_enabled("hijo")).toBe(false);
  });

  it("no permite desregistrar un plugin con dependientes", () => {
    const mgr = new PluginManager();
    mgr.register(valid_manifest({ name: "base" }));
    mgr.register(valid_manifest({ name: "hijo", depends_on_plugins: ["base"] }));
    expect(() => mgr.unregister("base")).toThrow(PluginValidationError);
    expect(mgr.unregister("hijo")).toBe(true);
    expect(mgr.unregister("base")).toBe(true);
  });

  it("load_from_directory descubre y registra", () => {
    const dir = mkdtempSync(join(tmpdir(), "plugins-load-"));
    try {
      writeFileSync(join(dir, "manifest.json"), JSON.stringify(valid_manifest()));
      const mgr = new PluginManager();
      const registered = mgr.load_from_directory(dir);
      expect(registered).toEqual(["plugin-a"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("health_check sin entrypoint = healthy; plugin deshabilitado = disabled", async () => {
    const mgr = new PluginManager();
    mgr.register(valid_manifest());
    expect(await mgr.health_check("plugin-a")).toBe("disabled");
    mgr.enable("plugin-a");
    expect(await mgr.health_check("plugin-a")).toBe("healthy");
  });
});
