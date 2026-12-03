/**
 * Esquemas de contratos compartidos de la semilla (fase 1).
 *
 * Los contratos de dispatch congelados (CONVERSATION_TURN_RECEIVED /
 * DISPATCH_ACK / EXECUTION_RESULT) NO viven aquí: pertenecen a la capa de
 * especialización (contracts.ts del puente de dispatch), espejo del paquete
 * de contratos del sistema de destino. La semilla sólo ofrece el mecanismo
 * (Contract + ContractRegistry); el hook `register_routes` de la API es la
 * frontera de instalación.
 */

import { z } from "zod";

import { define_contract } from "./base.ts";

/** Petición de ejecución (POST /api/v1/execution). */
export const ExecutionRequestSchema = z
  .object({
    task: z.string().min(1).max(10000),
    org_id: z.string().min(1).max(256).optional(),
    parent_execution_id: z.string().uuid().optional(),
  })
  .strict();

export const execution_request_contract = define_contract(
  "execution.request",
  ExecutionRequestSchema,
);

/** Decisión HITL (POST /api/v1/approvals/:id/decision). */
export const ApprovalDecisionSchema = z
  .object({
    decision: z.enum(["approved", "rejected"]),
    decided_by: z.string().min(1).max(256),
    reason: z.string().max(2000).optional(),
  })
  .strict();

export const approval_decision_contract = define_contract(
  "approval.decision",
  ApprovalDecisionSchema,
);

/** Registro de memoria — frontera de los stores durable. */
export const MemoryRecordWireSchema = z.object({
  org_id: z.string().max(256),
  agent_id: z.string().min(1).max(256),
  domain: z.string().min(1).max(128),
  user_id: z.string().max(256),
  context_id: z.string().max(256),
  content: z.string().min(1),
  metadata: z.record(z.unknown()).default({}),
  is_fact: z.boolean(),
  confidence: z.number().min(0).max(1),
});

/** Snapshot de nacimiento — forma congelada del birth snapshot. */
export const BirthSnapshotSchema = z.object({
  identity: z.object({ name: z.string(), seed_version: z.string() }),
  seed_version: z.string(),
  runtime_ready: z.boolean(),
  phase: z.string(),
  mock_available: z.boolean(),
  agent_loop_ok: z.boolean(),
  memory_ok: z.boolean(),
  audit_ok: z.boolean(),
  external_providers: z.array(z.string()),
  bootstrap_source: z.string().nullable(),
  born_at: z.string(),
});

export const birth_snapshot_contract = define_contract(
  "birth.snapshot",
  BirthSnapshotSchema,
);
