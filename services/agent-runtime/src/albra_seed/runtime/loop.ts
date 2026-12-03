/**
 * AgentLoop — el loop universal RECEIVE → … → RESPOND.
 *
 * Cada fase:
 * - Emite un PhaseEvent (hooks vía runtime.add_phase_hook).
 * - Tiene timeout (with_timeout).
 * - Captura input/output/error en un TraceStep de la ExecutionTrace.
 *
 * Fase CHECK_PERMISSIONS: la política puede devolver REQUIRE_HITL -> se crea
 * una aprobación HITL y se espera (wait); approved continúa, rejected/expirada
 * aborta. DENY -> audit + respuesta denegada. Autonomía/permiso se aplican
 * aquí también (ambas compuertas).
 */

import { AGENT_LOOP_PHASES } from "../core/constants.ts";
import { with_timeout } from "../resilience/index.ts";
import type {
  AgentResponse,
  PhaseEvent,
  PhaseHook,
  PolicyDecision,
  RunContext,
} from "../core/types.ts";
import type { AuditLog } from "../audit/normal.ts";
import type { ExecutionTrace } from "../execution/trace.ts";
import type { ApprovalEngine } from "../approvals/engine.ts";
import type { MemoryManager } from "../memory/manager.ts";
import type { PolicyEngine } from "../policy/engine.ts";
import type { ProviderRouter } from "../providers/router.ts";
import { correlation } from "../context/correlation.ts";
import type { Agent } from "./agent.ts";
import type { Runtime } from "./runtime.ts";

export interface AgentLoopOptions {
  phase_timeout_ms?: number;
  hitl_wait_ms?: number;
}

export class AgentLoop {
  private readonly runtime: Runtime;
  private readonly phase_timeout_ms: number;
  private readonly hitl_wait_ms: number;

  constructor(runtime: Runtime, opts?: AgentLoopOptions) {
    this.runtime = runtime;
    this.phase_timeout_ms = opts?.phase_timeout_ms ?? 30000;
    this.hitl_wait_ms = opts?.hitl_wait_ms ?? 60000;
  }

  private async emit(event: PhaseEvent): Promise<void> {
    for (const hook of this.runtime.phase_hooks) {
      await hook(event);
    }
  }

  private async run_phase<T>(
    phase: (typeof AGENT_LOOP_PHASES)[number],
    trace: ExecutionTrace,
    event_data: Record<string, unknown> | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const ctx_frame = correlation.current();
    await this.emit({
      phase,
      execution_id: ctx_frame?.execution_id ?? "unknown",
      correlation_id: ctx_frame?.correlation_id ?? "unknown",
      at: new Date().toISOString(),
      data: event_data,
    });
    return with_timeout(
      trace.step(phase, event_data, fn),
      this.phase_timeout_ms,
      `fase ${phase}`,
    );
  }

