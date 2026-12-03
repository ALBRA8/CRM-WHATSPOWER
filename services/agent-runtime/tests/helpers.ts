/**
 * Helpers de tests: runtimes efímeros con SQLite temporal y clientes HTTP.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Runtime } from "../src/albra_seed/runtime/runtime.ts";
import { SeedConfig } from "../src/albra_seed/core/config.ts";
import { start_api_server } from "../src/albra_seed/api/server.ts";
import { Agent } from "../src/albra_seed/runtime/agent.ts";
import { create_default_identity } from "../src/albra_seed/core/identity.ts";

export function make_temp_dir(): string {
  return mkdtempSync(path.join(tmpdir(), "albra-test-"));
}

export interface TestRuntimeOptions {
  memory?: "memory" | "sqlite";
  approval_db?: boolean;
  environment?: "development" | "production";
  dev_token?: string;
}

export async function make_runtime(opts?: TestRuntimeOptions): Promise<Runtime> {
  const dir = make_temp_dir();
  const memory_db = opts?.memory === "sqlite" ? path.join(dir, "memory.sqlite3") : ":memory:";
  const approval_db_path = opts?.approval_db ? path.join(dir, "approvals.sqlite3") : null;
  const config = new SeedConfig({
    memory_db_path: memory_db,
    approval_db_path,
    environment: opts?.environment ?? "development",
    dev_token: opts?.dev_token ?? "test-token-XYZ",
  });
  const runtime = new Runtime(config);
  await runtime.startup();
  // Guarda el dir temporal para limpieza opcional.
  (runtime as unknown as { __test_dir?: string }).__test_dir = dir;
  return runtime;
}

export function cleanup_runtime(runtime: Runtime): void {
  const dir = (runtime as unknown as { __test_dir?: string }).__test_dir;
  if (dir) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

export function make_agent(runtime: Runtime, name = "test-agent"): Agent {
  return new Agent(create_default_identity(name), runtime);
}

export interface TestServer {
  base_url: string;
  port: number;
  stop: () => Promise<void>;
}

export async function start_test_server(
  runtime: Runtime,
  opts?: { install_dev_rules?: boolean },
): Promise<TestServer> {
  const listening = await start_api_server(runtime, {
    install_dev_rules: opts?.install_dev_rules ?? true,
    port: 0,
    host: "127.0.0.1",
  });
  return {
    base_url: `http://127.0.0.1:${listening.port}`,
    port: listening.port,
    stop: listening.stop,
  };
}

/** Llamada HTTP de prueba con bearer opcional. */
export async function api_call(
  base_url: string,
  method: string,
  path: string,
  opts?: { token?: string | null; body?: unknown; headers?: Record<string, string> },
): Promise<{ status: number; json: any; headers: Headers }> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(opts?.headers ?? {}) };
  if (opts?.token !== null) {
    headers["authorization"] = `Bearer ${opts?.token ?? "test-token-XYZ"}`;
  }
  const response = await fetch(`${base_url}${path}`, {
    method,
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json, headers: response.headers };
}
