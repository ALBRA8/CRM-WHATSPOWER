/**
 * Observadores A2A — helpers de audit / provenance / evidence usados por
 * A2AServer.
 *
 * Espejo Node de `albra_seed/a2a/observers.py`. Cada helper resuelve su
 * componente objetivo del runtime LAZILAMENTE y hace no-op silencioso
 * cuando el componente está ausente (modo CORE_ONLY).
 *
 * Los fallos de auditoría NUNCA rompen el camino A2A — se suprimen.
 */

import type { HandoffResponse } from "../handoff/contract.ts";
import type { A2ATask } from "./contract.ts";

/**
 * Forma mínima del runtime que consumen los componentes A2A.
 *
 * Es estructuralmente compatible con el Runtime real de la semilla Node
 * (cuyo `get_component` lanza al no encontrar el componente) y con fakes
 * ligeros de test que devuelven null.
 */
export interface A2ARuntimeLike {
  get_component<T = unknown>(name: string): T | null;
}

/**
 * Resuelve un componente del runtime de forma tolerante: usa
 * `try_get_component` si existe (Runtime real) o traga la excepción de
 * `get_component` (fakes/runtimes estrictos). Devuelve null si no está.
 */
export function resolve_component<T>(runtime: A2ARuntimeLike, name: string): T | null {
  const probe = runtime as A2ARuntimeLike & {
    try_get_component?(name: string): unknown;
  };
  if (typeof probe.try_get_component === "function") {
    return (probe.try_get_component(name) as T | null | undefined) ?? null;
  }
  try {
    return (runtime.get_component(name) as T | null | undefined) ?? null;
  } catch {
    return null;
  }
}

// Nombres canónicos de componentes (espejo de los COMPONENT_* de
// runtime.py; definidos aquí porque runtime.ts es inmutable y no exporta
// constantes).
export const COMPONENT_AUDIT_LOGGER = "audit_logger";
export const COMPONENT_EVIDENCE_COLLECTOR = "evidence_collector";
export const COMPONENT_PROVENANCE_TRACKER = "provenance_tracker";

/** Acción canónica del camino message/send (espejo de observers.py). */
export const A2A_RECEIVE_ACTION = "a2a.task.receive";

/** Forma duck-typed del audit logger (registro kwargs en Python / append en Node). */
interface AuditLoggerLike {
  record_async?(payload: Record<string, unknown>): Promise<void> | void;
  record?(payload: Record<string, unknown>): void;
  append?(input: {
    actor: string;
    action: string;
    resource: string;
    outcome?: "allow" | "deny" | "error" | "info";
    details?: Record<string, unknown>;
    correlation_id?: string | null;
    org_id?: string | null;
  }): unknown;
}

/** Opciones de record_audit (keyword-only en Python). */
export interface RecordAuditOptions {
  result?: string;
  error?: string | null;
  approval_id?: string | null;
  action?: string | null;
}

/** Mapea el `result` canónico al outcome del AuditLog Node. */
function outcome_from_result(result: string): "allow" | "deny" | "error" | "info" {
  if (result === "success") return "allow";
  if (result === "denied") return "deny";
  if (result === "failure") return "error";
  return "info";
}

/**
 * Anexa una entrada `a2a.*` al log de auditoría (si existe).
 *
 * `action` default a A2A_RECEIVE_ACTION (camino message/send). Los callers
 * de tasks/get / tasks/cancel deben pasar la acción correspondiente para
 * que el audit trail distinga qué operación del perímetro fue denegada.
 *
 * El campo `metadata` del audit MEZCLA el dict de metadata de la tarea (así
 * `security_reason` / `denied_action` colocados por el filtro de seguridad
 * se preservan en el audit trail). El token JAMÁS se incluye — sólo
 * `task.requester` viaja como `actor`.
 */
export async function record_audit(
  runtime: A2ARuntimeLike,
  task: A2ATask,
  opts: RecordAuditOptions = {},
): Promise<void> {
  const audit_logger = resolve_component<AuditLoggerLike>(runtime, COMPONENT_AUDIT_LOGGER);
  if (audit_logger === null) return;
  // Fusiona los campos canónicos con la metadata que el caller puso en la
  // tarea. Los campos canónicos ganan en conflicto.
  const merged_metadata: Record<string, unknown> = {
    ...task.metadata,
    target: task.target,
    state: task.state,
  };
  const payload: Record<string, unknown> = {
    action: opts.action ?? A2A_RECEIVE_ACTION,
    actor: task.requester,
    result: opts.result ?? "success",
    error: opts.error ?? null,
    correlation_id: task.correlation_id,
    execution_id: task.task_id,
    approval_id: opts.approval_id ?? null,
    metadata: merged_metadata,
  };
  try {
    if (typeof audit_logger.record_async === "function") {
      await audit_logger.record_async(payload);
    } else if (typeof audit_logger.record === "function") {
      audit_logger.record(payload);
    } else if (typeof audit_logger.append === "function") {
      // Auditoría Node real (AuditLog.append).
      audit_logger.append({
        actor: String(payload.actor),
        action: String(payload.action),
        resource: String(payload.execution_id),
        outcome: outcome_from_result(String(payload.result)),
        details: {
          result: payload.result,
          error: payload.error,
          approval_id: payload.approval_id,
          execution_id: payload.execution_id,
          metadata: merged_metadata,
        },
        correlation_id: payload.correlation_id as string | null,
      });
    }
  } catch {
    // Un fallo del audit logger jamás debe romper el camino A2A.
  }
}

