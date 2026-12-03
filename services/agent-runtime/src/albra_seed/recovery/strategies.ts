/**
 * Recovery strategies — primitivas de recuperación seguras y declarativas
 * (espejo de recovery/strategies.py).
 *
 * Toda estrategia DEBE ser segura: sin efectos destructivos (nada de rm -rf,
 * dropear tablas, matar procesos ajenos). Las acciones de recuperación
 * peligrosas NO se proveen como estrategias — requieren aprobación humana
 * explícita vía el subsistema de approvals.
 *
 * Estrategias concretas:
 *   * RetryStrategy               — re-invoca el callable hasta N veces con
 *                                   backoff exponencial. Para TRANSIENT/EXTERNAL.
 *   * FallbackStrategy            — invoca un callable de fallback cuando la
 *                                   primaria falla. Para PERSISTENT.
 *   * RestartComponentStrategy    — invoca el hook "restart" registrado para
 *                                   el componente que falla. NUNCA mata el
 *                                   proceso. Para RESOURCE/PERSISTENT.
 *   * GracefulDegradationStrategy — devuelve un valor seguro por defecto y
 *                                   marca el componente como degradado.
 */

import { ValidationError } from "../core/errors.ts";
import type { ErrorClass } from "./classifier.ts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Estrategia abstracta de recuperación (ABC en el Python). */
export abstract class RecoveryStrategy {
  name = "abstract";

  abstract execute(
    fn: () => Promise<unknown>,
    error: unknown,
    opts?: { component?: string | null },
  ): Promise<unknown>;
}

/** Resultado de recuperación envuelto (introspección / auditoría). */
export class RecoveryResult {
  value: unknown;
  applied_strategy: string;
  success: boolean;
  attempts: number;
  error: string | null;

  constructor(init?: {
    value?: unknown;
    applied_strategy?: string;
    success?: boolean;
    attempts?: number;
    error?: string | null;
  }) {
    this.value = init?.value ?? null;
    this.applied_strategy = init?.applied_strategy ?? "";
    this.success = init?.success ?? true;
    this.attempts = init?.attempts ?? 0;
    this.error = init?.error ?? null;
  }

  to_dict(): Record<string, unknown> {
    return {
      applied_strategy: this.applied_strategy,
      success: this.success,
      attempts: this.attempts,
      error: this.error,
    };
  }
}

/** Re-invoca el callable con backoff exponencial + jitter. */
export class RetryStrategy extends RecoveryStrategy {
  max_attempts: number;
  base_delay: number;
  max_delay: number;
  retry_on: Set<ErrorClass>;

  constructor(init?: {
    max_attempts?: number;
    base_delay_seconds?: number;
    max_delay_seconds?: number;
    retry_on?: Set<ErrorClass> | null;
  }) {
    super();
    this.name = "retry";
    const max_attempts = init?.max_attempts ?? 3;
    if (max_attempts < 1) {
      throw new ValidationError("max_attempts must be >= 1");
    }
    this.max_attempts = max_attempts;
    this.base_delay = init?.base_delay_seconds ?? 0.1;
    this.max_delay = init?.max_delay_seconds ?? 5.0;
    this.retry_on = init?.retry_on ?? new Set<ErrorClass>(["transient", "external"]);
  }

  async execute(
    fn: () => Promise<unknown>,
    error: unknown,
    _opts?: { component?: string | null },
  ): Promise<unknown> {
    let last_error: unknown = error;
    // El primer intento ES el intento de recuperación (la llamada original ya
    // falló antes de entrar a esta estrategia).
    for (let attempt = 0; attempt < this.max_attempts; attempt++) {
      try {
        return await fn();
      } catch (e) {
        last_error = e;
        if (attempt < this.max_attempts - 1) {
          const jitter = Math.random() * this.base_delay;
          const delay = Math.min(
            this.max_delay,
            this.base_delay * 2 ** attempt + jitter,
          );
          await sleep(delay);
        }
      }
    }
    throw last_error;
  }
}

/** Invoca un callable de fallback cuando la primaria falla. */
export class FallbackStrategy extends RecoveryStrategy {
  private readonly _fallback: () => Promise<unknown>;

  constructor(fallback: () => Promise<unknown>) {
    super();
    this.name = "fallback";
    this._fallback = fallback;
  }

  async execute(
    _fn: () => Promise<unknown>,
    _error: unknown,
    _opts?: { component?: string | null },
  ): Promise<unknown> {
    return await this._fallback();
  }
}

/**
 * Invoca el hook "restart" registrado para el componente que falla.
 *
 * NUNCA mata el proceso anfitrión. El hook lo provee el dueño del componente
 * y es responsable de la lógica de reinicio seguro (p. ej. re-crear un client,
 * re-abrir un pool de conexiones).
 */
export class RestartComponentStrategy extends RecoveryStrategy {
  private readonly _restart: (component: string) => Promise<unknown> | unknown;

  constructor(restart_hook: (component: string) => Promise<unknown> | unknown) {
    super();
    this.name = "restart_component";
    this._restart = restart_hook;
  }

  async execute(
    fn: () => Promise<unknown>,
    _error: unknown,
    opts?: { component?: string | null },
  ): Promise<unknown> {
    const component = opts?.component ?? null;
    if (component === null) {
      throw new ValidationError("RestartComponentStrategy requires a component name");
    }
    const result = this._restart(component);
    if (typeof (result as { then?: unknown })?.then === "function") {
      await result;
    }
    // Tras el reinicio, se reintenta la fn original una vez.
    return await fn();
  }
}

/** Devuelve un valor seguro por defecto; NO re-invoca la fn que falló. */
export class GracefulDegradationStrategy extends RecoveryStrategy {
  private readonly _default: unknown;

  constructor(default_value: unknown = null) {
    super();
    this.name = "graceful_degradation";
    this._default = default_value;
  }

  async execute(
    _fn: () => Promise<unknown>,
    _error: unknown,
    _opts?: { component?: string | null },
  ): Promise<unknown> {
    return this._default;
  }
}

/**
 * Mapeo de ErrorClass a la clase de estrategia por defecto (no instancia —
 * el llamador provee la instancia real con parámetros concretos).
 */
export const DEFAULT_STRATEGY_BY_CLASS: Record<ErrorClass, string> = {
  transient: "retry",
  external: "retry",
  persistent: "fallback",
  resource: "restart_component",
  security: "none", // JAMÁS auto-recuperar
  unknown: "none", // JAMÁS auto-recuperar
};
