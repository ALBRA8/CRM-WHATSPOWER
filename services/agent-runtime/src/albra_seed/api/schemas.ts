/**
 * Esquemas de petición/respuesta de la API (wire format).
 *
 * Espejo Node de `albra_seed/api/schemas.py`: deliberadamente mínimos —
 * describen el formato del cable. NO dependen de node:http y siguen
 * importables en modo CORE_ONLY. zod sustituye a pydantic.
 */

import { z } from "zod";

// =====================================================================
// Health / readiness
// =====================================================================

export const health_response_schema = z.object({
  status: z.string(),
  phase: z.string(),
  core_only: z.boolean(),
  components: z.record(z.string(), z.string()).default({}),
  sessions: z.number().int().default(0),
  uptime_seconds: z.number().default(0.0),
});

export const readiness_response_schema = z.object({
  ready: z.boolean(),
  phase: z.string(),
});

// =====================================================================
// Agent info / capabilities
// =====================================================================

export const agent_info_response_schema = z.object({
  /** Identidad pública del agente. */
  agent_id: z.string(),
  name: z.string(),
  version: z.string(),
  seed_version: z.string(),
  runtime_version: z.string(),
  specialization: z.string().nullable().default(null),
  capabilities: z.array(z.string()).default([]),
  permissions: z.array(z.string()).default([]),
  autonomy_level: z.string().default("L0_OBSERVE"),
  risk_profile: z.string().default("low"),
  providers: z.array(z.string()).default([]),
  tools: z.array(z.string()).default([]),
  skills: z.array(z.string()).default([]),
  memory_domains: z.array(z.string()).default([]),
  interfaces: z.array(z.string()).default([]),
  dependencies: z.array(z.string()).default([]),
  constraints: z.array(z.string()).default([]),
});

export const capability_item_schema = z.object({
  name: z.string(),
  version: z.string().nullable().default(null),
  enabled: z.boolean().default(true),
  requires_tools: z.array(z.string()).default([]),
  requires_providers: z.array(z.string()).default([]),
  requires_permissions: z.array(z.string()).default([]),
  risk_level: z.string().default("low"),
  is_external: z.boolean().default(false),
});

export const capabilities_response_schema = z.object({
  capabilities: z.array(capability_item_schema).default([]),
  count: z.number().int().default(0),
});

// =====================================================================
// Execution
// =====================================================================

export const execution_request_schema = z.object({
  /** Cuerpo de POST /api/v1/execution (contrato Python). */
  input: z.string(),
  agent_id: z.string().nullable().default(null),
  session_id: z.string().nullable().default(null),
  timeout_seconds: z.number().nullable().default(null),
});

export const execution_response_schema = z.object({
  execution_id: z.string(),
  correlation_id: z.string(),
  content: z.string(),
  confidence: z.number().default(0.0),
  tool_calls: z.array(z.record(z.string(), z.unknown())).default([]),
  tool_results: z.array(z.record(z.string(), z.unknown())).default([]),
  evidence_ids: z.array(z.string()).default([]),
  warnings: z.array(z.string()).default([]),
  errors: z.array(z.string()).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
  trace: z.array(z.record(z.string(), z.unknown())).default([]),
});

export const trace_response_schema = z.object({
  execution_id: z.string(),
  found: z.boolean().default(false),
  trace: z.array(z.record(z.string(), z.unknown())).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

// =====================================================================
// Diagnostics (INTERNAL)
// =====================================================================

export const diagnostics_response_schema = z.object({
  generated_at: z.string(),
  overall_status: z.string(),
  summary: z.record(z.string(), z.unknown()).default({}),
  components: z.array(z.record(z.string(), z.unknown())).default([]),
});

// =====================================================================
// Envelope de error
// =====================================================================

export const error_response_schema = z.object({
  error: z.string(),
  detail: z.string().nullable().default(null),
  code: z.string().nullable().default(null),
});

export type HealthResponse = z.infer<typeof health_response_schema>;
export type ReadinessResponse = z.infer<typeof readiness_response_schema>;
export type AgentInfoResponse = z.infer<typeof agent_info_response_schema>;
export type CapabilityItem = z.infer<typeof capability_item_schema>;
export type CapabilitiesResponse = z.infer<typeof capabilities_response_schema>;
export type ExecutionRequest = z.infer<typeof execution_request_schema>;
export type ExecutionResponse = z.infer<typeof execution_response_schema>;
export type TraceResponse = z.infer<typeof trace_response_schema>;
export type DiagnosticsResponse = z.infer<typeof diagnostics_response_schema>;
export type ErrorResponse = z.infer<typeof error_response_schema>;
