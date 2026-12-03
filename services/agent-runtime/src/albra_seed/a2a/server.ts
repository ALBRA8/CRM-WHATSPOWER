/**
 * A2AServer — recibe tareas A2A entrantes y las despacha a través del
 * HandoffManager existente.
 *
 * Espejo Node de `albra_seed/a2a/server.py`.
 *
 * Pipeline (por receive()):
 *
 *   1. Check de idempotencia — si task_id ya es conocido y terminal,
 *      devuelve el resultado almacenado sin re-ejecutar.
 *   2. Pre-checks de malformed / deadline.
 *   3. Filtro de seguridad — A2ASecurityFilter ejecuta el pipeline
 *      completo (auth → firewall → policy → HITL).
 *   4. Si es denegado o REQUIRE_HITL → estado fijado, sin ejecución;
 *      audit + provenance igualmente registrados.
 *   5. Si está permitido → traduce a HandoffRequest vía A2AAdapter.
 *   6. HandoffManager.receive() despacha al handler.
 *   7. Traduce el HandoffResponse de vuelta a A2ATask vía el adapter.
 *   8. Audit, provenance y evidence se registran en TODA llamada receive.
 *
 * El servidor no lleva conocimiento de dominio: es un traductor delgado +
 * dispatcher sobre el stack existente de handoff / security / audit /
 * provenance / evidence.
 */

import { A2AAdapter } from "./adapter.ts";
import type { AgentCard, A2AAgentIdentity } from "./card.ts";
import { create_a2a_manifest, manifest_to_card } from "./card.ts";
import type { A2ATask, A2ATaskStatus } from "./contract.ts";
import { create_a2a_task, create_a2a_task_status, task_is_terminal, task_objective } from "./contract.ts";
import {
  record_audit,
  register_evidence,
  track_input_provenance,
  track_output_provenance,
} from "./observers.ts";
import type { A2ARuntimeLike } from "./observers.ts";
import { A2A_CANCEL_ACTION, A2A_GET_STATUS_ACTION, A2ASecurityFilter } from "./security.ts";
import { utc_now } from "../handoff/contract.ts";
import type { HandoffRequest, HandoffResponse } from "../handoff/contract.ts";
import { handoff_response_failure, handoff_response_success } from "../handoff/contract.ts";
import { HandoffManager } from "../handoff/manager.ts";
import type { HandoffHandler } from "../handoff/registry.ts";

/** Un handler toma un HandoffRequest y devuelve un HandoffResponse. */
export type HandoffHandlerFn = HandoffHandler;

/** Handler no-op que devuelve el objetivo por eco.
 *
 * Usado cuando el servidor se construye sin handler explícito. Devuelve
 * una respuesta SUCCEEDED con el texto del objetivo como result, de modo
 * que el modo CORE_ONLY produzca un flujo end-to-end funcional sin
 * ninguna especialización.
 */
function default_handler(target: string): HandoffHandlerFn {
  return async (req: HandoffRequest): Promise<HandoffResponse> => {
    return handoff_response_success(req.execution_id, {
      result: { echo: req.objective, received_by: target },
      confidence: 0.5,
      responder: target,
    });
  };
}

/** Opciones del constructor de A2AServer (keyword-only en Python). */
export interface A2AServerOptions {
  identity: A2AAgentIdentity;
  handoff_manager: HandoffManager;
  handler?: HandoffHandlerFn | null;
}

/** Servidor A2A — recibe tareas entrantes y despacha al HandoffManager. */
export class A2AServer {
  private readonly _runtime: A2ARuntimeLike;
  private readonly _identity: A2AAgentIdentity;
  private readonly _handoff_manager: HandoffManager;
  private readonly _handler: HandoffHandlerFn;
  private readonly _adapter: A2AAdapter;
  private readonly _security: A2ASecurityFilter;
  private readonly _tasks = new Map<string, A2ATask>();

