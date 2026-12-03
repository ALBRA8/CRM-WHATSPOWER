/**
 * ToolContract — contrato de tools (distintos de los LLM providers).
 * Toda tool declara su riesgo y su permiso; sin permiso, no se ejecuta.
 */

import type { ZodType } from "zod";

import type { RunContext } from "../core/types.ts";

export type ToolRisk = "low" | "medium" | "high";

export interface ToolExecutionContext {
  ctx: RunContext;
  principal?: { subject: string; permissions: string[] };
  dry_run?: boolean;
}

export interface ToolContract {
  name: string;
  description: string;
  permission: string;
  risk: ToolRisk;
  supports_dry_run: boolean;
  input_schema: ZodType<unknown>;
  execute(input: unknown, tool_ctx: ToolExecutionContext): Promise<unknown>;
}
