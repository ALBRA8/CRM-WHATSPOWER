/**
 * Contrato de handoff — solicitud/respuesta formal entre agentes.
 *
 * Espejo Node de `albra_seed/handoff/contract.py`.
 *
 * Un `HandoffRequest` lleva el contexto completo de ejecución que otro
 * agente necesita para continuar: objetivo, input, restricciones, formato
 * de salida pedido, nivel de riesgo, deadline y un `execution_id` estable
 * que viaja por ambos agentes para que la cadena de provenance no se rompa.
 *
 * Un `HandoffResponse` lleva el resultado: status, result, evidencia,
 * confianza y las advertencias/errores que el agente receptor reportó.
 */

/**
 * Reloj UTC en ISO-8601 (espejo de `utc_now()` de core/types.py; se define
 * aquí porque el core del gemelo Node no lo expone y core/ es inmutable).
 */
export function utc_now(): string {
  return new Date().toISOString();
}

/** Timestamp en ms a partir de `now` (ISO string o Date) o del reloj actual. */
export function utc_now_ms(now?: string | Date): number {
  if (now === undefined) return Date.now();
  return typeof now === "string" ? Date.parse(now) : now.getTime();
}

/**
 * Estados del ciclo de vida de un handoff (union type espejo de la clase
 * `HandoffStatus` de Python; los valores son strings JSON-serializables
 * sin encoder especial, igual que el str-subclass original).
 */
export type HandoffStatus =
  | "pending"
  | "accepted"
  | "in_progress"
  | "succeeded"
  | "failed"
  | "rejected"
  | "timeout"
  | "cancelled";

/** Valores de HandoffStatus congelados para iteración. */
export const HANDOFF_STATUSES = [
  "pending",
  "accepted",
  "in_progress",
  "succeeded",
  "failed",
  "rejected",
  "timeout",
  "cancelled",
] as const;

/** Subconjunto terminal de HandoffStatus (espejo del set de is_terminal). */
export const TERMINAL_HANDOFF_STATUSES = [
  "succeeded",
  "failed",
  "timeout",
  "rejected",
  "cancelled",
] as const;

/**
 * Nivel de riesgo de un handoff (espejo de `RiskLevel` de core/types.py;
 * se define aquí porque core/types.ts no incluye el valor `unknown` y
 * core/ es inmutable).
 */
export type HandoffRiskLevel = "low" | "medium" | "high" | "critical" | "unknown";

/** Valores de HandoffRiskLevel congelados para iteración. */
export const HANDOFF_RISK_LEVELS = [
  "low",
  "medium",
  "high",
  "critical",
  "unknown",
] as const;

/** Solicitud formal de handoff de un agente a otro. */
export interface HandoffRequest {
  execution_id: string;
  requester: string;
  target: string;
  objective: string;
  input: Record<string, unknown>;
  constraints: Record<string, unknown>;
  requested_output: Record<string, unknown>;
  risk: HandoffRiskLevel;
  /** Deadline en ISO-8601 (null = sin límite de tiempo). */
  deadline: string | null;
  correlation_id: string | null;
  parent_execution_id: string | null;
  requested_at: string;
  metadata: Record<string, unknown>;
}

/** Entrada para crear un HandoffRequest con los defaults del modelo pydantic. */
export interface CreateHandoffRequestInput {
  execution_id: string;
  requester: string;
  target: string;
  objective: string;
  input?: Record<string, unknown>;
  constraints?: Record<string, unknown>;
  requested_output?: Record<string, unknown>;
  risk?: HandoffRiskLevel;
  deadline?: string | null;
  correlation_id?: string | null;
  parent_execution_id?: string | null;
  requested_at?: string;
  metadata?: Record<string, unknown>;
}

/** Fábrica de HandoffRequest (defaults espejo del modelo pydantic). */
export function create_handoff_request(input: CreateHandoffRequestInput): HandoffRequest {
  return {
    execution_id: input.execution_id,
    requester: input.requester,
    target: input.target,
    objective: input.objective,
    input: { ...(input.input ?? {}) },
    constraints: { ...(input.constraints ?? {}) },
    requested_output: { ...(input.requested_output ?? {}) },
    risk: input.risk ?? "unknown",
    deadline: input.deadline ?? null,
    correlation_id: input.correlation_id ?? null,
    parent_execution_id: input.parent_execution_id ?? null,
    requested_at: input.requested_at ?? utc_now(),
    metadata: { ...(input.metadata ?? {}) },
  };
}

