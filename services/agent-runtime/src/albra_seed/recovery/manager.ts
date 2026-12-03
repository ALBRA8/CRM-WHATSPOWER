/**
 * ErrorClassifier + RecoveryManager + RecoveryAudit.
 *
 * Reglas duras:
 * - Las clases SECURITY y UNKNOWN NUNCA se auto-recuperan (requieren HITL).
 * - RecoveryManager RECHAZA registrar estrategias con nombres peligrosos.
 */

import { DANGEROUS_STRATEGY_MARKERS } from "../core/constants.ts";
import { ValidationError } from "../core/errors.ts";

export type ErrorClass =
  | "transient"
  | "persistent"
  | "security"
  | "resource"
  | "external"
  | "unknown";

const CODE_CLASS: Record<string, ErrorClass> = {
  rate_limited: "transient",
  timeout: "transient",
  circuit_open: "transient",
  retry_exhausted: "transient",
  provider_http_error: "external",
  provider_network_error: "external",
  provider_unavailable: "external",
  store_unavailable: "resource",
  validation_error: "persistent",
  contract_violation: "persistent",
  lifecycle_error: "persistent",
  not_found: "persistent",
  permission_denied: "security",
  firewall_denied: "security",
  kill_switch_active: "security",
  contamination: "security",
  integrity_error: "security",
};

export class ErrorClassifier {
  classify(error: unknown): ErrorClass {
    const code = (error as { code?: string }).code;
    if (code && CODE_CLASS[code]) return CODE_CLASS[code];
    const name = error instanceof Error ? error.name : "";
    if (name.includes("Fetch") || name.includes("Network")) return "external";
    if (name.includes("SQLITE") || name.includes("File")) return "resource";
    return "unknown";
  }
}

export interface RecoveryContext {
  execution_id?: string;
  correlation_id?: string;
  component?: string;
  attempt?: number;
}

export interface RecoveryStrategy {
  name: string;
  handles: ErrorClass[];
  recover(error: unknown, ctx: RecoveryContext): Promise<{ recovered: boolean; action: string }>;
}

export function create_retry_strategy(opts?: { name?: string }): RecoveryStrategy {
  return {
    name: opts?.name ?? "retry_once",
    handles: ["transient", "external"],
    async recover(error, ctx) {
      // Reintento simple diferido; el executor real (resilience) hace la
      // política completa — esta estrategia cubre el recovery manager.
      await new Promise((resolve) => setTimeout(resolve, 10));
      return {
        recovered: ctx.attempt === undefined || ctx.attempt < 2,
        action: `retry_after_10ms (${error instanceof Error ? error.message : String(error)})`,
      };
    },
  };
}

export function create_degrade_strategy(
  degraded_fn: () => Promise<unknown>,
  opts?: { name?: string },
): RecoveryStrategy {
  return {
    name: opts?.name ?? "degrade",
    handles: ["resource"],
    async recover() {
      await degraded_fn();
      return { recovered: true, action: "degraded_mode" };
    },
  };
}

export interface RecoveryAttempt {
  at: string;
  error_class: ErrorClass;
  strategy: string | null;
  recovered: boolean;
  reason: string;
}

export class RecoveryAudit {
  readonly attempts: RecoveryAttempt[] = [];

  record(attempt: RecoveryAttempt): void {
    this.attempts.push(attempt);
  }
}

export class RecoveryManager {
  private strategies: RecoveryStrategy[] = [];
  readonly audit = new RecoveryAudit();
  private readonly classifier = new ErrorClassifier();

  /**
   * Registra una estrategia. Rechaza nombres con marcadores peligrosos
   * (rm_rf, drop_table, wipe, ...) — la semilla no se auto-destruye.
   */
  register(strategy: RecoveryStrategy): void {
    const lower = strategy.name.toLowerCase();
    for (const marker of DANGEROUS_STRATEGY_MARKERS) {
      if (lower.includes(marker)) {
        throw new ValidationError(
          `estrategia de recuperación peligrosa rechazada: ${strategy.name}`,
          { marker },
        );
      }
    }
    this.strategies.push(strategy);
  }

  /** Maneja un error; SECURITY/UNKNOWN => refusa (requiere HITL). */
  async handle(error: unknown, ctx: RecoveryContext = {}): Promise<RecoveryAttempt> {
    const error_class = this.classifier.classify(error);
    if (error_class === "security" || error_class === "unknown") {
      const attempt: RecoveryAttempt = {
        at: new Date().toISOString(),
        error_class,
        strategy: null,
        recovered: false,
        reason: "clase de error no auto-recuperable: requiere HITL",
      };
      this.audit.record(attempt);
      return attempt;
    }
    const strategy = this.strategies.find((s) => s.handles.includes(error_class));
    if (!strategy) {
      const attempt: RecoveryAttempt = {
        at: new Date().toISOString(),
        error_class,
        strategy: null,
        recovered: false,
        reason: `sin estrategia registrada para clase ${error_class}`,
      };
      this.audit.record(attempt);
      return attempt;
    }
    const result = await strategy.recover(error, ctx);
    const attempt: RecoveryAttempt = {
      at: new Date().toISOString(),
      error_class,
      strategy: strategy.name,
      recovered: result.recovered,
      reason: result.action,
    };
    this.audit.record(attempt);
    return attempt;
  }

  list_strategies(): { name: string; handles: ErrorClass[] }[] {
    return this.strategies.map((s) => ({ name: s.name, handles: [...s.handles] }));
  }
}
