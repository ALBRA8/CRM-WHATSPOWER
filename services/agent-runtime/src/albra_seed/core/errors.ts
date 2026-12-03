/**
 * Errores tipados de la semilla (core inmutable).
 *
 * Cada error lleva un `code` estable pensado para el envelope de error del
 * catálogo congelado `{"error": {code, message, details?}}` (D-013).
 */

export class SeedError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
  }
}

/** Violación de aislamiento tenant / permisos de memoria o RBAC. */
export class PermissionDeniedError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("permission_denied", message, details);
  }
}

/** Veredicto DENY del ActionFirewall. */
export class FirewallDeniedError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("firewall_denied", message, details);
  }
}

/** La política exige aprobación humana (HITL). Lleva el id de la solicitud. */
export class ApprovalRequiredError extends SeedError {
  readonly approval_id: string;

  constructor(approval_id: string, message = "acción requiere aprobación humana (HITL)") {
    super("approval_required", message, { approval_id });
    this.approval_id = approval_id;
  }
}

/** Timeout esperando una aprobación HITL. */
export class ApprovalTimeoutError extends SeedError {
  constructor(approval_id: string, timeout_ms: number) {
    super("approval_wait_timeout", "timeout esperando aprobación HITL", {
      approval_id,
      timeout_ms,
    });
  }
}

/** Violación de contrato (validación Zod fallida). */
export class ContractViolationError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("contract_violation", message, details);
  }
}

/** Proveedor externo no disponible (sin API key o SDK ausente). */
export class ProviderUnavailableError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("provider_unavailable", message, details);
  }
}

/** Store durable no disponible (p. ej. node:sqlite ausente en esta build). */
export class StoreUnavailableError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("store_unavailable", message, details);
  }
}

/** Transición inválida del ciclo de vida. */
export class LifecycleError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("lifecycle_error", message, details);
  }
}

/** Kill switch activo: TODAS las acciones externas bloqueadas. */
export class KillSwitchActiveError extends SeedError {
  constructor(reason: string) {
    super("kill_switch_active", `kill switch activo: ${reason}`, { reason });
  }
}

/** Límite de tasa excedido. */
export class RateLimitedError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("rate_limited", message, details);
  }
}

/** Recurso no encontrado. */
export class NotFoundError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("not_found", message, details);
  }
}

/** Entrada inválida que no es violación de contrato estricta. */
export class ValidationError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("validation_error", message, details);
  }
}

/** Contaminación de dominio detectada en la semilla. */
export class ContaminationError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("contamination", message, details);
  }
}

/** Fallo de integridad (cadena de auditoría rota, replay inválido...). */
export class IntegrityError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("integrity_error", message, details);
  }
}