/** Segundos hasta el deadline (0 si ya venció; null si no hay deadline). */
export function handoff_deadline_in_seconds(request: HandoffRequest): number | null {
  if (request.deadline === null) return null;
  const delta = (Date.parse(request.deadline) - utc_now_ms()) / 1000;
  return Math.max(0.0, delta);
}

/** ¿Venció el deadline? Siempre false si no hay deadline. */
export function handoff_is_expired(request: HandoffRequest, now?: string | Date): boolean {
  if (request.deadline === null) return false;
  return utc_now_ms(now) >= Date.parse(request.deadline);
}

/**
 * Fija el deadline a `seconds` desde ahora y devuelve el MISMO request
 * mutado (espejo de `HandoffRequest.with_timeout`, que muta y retorna self).
 */
export function handoff_with_timeout(request: HandoffRequest, seconds: number): HandoffRequest {
  request.deadline = new Date(utc_now_ms() + seconds * 1000).toISOString();
  return request;
}

/** Respuesta devuelta por el agente receptor del handoff. */
export interface HandoffResponse {
  execution_id: string;
  status: HandoffStatus;
  result: unknown;
  evidence: Record<string, unknown>[];
  confidence: number;
  warnings: string[];
  errors: string[];
  responder: string | null;
  responded_at: string;
  metadata: Record<string, unknown>;
}

/** Entrada para crear un HandoffResponse con los defaults del modelo pydantic. */
export interface CreateHandoffResponseInput {
  execution_id: string;
  status?: HandoffStatus;
  result?: unknown;
  evidence?: Record<string, unknown>[];
  confidence?: number;
  warnings?: string[];
  errors?: string[];
  responder?: string | null;
  responded_at?: string;
  metadata?: Record<string, unknown>;
}

/** Fábrica de HandoffResponse (defaults espejo del modelo pydantic). */
export function create_handoff_response(input: CreateHandoffResponseInput): HandoffResponse {
  return {
    execution_id: input.execution_id,
    status: input.status ?? "pending",
    result: input.result ?? null,
    evidence: [...(input.evidence ?? [])],
    confidence: input.confidence ?? 0.0,
    warnings: [...(input.warnings ?? [])],
    errors: [...(input.errors ?? [])],
    responder: input.responder ?? null,
    responded_at: input.responded_at ?? utc_now(),
    metadata: { ...(input.metadata ?? {}) },
  };
}

/** Constructor de conveniencia para una respuesta exitosa (classmethod success). */
export function handoff_response_success(
  execution_id: string,
  opts: {
    result: unknown;
    confidence?: number;
    evidence?: Record<string, unknown>[] | null;
    warnings?: string[] | null;
    responder?: string | null;
  },
): HandoffResponse {
  return create_handoff_response({
    execution_id,
    status: "succeeded",
    result: opts.result,
    confidence: opts.confidence ?? 0.0,
    evidence: opts.evidence ?? [],
    warnings: opts.warnings ?? [],
    responder: opts.responder ?? null,
  });
}

/** Constructor de conveniencia para una respuesta fallida (classmethod failure). */
export function handoff_response_failure(
  execution_id: string,
  opts?: {
    errors?: string[] | null;
    warnings?: string[] | null;
    responder?: string | null;
  },
): HandoffResponse {
  return create_handoff_response({
    execution_id,
    status: "failed",
    errors: opts?.errors ?? [],
    warnings: opts?.warnings ?? [],
    responder: opts?.responder ?? null,
  });
}

/** Constructor de conveniencia para una respuesta de timeout (classmethod timeout). */
export function handoff_response_timeout(
  execution_id: string,
  opts?: { responder?: string | null; message?: string },
): HandoffResponse {
  return create_handoff_response({
    execution_id,
    status: "timeout",
    errors: [opts?.message ?? "handoff deadline exceeded"],
    responder: opts?.responder ?? null,
  });
}

/** ¿Es un estado terminal? (espejo de la propiedad is_terminal). */
export function handoff_is_terminal(response: HandoffResponse): boolean {
  return (TERMINAL_HANDOFF_STATUSES as readonly string[]).includes(response.status);
}
