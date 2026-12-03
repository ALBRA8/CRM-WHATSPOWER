/**
 * Helpers de los tests a2a: runtime ligero, componentes de observabilidad,
 * autenticador de token estático y servidor HTTP efímero.
 *
 * Espejo de los helpers/fixtures de tests/a2a/*.py del Python, replicados
 * aquí como objetos en el propio paquete de tests (sin cargar archivos del
 * repo Python).
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { AuditLog } from "../../src/albra_seed/audit/normal.ts";
import type { Principal } from "../../src/albra_seed/core/types.ts";
import { EvidenceManager } from "../../src/albra_seed/evidence/manager.ts";
import type { A2AHttpHandler } from "../../src/albra_seed/a2a/exposition.ts";
import type { A2ARuntimeLike } from "../../src/albra_seed/a2a/observers.ts";
import type { A2ATask } from "../../src/albra_seed/a2a/contract.ts";
import type { A2AServer } from "../../src/albra_seed/a2a/server.ts";

// -------------------------------------------------------------------
// Runtime ligero (equivalente a Runtime(SeedConfig()) + register de Python)
// -------------------------------------------------------------------

export class FakeRuntime implements A2ARuntimeLike {
  private components = new Map<string, unknown>();

  register(name: string, component: unknown): void {
    this.components.set(name, component);
  }

  get_component<T = unknown>(name: string): T | null {
    return (this.components.get(name) as T | undefined) ?? null;
  }
}

/** Tracker de provenance fake con las firmas que consumen los observers. */
export class FakeProvenanceTracker {
  inputs: Array<Record<string, unknown>> = [];
  outputs: Array<Record<string, unknown>> = [];

  track_input(entry: Record<string, unknown>): void {
    this.inputs.push(entry);
  }

  track_output(entry: Record<string, unknown>): void {
    this.outputs.push(entry);
  }
}

/** Componentes de observabilidad del CORE_ONLY (audit + provenance + evidence). */
export interface CoreComponents {
  audit: AuditLog;
  provenance: FakeProvenanceTracker;
  evidence: EvidenceManager;
}

/** Construye el runtime con audit / provenance / evidence registrados. */
export function make_core_runtime(): { runtime: FakeRuntime; components: CoreComponents } {
  const runtime = new FakeRuntime();
  const components: CoreComponents = {
    audit: new AuditLog(),
    provenance: new FakeProvenanceTracker(),
    evidence: new EvidenceManager(),
  };
  runtime.register("audit_logger", components.audit);
  runtime.register("provenance_tracker", components.provenance);
  runtime.register("evidence_collector", components.evidence);
  return { runtime, components };
}

// -------------------------------------------------------------------
// Autenticador de token estático (espejo de StaticTokenAuthenticator)
// -------------------------------------------------------------------

export const VALID_TOKEN = "PERIMETER-TEST-TOKEN-9f3e7c1d-DO-NOT-LEAK";
export const BAD_TOKEN = "wrong-token-shall-not-pass";
export const PRINCIPAL: Principal = {
  subject: "perimeter-test-client",
  roles: ["a2a.client"],
  org_id: null,
};

export class StaticTokenAuthenticator {
  readonly name = "static-token";
  private readonly valid_token: string;
  private readonly principal: Principal;

  constructor(valid_token: string, principal: Principal) {
    this.valid_token = valid_token;
    this.principal = principal;
  }

  async verify(token: string | null): Promise<Principal | null> {
    if (token === this.valid_token) return { ...this.principal };
    return null;
  }
}

// -------------------------------------------------------------------
// Servidor HTTP efímero (espejo de httpx.ASGITransport / TestClient)
// -------------------------------------------------------------------

export interface HttpTestServer {
  base_url: string;
  close(): Promise<void>;
}

/** Levanta un server node:http real en puerto efímero con el handler dado. */
export function start_http_server(handler: A2AHttpHandler): Promise<HttpTestServer> {
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handler(req, res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        base_url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((resolve_close, reject_close) => {
            server.close((err) => (err ? reject_close(err) : resolve_close()));
          }),
      });
    });
  });
}

// -------------------------------------------------------------------
// Clientes JSON-RPC sobre el servidor efímero
// -------------------------------------------------------------------

export interface RpcResponse {
  status: number;
  body: Record<string, unknown>;
}

/** POSTea un envelope JSON-RPC a /a2a/v1/ y devuelve status + body. */
export async function send_rpc(
  base_url: string,
  method: string,
  params: Record<string, unknown>,
  req_id: string | number = 1,
  token: string | null = null,
): Promise<RpcResponse> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`${base_url}/a2a/v1/`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: req_id }),
  });
  return { status: resp.status, body: (await resp.json()) as Record<string, unknown> };
}

/** GET /.well-known/agent-card.json y devuelve status + body. */
export async function get_well_known(base_url: string): Promise<RpcResponse> {
  const resp = await fetch(`${base_url}/.well-known/agent-card.json`);
  return { status: resp.status, body: (await resp.json()) as Record<string, unknown> };
}

/** POST crudo con body arbitrario (para tests de JSON malformado). */
export async function post_raw(
  base_url: string,
  body: unknown,
  token: string | null = null,
): Promise<RpcResponse> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`${base_url}/a2a/v1/`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  let parsed: Record<string, unknown> = {};
  try {
    parsed = (await resp.json()) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  return { status: resp.status, body: parsed };
}

/** Mensaje en formato wire (espejo de _wire_msg). */
export function wire_msg(text: string, role = "user"): Record<string, unknown> {
  return {
    role,
    parts: [{ type: "text", text }],
    messageId: `msg-${text.slice(0, 8)}`,
  };
}

/** Helper: envía una tarea vía JSON-RPC y devuelve su task_id. */
export async function send_task_via_http(
  base_url: string,
  text = "hello-perimeter",
  token: string | null = VALID_TOKEN,
): Promise<string> {
  const r = await send_rpc(base_url, "message/send", { message: wire_msg(text) }, 1, token);
  expect_ok(r.status, 200);
  const result = r.body.result as Record<string, unknown> | undefined;
  if (!result) throw new Error(`send failed: ${JSON.stringify(r.body)}`);
  return String(result.id);
}

function expect_ok(actual: number, expected: number): void {
  if (actual !== expected) {
    throw new Error(`expected HTTP ${expected}, got ${actual}`);
  }
}

// -------------------------------------------------------------------
// Inyección en el store interno del server (espejo de server._tasks[...] = t)
// -------------------------------------------------------------------

export function inject_task(server: A2AServer, task: A2ATask): void {
  (server as unknown as { _tasks: Map<string, A2ATask> })._tasks.set(task.task_id, task);
}
