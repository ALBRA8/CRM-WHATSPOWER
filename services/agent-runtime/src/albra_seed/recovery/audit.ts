/**
 * RecoveryAudit — registra cada acción de recuperación para auditoría
 * (espejo de recovery/audit.py).
 *
 * Toda decisión de recuperación (qué estrategia, con qué parámetros, sobre
 * qué componente, para qué error) se registra en el log de auditoría NORMAL
 * y en el log tamper-evident. Así toda auto-recuperación es auditable y
 * a prueba de manipulación.
 */

import { AuditLog } from "../audit/normal.ts";
import { TamperEvidentAuditLog } from "../audit/tamper_evident.ts";
import { ChainVerifier } from "../audit/verifier.ts";
import type { ErrorClass } from "./classifier.ts";

/** Parámetros de registro de una acción de recuperación. */
export interface RecoveryRecordInput {
  component: string | null;
  action: string;
  error_class: ErrorClass;
  strategy: string;
  success: boolean;
  attempts?: number;
  error?: string | null;
  actor?: string;
  metadata?: Record<string, unknown> | null;
}

/** Sumidero de auditoría para acciones de recuperación. */
export class RecoveryAudit {
  private readonly _normal: AuditLog;
  private readonly _te: TamperEvidentAuditLog;

  constructor(normal_log?: AuditLog, te_log?: TamperEvidentAuditLog) {
    this._normal = normal_log ?? new AuditLog();
    this._te = te_log ?? new TamperEvidentAuditLog();
  }

  /** Log normal (consultable). */
  get normal_log(): AuditLog {
    return this._normal;
  }

  /** Log tamper-evident (hash encadenado). */
  get tamper_evident_log(): TamperEvidentAuditLog {
    return this._te;
  }

  /** Registra una acción de recuperación en AMBOS logs. */
  record(input: RecoveryRecordInput): void {
    const details: Record<string, unknown> = {
      component: input.component,
      error_class: input.error_class,
      strategy: input.strategy,
      success: input.success,
      attempts: input.attempts ?? 0,
      error: input.error ?? null,
      ...(input.metadata ?? {}),
    };
    // Entrada de auditoría NORMAL
    this._normal.append({
      actor: input.actor ?? "recovery_manager",
      action: input.action,
      resource: input.component ?? "",
      outcome: input.success ? "info" : "error",
      details,
    });
    // Entrada de auditoría TAMPER-EVIDENT (hash encadenado)
    this._te.append({
      action: input.action,
      actor: input.actor ?? "recovery_manager",
      result: input.success ? "success" : "failure",
      error: input.error ?? null,
      metadata: details,
    });
  }

  /** Verifica que la cadena tamper-evident esté intacta. */
  verify_integrity(): boolean {
    return ChainVerifier.verify_chain(this._te.entries).valid;
  }

  /** Conteo de entradas por log. */
  count(): { normal: number; tamper_evident: number } {
    return {
      normal: this._normal.entries.length,
      tamper_evident: this._te.entries.length,
    };
  }
}
