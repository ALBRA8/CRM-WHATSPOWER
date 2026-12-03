/**
 * PluginLoader — descubre plugins en un directorio (espejo de
 * plugins/loader.py).
 *
 * Estrategia de descubrimiento:
 *   1. Escanea un directorio buscando `manifest.json` (o `plugin.json`).
 *   2. Parsea cada uno a un PluginManifest.
 *   3. Opcionalmente importa el módulo entry point para las contribuciones.
 *
 * Deliberadamente simple (sin metadatos de entry-points): los archivos se
 * descubren por patrón de nombre, lo que hace el loader usable en cualquier
 * despliegue que tenga el directorio en disco.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import { PluginManifest, type PluginManifestInit } from "./manifest.ts";

export const MANIFEST_FILENAMES: readonly string[] = ["manifest.json", "plugin.json"];

export interface DiscoveredPlugin {
  manifest: PluginManifest;
  path: string;
  errors: string[];
}

export interface LoaderResult {
  discovered: DiscoveredPlugin[];
  errors: string[];
}

export function loaderResultOk(r: LoaderResult): boolean {
  return r.errors.length === 0 && r.discovered.every((d) => d.errors.length === 0);
}

function placeholder_manifest(name: string): PluginManifest {
  return new PluginManifest({
    name,
    version: "0.0.0-error",
    description: "invalid manifest",
  });
}

function stat_kind(path: string): "dir" | "file" | "missing" {
  try {
    const st = statSync(path);
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : "missing";
  } catch {
    return "missing";
  }
}

function dirname_of(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : path;
}

function name_of_data(data: unknown, fallback: string): string {
  if (data !== null && typeof data === "object" && !Array.isArray(data)) {
    const n = (data as Record<string, unknown>).name;
    if (typeof n === "string" && n.length > 0) return n;
  }
  return fallback;
}

export class PluginLoader {
  readonly search_subdirs: boolean;

  constructor(opts: { search_subdirs?: boolean } = {}) {
    this.search_subdirs = opts.search_subdirs ?? true;
  }

  discover(root: string): LoaderResult {
    if (stat_kind(root) !== "dir") {
      return {
        discovered: [],
        errors: [`plugin root does not exist or is not a directory: ${root}`],
      };
    }

    let entries: string[];
    try {
      entries = readdirSync(root);
    } catch (exc) {
      return {
        discovered: [],
        errors: [
          `plugin root is unreadable: ${root} (${exc instanceof Error ? exc.message : String(exc)})`,
        ],
      };
    }

    const discovered: DiscoveredPlugin[] = [];
    const errors: string[] = [];

    // Archivos de manifiesto directos en la raíz
    for (const fname of MANIFEST_FILENAMES) {
      if (!entries.includes(fname)) continue;
      const disc = this.load_manifest_file(join_path(root, fname));
      if (disc !== null) discovered.push(disc);
    }

    // Plugins en subdirectorios (un manifiesto por subdirectorio)
    if (this.search_subdirs) {
      for (const sub of entries.sort()) {
        if (sub.startsWith("__")) continue;
        const sub_path = join_path(root, sub);
        if (stat_kind(sub_path) !== "dir") continue;
        for (const fname of MANIFEST_FILENAMES) {
          const path = join_path(sub_path, fname);
          if (stat_kind(path) === "file") {
            const disc = this.load_manifest_file(path);
            if (disc !== null) discovered.push(disc);
            break;
          }
        }
      }
    }

    return { discovered, errors };
  }

  load_manifest_from_dict(data: unknown): PluginManifest | null {
    try {
      if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
      return new PluginManifest(data as unknown as PluginManifestInit);
    } catch {
      return null;
    }
  }

  private load_manifest_file(path: string): DiscoveredPlugin | null {
    let raw: string;
    try {
      raw = readFileSync(path, "utf-8");
    } catch {
      return null;
    }
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch (exc) {
      return {
        manifest: placeholder_manifest(dirname_of(path)),
        path,
        errors: [`failed to parse ${path}: ${exc instanceof Error ? exc.message : String(exc)}`],
      };
    }
    try {
      const manifest = new PluginManifest((data ?? {}) as unknown as PluginManifestInit);
      return { manifest, path, errors: [] };
    } catch (exc) {
      return {
        manifest: placeholder_manifest(name_of_data(data, dirname_of(path))),
        path,
        errors: [`invalid manifest at ${path}: ${exc instanceof Error ? exc.message : String(exc)}`],
      };
    }
  }

  /**
   * Importa el módulo referenciado por `tools_entrypoint` (o el primer entry
   * point fijado). Los entry points de Node son rutas de archivo con sufijo
   * opcional `:export`. Devuelve el módulo importado, o null.
   */
  async load_entrypoint(manifest: PluginManifest): Promise<unknown> {
    for (const ep of [
      manifest.tools_entrypoint,
      manifest.skills_entrypoint,
      manifest.providers_entrypoint,
      manifest.interfaces_entrypoint,
    ]) {
      if (!ep) continue;
      const module_path = ep.includes(":") ? ep.split(":")[0] : ep;
      try {
        const abs = isAbsolute(module_path) ? module_path : resolve(module_path);
        return await import(`file://${abs}`);
      } catch {
        continue;
      }
    }
    return null;
  }
}

function join_path(a: string, b: string): string {
  // join manual mínimo para no importar node:path completo dos veces.
  return a.endsWith("/") || a.endsWith("\\") ? `${a}${b}` : `${a}/${b}`;
}
