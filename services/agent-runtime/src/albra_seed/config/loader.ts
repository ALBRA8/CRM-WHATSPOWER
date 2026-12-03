/**
 * Cargador de .env (equivalente mínimo de python-dotenv).
 *
 * No sobreescribe variables ya presentes en process.env y no soporta
 * interpolación: suficiente para la semilla y honesto sobre su alcance.
 */

import { existsSync, readFileSync } from "node:fs";

export interface EnvLoadResult {
  loaded: boolean;
  path: string | null;
  keys: string[];
}

/** Carga `.env` desde cwd (o la ruta dada) en `target` (por defecto process.env). */
export function load_env_file(
  explicit_path?: string,
  target: Record<string, string | undefined> = process.env,
): EnvLoadResult {
  const candidates = explicit_path ? [explicit_path] : [".env", ".env.local"];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const raw = readFileSync(candidate, "utf8");
    const keys: string[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      // Quita comillas simples/dobles envolventes.
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!(key in target)) {
        target[key] = value;
        keys.push(key);
      }
    }
    return { loaded: true, path: candidate, keys };
  }
  return { loaded: false, path: null, keys: [] };
}
