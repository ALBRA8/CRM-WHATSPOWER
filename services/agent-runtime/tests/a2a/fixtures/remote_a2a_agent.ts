/**
 * Fixture: agente A2A 1.0 de referencia para tests de interoperabilidad.
 *
 * Espejo Node de `tests/a2a/fixtures/remote_a2a_agent.py` (FastAPI →
 * node:http puro). Habla JSON-RPC 2.0 crudo sobre HTTP — NO usa clases
 * A2A de la semilla. Valida que HTTPTransport + A2AClient interoperan
 * con un agente genérico conforme a A2A 1.0.
 *
 * Reglas de diseño (contrato A2A-GAP-B):
 *   * SIN conocimiento de dominio — sólo eco de la entrada con el
 *     prefijo "remote:".
 *   * SIN imports de albra_seed — sólo builtins de Node.
 *   * Store de tareas en-proceso (Map) para verificar transiciones de
 *     estado entre llamadas.
 *   * Métodos del spec A2A 1.0: message/send, tasks/get, tasks/cancel.
 *   * Descubrimiento en GET /.well-known/agent-card.json para que
 *     HTTPTransport.discover() pueda leer la card.
 *
 * El endpoint JSON-RPC vive en POST / para que la URL pasada a
 * HTTPTransport sea la raíz del servidor (el transporte postea el
 * envelope JSON-RPC directo a la URL objetivo).
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";

/** Dict wire genérico (las formas A2A 1.0 se manejan como JSON crudo). */
type WireRecord = Record<string, unknown>;

export interface RemoteA2AAgentOptions {
  /** Nombre anunciado en la agent card. */
  name?: string;
  /** Endpoint anunciado en el campo `url` de la card (verbatim). */
  endpoint?: string;
}

export interface RemoteA2AAgent {
  base_url: string;
  port: number;
  /** Store de tareas en-proceso (inspección / inyección desde tests). */
  tasks: Map<string, WireRecord>;
  stop: () => Promise<void>;
}

/** UTC ahora en ISO-8601 (espejo de _now_iso). */
function now_iso(): string {
  return new Date().toISOString();
}

function read_body(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send_json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/** Agent card en wire format A2A 1.0 (espejo del handler get_card). */
function agent_card(name: string, endpoint: string): WireRecord {
  return {
    name,
    description: "Reference A2A 1.0 agent for interop testing",
    version: "1.0.0",
    url: endpoint,
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
    },
    defaultInputModes: ["text"],
    defaultOutputModes: ["text"],
    skills: [
      {
        id: "echo",
        name: "echo",
        description: "Echoes input prefixed with 'remote:'",
        tags: ["test"],
        inputModes: ["text"],
        outputModes: ["text"],
      },
    ],
    securitySchemes: {},
    security: [],
    provider: { organization: "TestFixture" },
  };
}

/** Extrae el bearer token (aceptado, NO enforced — fixture de referencia). */
function bearer_token(authorization: string | undefined): string | null {
  if (!authorization) return null;
  if (authorization.startsWith("Bearer ")) {
    return authorization.slice("Bearer ".length).trim();
  }
  return authorization.trim();
}