  /** Endpoint público para la ruta well-known (lo fija build_a2a_server). */
  endpoint: string | null = null;

  constructor(runtime: A2ARuntimeLike, opts: A2AServerOptions) {
    this._runtime = runtime;
    this._identity = opts.identity;
    this._handoff_manager = opts.handoff_manager;
    this._handler = opts.handler ?? default_handler(opts.identity.agent_id);
    this._adapter = new A2AAdapter(runtime);
    this._security = new A2ASecurityFilter(runtime);
  }

  // -----------------------------------------------------------------
  // Descubrimiento
  // -----------------------------------------------------------------
  /** Construye una AgentCard A2A a partir de la identidad de este servidor. */
  get_agent_card(opts: { endpoint?: string | null } = {}): AgentCard {
    const manifest = create_a2a_manifest(this._identity);
    return manifest_to_card(manifest, { endpoint: opts.endpoint ?? null });
  }

  get identity(): A2AAgentIdentity {
    return this._identity;
  }

  // -----------------------------------------------------------------
  // Ciclo de vida de tareas
  // -----------------------------------------------------------------
  /** Recibe una tarea A2A entrante (ver docstring del módulo para el pipeline). */
  async receive(
    task: A2ATask,
    opts: { token?: string | null } = {},
  ): Promise<A2ATask> {
    // 1. Idempotencia: las tareas terminales devuelven el resultado guardado.
    const existing = this._tasks.get(task.task_id);
    if (existing !== undefined && task_is_terminal(existing)) {
      return existing;
    }

    // 2. Pre-checks de malformed / deadline.
    if (task.message === null && !task_objective(task)) {
      const failed = this._clone_task(task);
      failed.state = "failed";
      failed.metadata.error = "malformed_task: no message";
      this._tasks.set(task.task_id, failed);
      await record_audit(this._runtime, failed, {
        result: "failure",
        error: "malformed_task",
      });
      return failed;
    }
    if (task.deadline !== null && Date.parse(task.deadline) <= Date.now()) {
      const failed = this._clone_task(task);
      failed.state = "failed";
      failed.metadata.error = "deadline_exceeded";
      this._tasks.set(task.task_id, failed);
      await record_audit(this._runtime, failed, {
        result: "failure",
        error: "deadline_exceeded",
      });
      return failed;
    }

    // 3. Trackea provenance entrante sin importar el desenlace de seguridad.
    await track_input_provenance(this._runtime, task);

    // 4. Filtro de seguridad.
    const decision = await this._security.evaluate(task, { token: opts.token ?? null });
    if (!decision.allowed) {
      const denied = this._clone_task(task);
      if (decision.policy_decision !== null && decision.approval_id) {
        // REQUIRE_HITL: la tarea queda SUBMITTED pendiente de aprobación.
        denied.state = "submitted";
        denied.metadata.pending_approval_id = decision.approval_id;
      } else {
        denied.state = "failed";
      }
      denied.metadata.security_reason = decision.reason;
      if (decision.approval_id) {
        denied.metadata.approval_id = decision.approval_id;
      }
      this._tasks.set(task.task_id, denied);
      await record_audit(this._runtime, denied, {
        result: "denied",
        error: decision.reason,
        approval_id: decision.approval_id,
      });
      return denied;
    }

    // 5-6. Traduce → despacha vía HandoffManager.receive().
    const request = this._adapter.task_to_handoff_request(task);
    let response: HandoffResponse;
    try {
      response = await this._handoff_manager.receive(request, this._handler);
    } catch (exc) {
      response = handoff_response_failure(request.execution_id, {
        errors: [`a2a.server.dispatch_error: ${exc}`],
        responder: request.target,
      });
    }

    // 7. Traduce de vuelta a A2ATask.
    const updated = this._adapter.handoff_response_to_task(response, task);
    this._tasks.set(task.task_id, updated);

    // 8. Audit + evidence + provenance de salida.
    const result_str = updated.state === "completed" ? "success" : "failure";
    const errors = updated.metadata.errors;
    const first_error =
      Array.isArray(errors) && errors.length > 0 ? String(errors[0]) : null;
    await record_audit(this._runtime, updated, {
      result: result_str,
      error: first_error,
    });
    await register_evidence(this._runtime, updated, response);
    await track_output_provenance(this._runtime, updated, response);
    return updated;
  }

