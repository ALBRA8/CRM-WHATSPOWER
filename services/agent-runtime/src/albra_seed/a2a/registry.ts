/**
 * A2ARegistry — directorio de agentes A2A conocidos.
 *
 * Espejo Node de `albra_seed/a2a/registry.py`. Registra el `endpoint` de
 * cada agente, su `AgentCard` opcional, disponibilidad y last-seen. Lo usan
 * los clientes para resolver agent_id → endpoint antes de emitir una tarea.
 */

import { ValidationError } from "../core/errors.ts";
import type { AgentCard } from "./card.ts";
import { utc_now } from "../handoff/contract.ts";

/** Entrada de un agente A2A registrado. */
export interface A2AAgentRecord {
  agent_id: string;
  name: string;
  endpoint: string;
  card: AgentCard | null;
  available: boolean;
  /** Timestamp ISO-8601 (espejo del datetime de Python). */
  last_seen: string;
  metadata: Record<string, unknown>;
}

/** Entrada para crear un A2AAgentRecord con los defaults del modelo pydantic. */
export interface CreateA2AAgentRecordInput {
  agent_id: string;
  name?: string;
  endpoint: string;
  card?: AgentCard | null;
  available?: boolean;
  last_seen?: string;
  metadata?: Record<string, unknown>;
}

/** Fábrica de A2AAgentRecord (defaults espejo del modelo pydantic). */
export function create_a2a_agent_record(input: CreateA2AAgentRecordInput): A2AAgentRecord {
  return {
    agent_id: input.agent_id,
    name: input.name ?? "",
    endpoint: input.endpoint,
    card: input.card ?? null,
    available: input.available ?? true,
    last_seen: input.last_seen ?? utc_now(),
    metadata: { ...(input.metadata ?? {}) },
  };
}

/**
 * Registro en memoria de agentes A2A conocidos.
 *
 * Espeja la forma del `AgentRegistry` de handoff para que los callers puedan
 * intercambiarlos sin aprender una API nueva.
 */
export class A2ARegistry {
  private _agents = new Map<string, A2AAgentRecord>();

  register(record: A2AAgentRecord): void {
    if (!record.agent_id) {
      throw new ValidationError("agent_id is required");
    }
    if (!record.endpoint) {
      throw new ValidationError("endpoint is required");
    }
    this._agents.set(record.agent_id, record);
  }

  unregister(agent_id: string): boolean {
    return this._agents.delete(agent_id);
  }

  get(agent_id: string): A2AAgentRecord | null {
    return this._agents.get(agent_id) ?? null;
  }

  get_by_endpoint(endpoint: string): A2AAgentRecord | null {
    for (const rec of this._agents.values()) {
      if (rec.endpoint === endpoint) return rec;
    }
    return null;
  }

  list(): A2AAgentRecord[] {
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

  /** Actualiza el timestamp last_seen de un agente. */
  touch(agent_id: string): boolean {
    const rec = this._agents.get(agent_id);
    if (rec === undefined) return false;
    rec.last_seen = utc_now();
    return true;
  }
}
