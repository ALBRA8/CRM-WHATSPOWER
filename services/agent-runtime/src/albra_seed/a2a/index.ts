/**
 * Subpaquete A2A — adaptador del protocolo Agent2Agent sobre Handoff.
 *
 * Espejo Node 1:1 del barrel `albra_seed/a2a/__init__.py`. El paquete A2A
 * es una CAPA DE TRADUCCIÓN: nunca duplica Handoff, Execution, MCP,
 * Evidence, Provenance ni Audit. La única fuente de verdad de la identidad
 * de un agente es el manifest; la `AgentCard` expuesta vía A2A se DERIVA de
 * él.
 *
 * MODO CORE_ONLY: el InProcessTransport siempre está disponible; no se
 * requiere dependencia de red para que el flujo A2A completo funcione.
 *
 * Nota Node: junto a los nombres espejo del Python, el barrel exporta las
 * fábricas `create_*` de los modelos (equivalentes a los constructores
 * pydantic con defaults) y los helpers de propiedades (`task_is_terminal`,
 * etc.), siguiendo el precedente del paquete handoff del gemelo.
 */

// card
export type { AgentCard, A2ACardSkill, A2AAgentIdentity, A2AAgentManifest, A2AAutonomyLevel, A2ARiskProfile } from "./card.ts";
export {
  A2A_AUTONOMY_LEVELS,
  create_agent_card,
  create_a2a_card_skill,
  create_a2a_identity,
  create_a2a_manifest,
  manifest_to_card,
} from "./card.ts";
// contract
export type { A2AArtifact, A2AMessage, A2APart, A2ATask, A2ATaskStatus, TaskState } from "./contract.ts";
export {
  TASK_STATES,
  a2a_artifact_from_text,
  a2a_message_from_text,
  create_a2a_artifact,
  create_a2a_message,
  create_a2a_task,
  create_a2a_task_status,
  message_text,
  task_is_terminal,
  task_objective,
} from "./contract.ts";
// adapter
export { A2AAdapter } from "./adapter.ts";
// security
export type { A2ASecurityDecision } from "./security.ts";
export {
  A2A_RECEIVE_ACTION,
  A2A_GET_STATUS_ACTION,
  A2A_CANCEL_ACTION,
  A2ANoopAuthenticator,
  create_a2a_security_decision,
  A2ASecurityFilter,
} from "./security.ts";
// transport
export type { A2AServerLike } from "./transport.ts";
export { A2ATransport, HTTPTransport, InProcessTransport } from "./transport.ts";
// server / client / registry / exposition
export { A2AServer } from "./server.ts";
export type { HandoffHandlerFn } from "./server.ts";
export { A2AClient } from "./client.ts";
export type { A2AAgentRecord } from "./registry.ts";
export { A2ARegistry, create_a2a_agent_record } from "./registry.ts";
export { build_a2a_server, create_a2a_http_handler } from "./exposition.ts";
export type { A2AHttpHandler } from "./exposition.ts";
// wire format
export {
  WIRE_STATE_MAP,
  WIRE_STATE_REVERSE,
  agent_card_to_wire,
  wire_to_agent_card,
  message_to_wire,
  wire_to_message,
  artifact_to_wire,
  wire_to_artifact,
  task_to_wire,
  wire_to_task,
  task_status_to_wire,
  make_jsonrpc_request,
  make_jsonrpc_response,
} from "./wire.ts";
