/**
 * Tipos universales de la semilla (core inmutable).
 *
 * Espejo Node de `albra_seed/core/types.py`. Todos los pilares consumen y
 * producen estos tipos; nada fuera de core/ los redefine.
 */

import { randomUUID } from "node:crypto";

import type {
  AGENT_LOOP_PHASES,
  FACT_SOURCE_TYPES,
  LIFECYCLE_PHASES,
} from "./constants.ts";

/** Id con prefijo determinista para trazabilidad (espejo de core/types.py). */
export function new_id(prefix = ""): string {
  const base = randomUUID().replace(/-/g, "");
  return prefix ? `${prefix}_${base}` : base;
}

/** Rol de un mensaje en una conversación con el LLM. */
export type MessageRole = "user" | "assistant" | "system" | "tool";

export interface Message {
  role: MessageRole;
  content: string;
  name?: string;
}

export function user_message(content: string): Message {
  return { role: "user", content };
}

export function assistant_message(content: string): Message {
  return { role: "assistant", content };
}

/** Canal de comunicación universal (espejo de CommunicationChannel en Python). */
export type CommunicationChannel = "text" | "voice" | "image" | "document" | "api";

/** Tipo de modalidad universal (espejo de ModalityType en Python). */
export type ModalityType = "text" | "voice" | "image" | "video" | "document";

/** Respuesta universal del agente. */
export interface AgentResponse {
  content: string;
  execution_id: string;
  correlation_id: string;
  metadata: AgentResponseMetadata;
}

export interface AgentResponseMetadata {
  provider?: string;
  model?: string;
  dry_run?: boolean;
  denied?: boolean;
  approval_id?: string;
  phases_executed?: string[];
  memory_record_id?: string;
  [key: string]: unknown;
}

/** Tipo de evidencia — la disciplina FACT/UNKNOWN se refuerza en código. */
export type EvidenceType = "FACT" | "INFERENCE" | "ASSUMPTION" | "UNKNOWN";

export type EvidenceSourceTypeValue = (typeof FACT_SOURCE_TYPES)[number];

export interface EvidenceRecord {
  id: string;
  type: EvidenceType;
  source_type: EvidenceSourceTypeValue;
  /** Confianza 0..1. FACT exige >= FACT_MIN_CONFIDENCE. */
  confidence: number;
  content: string;
  provenance?: string[];
  created_at: string;
}

/** Paso de linaje de datos (provenance). */
export interface ProvenanceStep {
  seq: number;
  actor: string;
  action: string;
  resource?: string | null;
  at: string;
  correlation_id?: string | null;
}

export interface ProvenanceChainData {
  id: string;
  steps: ProvenanceStep[];
  created_at: string;
}

/** Registro de memoria con aislamiento tenant (org_id PRIMERO). */
export interface MemoryRecord {
  id: string;
  org_id: string;
  agent_id: string;
  domain: string;
  user_id: string;
  context_id: string;
  content: string;
  metadata: Record<string, unknown>;
  /** Siempre false salvo que la evidencia lo habilite (regla FACT). */
  is_fact: boolean;
  confidence: number;
  provenance: ProvenanceStep[];
  created_at: string;
}

/** Entrada para escribir memoria (sin id ni timestamps). */
export interface MemoryWriteInput {
  org_id?: string;
  agent_id: string;
  domain: string;
  user_id: string;
  context_id: string;
  content: string;
  metadata?: Record<string, unknown>;
  confidence?: number;
  /** Sólo true si la evidencia pasa la compuerta FACT (MemoryProvenance). */
  is_fact?: boolean;
  provenance?: ProvenanceStep[];
}

/** Consulta de recall — org_id obligatorio (aislamiento por defecto). */
export interface MemoryQuery {
  org_id: string;
  agent_id?: string;
  domain?: string;
  user_id?: string;
  context_id?: string;
  text?: string;
  limit?: number;
}

/** Veredicto universal de política/firewall. */
export type PolicyVerdict = "ALLOW" | "DENY" | "REQUIRE_HITL" | "DRY_RUN";

