/**
 * StructuredLogger — logging JSON línea a línea con redacción de secretos.
 *
 * Equivalente a StructuredLogger (structlog) de la semilla Python. Las claves
 * que coinciden con SECRET_KEY_PATTERNS se redactan SIEMPRE, en cualquier
 * nivel de anidamiento.
 */

import { SECRET_KEY_PATTERNS } from "../core/constants.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export function is_sensitive_key(key: string): boolean {
  const lower = key.toLowerCase();
  return SECRET_KEY_PATTERNS.some((pattern) => lower.includes(pattern));
}

/** Redacción profunda e inmediata: nunca muta la entrada. */
export function redact_secrets(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => redact_secrets(item));
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = is_sensitive_key(key) ? "[REDACTED]" : redact_secrets(val);
    }
    return out;
  }
  return value;
}

export interface LoggerOptions {
  level?: LogLevel;
  stream?: NodeJS.WritableStream;
  bindings?: Record<string, unknown>;
}

export class StructuredLogger {
  private readonly level: LogLevel;
  private readonly stream: NodeJS.WritableStream;
  private readonly bindings: Record<string, unknown>;

  constructor(opts?: LoggerOptions) {
    this.level = opts?.level ?? "info";
    this.stream = opts?.stream ?? process.stderr;
    this.bindings = opts?.bindings ?? {};
  }

  child(bindings: Record<string, unknown>): StructuredLogger {
    return new StructuredLogger({
      level: this.level,
      stream: this.stream,
      bindings: { ...this.bindings, ...bindings },
    });
  }

  debug(event: string, fields?: Record<string, unknown>): void {
    this.log("debug", event, fields);
  }

  info(event: string, fields?: Record<string, unknown>): void {
    this.log("info", event, fields);
  }

  warn(event: string, fields?: Record<string, unknown>): void {
    this.log("warn", event, fields);
  }

  error(event: string, fields?: Record<string, unknown>): void {
    this.log("error", event, fields);
  }

  log(level: LogLevel, event: string, fields?: Record<string, unknown>): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.level]) return;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      event,
      ...(redact_secrets(this.bindings) as Record<string, unknown>),
      ...(redact_secrets(fields ?? {}) as Record<string, unknown>),
    });
    this.stream.write(line + "\n");
  }
}
