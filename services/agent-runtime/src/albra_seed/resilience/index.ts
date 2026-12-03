/**
 * TimeoutExecutor / RetryExecutor / CircuitBreaker / FallbackChain /
 * GracefulDegradation — resiliencia transversal.
 */

import { SeedError } from "../core/errors.ts";

export class TimeoutError extends SeedError {
  constructor(label: string, ms: number) {
    super("timeout", `timeout de ${ms}ms en ${label}`, { label, ms });
  }
}

/** Race con timeout duro; limpia el timer para no colgar el proceso. */
export async function with_timeout<T>(promise: Promise<T>, ms: number, label = "bloque"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface RetryOptions {
  attempts?: number;
  backoff_ms?: number;
  factor?: number;
  max_backoff_ms?: number;
}

/** ¿El error es transitorio? Los errores de SEGURIDAD nunca se reintentan. */
export function is_transient_error(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  if (!code) return true; // errores desconocidos (p. ej. red sin código) -> sí
  const persistent = ["permission_denied", "firewall_denied", "contract_violation", "kill_switch_active", "lifecycle_error", "approval_required"];
  return !persistent.includes(code);
}

export class RetryExecutor {
  private readonly attempts: number;
  private readonly backoff_ms: number;
  private readonly factor: number;
  private readonly max_backoff_ms: number;

  constructor(opts?: RetryOptions) {
    this.attempts = opts?.attempts ?? 3;
    this.backoff_ms = opts?.backoff_ms ?? 25;
    this.factor = opts?.factor ?? 2;
    this.max_backoff_ms = opts?.max_backoff_ms ?? 2000;
  }

  /** Ejecuta con reintentos exponenciales; no reintenta errores de seguridad. */
  async run<T>(fn: () => Promise<T>, label = "operación"): Promise<T> {
    let last_error: unknown;
    let delay = this.backoff_ms;
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      try {
        return await fn();
      } catch (error) {
        last_error = error;
        if (!is_transient_error(error)) throw error;
        if (attempt < this.attempts) {
          await new Promise((resolve) => setTimeout(resolve, delay));
          delay = Math.min(delay * this.factor, this.max_backoff_ms);
        }
      }
    }
    throw new SeedError("retry_exhausted", `${label}: reintentos agotados (${this.attempts})`, {
      cause: last_error instanceof Error ? last_error.message : String(last_error),
    });
  }
}

export type CircuitState = "closed" | "open" | "half_open";

export class CircuitOpenError extends SeedError {
  constructor(name: string) {
    super("circuit_open", `circuito ${name} abierto`, { name });
  }
}

export class CircuitBreaker {
  readonly name: string;
  private readonly threshold: number;
  private readonly reset_ms: number;
  state: CircuitState = "closed";
  private failures = 0;
  private opened_at = 0;

  constructor(name: string, opts?: { threshold?: number; reset_ms?: number }) {
    this.name = name;
    this.threshold = opts?.threshold ?? 3;
    this.reset_ms = opts?.reset_ms ?? 5000;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === "open") {
      if (Date.now() - this.opened_at >= this.reset_ms) {
        this.state = "half_open";
      } else {
        throw new CircuitOpenError(this.name);
      }
    }
    try {
      const value = await fn();
      if (this.state === "half_open") this.state = "closed";
      this.failures = 0;
      return value;
    } catch (error) {
      if (this.state === "half_open") {
        this.trip();
      } else {
        this.failures += 1;
        if (this.failures >= this.threshold) this.trip();
      }
      throw error;
    }
  }

  private trip(): void {
    this.state = "open";
    this.opened_at = Date.now();
  }

  reset(): void {
    this.state = "closed";
    this.failures = 0;
  }
}

/** FallbackChain — intenta cada función en orden; todas fallan => último error. */
export async function run_fallback_chain<T>(
  fns: Array<() => Promise<T>>,
): Promise<T> {
  if (fns.length === 0) {
    throw new SeedError("fallback_empty", "cadena de fallback vacía");
  }
  let last_error: unknown;
  for (const fn of fns) {
    try {
      return await fn();
    } catch (error) {
      last_error = error;
    }
  }
  throw last_error instanceof Error
    ? last_error
    : new SeedError("fallback_exhausted", "todos los fallback fallaron");
}

/**
 * GracefulDegradation — registro de funciones degradadas por componente.
 */
export class GracefulDegradation {
  private degraded = new Map<string, () => Promise<unknown>>();

  register(name: string, degraded_fn: () => Promise<unknown>): void {
    this.degraded.set(name, degraded_fn);
  }

  has(name: string): boolean {
    return this.degraded.has(name);
  }

  /** Ejecuta primario; si falla y hay degradada, ejecuta la degradada. */
  async run_or_degrade<T>(name: string, primary: () => Promise<T>): Promise<T> {
    try {
      return await primary();
    } catch (error) {
      const degraded_fn = this.degraded.get(name);
      if (!degraded_fn) throw error;
      return (await degraded_fn()) as T;
    }
  }
}
