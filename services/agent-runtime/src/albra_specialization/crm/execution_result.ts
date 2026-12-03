/**
 * EXECUTION_RESULT en la forma del CRM (`packages/contracts/src/v1-api.ts`,
 * zod ^4): `GET /api/v1/execution/:id` con
 *
 *   { executionId, status, startedAt, finishedAt, steps: [{seq, tool, status,
 *    detail?}], error? }
 *
 * El endpoint genérico de la semilla sirve el resumen de la traza (snake_case,
 * fases); el gateway del CRM (`services/agent-gateway/src/client.ts`) parsea
 * ESTA forma. La especialización registra su versión con `router.override`
 * sobre la MISMA fuente de verdad (ExecutionRunner.get_trace) — sin duplicar
 * estado, sólo la proyección del wire. Same-owner / read:any que la semilla.
 */

import type http from "node:http";

import type { Runtime } from "../../albra_seed/runtime/runtime.ts";
import type { ExecutionRunner } from "../../albra_seed/execution/runner.ts";
import type { ExecutionTrace } from "../../albra_seed/execution/trace.ts";
import { parse_bearer, json_response, send_error } from "../../albra_seed/api/http_utils.ts";
import { has_permission } from "../../albra_seed/security/roles.ts";
import type { Principal } from "../../albra_seed/core/types.ts";

type CrmStepStatus = "ok" | "error" | "skipped" | "denied";
type CrmExecutionStatus = "running" | "waiting_approval" | "succeeded" | "failed" | "cancelled";

interface CrmExecutionResultWire {
  executionId: string;
  status: CrmExecutionStatus;
  startedAt: string;
  finishedAt: string | null;
  steps: { seq: number; tool: string; status: CrmStepStatus; detail?: string }[];
  error?: { code: string; message: string };
}

/** Proyección de la traza a la forma congelada del CRM (v1-api). */
export function trace_to_crm_execution_result(trace: ExecutionTrace): CrmExecutionResultWire {
  const steps = trace.steps.map((step) => {
    let status: CrmStepStatus = "ok";
    if (step.error) status = "error";
    else if (step.duration_ms === null) status = "ok"; // en vuelo: la ejecución global queda running
    return {
      seq: step.seq,
      tool: step.phase,
      status,
      ...(step.error ? { detail: step.error.message } : {}),
    };
  });
  const first_error = trace.steps.find((step) => step.error !== null)?.error ?? null;
  const has_open_step = trace.steps.some((step) => step.duration_ms === null);
  const status: CrmExecutionStatus = first_error ? "failed" : has_open_step ? "running" : "succeeded";

  let finished_at: string | null = null;
  if (!has_open_step && trace.steps.length > 0) {
    const last = trace.steps[trace.steps.length - 1]!;
    const duration = last.duration_ms ?? 0;
    finished_at = new Date(new Date(last.started_at).getTime() + duration).toISOString();
  }

  return {
    executionId: trace.execution_id,
    status,
    startedAt: trace.started_at,
    finishedAt: finished_at,
    steps,
    ...(first_error ? { error: { code: first_error.code, message: first_error.message } } : {}),
  };
}

/**
 * Registra `GET /api/v1/execution/:id` en la forma del CRM con precedencia
 * sobre el resumen genérico de la semilla. Same-owner + read:any, fail-closed
 * sin autenticador (503) — igual que la semilla.
 */
export function register_crm_execution_result_route(router: {
  override(method: string, path: string, handler: (req: http.IncomingMessage, res: http.ServerResponse, params: Record<string, string>) => Promise<void> | void): void;
}, runtime: Runtime): void {
  router.override("GET", "/api/v1/execution/:id", async (req, res, params) => {
    // Fail-closed idéntico a la semilla: sin autenticador real, 503.
    const authenticator = runtime.try_get_component<{
      readonly kind: "dev" | "noop" | "external";
      verify(token: string | null): Promise<Principal | null>;
    }>("authenticator");
    const production =
      runtime.config.environment === "production" ||
      process.env["RENDER"] !== undefined ||
      process.env["DYNO"] !== undefined;
    // Fail-closed idéntico a la semilla: sin autenticador real, 503. En
    // production este endpoint lo sirve el puente con AGENT_API_KEY
    // (SharedSecretAuthenticator, kind "external"); el dev_token no vale.
    const fail_closed =
      !authenticator || authenticator.kind === "noop" || (production && authenticator.kind === "dev");
    if (fail_closed) {
      send_error(res, 503, "service_unavailable", "autenticación no configurada (fail-closed)");
      return;
    }
    const token = parse_bearer(req);
    if (!token) {
      send_error(res, 401, "unauthorized", "falta token Bearer");
      return;
    }
    const principal = await authenticator.verify(token);
    if (!principal) {
      send_error(res, 401, "invalid_token", "token inválido o expirado");
      return;
    }

    const runner = runtime.try_get_component<ExecutionRunner>("execution_runner");
    if (!runner) {
      send_error(res, 503, "service_unavailable", "ejecutor no disponible");
      return;
    }
    const execution_id = params["id"] ?? "";
    const trace = runner.get_trace(execution_id);
    if (!trace) {
      send_error(res, 404, "not_found", "ejecución no encontrada");
      return;
    }
    // Owner-scoped igual que la semilla: read:any o el dueño de la traza.
    const can_read_any = has_permission(principal, "execution:read:any");
    const owner = trace.principal_subject;
    if (
      !can_read_any &&
      owner !== null &&
      owner !== `agent:${principal.subject}` &&
      owner !== principal.subject
    ) {
      send_error(res, 403, "forbidden", "traza de otro owner (owner-scoped)");
      return;
    }
    json_response(res, 200, trace_to_crm_execution_result(trace));
  });
}
