/**
 * Modelos del contrato del protocolo A2A.
 *
 * Espejo Node de `albra_seed/a2a/contract.py`. Reflejan el schema público
 * del protocolo A2A (Task, Message, Artifact, TaskStatus) para que los
 * agentes interoperen sin filtrar tipos internos (HandoffRequest, etc.)
 * por el wire.
 *
 * Mapeo (handoff ↔ a2a):
 *   HandoffRequest.execution_id       ↔ A2ATask.task_id
 *   HandoffRequest.requester          ↔ A2ATask.requester
 *   HandoffRequest.target             ↔ A2ATask.target
 *   HandoffRequest.objective          ↔ A2ATask.message.parts[0].text
 *   HandoffRequest.correlation_id     ↔ A2ATask.correlation_id
 *   HandoffRequest.parent_execution_id ↔ A2ATask.parent_execution_id
 *   HandoffRequest.deadline           ↔ A2ATask.deadline
 *   HandoffResponse.status            ↔ A2ATask.state (vía map_state)
 *   HandoffResponse.result            ↔ A2AArtifact.parts
 */

import { new_id } from "../core/types.ts";
import { utc_now } from "../handoff/contract.ts";

/** Parte tipada de un mensaje/artefacto (schema Part de A2A). */
export interface A2APart {
  type?: string;
  text?: string;
  data?: unknown;
  [key: string]: unknown;
}

/** Estados del ciclo de vida de una tarea A2A (union type espejo del enum). */
export type TaskState =
  | "submitted"
  | "working"
  | "input_required"
  | "completed"
  | "canceled"
  | "failed";

/** Valores de TaskState congelados para iteración (espejo de list(TaskState)). */
export const TASK_STATES = [
  "submitted",
  "working",
  "input_required",
  "completed",
  "canceled",
  "failed",
] as const;

/** Estados terminales según el spec A2A (espejo de _TERMINAL_STATES). */
const TERMINAL_STATES: readonly TaskState[] = ["completed", "canceled", "failed"];

/** Mensaje A2A: role + lista de partes tipadas. */
export interface A2AMessage {
  role: string;
  parts: A2APart[];
  message_id: string;
  task_id: string | null;
  /** Timestamp ISO-8601 (espejo del datetime de Python). */
  timestamp: string;
}

/** Entrada para crear un A2AMessage con los defaults del modelo pydantic. */
export interface CreateA2AMessageInput {
  role?: string;
  parts?: A2APart[];
  message_id?: string;
  task_id?: string | null;
  timestamp?: string;
}

/** Fábrica de A2AMessage (defaults espejo del modelo pydantic). */
export function create_a2a_message(input: CreateA2AMessageInput = {}): A2AMessage {
  return {
    role: input.role ?? "user",
    parts: [...(input.parts ?? [])],
    message_id: input.message_id ?? new_id("msg"),
    task_id: input.task_id ?? null,
    timestamp: input.timestamp ?? utc_now(),
  };
}

/** Constructor de conveniencia para una única parte de texto (classmethod from_text). */
export function a2a_message_from_text(
  text: string,
  opts: { role?: string; task_id?: string | null } = {},
): A2AMessage {
  return create_a2a_message({
    role: opts.role,
    parts: [{ type: "text", text }],
    task_id: opts.task_id ?? null,
  });
}

/** Texto concatenado de todas las partes de texto (espejo de la property text). */
export function message_text(message: A2AMessage): string {
  const chunks: string[] = [];
  for (const part of message.parts) {
    if (part.type === "text" && "text" in part) {
      chunks.push(String(part.text));
    }
  }
  return chunks.join("");
}

/** Artefacto A2A — salida estructurada producida por una tarea. */
export interface A2AArtifact {
  name: string;
  description: string;
  parts: A2APart[];
  artifact_id: string;
  /** Timestamp ISO-8601 (espejo del datetime de Python). */
  timestamp: string;
}

/** Entrada para crear un A2AArtifact con los defaults del modelo pydantic. */
export interface CreateA2AArtifactInput {
  name: string;
  description?: string;
  parts?: A2APart[];
  artifact_id?: string;
  timestamp?: string;
}

