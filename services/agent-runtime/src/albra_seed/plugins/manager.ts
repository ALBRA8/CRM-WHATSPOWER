/**
 * PluginManager — registro/carga/validación/enable/disable/version/health
 * (espejo de plugins/manager.py).
 *
 * Un plugin contribuye tools/skills/providers/interfaces SIN modificar el
 * núcleo. El PluginManager:
 *   - registra PluginManifest
 *   - ejecuta el PluginValidator antes de la activación
 *   - sigue el estado enabled/disabled
 *   - hace health checks vía el health_check_entrypoint
 *   - resuelve el orden de dependencias (plugin A depende de plugin B)
 *
 * Los plugins NO modifican el núcleo: declaran contribuciones que otros
 * subsistemas (ToolRegistry, SkillRegistry, ...) recogen.
 */

import { NotFoundError } from "../core/errors.ts";
import { PluginLoader, type DiscoveredPlugin } from "./loader.ts";
import { PluginManifest } from "./manifest.ts";
import { PluginValidator, type PluginValidationResult } from "./validator.ts";

export class PluginAlreadyRegisteredError extends Error {
  constructor(name: string) {
    super(`plugin ya registrado: ${name}`);
    this.name = "PluginAlreadyRegisteredError";
  }
}

export class PluginValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginValidationError";
  }
}

export interface PluginRecord {
  manifest: PluginManifest;
  enabled: boolean;
  validated: boolean;
  health: "unknown" | "not_configured" | "healthy" | "degraded" | "error" | "invalid" | "disabled";
  source: string;
  metadata: Record<string, unknown>;
}

export class PluginManager {
  private readonly plugins = new Map<string, PluginRecord>();
  private readonly validator: PluginValidator;
  private readonly loader: PluginLoader;

  constructor(opts: { validator?: PluginValidator; loader?: PluginLoader } = {}) {
    this.validator = opts.validator ?? new PluginValidator();
    this.loader = opts.loader ?? new PluginLoader();
  }

  // --------------------------------------------------------------
  // Registro / desregistro
  // --------------------------------------------------------------

  register(
    manifest: PluginManifest,
    opts: { source?: string; metadata?: Record<string, unknown>; validate?: boolean } = {},
  ): PluginValidationResult {
    if (this.plugins.has(manifest.name)) {
      throw new PluginAlreadyRegisteredError(manifest.name);
    }
    // Refresca la vista de plugins instalados del validador para que los
    // chequeos de dependencia reflejen el estado actual del registro.
    this.validator.set_installed_plugins(this.plugins.keys());

    let result: PluginValidationResult = { valid: true, errors: [], warnings: [] };
    if (opts.validate !== false) {
      result = this.validator.validate(manifest);
      if (!result.valid) {
        // no activa, pero conserva el registro para que el usuario vea por qué
        this.plugins.set(manifest.name, {
          manifest,
          enabled: false,
          validated: false,
          health: "invalid",
          source: opts.source ?? "",
          metadata: { ...(opts.metadata ?? {}) },
        });
        return result;
      }
    }

    this.plugins.set(manifest.name, {
      manifest,
      enabled: false,
      validated: true,
      health: "not_configured",
      source: opts.source ?? "",
      metadata: { ...(opts.metadata ?? {}) },
    });
    return result;
  }

  unregister(name: string): boolean {
    const rec = this.plugins.get(name);
    if (rec === undefined) return false;
    // Eliminar un plugin del que dependen otros está prohibido.
    const dependents: string[] = [];
    for (const [n, r] of this.plugins) {
      if (r.manifest.depends_on_plugins.includes(name)) dependents.push(n);
    }
    if (dependents.length > 0) {
      throw new PluginValidationError(
        `cannot unregister '${name}': required by ${JSON.stringify(dependents)}`,
      );
    }
    this.plugins.delete(name);
    return true;
  }

  // --------------------------------------------------------------
  // Búsqueda
  // --------------------------------------------------------------

  get(name: string): PluginManifest {
    return this.require(name).manifest;
  }

  list(): string[] {
    return [...this.plugins.keys()];
  }

  list_enabled(): string[] {
    return [...this.plugins.entries()].filter(([, r]) => r.enabled).map(([n]) => n);
  }

  is_enabled(name: string): boolean {
    const rec = this.plugins.get(name);
    return rec !== undefined && rec.enabled;
  }

  snapshot(): Record<string, unknown>[] {
    return [...this.plugins.values()].map((r) => ({
      ...r.manifest.to_summary(),
      validated: r.validated,
      health: r.health,
      source: r.source,
    }));
  }

