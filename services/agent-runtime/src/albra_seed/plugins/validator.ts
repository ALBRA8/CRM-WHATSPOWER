/**
 * PluginValidator — valida un PluginManifest antes de la activación
 * (espejo de plugins/validator.py).
 *
 * Comprueba:
 *   - campos del manifiesto poblados
 *   - dependencias de plugins resolubles
 *   - dependencias de paquetes externos instalados
 *   - al menos un entry point O contribución declarada
 *   - entry points resolubles (mejor esfuerzo)
 */

import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, resolve } from "node:path";

import { PluginManifest } from "./manifest.ts";

export interface PluginValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

function result(valid: boolean, errors: string[], warnings: string[]): PluginValidationResult {
  return { valid, errors, warnings };
}

export class PluginValidator {
  installed_plugins: Set<string>;
  check_packages: boolean;

  constructor(opts: { installed_plugins?: Iterable<string>; check_packages?: boolean } = {}) {
    this.installed_plugins = new Set(opts.installed_plugins ?? []);
    this.check_packages = opts.check_packages ?? true;
  }

  set_installed_plugins(names: Iterable<string>): void {
    this.installed_plugins = new Set(names);
  }

  validate(manifest: PluginManifest): PluginValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    // --- campos básicos ---
    if (!manifest.name) errors.push("manifest.name is required");
    if (!manifest.version) errors.push("manifest.version is required");
    if (!manifest.description) warnings.push("manifest.description is empty");

    // --- contribuciones / entry points ---
    if (!manifest.contributes_anything()) {
      errors.push(
        "plugin contributes nothing (no tools/skills/providers/interfaces/capabilities)",
      );
    }

    // --- dependencias de plugins ---
    const missing_plugins = manifest.depends_on_plugins.filter(
      (d) => !this.installed_plugins.has(d),
    );
    if (missing_plugins.length > 0) {
      errors.push(`missing plugin dependencies: ${JSON.stringify(missing_plugins)}`);
    }

    // --- dependencias de paquetes ---
    if (this.check_packages) {
      for (const pkg of manifest.depends_on_packages) {
        if (!is_package_installed(pkg)) {
          errors.push(`missing node package dependency: ${pkg}`);
        }
      }
    }

    // --- entry points resolubles (mejor esfuerzo) ---
    const entrypoints: [string, string | null][] = [
      ["tools_entrypoint", manifest.tools_entrypoint],
      ["skills_entrypoint", manifest.skills_entrypoint],
      ["providers_entrypoint", manifest.providers_entrypoint],
      ["interfaces_entrypoint", manifest.interfaces_entrypoint],
      ["health_check_entrypoint", manifest.health_check_entrypoint],
    ];
    for (const [field_name, ep] of entrypoints) {
      if (ep && !is_entrypoint_importable(ep)) {
        errors.push(`unresolvable entry point ${field_name}=${JSON.stringify(ep)}`);
      }
    }

    // --- riesgo ---
    if ((manifest.risk_level as string) === "unknown") {
      errors.push("risk_level must not be 'unknown'");
    }

    return result(errors.length === 0, errors, warnings);
  }
}

/**
 * Comprueba si un paquete node es resoluble (solo nombre top-level).
 * Los builtins de node también cuentan como instalados.
 */
export function is_package_installed(package_name: string): boolean {
  const top = package_name.split(".")[0].split("/")[0];
  try {
    const builtin = (process.getBuiltinModule as ((id: string) => unknown) | undefined)?.call(
      process,
      top,
    );
    if (builtin !== undefined) return true;
  } catch {
    // no builtin, continúa con resolución de paquete
  }
  try {
    const require = createRequire(import.meta.url);
    require.resolve(top);
    return true;
  } catch {
    return false;
  }
}

/**
 * `ruta/modulo.js:attr` -> resoluble. En Node el entry point es una ruta de
 * archivo (relativa al cwd o absoluta) con sufijo opcional `:export`.
 * La existencia del archivo se verifica de verdad (statSync).
 */
export function is_entrypoint_importable(entrypoint: string): boolean {
  const module_path = entrypoint.includes(":") ? entrypoint.split(":")[0] : entrypoint;
  try {
    const builtin = (process.getBuiltinModule as ((id: string) => unknown) | undefined)?.call(
      process,
      module_path,
    );
    if (builtin !== undefined) return true;
  } catch {
    // no builtin
  }
  if (!module_path.endsWith(".js") && !module_path.endsWith(".mjs") && !module_path.endsWith(".cjs")) {
    // No es una ruta de módulo node válida — no resoluble.
    return false;
  }
  try {
    const abs = isAbsolute(module_path) ? module_path : resolve(module_path);
    return statSync(abs).isFile();
  } catch {
    return false;
  }
}
