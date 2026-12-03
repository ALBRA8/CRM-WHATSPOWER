/**
 * Serialización A2A 1.0 wire-format.
 *
 * Espejo Node de `albra_seed/a2a/wire.py`. Traduce los modelos A2A internos
 * hacia/desde el formato JSON-RPC del wire definido por el protocolo A2A
 * 1.0 (agent2agent). Los modelos internos siguen siendo la fuente de
 * verdad; el wire format es una proyección puramente derivativa.
 *
 * NO ROMPE NADA: los modelos existentes NO se modifican. Este módulo sólo
 * añade helpers de serialización que los callers pueden adoptar opcionalmente.
 *
 * Referencia: https://github.com/google/agent2agent (A2A 1.0)
 */

import { new_id } from "../core/types.ts";
import type { A2ACardSkill, AgentCard } from "./card.ts";
import { create_a2a_card_skill, create_agent_card } from "./card.ts";
import type {
  A2AArtifact,
  A2AMessage,
  A2APart,
  A2ATask,
  A2ATaskStatus,
  TaskState,
} from "./contract.ts";
import {
  create_a2a_artifact,
  create_a2a_message,
  create_a2a_task,
} from "./contract.ts";

// ---------------------------------------------------------------------
// Mapeo de estados (union type interno → strings kebab-case del wire A2A 1.0)
// ---------------------------------------------------------------------

export const WIRE_STATE_MAP: Record<TaskState, string> = {
  submitted: "submitted",
  working: "working",
  input_required: "input-required",
  completed: "completed",
  canceled: "canceled",
  failed: "failed",
};

export const WIRE_STATE_REVERSE: Record<string, TaskState> = Object.fromEntries(
  Object.entries(WIRE_STATE_MAP).map(([k, v]) => [v, k as TaskState]),
);

// ---------------------------------------------------------------------
// AgentCard ↔ wire
// ---------------------------------------------------------------------

/**
 * Serializa una AgentCard → dict wire A2A 1.0.
 *
 * Renombres de campos: `endpoint` → `url`, `authentication` →
 * `securitySchemes` + `security`, `capabilities:lista` →
 * `capabilities:objeto` (forma del spec). La lista original se preserva
 * bajo `x-albra-metadata` para que el round-trip sea sin pérdida.
 */
export function agent_card_to_wire(card: AgentCard): Record<string, unknown> {
  const auth = card.authentication ?? {};
  let schemes = auth.schemes ?? {};
  if (Array.isArray(schemes)) {
    // El spec quiere securitySchemes como objeto keyed por nombre de scheme.
    schemes = Object.fromEntries(
      (schemes as unknown[]).map((s, i) => [`scheme-${i}`, s]),
    );
  }
  const security = Array.isArray(auth.security) ? [...(auth.security as unknown[])] : [];
  return {
    name: card.name,
    description: card.description,
    version: card.version,
    url: card.endpoint ?? "",
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    defaultInputModes: [...card.default_input_modes],
    defaultOutputModes: [...card.default_output_modes],
    skills: card.skills.map((s) => skill_to_wire(s)),
    securitySchemes: schemes,
    security,
    provider: { ...(card.provider ?? {}) },
    // Metadatos de extensión (específicos de la semilla; ignorados por
    // clientes A2A 1.0 puros). Preserva la lista de capabilities original +
    // el dict de metadata para que wire_to_agent_card haga round-trip.
    "x-albra-metadata": {
      ...(card.metadata ?? {}),
      protocol_version: card.protocol_version,
      capabilities_list: [...card.capabilities],
      generated_at: card.generated_at,
    },
  };
}