export interface PolicyDecision {
  verdict: PolicyVerdict;
  rule_id: string | null;
  reason: string;
}

/** Fases del ciclo de vida del runtime. */
export type LifecyclePhase = (typeof LIFECYCLE_PHASES)[number];

/** Fases del loop universal del agente. */
export type AgentLoopPhaseName = (typeof AGENT_LOOP_PHASES)[number];

/** Evento emitido al entrar en cada fase del loop. */
export interface PhaseEvent {
  phase: AgentLoopPhaseName;
  execution_id: string;
  correlation_id: string;
  at: string;
  data?: Record<string, unknown>;
}

export type PhaseHook = (event: PhaseEvent) => Promise<void> | void;

/** Paso de traza de ejecución. */
export interface TraceStep {
  seq: number;
  phase: string;
  started_at: string;
  duration_ms: number | null;
  input?: unknown;
  output?: unknown;
  error?: { code: string; message: string } | null;
}

/** Contexto de ejecución universal (equivalente a RunContext Python). */
export interface RunContext {
  execution_id: string;
  correlation_id: string;
  parent_execution_id?: string | null;
  org_id: string;
  agent_id: string;
  task: string;
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
  created_at: string;
}

/** Entrada de auditoría normal. */
export interface AuditEntry {
  id: string;
  ts: string;
  actor: string;
  action: string;
  resource: string;
  outcome: "allow" | "deny" | "error" | "info";
  details?: Record<string, unknown>;
  correlation_id?: string | null;
  org_id?: string | null;
}

/** Entrada de la cadena tamper-evident (hash encadenado). */
export interface TamperEvidentEntry {
  seq: number;
  ts: string;
  content: Record<string, unknown>;
  prev_hash: string;
  content_hash: string;
}

export interface ChainVerificationResult {
  valid: boolean;
  broken_at: number | null;
  expected_hash?: string;
  actual_hash?: string;
}

/** Solicitud HITL. */
export type ApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "cancelled";

export interface ApprovalRequest {
  id: string;
  action: string;
  actor: string;
  org_id: string;
  reason: string;
  risk: "low" | "medium" | "high";
  status: ApprovalStatus;
  created_at: string;
  expires_at: string;
  /** Tool-call vinculado a esta aprobación (ledger de dispatch durable). */
  call_id?: string | null;
  evidence?: ApprovalEvidence;
  decided_by?: string | null;
  decided_at?: string | null;
  decision_reason?: string | null;
}

export interface ApprovalEvidence {
  kind: "trace" | "input" | "diff" | "custom";
  payload: unknown;
  created_at: string;
}

/** Principal autenticado (resultado de un Authenticator). */
export interface Principal {
  subject: string;
  roles: string[];
  org_id?: string | null;
  /** Grants directos adicionales (opcional; además de los roles). */
  permissions?: string[];
  token_kind?: "dev" | "external";
}

/** Registro de idempotencia. */
export interface IdempotencyRecord<K = unknown> {
  key: string;
  status: "pending" | "completed" | "failed";
  result?: K;
  error?: { code: string; message: string };
  created_at: string;
  completed_at?: string;
}

/** Resultado de health de un componente. */
export type ImplementationStatus =
  | "IMPLEMENTED"
  | "MOCK"
  | "PLACEHOLDER"
  | "EXTERNAL_DEPENDENCY"
  | "NOT_CONFIGURED"
  | "NOT_VERIFIED";

export interface ComponentHealth {
  healthy: boolean;
  implementation_status: ImplementationStatus;
  detail?: string;
}

/** Check del Doctor. */
export type CheckStatus =
  | "HEALTHY"
  | "DEGRADED"
  | "WARNING"
  | "ERROR"
  | "BLOCKED"
  | "NOT_CONFIGURED"
  | "NOT_VERIFIED";

export interface CheckResult {
  name: string;
  status: CheckStatus;
  implementation_status: ImplementationStatus;
  detail?: string;
  duration_ms: number;
}
