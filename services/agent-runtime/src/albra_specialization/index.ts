/**
 * albra_specialization — capa de especialización del gemelo Node.
 *
 * Aquí viven las especializaciones de dominio. La semilla (src/albra_seed)
 * NUNCA importa este módulo: la dependencia va en una sola dirección
 * (especialización -> semilla), a través del hook genérico `register_routes`
 * de la API (equivalente al hook `extra_extensions` del original Python).
 *
 * Fase 2: `crm/` — el puente de dispatch con el pipeline completo
 * fail-closed -> bearer -> HMAC(raw body) -> contratos -> tenant_mismatch ->
 * rate limit -> RBAC -> firewall/HITL -> idempotencia -> memoria org -> ACK,
 * más el TurnExecutor que entrega la respuesta por la API del bot.
 * Ver docs/CRM_BRIDGE_PLAN.md en la raíz del repo.
 */

export { SPECIALIZATION_LAYER } from "./layer.ts";

// Puente de dispatch (fase 2)
export {
  register_crm_dispatch_route,
  install_crm_dispatch,
  DispatchLedger,
  compute_dispatch_signature,
  verify_dispatch_signature,
  type CrmBridge,
  type CrmBridgeOptions,
  type CrmInstallResult,
  type SignatureCheckResult,
} from "./crm/bridge.ts";

export {
  TurnExecutor,
  build_turn_task,
  type BotApiConfig,
  type DeliveryOutcome,
  type TurnExecutionResult,
  type TurnExecutorOptions,
} from "./crm/turn_executor.ts";

export {
  CONVERSATION_TURN_EVENT,
  DISPATCH_CHANNELS,
  SUPERSEDED_NOOP_CODES,
  CRM_DISPATCH_ERROR_STATUS,
  ConversationTurnReceivedSchema,
  DispatchAckSchema,
  ExecutionResultSchema,
  CrmDispatchError,
  conversation_turn_received_contract,
  dispatch_ack_contract,
  execution_result_contract,
  register_crm_contracts,
  sanitize_issues,
  type ConversationTurnReceived,
  type CrmDispatchErrorCode,
  type DispatchAck,
  type ExecutionResult,
  type SupersededNoopCode,
} from "./crm/contracts.ts";

export { start_crm_bridge_serve } from "./crm/serve_main.ts";
