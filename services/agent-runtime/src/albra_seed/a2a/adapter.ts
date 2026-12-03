/**
 * A2AAdapter — traducción pura entre los modelos del protocolo A2A y el
 * contrato de Handoff existente.
 *
 * Espejo Node de `albra_seed/a2a/adapter.py`. El adapter NO contiene lógica
 * de negocio; sólo mapea formas de datos.
 *
 *   A2ATask                            → HandoffRequest
 *   task_id                            → execution_id
 *   requester                          → requester
 *   target                             → target
 *   message.text (objetivo)            → objective
 *   {message, metadata}                → input
 *   metadata.risk (si existe)          → risk
 *   deadline                           → deadline
 *   correlation_id                     → correlation_id
 *   parent_execution_id                → parent_execution_id
 *
 *   HandoffResponse                    → A2ATask
 *   execution_id                       → task_id
 *   status (succeeded/failed/...)      → state (COMPLETED/FAILED/...)
 *   result                             → artifacts[0]
 *   confidence/warnings/errors/evidence → metadata.*
 */

import type { HandoffRequest, HandoffResponse, HandoffRiskLevel, HandoffStatus } from "../handoff/contract.ts";
import { create_handoff_request, HANDOFF_RISK_LEVELS } from "../handoff/contract.ts";
import type { A2AArtifact, A2APart, A2ATask, TaskState } from "./contract.ts";
import {
  a2a_artifact_from_text,
  create_a2a_artifact,
  create_a2a_message,
  create_a2a_task,
  task_objective,
} from "./contract.ts";
import type { A2ARuntimeLike } from "./observers.ts";

// ---------------------------------------------------------------------
// Mapeo de estados (handoff → a2a)
// ---------------------------------------------------------------------

const STATUS_MAP: Record<HandoffStatus, TaskState> = {
  pending: "submitted",
  accepted: "working",
  in_progress: "working",
  succeeded: "completed",
  failed: "failed",
  rejected: "failed",
  timeout: "failed",
  cancelled: "canceled",
};

/** HandoffStatus → TaskState. Los desconocidos caen a FAILED (defensivo). */
function map_state(handoff_status: string): TaskState {
  return STATUS_MAP[handoff_status as HandoffStatus] ?? "failed";
}

/** Clasifica metadata.risk en un HandoffRiskLevel válido (default "unknown"). */
function classify_risk(metadata: Record<string, unknown>): HandoffRiskLevel {
  const risk_value = metadata.risk;
  if (typeof risk_value === "string") {
    return (HANDOFF_RISK_LEVELS as readonly string[]).includes(risk_value)
      ? (risk_value as HandoffRiskLevel)
      : "unknown";
  }
  return "unknown";
}

/** Copia JSON profunda (espejo de model_dump(mode="json")). */
function json_copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Capa de traducción pura entre los contratos A2A y Handoff.
 *
 * El adapter no guarda estado; sólo convierte formas. Todo el enforcement
 * (firewall, policy, audit, evidence, etc.) vive en `A2ASecurityFilter` y
 * en el `HandoffManager` subyacente.
 */
export class A2AAdapter {
  private readonly _runtime: A2ARuntimeLike | null;

  constructor(runtime?: A2ARuntimeLike | null) {
    // `runtime` se acepta por simetría con los demás componentes A2A; el
    // adapter no lo necesita pero puede consultarlo para extensiones futuras.
    this._runtime = runtime ?? null;
  }

  // -----------------------------------------------------------------
  // A2ATask → HandoffRequest
  // -----------------------------------------------------------------
  task_to_handoff_request(task: A2ATask): HandoffRequest {
    const objective = task_objective(task) || "(no message)";
    const input_payload: Record<string, unknown> = {
      message: task.message ? json_copy(task.message) : null,
    };
    // Superpone la metadata de la tarea en el input del handoff para que
    // el handler receptor pueda inspeccionar campos A2A si lo necesita.
    if (Object.keys(task.metadata).length > 0) {
      input_payload.a2a_metadata = { ...task.metadata };
    }

    return create_handoff_request({
      execution_id: task.task_id,
      requester: task.requester,
      target: task.target,
      objective,
      input: input_payload,
      constraints: {},
      requested_output: {},
      risk: classify_risk(task.metadata),
      deadline: task.deadline,
      correlation_id: task.correlation_id,
      parent_execution_id: task.parent_execution_id,
      metadata: {
        source: "a2a",
        a2a_state: task.state,
      },
    });
  }

  // -----------------------------------------------------------------
  // HandoffResponse → A2ATask
  // -----------------------------------------------------------------
  handoff_response_to_task(response: HandoffResponse, original_task: A2ATask): A2ATask {
    const state = map_state(response.status);

    // Construye artefactos desde el result de la respuesta.
    const artifacts: A2AArtifact[] = [...original_task.artifacts];
    if (response.result !== null && response.result !== undefined) {
      const artifact = result_to_artifact(response.result);
      if (artifact !== null) artifacts.push(artifact);
    }

    // Compone el mensaje de respuesta (acuse de recibo de completitud).
    const message = create_a2a_message({
      role: "assistant",
      parts: [{ type: "text", text: response_summary(response, state) }],
      task_id: original_task.task_id,
    });

    // Propaga la metadata del HandoffResponse a A2ATask.metadata para que
    // confidence / warnings / errors / evidence sigan visibles para el
    // cliente A2A sin filtrar la forma del HandoffResponse por el wire.
    const merged_metadata: Record<string, unknown> = { ...original_task.metadata };
    merged_metadata.confidence = response.confidence;
    merged_metadata.warnings = [...response.warnings];
    merged_metadata.errors = [...response.errors];
    merged_metadata.evidence = json_copy(response.evidence);
    merged_metadata.responder = response.responder;
    merged_metadata.handoff_status = response.status;

    return create_a2a_task({
      task_id: original_task.task_id,
      state,
      message,
      artifacts,
      requester: original_task.requester,
      target: original_task.target,
      correlation_id: original_task.correlation_id,
      parent_execution_id: original_task.parent_execution_id,
      deadline: original_task.deadline,
      metadata: merged_metadata,
    });
  }
}

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------

/** Convierte un HandoffResponse.result en un A2AArtifact (None sólo si result es null). */
function result_to_artifact(result: unknown): A2AArtifact | null {
  if (result === null || result === undefined) return null;
  if (typeof result === "string") {
    return a2a_artifact_from_text(result, { name: "result" });
  }
  if (typeof result === "object" && !Array.isArray(result)) {
    const dict = result as Record<string, unknown>;
    // Si el dict trae la clave "text", se expone como parte de texto;
    // si no, se serializa el dict completo como parte de datos.
    let parts: A2APart[];
    if (typeof dict.text === "string") {
      parts = [{ type: "text", text: dict.text }];
    } else {
      parts = [{ type: "data", data: result }];
    }
    return create_a2a_artifact({ name: "result", parts });
  }
  if (Array.isArray(result)) {
    return create_a2a_artifact({
      name: "result",
      parts: [{ type: "data", data: result }],
    });
  }
  // Fallback: a string.
  return a2a_artifact_from_text(String(result), { name: "result" });
}

/** Resumen legible corto de la respuesta para el mensaje A2A. */
function response_summary(response: HandoffResponse, state: TaskState): string {
  if (state === "completed") return "task completed";
  if (state === "failed") {
    const errs = response.errors.length > 0 ? response.errors : ["unknown error"];
    return `task failed: ${errs[0]}`;
  }
  if (state === "canceled") return "task canceled";
  if (state === "input_required") return "task requires additional input";
  if (state === "working") return "task in progress";
  return `task state: ${state}`;
}
