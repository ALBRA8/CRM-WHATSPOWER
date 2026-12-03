/**
 * Prompt template manager (espejo de reasoning/prompts.py).
 *
 * Carga, almacena y renderiza plantillas de prompts de texto. Las
 * plantillas integradas viajan como archivos .txt en `templates/`. El
 * manager acepta overrides en runtime vía `register()`.
 *
 * Aquí no viven plantillas de dominio. La SEMILLA sólo trae plantillas
 * genéricas de infraestructura de agente (system base, task decomposition,
 * tool selection). Las capas de especialización añaden prompts de dominio
 * registrando sus propias plantillas en este manager.
 */

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TEMPLATES_DIR: string = fileURLToPath(new URL("./templates", import.meta.url));

/** Nombres de plantillas integradas (sin conocimiento de dominio). */
export const BUILTIN_TEMPLATES: readonly string[] = [
  "system_base",
  "task_decomposition",
  "tool_selection",
] as const;

export class PromptManager {
  private readonly templates_dir: string;
  private readonly templates = new Map<string, string>();

  constructor(templates_dir?: string | null) {
    this.templates_dir = templates_dir ?? TEMPLATES_DIR;
    this.load_builtins();
  }

  private load_builtins(): void {
    let ok = true;
    try {
      ok = statSync(this.templates_dir).isDirectory();
    } catch {
      ok = false;
    }
    if (!ok) return;
    for (const name of BUILTIN_TEMPLATES) {
      const path = join(this.templates_dir, `${name}.txt`);
      try {
        if (statSync(path).isFile()) {
          this.templates.set(name, readFileSync(path, "utf-8"));
        }
      } catch {
        // plantilla ausente: se omite silenciosamente (mirror de is_file())
      }
    }
  }

  register(name: string, template: string, opts: { override?: boolean } = {}): void {
    /** Registra una plantilla nueva. Las integradas sólo se sobreescriben
     * con override=true (evita pisa accidental). */
    if ((BUILTIN_TEMPLATES as readonly string[]).includes(name) && !opts.override) {
      throw new Error(`cannot override built-in template '${name}' without override=true`);
    }
    this.templates.set(name, template);
  }

  render(name: string, variables?: Record<string, unknown> | null): string {
    /** Renderiza la plantilla `name` con `variables`.
     *
     * Sustitución estilo string.Template ($var / ${var}). Las variables
     * ausentes se dejan tal cual (no lanza KeyError) — el llamador es
     * responsable de validar la salida.
     */
    const raw = this.templates.get(name);
    if (raw === undefined) {
      throw new Error(`template not found: ${name}`);
    }
    if (!variables || Object.keys(variables).length === 0) return raw;
    // Espejo de Template.safe_substitute: $$ -> $, $id / ${id} -> valor si
    // existe, si no queda tal cual.
    return raw.replace(
      /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
      (match, braced: string | undefined, plain: string | undefined) => {
        if (match === "$$") return "$";
        const key = braced ?? plain;
        if (key === undefined) return match;
        const val = variables[key];
        return val === undefined || val === null ? match : String(val);
      },
    );
  }

  get(name: string): string | null {
    return this.templates.get(name) ?? null;
  }

  list_templates(): string[] {
    return [...this.templates.keys()].sort();
  }

  has(name: string): boolean {
    return this.templates.has(name);
  }

  snapshot(): Record<string, unknown> {
    return {
      templates: this.list_templates(),
      count: this.templates.size,
      dir: this.templates_dir,
    };
  }
}
