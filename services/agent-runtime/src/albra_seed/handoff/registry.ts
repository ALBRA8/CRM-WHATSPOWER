/**
 * Registro de agentes — registra agentes conocidos por `agent_id`.
 *
 * Espejo Node de `albra_seed/handoff/registry.py`.
 *
 * Lo usa el HandoffManager para enrutar un handoff al agente correcto sin
 * acoplar el manager a ningún transporte o runtime concreto.
 */

import { ValidationError } from "../core/errors.ts";
import type { HandoffRequest, HandoffResponse } from "./contract.ts";
import { utc_now } from "./contract.ts";

/** Un handler es una función asíncrona (HandoffRequest -> HandoffResponse). */
export type HandoffHandler = (request: HandoffRequest) => Promise<HandoffResponse>;

/** Entrada de un agente registrado. */
export interface AgentRecord {
  agent_id: string;
  name: string;
  description: string;
  capabilities: string[];
  /** HandoffHandler — en Python se conserva sin tipo para poder hacer pickling. */
  handler: HandoffHandler | null;
  metadata: Record<string, unknown>;
  registered_at: string;
  available: boolean;
}

/** Entrada para crear un AgentRecord con los defaults del modelo pydantic. */
export interface CreateAgentRecordInput {
  agent_id: string;
  name: string;
  description?: string;
  capabilities?: string[];
  handler?: HandoffHandler | null;
  metadata?: Record<string, unknown>;
  registered_at?: string;
  available?: boolean;
}

/** Fábrica de AgentRecord (defaults espejo del modelo pydantic). */
export function create_agent_record(input: CreateAgentRecordInput): AgentRecord {
  return {
    agent_id: input.agent_id,
    name: input.name,
    description: input.description ?? "",
    capabilities: [...(input.capabilities ?? [])],
    handler: input.handler ?? null,
    metadata: { ...(input.metadata ?? {}) },
    registered_at: input.registered_at ?? utc_now(),
    available: input.available ?? true,
  };
}

/**
 * Registro en memoria de agentes conocidos.
 *
 * El registro NUNCA invoca handlers por sí mismo — sólo guarda el callable
 * para que el HandoffManager resuelva `target` -> handler. Así el registro
 * queda puro (datos) y testeable en unidad.
 */
export class AgentRegistry {
  private _agents = new Map<string, AgentRecord>();

  register(record: AgentRecord): void {
    if (!record.agent_id) {
      throw new ValidationError("agent_id is required");
    }
    this._agents.set(record.agent_id, record);
  }

  unregister(agent_id: string): boolean {
    return this._agents.delete(agent_id);
  }

  get(agent_id: string): AgentRecord | null {
    return this._agents.get(agent_id) ?? null;
  }

  list(): AgentRecord[] {
    return [...this._agents.values()];
  }

  is_available(agent_id: string): boolean {
    const rec = this._agents.get(agent_id);
    return rec !== undefined && rec.available;
  }

  set_available(agent_id: string, available: boolean): boolean {
    const rec = this._agents.get(agent_id);
    if (rec === undefined) return false;
    rec.available = available;
    return true;
  }

  resolve_handler(agent_id: string): HandoffHandler | null {
    const rec = this._agents.get(agent_id);
    if (rec === undefined || !rec.available) return null;
    return rec.handler;
  }
}