/** Fábrica de A2AArtifact (defaults espejo del modelo pydantic). */
export function create_a2a_artifact(input: CreateA2AArtifactInput): A2AArtifact {
  return {
    name: input.name,
    description: input.description ?? "",
    parts: [...(input.parts ?? [])],
    artifact_id: input.artifact_id ?? new_id("art"),
    timestamp: input.timestamp ?? utc_now(),
  };
}

/** Constructor de conveniencia para una única parte de texto (classmethod from_text). */
export function a2a_artifact_from_text(
  text: string,
  opts: { name?: string; description?: string } = {},
): A2AArtifact {
  return create_a2a_artifact({
    name: opts.name ?? "result",
    description: opts.description ?? "",
    parts: [{ type: "text", text }],
  });
}

/**
 * Tarea A2A — la unidad de trabajo intercambiada entre agentes.
 *
 * `task_id` es el identificador público que viaja por el wire; se reutiliza
 * como `HandoffRequest.execution_id` para que la cadena de provenance +
 * audit + evidence siga intacta en ambas capas.
 */
export interface A2ATask {
  task_id: string;
  state: TaskState;
  message: A2AMessage | null;
  artifacts: A2AArtifact[];
  requester: string;
  target: string;
  correlation_id: string | null;
  parent_execution_id: string | null;
  /** Deadline ISO-8601 (null = sin límite; espejo del datetime | None). */
  deadline: string | null;
  metadata: Record<string, unknown>;
}

/** Entrada para crear un A2ATask con los defaults del modelo pydantic. */
export interface CreateA2ATaskInput {
  task_id?: string;
  state?: TaskState;
  message?: A2AMessage | null;
  artifacts?: A2AArtifact[];
  requester?: string;
  target?: string;
  correlation_id?: string | null;
  parent_execution_id?: string | null;
  deadline?: string | null;
  metadata?: Record<string, unknown>;
}

/** Fábrica de A2ATask (defaults espejo del modelo pydantic). */
export function create_a2a_task(input: CreateA2ATaskInput = {}): A2ATask {
  return {
    task_id: input.task_id ?? new_id("task"),
    state: input.state ?? "submitted",
    message: input.message ?? null,
    artifacts: [...(input.artifacts ?? [])],
    requester: input.requester ?? "anonymous",
    target: input.target ?? "anonymous",
    correlation_id: input.correlation_id ?? null,
    parent_execution_id: input.parent_execution_id ?? null,
    deadline: input.deadline ?? null,
    metadata: { ...(input.metadata ?? {}) },
  };
}

/** ¿Llegó la tarea a un estado final? (espejo de la property is_terminal). */
export function task_is_terminal(task: A2ATask): boolean {
  return TERMINAL_STATES.includes(task.state);
}

/** Objetivo textual de la tarea (espejo de la property objective). */
export function task_objective(task: A2ATask): string {
  return task.message ? message_text(task.message) : "";
}

/** Instantánea de estado devuelta por `get_status`. */
export interface A2ATaskStatus {
  task_id: string;
  state: TaskState;
  message: A2AMessage | null;
  artifacts: A2AArtifact[];
  /** Timestamp ISO-8601 (espejo del datetime de Python). */
  updated_at: string;
}

/** Entrada para crear un A2ATaskStatus con los defaults del modelo pydantic. */
export interface CreateA2ATaskStatusInput {
  task_id: string;
  state: TaskState;
  message?: A2AMessage | null;
  artifacts?: A2AArtifact[];
  updated_at?: string;
}

/** Fábrica de A2ATaskStatus (defaults espejo del modelo pydantic). */
export function create_a2a_task_status(input: CreateA2ATaskStatusInput): A2ATaskStatus {
  return {
    task_id: input.task_id,
    state: input.state,
    message: input.message ?? null,
    artifacts: [...(input.artifacts ?? [])],
    updated_at: input.updated_at ?? utc_now(),
  };
}