/** Deserializa un dict wire A2A 1.0 → AgentCard (tolerante a claves ausentes). */
export function wire_to_agent_card(data: Record<string, unknown>): AgentCard {
  const meta = { ...((data["x-albra-metadata"] as Record<string, unknown> | undefined) ?? {}) };
  const skills_wire = (data.skills as Record<string, unknown>[] | undefined) ?? [];
  const skills = skills_wire.map((s) => skill_from_wire(s));
  const schemes = (data.securitySchemes as Record<string, unknown> | undefined) ?? {};
  const security = Array.isArray(data.security) ? [...(data.security as unknown[])] : [];
  const auth: Record<string, unknown> = {};
  if (Object.keys(schemes).length > 0 || security.length > 0) {
    auth.schemes = schemes;
    auth.security = security;
  }
  const meta_keys = new Set(["protocol_version", "capabilities_list", "generated_at"]);
  const metadata: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (!meta_keys.has(k)) metadata[k] = v;
  }
  return create_agent_card({
    protocol_version: String(meta.protocol_version ?? "1.0"),
    name: typeof data.name === "string" ? data.name : "",
    description: typeof data.description === "string" ? data.description : "",
    version: typeof data.version === "string" ? data.version : "1.0.0",
    endpoint: (data.url as string | undefined) || (data.endpoint as string | undefined) || null,
    capabilities: Array.isArray(meta.capabilities_list)
      ? [...(meta.capabilities_list as string[])]
      : [],
    skills,
    default_input_modes: Array.isArray(data.defaultInputModes)
      ? [...(data.defaultInputModes as string[])]
      : ["text"],
    default_output_modes: Array.isArray(data.defaultOutputModes)
      ? [...(data.defaultOutputModes as string[])]
      : ["text"],
    authentication: auth,
    provider: { ...((data.provider as Record<string, unknown> | undefined) ?? {}) },
    metadata,
  });
}

function skill_to_wire(s: A2ACardSkill): Record<string, unknown> {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    tags: [...s.tags],
    inputModes: [...s.input_modes],
    outputModes: [...s.output_modes],
  };
}

function skill_from_wire(d: Record<string, unknown>): A2ACardSkill {
  return create_a2a_card_skill({
    id: typeof d.id === "string" ? d.id : "",
    name: typeof d.name === "string" ? d.name : "",
    description: typeof d.description === "string" ? d.description : "",
    tags: Array.isArray(d.tags) ? [...(d.tags as string[])] : [],
    input_modes: Array.isArray(d.inputModes) ? [...(d.inputModes as string[])] : ["text"],
    output_modes: Array.isArray(d.outputModes) ? [...(d.outputModes as string[])] : ["text"],
  });
}

// ---------------------------------------------------------------------
// Message / Artifact ↔ wire
// ---------------------------------------------------------------------

/** A2AMessage → dict wire Message de A2A 1.0 (messageId/taskId camelCase). */
export function message_to_wire(msg: A2AMessage): Record<string, unknown> {
  return {
    role: msg.role,
    parts: [...msg.parts],
    messageId: msg.message_id,
    taskId: msg.task_id ?? null,
  };
}

/** Dict wire Message → A2AMessage (tolerante a claves ausentes). */
export function wire_to_message(data: Record<string, unknown>): A2AMessage {
  const parts = Array.isArray(data.parts) ? [...(data.parts as A2APart[])] : [];
  return create_a2a_message({
    role: typeof data.role === "string" ? data.role : "user",
    parts,
    message_id: String(
      (data.messageId as string | undefined) ||
        (data.message_id as string | undefined) ||
        new_id("msg"),
    ),
    task_id:
      ((data.taskId as string | undefined) || (data.task_id as string | undefined)) ?? null,
  });
}

/** A2AArtifact → dict wire Artifact de A2A 1.0. */
export function artifact_to_wire(a: A2AArtifact): Record<string, unknown> {
  return {
    name: a.name,
    description: a.description,
    parts: [...a.parts],
    artifactId: a.artifact_id,
  };
}

/** Dict wire Artifact → A2AArtifact (tolerante a claves ausentes). */
export function wire_to_artifact(data: Record<string, unknown>): A2AArtifact {
  const parts = Array.isArray(data.parts) ? [...(data.parts as A2APart[])] : [];
  return create_a2a_artifact({
    name: typeof data.name === "string" ? data.name : "",
    description: typeof data.description === "string" ? data.description : "",
    parts,
    artifact_id: String(
      (data.artifactId as string | undefined) ||
        (data.artifact_id as string | undefined) ||
        new_id("art"),
    ),
  });
}

