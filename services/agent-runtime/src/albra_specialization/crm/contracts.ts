/**
 * Contratos congelados del puente de dispatch (fase 2).
 *
 * Espejo campo por campo de `packages/contracts/src/dispatch.ts` del CRM
 * (operación 1 de CONTRATOS_INTEGRACION §4) — igual que los wire models
 * pydantic de `albra_specialization/crm/bridge.py` en el original Python.
 *
 * Los nombres de atributos coinciden DELIBERADAMENTE con el formato wire (el
 * contrato del CRM mezcla snake_case `event_id` con camelCase `agentId` /
 * `messageIds` / `approvalRequired`), para que ninguna capa de alias pueda
 * desincronizarse del contrato.
 *
 * CONGELADOS: cambiar un campo aquí es romper el contrato con el CRM —
 * requiere versión nueva del contrato en ambos lados.
 */

import { z } from "zod";

import { define_contract } from "../../albra_seed/contracts/base.ts";

/** Evento único soportado por el puente (§4 del contrato del CRM). */
export const CONVERSATION_TURN_EVENT = "conversation.turn.received" as const;

/** Canales de la operación 1 (literal del contrato). */
export const DISPATCH_CHANNELS = [
  "whatsapp",
  "instagram",
  "messenger",
  "telegram",
  "tiktok",
] as const;

/**
 * Identidades del contrato del CRM (espejo EXACTO de packages/contracts/
 * src/context.ts, D-014): la prueba de paridad congela que ambos lados
 * aceptan y rechazan LO MISMO.
 */
