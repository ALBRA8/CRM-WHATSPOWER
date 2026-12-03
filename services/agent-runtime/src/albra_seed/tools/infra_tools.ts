/**
 * Infra tools — herramientas de infraestructura de la semilla.
 * Todas LOW risk con dry-run soportado: echo, noop, timestamp, status, health.
 */

import { z } from "zod";

import type { ToolContract, ToolExecutionContext } from "./contract.ts";

export function create_echo_tool(): ToolContract {
  return {
    name: "echo",
    description: "Devuelve el mensaje recibido (tool de infraestructura).",
    permission: "tool.echo.execute",
    risk: "low",
    supports_dry_run: true,
    input_schema: z.object({ message: z.string().min(1).max(10000) }).strict(),
    async execute(input, _tool_ctx: ToolExecutionContext) {
      const parsed = input as { message: string };
      return { echoed: parsed.message };
    },
  };
}

export function create_noop_tool(): ToolContract {
  return {
    name: "noop",
    description: "No hace nada, devuelve ok (verificación de pipeline).",
    permission: "tool.noop.execute",
    risk: "low",
    supports_dry_run: true,
    input_schema: z.object({}).strict(),
    async execute() {
      return { ok: true };
    },
  };
}

export function create_timestamp_tool(): ToolContract {
  return {
    name: "timestamp",
    description: "Devuelve el timestamp ISO actual del runtime.",
    permission: "tool.timestamp.execute",
    risk: "low",
    supports_dry_run: true,
    input_schema: z.object({}).strict(),
    async execute() {
      return { iso: new Date().toISOString() };
    },
  };
}

export function create_status_tool(): ToolContract {
  return {
    name: "status",
    description: "Devuelve estado estático de la semilla (implementación/seed_version).",
    permission: "tool.status.execute",
    risk: "low",
    supports_dry_run: true,
    input_schema: z.object({}).strict(),
    async execute() {
      return { status: "operational", seed: "ALBRA_SEED_NODE_V1.0" };
    },
  };
}

export function create_health_tool(): ToolContract {
  return {
    name: "health",
    description: "Devuelve un heartbeat del agente.",
    permission: "tool.health.execute",
    risk: "low",
    supports_dry_run: true,
    input_schema: z.object({}).strict(),
    async execute() {
      return { healthy: true, at: new Date().toISOString() };
    },
  };
}

export function register_infra_tools(registry: { register(tool: ToolContract): void }): void {
  registry.register(create_echo_tool());
  registry.register(create_noop_tool());
  registry.register(create_timestamp_tool());
  registry.register(create_status_tool());
  registry.register(create_health_tool());
}

export const INFRA_TOOL_NAMES = ["echo", "noop", "timestamp", "status", "health"] as const;
