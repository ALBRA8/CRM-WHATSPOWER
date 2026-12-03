/**
 * Identidad del agente (core inmutable).
 *
 * La identidad NO contiene conocimiento de dominio. Una especialización
 * añade su identidad propia sin tocar la semilla.
 */

import { RUNTIME_VERSION, SEED_VERSION } from "./constants.ts";

export interface AgentIdentity {
  /** Nombre del agente (p. ej. "mi-agente"). */
  name: string;
  /** Versión del ADN de la semilla — la semilla se conoce a sí misma. */
  seed_version: string;
  /** Versión del agente. */
  version: string;
  /** Especialización de dominio (null en la semilla pura). */
  specialization: string | null;
  /** Proveedores preferidos por nombre (opcional). */
  providers: string[];
  description?: string;
}

export function create_default_identity(name = "albra-seed-node"): AgentIdentity {
  return {
    name,
    seed_version: SEED_VERSION,
    version: RUNTIME_VERSION,
    specialization: null,
    providers: [],
  };
}

export function create_specialized_identity(
  name: string,
  specialization: string,
  opts?: { version?: string; providers?: string[]; description?: string },
): AgentIdentity {
  return {
    name,
    seed_version: SEED_VERSION,
    version: opts?.version ?? RUNTIME_VERSION,
    specialization,
    providers: opts?.providers ?? [],
    description: opts?.description,
  };
}