  /** Devuelve una instantánea de estado de una tarea previamente enviada.
   *
   * Seguridad: ejecuta el pipeline completo del filtro (auth → firewall →
   * policy) sobre la acción `a2a.tasks.get`. Las denegaciones devuelven
   * null y quedan registradas en el audit log. El token JAMÁS se guarda en
   * el estado devuelto ni se loguea.
   */
  async get_status(
    task_id: string,
    opts: { token?: string | null } = {},
  ): Promise<A2ATaskStatus | null> {
    const decision = await this._security.evaluate_action(A2A_GET_STATUS_ACTION, {
      task_id,
      token: opts.token ?? null,
      target: this._identity.agent_id,
    });
    if (!decision.allowed) {
      // Audita la denegación. No hay cuerpo de tarea: se sintetiza un
      // registro mínimo a partir del task_id.
      const stub = create_a2a_task({
        task_id,
        state: "submitted",
        requester: decision.principal !== null ? decision.principal.subject : "anonymous",
        target: this._identity.agent_id,
        metadata: {
          security_reason: decision.reason,
          denied_action: A2A_GET_STATUS_ACTION,
        },
      });
      await record_audit(this._runtime, stub, {
        result: "denied",
        error: decision.reason,
        action: A2A_GET_STATUS_ACTION,
      });
      return null;
    }
    const task = this._tasks.get(task_id);
    if (task === undefined) return null;
    return create_a2a_task_status({
      task_id: task.task_id,
      state: task.state,
      message: task.message,
      artifacts: [...task.artifacts],
      updated_at: utc_now(),
    });
  }

  /** Cancela una tarea previamente enviada.
   *
   * Devuelve la tarea actualizada (state=CANCELED) o null si no existe.
   * Las tareas ya terminales se devuelven sin cambios. Seguridad: mismo
   * pipeline que get_status con la acción `a2a.tasks.cancel`. El token
   * JAMÁS se loguea.
   */
  async cancel(
    task_id: string,
    opts: { token?: string | null } = {},
  ): Promise<A2ATask | null> {
    const decision = await this._security.evaluate_action(A2A_CANCEL_ACTION, {
      task_id,
      token: opts.token ?? null,
      target: this._identity.agent_id,
    });
    if (!decision.allowed) {
      const stub = create_a2a_task({
        task_id,
        state: "submitted",
        requester: decision.principal !== null ? decision.principal.subject : "anonymous",
        target: this._identity.agent_id,
        metadata: {
          security_reason: decision.reason,
          denied_action: A2A_CANCEL_ACTION,
        },
      });
      await record_audit(this._runtime, stub, {
        result: "denied",
        error: decision.reason,
        action: A2A_CANCEL_ACTION,
      });
      return null;
    }
    const task = this._tasks.get(task_id);
    if (task === undefined) return null;
    if (task_is_terminal(task)) return task;
    task.state = "canceled";
    task.metadata.canceled_at = utc_now();
    await record_audit(this._runtime, task, { result: "success" });
    return task;
  }

  // -----------------------------------------------------------------
  // Introspección
  // -----------------------------------------------------------------
  list_tasks(): A2ATask[] {
    return [...this._tasks.values()];
  }

  get_task(task_id: string): A2ATask | null {
    return this._tasks.get(task_id) ?? null;
  }

  /** Copia profunda de una tarea (espejo de model_copy(deep=True)). */
  private _clone_task(task: A2ATask): A2ATask {
    return structuredClone(task);
  }
}
