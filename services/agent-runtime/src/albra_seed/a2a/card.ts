/**
 * A2A Agent Card — derivada del AgentManifest existente.
 *
 * Espejo Node de `albra_seed/a2a/card.py`. La AgentCard es el documento de
 * descubrimiento que un agente expone vía el protocolo A2A. JAMÁS es una
 * fuente de verdad paralela: cada campo se DERIVA del AgentManifest
 * canónico (única fuente de verdad).
 *
 * NOTA Node: `core/identity.ts` (inmutable) define un `AgentIdentity`
 * mínimo sin capabilities/skills/interfaces/endpoint, y no define
 * `AgentManifest`. Para no tocar core/, este módulo define los espejos
 * completos (`A2AAgentIdentity`, `A2AAgentManifest`) con los mismos campos
 * y defaults del modelo pydantic de Python.
 */

import { RUNTIME_VERSION, SEED_VERSION } from "../core/constants.ts";
import { new_id } from "../core/types.ts";
import type { HandoffRiskLevel } from "../handoff/contract.ts";
import { utc_now } from "../handoff/contract.ts";

/** Niveles de autonomía (espejo del enum AutonomyLevel de core/types.py). */
export type A2AAutonomyLevel =
  | "L0_OBSERVE"
  | "L1_RECOMMEND"
  | "L2_EXECUTE_SAFE"
  | "L3_EXECUTE_EXTERNAL"
  | "L4_EXECUTE_SENSITIVE"
  | "L5_SELF_IMPROVE";

/** Valores de A2AAutonomyLevel congelados para iteración. */
export const A2A_AUTONOMY_LEVELS = [
  "L0_OBSERVE",
  "L1_RECOMMEND",
  "L2_EXECUTE_SAFE",
  "L3_EXECUTE_EXTERNAL",
  "L4_EXECUTE_SENSITIVE",
  "L5_SELF_IMPROVE",
] as const;

/** Perfil de riesgo de la identidad (espejo de RiskLevel.value). */
export type A2ARiskProfile = HandoffRiskLevel;

/** Identidad formal del agente (espejo de core/identity.py AgentIdentity). */
export interface A2AAgentIdentity {
  agent_id: string;
  name: string;
  version: string;
  seed_version: string;
  runtime_version: string;
  capabilities: string[];
  permissions: string[];
  autonomy_level: A2AAutonomyLevel;
  risk_profile: A2ARiskProfile;
  providers: string[];
  tools: string[];
  skills: string[];
  memory_domains: string[];
  interfaces: string[];
  dependencies: string[];
  constraints: string[];
  /** Especialización de dominio (null = semilla pura). */
  specialization: string | null;
  metadata: Record<string, unknown>;
  /** Endpoint de descubrimiento A2A (null en modo CORE_ONLY). */
  endpoint: string | null;
  /** Timestamp ISO-8601 (espejo del datetime de Python). */
  created_at: string;
}

/** Entrada para crear una A2AAgentIdentity con los defaults del modelo pydantic. */
export interface CreateA2AIdentityInput {
  agent_id?: string;
  name?: string;
  version?: string;
  seed_version?: string;
  runtime_version?: string;
  capabilities?: string[];
  permissions?: string[];
  autonomy_level?: A2AAutonomyLevel;
  risk_profile?: A2ARiskProfile;
  providers?: string[];
  tools?: string[];
  skills?: string[];
  memory_domains?: string[];
  interfaces?: string[];
  dependencies?: string[];
  constraints?: string[];
  specialization?: string | null;
  metadata?: Record<string, unknown>;
  endpoint?: string | null;
  created_at?: string;
}

/** Fábrica de A2AAgentIdentity (defaults espejo del modelo pydantic). */
export function create_a2a_identity(input: CreateA2AIdentityInput = {}): A2AAgentIdentity {
  return {
    agent_id: input.agent_id ?? new_id("agent"),
    name: input.name ?? "albra-agent",
    version: input.version ?? "1.0.0",
    seed_version: input.seed_version ?? SEED_VERSION,
    runtime_version: input.runtime_version ?? RUNTIME_VERSION,
    capabilities: [...(input.capabilities ?? [])],
    permissions: [...(input.permissions ?? [])],
    autonomy_level: input.autonomy_level ?? "L0_OBSERVE",
    risk_profile: input.risk_profile ?? "low",
    providers: [...(input.providers ?? ["mock"])],
    tools: [...(input.tools ?? [])],
    skills: [...(input.skills ?? [])],
    memory_domains: [...(input.memory_domains ?? ["default"])],
    interfaces: [...(input.interfaces ?? ["text"])],
    dependencies: [...(input.dependencies ?? [])],
    constraints: [...(input.constraints ?? [])],
    specialization: input.specialization ?? null,
    metadata: { ...(input.metadata ?? {}) },
    endpoint: input.endpoint ?? null,
    created_at: input.created_at ?? utc_now(),
  };
}

/** Agent Manifest — descripción descubrible usada por sistemas externos. */
export interface A2AAgentManifest {
  identity: A2AAgentIdentity;
  /** Timestamp ISO-8601 (espejo del datetime de Python). */
  generated_at: string;
  manifest_version: string;
}

/** Fábrica de A2AAgentManifest (defaults espejo del modelo pydantic). */
export function create_a2a_manifest(identity: A2AAgentIdentity): A2AAgentManifest {
  return {
    identity,
    generated_at: utc_now(),
    manifest_version: "1.0",
  };
}

/** Una skill anunciada en la Agent Card. */
export interface A2ACardSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  input_modes: string[];
  output_modes: string[];
}

