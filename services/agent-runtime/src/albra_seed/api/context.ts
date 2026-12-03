/**
 * RequestContext — contexto compartido para todos los handlers de rutas.
 *
 * Espejo Node de `albra_seed/api/context.py`: mantiene Runtime +
 * ConfigManager + registro opcional de agentes en un solo lugar para que
 * los handlers sean funciones puras. También expone helpers para buscar un
 * agente registrado y redactar secretos antes de responder.
 */

import type { Runtime } from "../runtime/runtime.ts";
import { ConfigManager } from "../config/manager.ts";
import type { Agent } from "../runtime/agent.ts";
import { is_sensitive_key } from "../security/secrets.ts";
import { redact_secrets } from "../security/output_redaction.ts";

/** Redacción profunda de payloads arbitrarios (espejo de redact_secret_values). */
function redact_value(value: unknown, key_hint?: string): unknown {
  if (typeof value === "string") {
    if (key_hint && is_sensitive_key(key_hint)) return "[REDACTED]";
    return redact_secrets(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact_value(item, key_hint));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redact_value(v, k);
    }
    return out;
  }
  return value;
}

export class RequestContext {
  readonly runtime: Runtime;
  readonly config: ConfigManager;
  /** Mapa agent_id -> Agent (registrado por los llamadores). */
  readonly agents: Map<string, Agent>;
  /**
   * A2AServer opcional — cuando está presente la app monta las rutas
   * JSON-RPC + well-known de A2A. null = CORE_ONLY (sin HTTP A2A).
   */
  a2a_server: unknown;
  private traces = new Map<string, Record<string, unknown>>();

  constructor(
    runtime: Runtime,
    opts?: {
      config?: ConfigManager;
      agents?: Map<string, Agent>;
      a2a_server?: unknown;
    },
  ) {
    this.runtime = runtime;
    this.config = opts?.config ?? new ConfigManager(runtime.config);
    this.agents = opts?.agents ?? new Map();
    this.a2a_server = opts?.a2a_server ?? null;
  }

  // ------------------------------------------------------------------ //
  // Registro de agentes                                                 //
  // ------------------------------------------------------------------ //

  register_agent(agent: Agent): void {
    // La identidad Node no tiene agent_id separado: el name es la clave.
    this.agents.set(agent.identity.name, agent);
  }

  default_agent(): Agent | null {
    if (this.agents.size === 0) return null;
    return this.agents.values().next().value ?? null;
  }

  get_agent(agent_id?: string | null): Agent | null {
    if (agent_id === undefined || agent_id === null) return this.default_agent();
    return this.agents.get(agent_id) ?? null;
  }

  // ------------------------------------------------------------------ //
  // Caché de trazas                                                     //
  // ------------------------------------------------------------------ //

  store_trace(execution_id: string, trace: Record<string, unknown>): void {
    this.traces.set(execution_id, trace);
  }

  get_trace(execution_id: string): Record<string, unknown> | null {
    return this.traces.get(execution_id) ?? null;
  }

  // ------------------------------------------------------------------ //
  // Redacción                                                           //
  // ------------------------------------------------------------------ //

  redacted(payload: unknown): unknown {
    return redact_value(payload);
  }
}

export type { Agent };