// ---------------------------------------------------------------------
// Task / TaskStatus ↔ wire
// ---------------------------------------------------------------------

/**
 * A2ATask → dict wire Task de A2A 1.0.
 *
 * Usa nombres de campo del spec: `id` (no task_id), `status` (no state),
 * `sessionId` (extraído de metadata).
 */
export function task_to_wire(task: A2ATask): Record<string, unknown> {
  const msg_wire = task.message ? message_to_wire(task.message) : null;
  const state_wire = WIRE_STATE_MAP[task.state] ?? "submitted";
  const metadata = { ...(task.metadata ?? {}) };
  const session_id = metadata.session_id ?? null;
  delete metadata.session_id;
  const updated_at = metadata.updated_at ?? null;
  return {
    id: task.task_id,
    sessionId: session_id,
    status: {
      state: state_wire,
      timestamp: updated_at,
      message: msg_wire,
    },
    message: msg_wire,
    artifacts: task.artifacts.map((a) => artifact_to_wire(a)),
    metadata,
  };
}

/** Dict wire Task de A2A 1.0 → A2ATask (tolerante a claves ausentes). */
export function wire_to_task(data: Record<string, unknown>): A2ATask {
  const status = (data.status as Record<string, unknown> | undefined) ?? {};
  const state_str =
    (status.state as string | undefined) || (data.state as string | undefined) || "submitted";
  const state = WIRE_STATE_REVERSE[state_str] ?? "submitted";
  const msg_data = (data.message as Record<string, unknown> | undefined) ||
    (status.message as Record<string, unknown> | undefined);
  const message = msg_data ? wire_to_message(msg_data) : null;
  const artifacts_wire = (data.artifacts as Record<string, unknown>[] | undefined) ?? [];
  const artifacts = artifacts_wire.map((a) => wire_to_artifact(a));
  const metadata = { ...((data.metadata as Record<string, unknown> | undefined) ?? {}) };
  const session_id = data.sessionId;
  if (typeof session_id === "string" && session_id) {
    metadata.session_id = session_id;
  }
  return create_a2a_task({
    task_id: String(
      (data.id as string | undefined) ||
        (data.task_id as string | undefined) ||
        new_id("task"),
    ),
    state,
    message,
    artifacts,
    metadata,
  });
}

/** A2ATaskStatus → dict wire Task (subconjunto: id + bloque status). */
export function task_status_to_wire(status: A2ATaskStatus): Record<string, unknown> {
  const msg_wire = status.message ? message_to_wire(status.message) : null;
  return {
    id: status.task_id,
    status: {
      state: WIRE_STATE_MAP[status.state] ?? "submitted",
      timestamp: status.updated_at,
      message: msg_wire,
    },
    artifacts: status.artifacts.map((a) => artifact_to_wire(a)),
  };
}

// ---------------------------------------------------------------------
// Helpers de envelope JSON-RPC 2.0
// ---------------------------------------------------------------------

/** Construye un envelope de request JSON-RPC 2.0. */
export function make_jsonrpc_request(
  method: string,
  params: Record<string, unknown>,
  request_id: string | number | null = null,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    method,
    params,
    id: request_id,
  };
}

/**
 * Construye un envelope de response JSON-RPC 2.0.
 *
 * Incluye exactamente uno de `result` u `error` (per spec: una response
 * lleva uno u otro, nunca ambos).
 */
export function make_jsonrpc_response(
  result: unknown | null = null,
  error: Record<string, unknown> | null = null,
  request_id: string | number | null = null,
): Record<string, unknown> {
  const resp: Record<string, unknown> = { jsonrpc: "2.0", id: request_id };
  if (error !== null) {
    resp.error = error;
  } else {
    resp.result = result;
  }
  return resp;
}