  // --------------------------------------------------------------
  // Enable / disable
  // --------------------------------------------------------------

  enable(name: string): void {
    const rec = this.require(name);
    if (!rec.validated) {
      throw new PluginValidationError(`plugin '${name}' is not validated`);
    }
    // garantiza que las dependencias estén habilitadas primero
    for (const dep of rec.manifest.depends_on_plugins) {
      if (!this.is_enabled(dep)) {
        throw new PluginValidationError(`plugin '${name}' requires enabled plugin '${dep}'`);
      }
    }
    rec.enabled = true;
    rec.health = "healthy";
  }

  disable(name: string): void {
    const rec = this.require(name);
    rec.enabled = false;
    rec.health = "disabled";
    // deshabilita en cascada los plugins que dependen de este
    for (const [, r] of this.plugins) {
      if (r.manifest.depends_on_plugins.includes(name) && r.enabled) {
        r.enabled = false;
        r.health = "disabled";
        r.metadata["disabled_upstream"] = name;
      }
    }
  }

  // --------------------------------------------------------------
  // Versión
  // --------------------------------------------------------------

  version(name: string): string {
    return this.require(name).manifest.version;
  }

  upgrade(name: string, manifest: PluginManifest): void {
    if (manifest.name !== name) {
      throw new PluginValidationError(
        `upgrade manifest name mismatch: ${manifest.name} != ${name}`,
      );
    }
    const rec = this.require(name);
    const result = this.validator.validate(manifest);
    if (!result.valid) {
      throw new PluginValidationError(`upgrade failed validation: ${JSON.stringify(result.errors)}`);
    }
    const was_enabled = rec.enabled;
    rec.manifest = manifest;
    rec.validated = true;
    rec.enabled = was_enabled;
    rec.health = was_enabled ? "healthy" : "not_configured";
  }

  // --------------------------------------------------------------
  // Health check
  // --------------------------------------------------------------

  async health_check(name: string): Promise<PluginRecord["health"]> {
    const rec = this.require(name);
    if (!rec.enabled) {
      rec.health = "disabled";
      return rec.health;
    }
    const ep = rec.manifest.health_check_entrypoint;
    if (!ep) {
      rec.health = "healthy";
      return rec.health;
    }
    try {
      const [module_path, attr] = ep.includes(":") ? split_ep(ep) : [ep, ""];
      const abs = resolve_module(module_path);
      const mod = (await import(`file://${abs}`)) as Record<string, unknown>;
      const fn = attr ? mod[attr] : mod;
      if (typeof fn === "function") {
        const maybe = (fn as () => unknown)();
        const result = maybe instanceof Promise ? await maybe : maybe;
        rec.health = Boolean(result) ? "healthy" : "degraded";
      } else {
        rec.health = "not_configured";
      }
    } catch {
      rec.health = "error";
    }
    return rec.health;
  }

  async health_check_all(): Promise<Record<string, PluginRecord["health"]>> {
    const out: Record<string, PluginRecord["health"]> = {};
    for (const name of this.plugins.keys()) {
      out[name] = await this.health_check(name);
    }
    return out;
  }

  // --------------------------------------------------------------
  // Descubrimiento
  // --------------------------------------------------------------

  load_from_directory(root: string): string[] {
    /** Descubre y registra todos los plugins bajo `root`. */
    const result = this.loader.discover(root);
    const registered: string[] = [];
    for (const disc of result.discovered) {
      try {
        const vres = this.register(disc.manifest, { source: disc.path, validate: true });
        if (vres.valid) registered.push(disc.manifest.name);
      } catch (exc) {
        if (exc instanceof PluginAlreadyRegisteredError) continue;
        throw exc;
      }
    }
    return registered;
  }

  get loader_component(): PluginLoader {
    return this.loader;
  }

  get validator_component(): PluginValidator {
    return this.validator;
  }

  private require(name: string): PluginRecord {
    const rec = this.plugins.get(name);
    if (rec === undefined) {
      throw new NotFoundError(`plugin no encontrado: ${name}`);
    }
    return rec;
  }
}

function split_ep(ep: string): [string, string] {
  const idx = ep.indexOf(":");
  return [ep.slice(0, idx), ep.slice(idx + 1)];
}

function resolve_module(module_path: string): string {
  const { isAbsolute, resolve } = node_path();
  return isAbsolute(module_path) ? module_path : resolve(module_path);
}

// import diferido para mantener el módulo ligero en la carga inicial
function node_path(): typeof import("node:path") {
  return process.getBuiltinModule("node:path") as typeof import("node:path");
}
