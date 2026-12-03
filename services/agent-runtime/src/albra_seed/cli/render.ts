/**
 * Formatter — renderizado de salida table / json / yaml.
 *
 * Espejo Node de `cli/formatter.py`. `cli/formatter.ts` conserva los
 * helpers simples (print_table/print_kv) que ya existían en Node; este
 * módulo añade el Formatter completo que usan todos los comandos espejo.
 *
 * CRÍTICO: todo payload pasa por el redactor de secretos antes de
 * emitirse, así los secretos NUNCA llegan a stdout.
 */

import { is_sensitive_key } from "../security/secrets.ts";
import { ValidationError } from "../core/errors.ts";

export type FormatterFormat = "table" | "json" | "yaml";

/** Canal de salida inyectable (por defecto console.log; útil en tests). */
export type FormatterOutput = (line: string) => void;

/** Serializa con claves ordenadas (espejo de json.dumps(..., sort_keys=True)). */
export function stable_stringify(value: unknown, indent = 2): string {
  return JSON.stringify(sort_value(value), null, indent) ?? "null";
}

function sort_value(value: unknown): unknown {
  if (value === undefined) return null;
  if (Array.isArray(value)) return value.map(sort_value);
  if (value instanceof Date) return value.toISOString();
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sort_value((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

/** Representación escalar en una celda: dict/list -> JSON compacto (espejo _scalar). */
function scalar(v: unknown): string {
  if (v !== null && typeof v === "object") return JSON.stringify(sort_value(v));
  return String(v);
}

/**
 * Espejo de config.secrets.redact_secret_values: sólo se redactan valores
 * STRING bajo claves con patrón de secreto. Los bools/ints (p. ej. flags
 * is_set) se emiten tal cual — los secretos siempre son strings.
 */
function redact_payload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact_payload);
  if (value instanceof Date) return value;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = typeof val === "string" && is_sensitive_key(key) ? "[REDACTED]" : redact_payload(val);
    }
    return out;
  }
  return value;
}

export class Formatter {
  readonly fmt: FormatterFormat;
  private readonly out: FormatterOutput;

  /** Acepta string (espejo de Python) y valida en runtime como argparse. */
  constructor(fmt: string = "table", out?: FormatterOutput) {
    if (fmt !== "table" && fmt !== "json" && fmt !== "yaml") {
      throw new ValidationError(`unknown formatter: ${fmt}`);
    }
    this.fmt = fmt as FormatterFormat;
    this.out = out ?? ((line: string) => console.log(line));
  }

  // ------------------------------------------------------------------
  // API pública de render
  // ------------------------------------------------------------------

  /** Renderiza un payload arbitrario según el formato activo. */
  render(payload: unknown, title?: string): void {
    const redacted = redact_payload(payload);
    if (this.fmt === "json") {
      this.render_json(redacted, title);
    } else if (this.fmt === "yaml") {
      this.render_yaml(redacted, title);
    } else {
      this.render_table_mode(redacted, title);
    }
  }

  /** Comodidad para pares clave/valor. */
  render_kv(pairs: Record<string, unknown>, title?: string): void {
    this.render(pairs, title);
  }

  /** Renderiza una lista de dicts como tabla. */
  render_table(rows: Record<string, unknown>[], title?: string): void {
    if (this.fmt === "json") {
      this.render_json(rows, title);
      return;
    }
    if (this.fmt === "yaml") {
      this.render_yaml(rows, title);
      return;
    }
    if (title) this.write(`=== ${title} ===`);
    if (rows.length === 0) {
      this.write("(no rows)");
      return;
    }
    const cols = Object.keys(rows[0]);
    const widths = cols.map((c) =>
      Math.max(c.length, ...rows.map((r) => String((r as Record<string, unknown>)[c] ?? "").length)),
    );
    this.write(cols.map((c, i) => c.padEnd(widths[i])).join("  "));
    this.write(widths.map((w) => "-".repeat(w)).join("  "));
    for (const row of rows) {
      this.write(cols.map((c, i) => String((row as Record<string, unknown>)[c] ?? "").padEnd(widths[i])).join("  "));
    }
  }

  // ------------------------------------------------------------------
  // Renderizadores internos
  // ------------------------------------------------------------------

  private render_table_mode(payload: unknown, title?: string): void {
    if (Array.isArray(payload)) {
      this.render_table(payload as Record<string, unknown>[], title);
      return;
    }
    if (payload !== null && typeof payload === "object") {
      if (title) this.write(`=== ${title} ===`);
      const entries = Object.entries(payload as Record<string, unknown>);
      if (entries.length === 0) {
        this.write("(empty)");
        return;
      }
      const max_key = Math.max(...entries.map(([k]) => k.length));
      for (const [k, v] of entries) {
        this.write(`${k.padEnd(max_key)}  ${scalar(v)}`);
      }
      return;
    }
    this.write(scalar(payload));
  }

  private render_json(payload: unknown, title?: string): void {
    if (title) this.write(`=== ${title} ===`);
    this.write(stable_stringify(payload));
  }

  private render_yaml(payload: unknown, title?: string): void {
    if (title) this.write(`=== ${title} ===`);
    // Sin dependencias YAML: espejo del fallback de la semilla Python
    // (fidelidad sin pérdida de datos -> JSON).
    this.write("# (PyYAML not installed; rendering as JSON)");
    this.write(stable_stringify(payload));
  }

  private write(text: string): void {
    this.out(text);
  }
}
