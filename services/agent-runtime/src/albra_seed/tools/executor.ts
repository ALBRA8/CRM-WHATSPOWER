/**
 * ToolExecutor — ejecución de tools con policy + dry-run + auditoría.
 *
 * Flujo: tool existe -> policy evaluate (tool.<name>.execute) -> ALLOW
 * ejecuta; REQUIRE_HITL lanza ApprovalRequiredError; DRY_RUN simula;
 * DENY lanza FirewallDeniedError. Default deny: una tool sin regla de
 * política no se ejecuta (las infra tools de la semilla registran sus reglas
 * en el bootstrap de desarrollo).
 */

import type { RunContext } from "../core/types.ts";
import { FirewallDeniedError, ApprovalRequiredError, NotFoundError, ContractViolationError } from "../core/errors.ts";
import type { PolicyEngine } from "../policy/engine.ts";
import type { AuditLog } from "../audit/normal.ts";
import type { ToolContract, ToolExecutionContext } from "./contract.ts";
import type { ToolRegistry } from "./registry.ts";
import { DryRunExecutor } from "./dry_run.ts";

export interface ToolExecutorOptions {
  registry: ToolRegistry;
  policy_engine: PolicyEngine;
  audit?: AuditLog | null;
}

export interface ToolExecuteInput {
  name: string;
  input: unknown;
  ctx: RunContext;
  principal?: { subject: string; permissions: string[] };
  dry_run?: boolean;
}

export class ToolExecutor {
  readonly registry: ToolRegistry;
  private readonly policy_engine: PolicyEngine;
  private readonly audit: AuditLog | null;
  private readonly dry_runner = new DryRunExecutor();

  constructor(opts: ToolExecutorOptions) {
    this.registry = opts.registry;
    this.policy_engine = opts.policy_engine;
    this.audit = opts.audit ?? null;
  }

  async execute(input: ToolExecuteInput): Promise<unknown> {
    const tool = this.registry.get(input.name);
    if (!tool) {
      throw new NotFoundError(`tool no registrada: ${input.name}`, { tool: input.name });
    }

    const permission = tool.permission;
    const action = `tool.${input.name}.execute`;
    const principal = input.principal ?? { subject: "agent", permissions: ["*"] };
    const decision = this.policy_engine.evaluate({
      action,
      principal: { subject: principal.subject, roles: [], permissions: principal.permissions },
      org_id: input.ctx.org_id,
    });

    const audit_outcome = decision.verdict === "ALLOW" ? "allow" : "deny";
    this.audit?.append({
      actor: principal.subject,
      action,
      resource: input.name,
      outcome: audit_outcome,
      details: { verdict: decision.verdict, rule_id: decision.rule_id, dry_run: input.dry_run === true },
      correlation_id: input.ctx.correlation_id,
      org_id: input.ctx.org_id,
    });

    if (decision.verdict === "DENY") {
      throw new FirewallDeniedError(`tool ${input.name} denegada: ${decision.reason}`);
    }
    if (decision.verdict === "REQUIRE_HITL") {
      // El llamador (loop/bridge) crea la aprobación; aquí solo señalamos.
      throw new ApprovalRequiredError("pending", `tool ${input.name} requiere HITL`);
    }

    const tool_ctx: ToolExecutionContext = {
      ctx: input.ctx,
      principal,
      dry_run: input.dry_run === true || decision.verdict === "DRY_RUN",
    };

    const parsed = tool.input_schema.safeParse(input.input);
    if (!parsed.success) {
      throw new ContractViolationError(`input inválido para tool ${input.name}`, {
        issues: parsed.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
      });
    }

    if (tool_ctx.dry_run && !tool.supports_dry_run) {
      return {
        dry_run: true,
        tool: tool.name,
        would_execute: parsed.data,
        verdict: "simulated_no_side_effect",
      };
    }
    if (tool_ctx.dry_run) {
      return this.dry_runner.simulate(tool, input.input, tool_ctx);
    }
    return tool.execute(input.input, tool_ctx);
  }

  /** Lista para la API/CLI. */
  describe_tools(): { name: string; description: string; permission: string; risk: string }[] {
    return this.registry.list().map((t: ToolContract) => ({
      name: t.name,
      description: t.description,
      permission: t.permission,
      risk: t.risk,
    }));
  }
}