/** Forma duck-typed del provenance tracker (mismos nombres que en Python). */
interface ProvenanceTrackerLike {
  track_input?(entry: {
    source: string;
    record_ref: string;
    execution_id: string;
    correlation_id: string | null;
  }): Promise<void> | void;
  track_output?(entry: {
    source: string;
    record_ref: string;
    execution_id: string;
    correlation_id: string | null;
    confidence: number;
  }): Promise<void> | void;
}

/** Registra una entrada de provenance de input para la tarea entrante. */
export async function track_input_provenance(
  runtime: A2ARuntimeLike,
  task: A2ATask,
): Promise<void> {
  const tracker = resolve_component<ProvenanceTrackerLike>(
    runtime,
    COMPONENT_PROVENANCE_TRACKER,
  );
  if (tracker === null || typeof tracker.track_input !== "function") return;
  try {
    await tracker.track_input({
      source: task.requester,
      record_ref: task.task_id,
      execution_id: task.task_id,
      correlation_id: task.correlation_id,
    });
  } catch {
    // Sin-op silencioso (CORE_ONLY / tracker opcional).
  }
}

/** Registra una entrada de provenance de output para la tarea despachada. */
export async function track_output_provenance(
  runtime: A2ARuntimeLike,
  task: A2ATask,
  response: HandoffResponse,
): Promise<void> {
  const tracker = resolve_component<ProvenanceTrackerLike>(
    runtime,
    COMPONENT_PROVENANCE_TRACKER,
  );
  if (tracker === null || typeof tracker.track_output !== "function") return;
  try {
    await tracker.track_output({
      source: task.target,
      record_ref: task.task_id,
      execution_id: task.task_id,
      correlation_id: task.correlation_id,
      confidence: response.confidence,
    });
  } catch {
    // Sin-op silencioso (CORE_ONLY / tracker opcional).
  }
}

/** Forma duck-typed del evidence collector (register en Python, record en Node). */
interface EvidenceCollectorLike {
  register?(input: {
    source: string;
    source_type: string;
    content: unknown;
    execution_id: string;
    confidence: number;
  }): Promise<unknown> | unknown;
  record?(input: {
    source_type: string;
    confidence: number;
    content: string;
  }): unknown;
}

/** Extrae el id de evidencia de un registro duck-typed (evidence_id o id). */
function evidence_id_of(record: unknown): string | null {
  if (record === null || record === undefined || typeof record !== "object") return null;
  const rec = record as { evidence_id?: unknown; id?: unknown };
  if (typeof rec.evidence_id === "string") return rec.evidence_id;
  if (typeof rec.id === "string") return rec.id;
  return null;
}

/** Registra un record de evidencia para la respuesta y anota su id en la tarea. */
export async function register_evidence(
  runtime: A2ARuntimeLike,
  task: A2ATask,
  response: HandoffResponse,
): Promise<void> {
  const evidence_manager = resolve_component<EvidenceCollectorLike>(
    runtime,
    COMPONENT_EVIDENCE_COLLECTOR,
  );
  if (evidence_manager === null) return;
  try {
    let evidence_id: string | null = null;
    if (typeof evidence_manager.register === "function") {
      // Forma Python (register con kwargs completos).
      const evidence = await evidence_manager.register({
        source: task.target,
        source_type: "agent",
        content: response.result,
        execution_id: task.task_id,
        confidence: response.confidence,
      });
      evidence_id = evidence_id_of(evidence);
    } else if (typeof evidence_manager.record === "function") {
      // Forma Node real (EvidenceManager.record): content es string.
      const content =
        typeof response.result === "string"
          ? response.result
          : JSON.stringify(response.result ?? null);
      const evidence = evidence_manager.record({
        source_type: "agent",
        confidence: response.confidence,
        content,
      });
      evidence_id = evidence_id_of(evidence);
    }
    if (evidence_id === null) return;
    const ev_list = Array.isArray(task.metadata.evidence_ids)
      ? (task.metadata.evidence_ids as string[])
      : [];
    ev_list.push(evidence_id);
    task.metadata.evidence_ids = ev_list;
  } catch {
    // Sin-op silencioso (CORE_ONLY / evidence opcional).
  }
}