  /** Ejecuta el loop completo para un task bajo el contexto dado. */
  async run(task: string, ctx: RunContext, agent: Agent, trace: ExecutionTrace): Promise<AgentResponse> {
    const policy = this.runtime.get_component<PolicyEngine>("policy_engine");
    const audit = this.runtime.get_component<AuditLog>("audit_logger");
    const memory = this.runtime.get_component<MemoryManager>("memory");

    // ---- RECEIVE ----
    const received = await this.run_phase("RECEIVE", trace, { task }, async () => task);

    // ---- UNDERSTAND ----
    const normalized = await this.run_phase("UNDERSTAND", trace, { length: received.length }, async () => {
      const content = received.trim();
      if (content.length === 0) throw new Error("task vacía");
      return content;
    });

    // ---- REASON (birth contract §6: providers registrados > router > noop) ----
    const draft = await this.run_phase("REASON", trace, { provider_resolution: "auto" }, async () => {
      const direct = agent.resolve_direct_provider();
      if (direct) {
        const completion = await direct.complete({ messages: [{ role: "user", content: normalized }] });
        return { content: completion.content, provider: completion.provider, model: completion.model ?? null };
      }
      if (this.runtime.has_component("provider_router")) {
        const router = this.runtime.get_component<ProviderRouter>("provider_router");
        const completion = await router.complete({ messages: [{ role: "user", content: normalized }] });
        return { content: completion.content, provider: completion.provider, model: completion.model ?? null };
      }
      // Degradación CORE_ONLY: draft no-op para que el loop continúe.
      return { content: `[noop] ${normalized}`, provider: "noop", model: null };
    });

    // ---- PLAN ----
    const plan = await this.run_phase("PLAN", trace, undefined, async () => {
      return { steps: [{ phase: "respond", detail: "responder con el borrador del provider" }] };
    });

    // ---- CHECK_PERMISSIONS (policy + autonomía; HITL si REQUIRE_HITL) ----
    const permission_result = await this.run_phase(
      "CHECK_PERMISSIONS",
      trace,
      { action: "agent.loop.respond" },
      async (): Promise<{ decision: PolicyDecision; approval_id?: string; dry_run?: boolean }> => {
        const principal = agent.as_principal();
        const decision = policy.evaluate({
          action: "agent.loop.respond",
          principal,
          org_id: ctx.org_id,
        });
        if (decision.verdict === "ALLOW") return { decision };
        if (decision.verdict === "DRY_RUN") return { decision, dry_run: true };
        if (decision.verdict === "REQUIRE_HITL") {
          const engine = this.runtime.get_component<ApprovalEngine>("approval_engine");
          const request = await engine.request({
            action: "agent.loop.respond",
            actor: principal?.subject ?? "agent",
            org_id: ctx.org_id,
            reason: "la política exige aprobación humana para responder",
            risk: "medium",
            evidence: {
              kind: "trace",
              payload: trace.to_summary(),
              created_at: new Date().toISOString(),
            },
          });
          const decided = await engine.wait(request.id, this.hitl_wait_ms);
          if (decided.status === "approved") {
            return { decision, approval_id: decided.id };
          }
          audit?.append({
            actor: principal?.subject ?? "agent",
            action: "agent.loop.respond",
            resource: ctx.execution_id,
            outcome: "deny",
            details: { reason: `HITL ${decided.status}`, approval_id: decided.id },
            correlation_id: ctx.correlation_id,
            org_id: ctx.org_id,
          });
          return { decision: { ...decision, verdict: "DENY", reason: `HITL ${decided.status}` }, approval_id: decided.id };
        }
        return { decision };
      },
    );

    // ---- EXECUTE ----
    const executed = await this.run_phase("EXECUTE", trace, { dry_run: permission_result.dry_run === true }, async () => {
      if (permission_result.decision.verdict === "DENY") {
        return {
          content: "[denied by policy] la política denegó responder",
          denied: true,
        };
      }
      if (permission_result.dry_run) {
        return { content: `[dry_run] ${draft.content}`, denied: false };
      }
      return { content: draft.content, denied: false };
    });

    // ---- OBSERVE ----
    await this.run_phase("OBSERVE", trace, undefined, async () => {
      const metrics = this.runtime.try_get_component<{ increment(name: string, by?: number): void }>("metrics");
      metrics?.increment("agent_loop.runs", 1);
      if (executed.denied) metrics?.increment("agent_loop.denied", 1);
      return { observed: true };
    });

    // ---- VALIDATE (evidencia: la respuesta es INFERENCE, jamás FACT) ----
    const validated = await this.run_phase("VALIDATE", trace, undefined, async () => {
      const content = executed.content.length > 0 ? executed.content : `[noop] ${normalized}`;
      return { content, is_fact: false };
    });

    // ---- RECORD (memoria org-scoped + auditoría doble) ----
    let memory_record_id: string | null = null;
    await this.run_phase("RECORD", trace, undefined, async () => {
      try {
        const record = await memory.write({
          org_id: ctx.org_id,
          agent_id: ctx.agent_id,
          domain: "session",
          user_id: "user",
          context_id: ctx.correlation_id,
          content: `Q: ${normalized} | A: ${validated.content}`,
          metadata: { provider: draft.provider, denied: executed.denied },
        });
        memory_record_id = record.id;
      } catch (error) {
        // La memoria NO debe tumbar la respuesta; se audita y continúa.
        audit?.append({
          actor: "agent_loop",
          action: "memory.write",
          resource: ctx.execution_id,
          outcome: "error",
          details: { error: error instanceof Error ? error.message : String(error) },
          correlation_id: ctx.correlation_id,
          org_id: ctx.org_id,
        });
      }
      audit?.append({
        actor: agent.as_principal()?.subject ?? "agent",
        action: "agent.loop.respond",
        resource: ctx.execution_id,
        outcome: executed.denied ? "deny" : "allow",
        details: { provider: draft.provider, dry_run: permission_result.dry_run === true },
        correlation_id: ctx.correlation_id,
        org_id: ctx.org_id,
      });
      const tamper = this.runtime.get_component<import("../audit/tamper_evident.ts").TamperEvidentAuditLog>("tamper_evident_audit");
      tamper?.append({
        kind: "agent_loop",
        execution_id: ctx.execution_id,
        org_id: ctx.org_id,
        denied: executed.denied,
      });
      return { memory_record_id };
    });

    // ---- RESPOND ----
    const response = await this.run_phase("RESPOND", trace, undefined, async (): Promise<AgentResponse> => {
      return {
        content: validated.content,
        execution_id: ctx.execution_id,
        correlation_id: ctx.correlation_id,
        metadata: {
          provider: draft.provider,
          model: draft.model ?? undefined,
          dry_run: permission_result.dry_run === true,
          denied: executed.denied,
          approval_id: permission_result.approval_id,
          memory_record_id: memory_record_id ?? undefined,
          phases_executed: trace.phases(),
        },
      };
    });

    return response;
  }
}
