/**
 * Agent — la cara pública del agente sobre el runtime.
 *
 * - run(): crea RunContext y delega en ExecutionRunner (traza + auditoría).
 * - resolve_direct_provider(): birth contract §6 — si la app registró un
 *   provider explícito, ESE responde (primacía del registro del llamador).
 * - as_principal(): principal del agente para el PolicyEngine.
 *
 * Nota de grafo de imports: los imports de runtime/loop son SOLO de tipo
 * (se borran en runtime), así que aquí no hay ciclo de valor.
 */

import { AutonomyProfile } from "../autonomy/profile.ts";
import { ContextManager } from "../context/manager.ts";
import { ExecutionRunner } from "../execution/runner.ts";
import type { AgentIdentity } from "../core/identity.ts";
import type { AgentResponse, Principal, RunContext } from "../core/types.ts";
import type { LLMProvider } from "../providers/base.ts";
import type { ExecutionTrace } from "../execution/trace.ts";
import type { AgentLoop } from "./loop.ts";
import type { Runtime } from "./runtime.ts";

export interface AgentRunOptions {
  org_id?: string;
  parent_execution_id?: string | null;
  inputs?: Record<string, unknown>;
}

/** Permisos por defecto del agente semilla (infra tools low-risk). */
export const DEFAULT_AGENT_PERMISSIONS = [
  "tool.echo.execute",
  "tool.noop.execute",
  "tool.timestamp.execute",
  "tool.status.execute",
  "tool.health.execute",
] as const;

export class Agent {
  readonly identity: AgentIdentity;
  readonly runtime: Runtime;
  autonomy_profile: AutonomyProfile;
  permissions: string[];

  constructor(
    identity: AgentIdentity,
    runtime: Runtime,
    opts?: {
      autonomy_profile?: AutonomyProfile;
      permissions?: string[];
    },
  ) {
    this.identity = identity;
    this.runtime = runtime;
    this.permissions = opts?.permissions ?? [...DEFAULT_AGENT_PERMISSIONS];
    // Autonomía por defecto L1_ANSWER (responde, no ejecuta riesgo solo).
    this.autonomy_profile = opts?.autonomy_profile ?? new AutonomyProfile(1, this.permissions);
  }

  /** Principal para el PolicyEngine (rol "agent" de la semilla). */
  as_principal(): Principal {
    return {
      subject: `agent:${this.identity.name}`,
      roles: ["agent"],
      org_id: null,
      token_kind: "dev",
    };
  }

  /** Birth contract §6: proveedor registrado DIRECTAMENTE (primacía). */
  resolve_direct_provider(): LLMProvider | null {
    const registered = this.runtime.direct_registered_providers();
    if (registered.length === 0) return null;
    const preferred = this.identity.providers[0];
    if (preferred) {
      const match = registered.find((p) => p.name === preferred);
      if (match) return match;
    }
    return registered[0] ?? null;
  }

  /** Corre el loop universal; la traza queda en el ExecutionRunner. */
  async run(task: string, opts?: AgentRunOptions): Promise<AgentResponse> {
    const context_manager = this.runtime.get_component<ContextManager>("context_manager");
    const ctx = context_manager.create_context(task, {
      org_id: opts?.org_id ?? "",
      agent_id: this.identity.name,
      parent_execution_id: opts?.parent_execution_id ?? null,
      inputs: opts?.inputs,
    });
    const runner = this.runtime.get_component<ExecutionRunner>("execution_runner");
    return runner.run(this, ctx);
  }

  /** Punto de entrada usado por ExecutionRunner (loop dentro del frame de correlación). */
  async run_with_loop(ctx: RunContext, trace: ExecutionTrace): Promise<AgentResponse> {
    const loop = this.runtime.get_component<AgentLoop>("agent_loop");
    const context_manager = this.runtime.get_component<ContextManager>("context_manager");
    return context_manager.run_in_context(ctx, () => loop.run(ctx.task, ctx, this, trace));
  }
}