export const ORGANIZATION_ID_FORMAT = /^org_[A-Za-z0-9_-]+$/;
export const AGENT_ID_FORMAT = /^org:[A-Za-z0-9_-]+(#[A-Za-z0-9_-]+)?$/;

/**
 * CONVERSATION_TURN_RECEIVED — cuerpo firmado que el gateway del CRM envía
 * a `{AGENT_DISPATCH_URL}/crm/dispatch`. Los campos extra que el CRM añada
 * en el futuro se IGNORAN (pydantic `extra="ignore"` del original).
 */
export const ConversationTurnReceivedSchema = z.object({
  event: z.literal(CONVERSATION_TURN_EVENT),
  event_id: z.string().min(1),
  conversation: z.object({
    id: z.string().min(1),
    channel: z.enum(DISPATCH_CHANNELS),
    test: z.boolean(),
  }),
  contact: z.object({
    id: z.string().min(1),
    identity: z.string().min(1),
    name: z.string().nullish(),
    stage: z.string().nullish(),
    aiPaused: z.boolean().nullish(),
  }),
  organization: z.object({
    id: z.string().regex(ORGANIZATION_ID_FORMAT, "organizationId debe tener el formato org_<id>"),
    agentId: z
      .string()
      .regex(
        AGENT_ID_FORMAT,
        'agentId debe tener el formato "org:<organizationId>" o "org:<organizationId>#<agenteLogico>"',
      ),
    timezone: z.string().min(1),
    locale: z.string().min(1),
  }),
  messageIds: z.array(z.string().min(1)).min(1),
  turn: z.object({
    text: z.string().default(""),
    media: z.array(z.string()).default([]),
    sinceLastReplyMs: z.number().int().min(0),
  }),
  capabilities: z.object({
    booking: z.boolean(),
    stageMoves: z.array(z.string()).default([]),
    // Espejo del contrato del CRM: ISO 8601 con offset (Z o ±HH:MM).
    windowOpenUntil: z.string().datetime({ offset: true }),
  }),
  signature: z.string().optional(),
});

export type ConversationTurnReceived = z.infer<typeof ConversationTurnReceivedSchema>;

/**
 * DISPATCH_ACK — respuesta del puente para el ACK de aceptación. Espejo
 * EXACTO del contrato del CRM (`DISPATCH_ACK`, z.literal(true)): el turno fue
 * autenticado, persistido en memoria de la organización (T9) y aceptado para
 * ejecución asíncrona. El agente NUNCA responde por esta respuesta HTTP:
 * responde por la API del bot del CRM.
 *
 * - `execution_id`: id de la ejecución iniciada (para EXECUTION_RESULT).
 * - `replay: true`: el (org, conversation, event_id) ya fue procesado — el
 *   ACK devuelto es el registrado en el ledger, sin re-ejecutar efectos.
 */
export const DispatchAckSchema = z.object({
  accepted: z.literal(true),
  event_id: z.string().min(1),
  approvalRequired: z.boolean(),
  approval_id: z.string().optional(),
  storage_scope: z.string().optional(),
  execution_id: z.string().nullable().optional(),
  replay: z.boolean().optional(),
  dropped: z.boolean().optional(),
  reason: z.string().optional(),
});

export type DispatchAck = z.infer<typeof DispatchAckSchema>;

/**
 * DISPATCH_DROPPED_ACK — la respuesta de NO-OP LIMPIO del puente (extensión
 * documentada del sketch: p. ej. aprobación HITL rechazada). NO es parte del
 * ACK del CRM (`DISPATCH_ACK` exige accepted=true): es una respuesta terminal
 * y estable del puente que el gateway del CRM lee sin parsear el contrato.
 */
export const DispatchDroppedAckSchema = z.object({
  accepted: z.literal(false),
  event_id: z.string().min(1),
  approvalRequired: z.boolean(),
  dropped: z.literal(true),
  reason: z.string().min(1),
});

export type DispatchDroppedAck = z.infer<typeof DispatchDroppedAckSchema>;

/**
 * EXECUTION_RESULT — forma congelada de GET /api/v1/execution/:id que el
 * CRM consulta para observar la ejecución de un turno aceptado.
 */
export const ExecutionResultSchema = z.object({
  execution_id: z.string(),
  correlation_id: z.string(),
  total_steps: z.number().int(),
  phases: z.array(z.string()),
  errors: z.number().int(),
  started_at: z.string(),
  org_id: z.string().nullable(),
  principal_subject: z.string().nullable(),
  steps: z.array(
    z
      .object({
        seq: z.number().int(),
        phase: z.string(),
        started_at: z.string(),
        duration_ms: z.number().nullable(),
        error: z.object({ code: z.string(), message: z.string() }).nullable(),
      })
      .passthrough(),
  ),
});

export type ExecutionResult = z.infer<typeof ExecutionResultSchema>;

/**
 * Catálogo congelado de códigos de error del puente (D-013) -> status HTTP.
 * Igual que CATALOG_STATUS del original Python. El envelope es
 * `{"error": {"code", "message", "details?"}}` con `Cache-Control: no-store`.
 */
export const CRM_DISPATCH_ERROR_STATUS = {
  tenant_mismatch: 403,
  unauthorized_scope: 403,
  firewall_denied: 403,
  no_matching_rule: 403,
  validation_failed: 422,
  approval_required: 202,
  rate_limited: 429,
} as const;

export type CrmDispatchErrorCode = keyof typeof CRM_DISPATCH_ERROR_STATUS;

/**
 * Códigos 409 de la API del bot que son NO-OPS LIMPIOS (no errores): el
 * dispatch fue superado por un mensaje más nuevo o la IA está pausada para
 * el contacto. El turno se registra como `dropped` sin marcar fallo.
 */
export const SUPERSEDED_NOOP_CODES = ["dispatch_superado", "ai_paused"] as const;

export type SupersededNoopCode = (typeof SUPERSEDED_NOOP_CODES)[number];

/** Error tipado del catálogo congelado que la ruta renderiza como envelope. */
export class CrmDispatchError extends Error {
  readonly code: CrmDispatchErrorCode;
  readonly details?: unknown;

  constructor(code: CrmDispatchErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "CrmDispatchError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Errores de campo saneados para `validation_failed` — NUNCA hacen eco de
 * los valores enviados (igual que `_sanitize_validation_error` del original).
 */
export function sanitize_issues(
  issues: readonly { path: string; message: string }[],
): { loc: string[]; msg: string; type: string }[] {
  return issues.slice(0, 25).map((issue) => ({
    loc: issue.path.length > 0 ? issue.path.split(".") : ["body"],
    msg: issue.message,
    type: "value_error",
  }));
}

// --------------------------------------------------------- contratos congelados

export const conversation_turn_received_contract = define_contract(
  "dispatch.turn_received",
  ConversationTurnReceivedSchema,
);

export const dispatch_ack_contract = define_contract("dispatch.ack", DispatchAckSchema);

export const dispatch_dropped_ack_contract = define_contract(
  "dispatch.dropped_ack",
  DispatchDroppedAckSchema,
);

export const execution_result_contract = define_contract(
  "dispatch.execution_result",
  ExecutionResultSchema,
);

/**
 * Registra los contratos congelados en el ContractRegistry del runtime
 * (la semilla sólo ofrece el mecanismo; el dominio vive aquí).
 */
export function register_crm_contracts(runtime: {
  try_get_component<T>(name: string): T | null;
}): boolean {
  const registry = runtime.try_get_component<{
    register(contract: { name: string; version: string }): void;
  }>("contract_registry");
  if (!registry) return false;
  registry.register(conversation_turn_received_contract);
  registry.register(dispatch_ack_contract);
  registry.register(dispatch_dropped_ack_contract);
  registry.register(execution_result_contract);
  return true;
}
