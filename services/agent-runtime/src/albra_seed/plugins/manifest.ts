/**
 * PluginManifest — modelo formal del manifiesto de un plugin (espejo de
 * plugins/manifest.py).
 *
 * Un plugin contribuye tools/skills/providers/interfaces SIN modificar el
 * núcleo. El manifiesto declara:
 *   - dependencias (otros plugins / paquetes requeridos)
 *   - entry points (rutas de módulo para tools/skills/providers)
 *   - contribuciones de capacidades
 *   - endpoint de health check
 */

import { new_id } from "../core/types.ts";

export type PluginRiskLevel = "low" | "medium" | "high" | "critical";

export interface PluginManifestInit {
  plugin_id?: string;
  name: string;
  version?: string;
  description?: string;
  author?: string;
  license?: string;
  homepage?: string;
  min_seed_version?: string;
  depends_on_plugins?: string[];
  depends_on_packages?: string[];
  tools_entrypoint?: string | null;
  skills_entrypoint?: string | null;
  providers_entrypoint?: string | null;
  interfaces_entrypoint?: string | null;
  health_check_entrypoint?: string | null;
  contributes_tools?: string[];
  contributes_skills?: string[];
  contributes_providers?: string[];
  contributes_interfaces?: string[];
  contributes_capabilities?: string[];
  risk_level?: PluginRiskLevel;
  enabled?: boolean;
}

export class PluginManifest {
  readonly plugin_id: string;
  readonly name: string;
  version: string;
  readonly description: string;
  readonly author: string;
  readonly license: string;
  readonly homepage: string;
  readonly min_seed_version: string;
  readonly depends_on_plugins: string[];
  readonly depends_on_packages: string[];
  readonly tools_entrypoint: string | null;
  readonly skills_entrypoint: string | null;
  readonly providers_entrypoint: string | null;
  readonly interfaces_entrypoint: string | null;
  readonly health_check_entrypoint: string | null;
  readonly contributes_tools: string[];
  readonly contributes_skills: string[];
  readonly contributes_providers: string[];
  readonly contributes_interfaces: string[];
  readonly contributes_capabilities: string[];
  readonly risk_level: PluginRiskLevel;
  enabled: boolean;

  constructor(init: PluginManifestInit) {
    // Validación estructural mínima en construcción; la validación semántica
    // (campos vacíos, dependencias) vive en el PluginValidator.
    if (!init.name) {
      throw new TypeError("PluginManifest.name debe estar fijado");
    }
    if (!Array.isArray(init.depends_on_plugins ?? [])) {
      throw new TypeError("depends_on_plugins debe ser una lista");
    }
    if (!Array.isArray(init.depends_on_packages ?? [])) {
      throw new TypeError("depends_on_packages debe ser una lista");
    }

    this.plugin_id = init.plugin_id ?? new_id("plugin");
    this.name = init.name;
    this.version = init.version ?? "1.0.0";
    this.description = init.description ?? "";
    this.author = init.author ?? "";
    this.license = init.license ?? "";
    this.homepage = init.homepage ?? "";
    this.min_seed_version = init.min_seed_version ?? "1.0.0";
    this.depends_on_plugins = [...(init.depends_on_plugins ?? [])];
    this.depends_on_packages = [...(init.depends_on_packages ?? [])];
    this.tools_entrypoint = init.tools_entrypoint ?? null;
    this.skills_entrypoint = init.skills_entrypoint ?? null;
    this.providers_entrypoint = init.providers_entrypoint ?? null;
    this.interfaces_entrypoint = init.interfaces_entrypoint ?? null;
    this.health_check_entrypoint = init.health_check_entrypoint ?? null;
    this.contributes_tools = [...(init.contributes_tools ?? [])];
    this.contributes_skills = [...(init.contributes_skills ?? [])];
    this.contributes_providers = [...(init.contributes_providers ?? [])];
    this.contributes_interfaces = [...(init.contributes_interfaces ?? [])];
    this.contributes_capabilities = [...(init.contributes_capabilities ?? [])];
    this.risk_level = init.risk_level ?? "low";
    this.enabled = init.enabled ?? false;
  }

  contributes_anything(): boolean {
    return Boolean(
      this.contributes_tools.length > 0 ||
        this.contributes_skills.length > 0 ||
        this.contributes_providers.length > 0 ||
        this.contributes_interfaces.length > 0 ||
        this.contributes_capabilities.length > 0,
    );
  }

  to_summary(): Record<string, unknown> {
    return {
      plugin_id: this.plugin_id,
      name: this.name,
      version: this.version,
      enabled: this.enabled,
      description: this.description,
      depends_on_plugins: [...this.depends_on_plugins],
      depends_on_packages: [...this.depends_on_packages],
      contributes: {
        tools: [...this.contributes_tools],
        skills: [...this.contributes_skills],
        providers: [...this.contributes_providers],
        interfaces: [...this.contributes_interfaces],
        capabilities: [...this.contributes_capabilities],
      },
      risk_level: this.risk_level,
    };
  }
}