/** Entrada para crear un A2ACardSkill con los defaults del modelo pydantic. */
export interface CreateA2ACardSkillInput {
  id: string;
  name: string;
  description?: string;
  tags?: string[];
  input_modes?: string[];
  output_modes?: string[];
}

/** Fábrica de A2ACardSkill (defaults espejo del modelo pydantic). */
export function create_a2a_card_skill(input: CreateA2ACardSkillInput): A2ACardSkill {
  return {
    id: input.id,
    name: input.name,
    description: input.description ?? "",
    tags: [...(input.tags ?? [])],
    input_modes: [...(input.input_modes ?? ["text"])],
    output_modes: [...(input.output_modes ?? ["text"])],
  };
}

/**
 * Agent Card del protocolo A2A.
 *
 * La semántica de los campos sigue el schema `AgentCard` del protocolo A2A
 * pero se pobla exclusivamente vía `manifest_to_card`. Sin lógica de
 * negocio, sin conocimiento de dominio.
 */
export interface AgentCard {
  protocol_version: string;
  name: string;
  description: string;
  version: string;
  endpoint: string | null;
  capabilities: string[];
  skills: A2ACardSkill[];
  default_input_modes: string[];
  default_output_modes: string[];
  authentication: Record<string, unknown>;
  provider: Record<string, unknown>;
  metadata: Record<string, unknown>;
  /** Timestamp ISO-8601 (espejo del datetime de Python). */
  generated_at: string;
}

/** Entrada para crear una AgentCard con los defaults del modelo pydantic. */
export interface CreateAgentCardInput {
  protocol_version?: string;
  name: string;
  description?: string;
  version?: string;
  endpoint?: string | null;
  capabilities?: string[];
  skills?: A2ACardSkill[];
  default_input_modes?: string[];
  default_output_modes?: string[];
  authentication?: Record<string, unknown>;
  provider?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  generated_at?: string;
}

/** Fábrica de AgentCard (defaults espejo del modelo pydantic). */
export function create_agent_card(input: CreateAgentCardInput): AgentCard {
  return {
    protocol_version: input.protocol_version ?? "1.0",
    name: input.name,
    description: input.description ?? "",
    version: input.version ?? "1.0.0",
    endpoint: input.endpoint ?? null,
    capabilities: [...(input.capabilities ?? [])],
    skills: [...(input.skills ?? [])],
    default_input_modes: [...(input.default_input_modes ?? ["text"])],
    default_output_modes: [...(input.default_output_modes ?? ["text"])],
    authentication: { ...(input.authentication ?? {}) },
    provider: { ...(input.provider ?? {}) },
    metadata: { ...(input.metadata ?? {}) },
    generated_at: input.generated_at ?? utc_now(),
  };
}

/** Opciones de manifest_to_card (keyword-only en Python). */
export interface ManifestToCardOptions {
  endpoint?: string | null;
  description?: string;
  authentication_schemes?: Record<string, unknown>[] | null;
  extra_skills?: A2ACardSkill[] | null;
}

/**
 * Traduce un A2AAgentManifest en una AgentCard A2A.
 *
 * El manifest es la ÚNICA FUENTE DE VERDAD. `endpoint` PUEDE overridear el
 * identity.endpoint (útil cuando la card se genera para un binding de
 * transporte concreto). `authentication_schemes` y `extra_skills` son
 * extensiones de especialización; ambas default a vacío/None para que la
 * semilla produzca una card válida con cero configuración.
 */
export function manifest_to_card(
  manifest: A2AAgentManifest,
  opts: ManifestToCardOptions = {},
): AgentCard {
  const identity = manifest.identity;
  // Skills derivadas de identity.skills: cada nombre se vuelve una
  // A2ACardSkill con modos de entrada/salida por defecto.
  const derived_skills: A2ACardSkill[] = identity.skills.map((s) =>
    create_a2a_card_skill({ id: s, name: s }),
  );
  if (opts.extra_skills && opts.extra_skills.length > 0) {
    // Sin duplicados por id; las skills extra ganan en conflicto.
    const seen = new Set(derived_skills.map((s) => s.id));
    for (const extra of opts.extra_skills) {
      if (seen.has(extra.id)) continue;
      derived_skills.push(extra);
      seen.add(extra.id);
    }
  }

  // Esquemas de autenticación: vacío por defecto (modo CORE_ONLY = sin
  // auth); cuando se suministran, se registran verbatim.
  const auth: Record<string, unknown> = {};
  if (opts.authentication_schemes && opts.authentication_schemes.length > 0) {
    auth.schemes = [...opts.authentication_schemes];
  }

  // Info de proveedor — derivada de identity.providers + versiones
  // seed/runtime para trazabilidad. Sin conocimiento de dominio.
  const provider_info: Record<string, unknown> = {
    providers: [...identity.providers],
    seed_version: identity.seed_version,
    runtime_version: identity.runtime_version,
    specialization: identity.specialization,
  };

  return create_agent_card({
    protocol_version: "1.0",
    name: identity.name,
    description: opts.description || `ALBRA agent: ${identity.name}`,
    version: identity.version,
    endpoint: opts.endpoint || identity.endpoint,
    capabilities: [...identity.capabilities],
    skills: derived_skills,
    default_input_modes: identity.interfaces.length > 0 ? [...identity.interfaces] : ["text"],
    default_output_modes: ["text"],
    authentication: auth,
    provider: provider_info,
    metadata: {
      agent_id: identity.agent_id,
      autonomy_level: identity.autonomy_level,
      risk_profile: identity.risk_profile,
      manifest_version: manifest.manifest_version,
    },
  });
}