/** Despacho JSON-RPC 2.0 (espejo 1:1 del handler jsonrpc del Python). */
function dispatch_jsonrpc(
  tasks: Map<string, WireRecord>,
  body: WireRecord,
  token: string | null,
): { status: number; payload: WireRecord } {
  const method = typeof body.method === "string" ? body.method : "";
  const params = (typeof body.params === "object" && body.params !== null ? body.params : {}) as WireRecord;
  const req_id = (body.id ?? null) as string | number | null;

  // ---------------------------------------------------------------
  // message/send — crea la tarea, eco con prefijo "remote:", COMPLETED.
  // El header Authorization se captura (no enforced) y se refleja en
  // metadata.remote_received_token para verificar propagación.
  // ---------------------------------------------------------------
  if (method === "message/send") {
    const msg = (params.message ?? {}) as WireRecord;
    const task_id = randomUUID();
    const parts = Array.isArray(msg.parts) ? (msg.parts as unknown[]) : [];
    let text = "";
    if (parts.length > 0 && typeof parts[0] === "object" && parts[0] !== null) {
      text = String((parts[0] as WireRecord).text ?? "");
    }
    const metadata: WireRecord = {
      ...((typeof params.metadata === "object" && params.metadata !== null ? params.metadata : {}) as WireRecord),
    };
    const session_id = params.sessionId;
    if (typeof session_id === "string" && session_id) metadata.session_id = session_id;
    if (token) metadata.remote_received_token = true;
    // Espejo del pop("session_id"): sube a sessionId y sale de metadata.
    const stored_session_id = (metadata.session_id as string | undefined) ?? null;
    delete metadata.session_id;
    const task: WireRecord = {
      id: task_id,
      sessionId: stored_session_id,
      status: { state: "completed", timestamp: now_iso(), message: msg },
      message: msg,
      artifacts: [
        {
          name: "result",
          description: "echoed response from remote agent",
          parts: [{ type: "text", text: `remote: ${text}` }],
          artifactId: `art-${task_id}`,
        },
      ],
      metadata: { ...metadata, remote_handled: true },
    };
    tasks.set(task_id, task);
    return { status: 200, payload: { jsonrpc: "2.0", result: task, id: req_id } };
  }

  // ---------------------------------------------------------------
  // tasks/get — snapshot de estado (id + status + artifacts).
  // ---------------------------------------------------------------
  if (method === "tasks/get") {
    const task_id = params.id;
    const stored = task_id !== null && task_id !== undefined ? (tasks.get(String(task_id)) ?? null) : null;
    if (stored === null) {
      return {
        status: 200,
        payload: {
          jsonrpc: "2.0",
          error: { code: -32602, message: `task not found: ${String(task_id)}` },
          id: req_id,
        },
      };
    }
    return {
      status: 200,
      payload: {
        jsonrpc: "2.0",
        result: {
          id: stored.id,
          status: stored.status,
          artifacts: (stored.artifacts as unknown[] | undefined) ?? [],
        },
        id: req_id,
      },
    };
  }

  // ---------------------------------------------------------------
  // tasks/cancel — marca CANCELED (terminal).
  // ---------------------------------------------------------------
  if (method === "tasks/cancel") {
    const task_id = params.id;
    const stored = task_id !== null && task_id !== undefined ? (tasks.get(String(task_id)) ?? null) : null;
    if (stored === null) {
      return {
        status: 200,
        payload: {
          jsonrpc: "2.0",
          error: { code: -32602, message: `task not found: ${String(task_id)}` },
          id: req_id,
        },
      };
    }
    stored.status = {
      state: "canceled",
      timestamp: now_iso(),
      message: (stored.message as WireRecord | undefined) ?? null,
    };
    return { status: 200, payload: { jsonrpc: "2.0", result: stored, id: req_id } };
  }

  // ---------------------------------------------------------------
  // Método desconocido → -32601.
  // ---------------------------------------------------------------
  return {
    status: 200,
    payload: {
      jsonrpc: "2.0",
      error: { code: -32601, message: `method not found: ${method}` },
      id: req_id,
    },
  };
}

/**
 * Levanta el agente remoto de referencia en un puerto efímero REAL
 * (espejo de build_remote_a2a_agent_app; FastAPI → node:http).
 *
 * Rutas:
 *   * GET  /.well-known/agent-card.json — descubrimiento.
 *   * POST /                            — despacho JSON-RPC 2.0.
 *   * GET  /__tasks                     — debug: store de tareas.
 *   * GET  /__tasks/{task_id}           — debug: tarea por id (404 si no).
 */
export async function build_remote_a2a_agent(
  opts: RemoteA2AAgentOptions = {},
): Promise<RemoteA2AAgent> {
  const name = opts.name ?? "remote-agent";
  const endpoint = opts.endpoint ?? "http://remote-test";
  // Store en-proceso, keyeado por task_id → tarea wire.
  const tasks = new Map<string, WireRecord>();

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      try {
        const url = req.url ?? "/";
        const method = (req.method ?? "GET").toUpperCase();

        // Descubrimiento — card well-known A2A 1.0.
        if (method === "GET" && url === "/.well-known/agent-card.json") {
          return send_json(res, 200, agent_card(name, endpoint));
        }

        // Debug — introspección (NO es parte del spec A2A; sólo tests).
        if (method === "GET" && url === "/__tasks") {
          return send_json(res, 200, { tasks: [...tasks.values()] });
        }
        if (method === "GET" && url.startsWith("/__tasks/")) {
          const task_id = decodeURIComponent(url.slice("/__tasks/".length));
          const stored = tasks.get(task_id);
          if (stored === undefined) {
            return send_json(res, 404, { detail: "task not found" });
          }
          return send_json(res, 200, stored);
        }

        // JSON-RPC 2.0.
        if (method === "POST" && url === "/") {
          const token = bearer_token(req.headers.authorization);
          let body: unknown;
          try {
            body = JSON.parse(await read_body(req));
          } catch (exc) {
            return send_json(res, 400, { detail: `invalid JSON body: ${String(exc)}` });
          }
          if (typeof body !== "object" || body === null || (body as WireRecord).jsonrpc !== "2.0") {
            return send_json(res, 400, { detail: "Not a JSON-RPC 2.0 request (missing jsonrpc='2.0')" });
          }
          const out = dispatch_jsonrpc(tasks, body as WireRecord, token);
          return send_json(res, out.status, out.payload);
        }

        return send_json(res, 404, { detail: "not found" });
      } catch (exc) {
        // El fixture jamás debe colgar el server de test.
        try {
          send_json(res, 500, { detail: `fixture error: ${String(exc)}` });
        } catch {
          /* socket ya cerrado */
        }
      }
    })();
  });

  return await new Promise<RemoteA2AAgent>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        base_url: `http://127.0.0.1:${port}`,
        port,
        tasks,
        stop: () =>
          new Promise<void>((resolve_stop, reject_stop) => {
            server.close((err) => (err ? reject_stop(err) : resolve_stop()));
          }),
      });
    });
  });
}
