/**
 * ContaminationScanner — invariante de pureza de la semilla.
 *
 * src/albra_seed NO puede contener conocimiento de dominio (plataformas,
 * canales, verticales de negocio...). La especialización vive SOLO en
 * src/albra_specialization. El scanner barre los archivos .ts de la semilla
 * buscando marcadores de dominio con frontera de palabra.
 *
 * Exclusiones por diseño (infraestructura de la propia verificación):
 * - este archivo (scanner.ts),
 * - core/constants.ts (donde viven los marcadores declarados).
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { CONTAMINATION_DOMAIN_MARKERS } from "../core/constants.ts";

export interface ContaminationFinding {
  file: string;
  line: number;
  marker: string;
  excerpt: string;
}

export interface ContaminationReport {
  files_scanned: number;
  findings: ContaminationFinding[];
  is_clean: boolean;
  markers: readonly string[];
}

const SELF_EXEMPT_FILES = new Set(["scanner.ts"]);

function is_exempt(relative_path: string): boolean {
  const base = path.basename(relative_path);
  if (SELF_EXEMPT_FILES.has(base)) return true;
  // La lista de marcadores vive en core/constants.ts — infra, no dominio.
  if (relative_path === path.join("core", "constants.ts")) return true;
  return false;
}

/** Barre recursivamente *.ts bajo el directorio dado (sin node_modules). */
export function scan_directory(dir: string, markers: readonly string[] = CONTAMINATION_DOMAIN_MARKERS): ContaminationReport {
  const findings: ContaminationFinding[] = [];
  let files_scanned = 0;

  const walk = (current: string): void => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        walk(full);
      } else if (entry.name.endsWith(".ts")) {
        const rel = path.relative(dir, full);
        if (is_exempt(rel)) continue;
        files_scanned += 1;
        const text = readFileSync(full, "utf8");
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const lower = lines[i]!.toLowerCase();
          for (const marker of markers) {
            const regex = new RegExp(`\\b${marker}\\b`, "i");
            if (regex.test(lower)) {
              findings.push({
                file: rel,
                line: i + 1,
                marker,
                excerpt: lines[i]!.trim().slice(0, 120),
              });
            }
          }
        }
      }
    }
  };

  walk(dir);
  return {
    files_scanned,
    findings,
    is_clean: findings.length === 0,
    markers,
  };
}

/** Ruta absoluta del directorio src/albra_seed de esta instalación. */
export function seed_source_dir(): string {
  return path.resolve(import.meta.dirname ?? ".", "..");
}
