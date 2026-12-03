/**
 * ExecutionRunner — orquesta ejecuciones de agente con traza + auditoría.
 * Mantiene un registro de trazas para GET /api/v1/execution/:id.
 */

import type { AgentResponse, RunContext } from "../core/types.ts";
import type { AuditLog } from "../audit/normal.ts";
import type { Agent } from "../runtime/agent.ts";
import { correlation } from "../context/correlation.ts";
import { ExecutionTrace } from "./trace.ts";

export class ExecutionRunner {
  private traces = new Map<string, ExecutionTrace>();
  private readonly audit: AuditLog | null;

  constructor(audit?: AuditLog | null) {
    this.audit = audit ?? null;
  }

  /** Ejecuta un agente bajo el contexto dado, con traza completa. */
  async run(agent: Agent, ctx: RunContext): Promise<AgentResponse> {
    return this.run_external(agent, ctx, (trace) => agent.run_with_loop(ctx, trace));
  }

  /**
   * Ejecuta un CUERPO externo bajo el mismo contrato de traza/auditoría que
   * `run()`: la especialización define sus fases sobre la ExecutionTrace (los
   * pasos y el RESPOND consultable por EXECUTION_RESULT quedan idénticos) sin
   * que la semilla conozca el dominio. La identidad del agente sigue siendo la
   * del contexto (`principal_subject`, org_id).
   */
  async run_external(
    agent: Agent,
    ctx: RunContext,
    body: (trace: ExecutionTrace) => Promise<AgentResponse>,
  ): Promise<AgentResponse> {
    const trace = new ExecutionTrace(ctx.execution_id, ctx.correlation_id);
    trace.principal_subject = `agent:${agent.identity.name}`;
    trace.org_id = ctx.org_id;
    this.traces.set(trace.execution_id, trace);
    const frame = correlation.current();

    try {
      const response = await body(trace);
      this.audit?.append({
        actor: trace.principal_subject ?? "agent",
        action: "execution.run",
        resource: trace.execution_id,
        outcome: "allow",
        details: { org_id: ctx.org_id, phases: trace.phases() },
        correlation_id: ctx.correlation_id,
        org_id: ctx.org_id,
      });
      return response;
    } catch (error) {
      this.audit?.append({
        actor: trace.principal_subject ?? "agent",
        action: "execution.run",
        resource: trace.execution_id,
        outcome: "error",
        details: {
          error: error instanceof Error ? error.message : String(error),
          frame_execution_id: frame?.execution_id ?? null,
        },
        correlation_id: ctx.correlation_id,
        org_id: ctx.org_id,
      });
      throw error;
    }
  }

  get_trace(execution_id: string): ExecutionTrace | null {
    return this.traces.get(execution_id) ?? null;
  }

  list_traces(): ExecutionTrace[] {
    return [...this.traces.values()];
  }
}
