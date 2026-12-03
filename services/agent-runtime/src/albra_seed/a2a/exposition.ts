/**
 * Helper de exposición A2A — construye un A2AServer completamente cableado
 * y el handler HTTP que lo expone vía JSON-RPC.
 *
 * Espejo Node de `albra_seed/a2a/exposition.py` + las rutas de
 * `api/routes/a2a.py` del Python (que en Node se exponen aquí porque
 * `api/server.ts` es un módulo compartido inmutable para este grupo).
 *
 * `build_a2a_server` compone A2AServer + HandoffManager + A2AAdapter +
 * A2ASecurityFilter en una sola llamada. NO arranca el runtime (es
 * responsabilidad del caller).
 *
 * `create_a2a_http_handler` produce un handler de node:http con la misma
 * semántica de las rutas FastAPI del Python:
 *   * GET  /.well-known/agent-card.json — descubrimiento (404 sin server)
 *   * POST /a2a/v1/ — JSON-RPC 2.0 (message/send, tasks/get, tasks/cancel)
 *     * body sin jsonrpc="2.0" → HTTP 400
 *     * método desconocido → error JSON-RPC -32601
 *     * id ausente / tarea no encontrada → error JSON-RPC -32602
 *     * server no configurado → HTTP 404 (ruta no montada)
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import type { A2AAgentIdentity } from "./card.ts";
import type { A2ARuntimeLike } from "./observers.ts";
import { agent_card_to_wire, make_jsonrpc_response, task_status_to_wire, task_to_wire, wire_to_message } from "./wire.ts";
import { create_a2a_task } from "./contract.ts";
import { A2AServer } from "./server.ts";
import type { HandoffHandlerFn } from "./server.ts";
import { HandoffManager } from "../handoff/manager.ts";
import type { HandoffManager as HandoffManagerType } from "../handoff/manager.ts";

/**
 * Construye un A2AServer completamente cableado.
 *
 * @param runtime Runtime de la semilla (el servidor lee de él audit /
 *   provenance / evidence / seguridad de forma perezosa).
 * @param opts.identity Identidad del agente expuesta vía la agent card.
 * @param opts.endpoint Override opcional del campo `url` de la agent card;
 *   default `identity.endpoint`. Queda como atributo público `endpoint`
 *   del servidor para la ruta well-known.
 * @param opts.handler Handler de handoff opcional; si es null se usa el
 *   handler de eco por defecto (CORE_ONLY-safe).
 * @param opts.handoff_manager HandoffManager pre-construido opcional; si
 *   es null se construye uno nuevo.
 */
export function build_a2a_server(
  runtime: A2ARuntimeLike,
  opts: {
    identity: A2AAgentIdentity;
    endpoint?: string | null;
    handler?: HandoffHandlerFn | null;
    handoff_manager?: HandoffManagerType | null;
  },
): A2AServer {
  const mgr = opts.handoff_manager ?? new HandoffManager();
  const server = new A2AServer(runtime, {
    identity: opts.identity,
    handoff_manager: mgr,
    handler: opts.handler ?? null,
  });
  // Expone el endpoint público como atributo para que la ruta well-known
  // (y los callers) puedan leerlo sin inspeccionar el manifest.
  server.endpoint = opts.endpoint ?? opts.identity.endpoint ?? null;
  return server;
}

// ---------------------------------------------------------------------
// Handler HTTP (espejo de api/routes/a2a.py)
// ---------------------------------------------------------------------

// Códigos de error JSON-RPC (per spec).
const ERR_PARSE_ERROR = -32700;
const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INVALID_PARAMS = -32602;

/** Handler HTTP A2A: (req, res) => void; compatible con node:http. */
export type A2AHttpHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void> | void;

/** Extrae el bearer token del header Authorization (espejo de la ruta Python). */
function extract_bearer_token(authorization: string | undefined): string | null {
  if (!authorization) return null;
  if (authorization.startsWith("Bearer ")) {
    return authorization.slice("Bearer ".length).trim();
  }
  return authorization.trim();
}

function send_json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function read_body(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Construye el handler HTTP que expone el A2AServer (o null para simular
 * rutas no montadas) con la semántica de las rutas FastAPI del Python.
 */
export function create_a2a_http_handler(server: A2AServer | null): A2AHttpHandler {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = req.url ?? "";
    const method = (req.method ?? "GET").toUpperCase();
    const token = extract_bearer_token(req.headers.authorization);

    // ---- Descubrimiento well-known --------------------------------
    if (method === "GET" && url === "/.well-known/agent-card.json") {
      if (server === null) {
        return send_json(res, 404, { detail: "A2A server not configured" });
      }
      return send_json(res, 200, agent_card_to_wire(server.get_agent_card()));
    }

    // ---- JSON-RPC ---------------------------------------------------
    if (method === "POST" && url === "/a2a/v1/") {
      if (server === null) {
        // Espejo de "ruta no montada" cuando no hay A2A server.
        return send_json(res, 404, { detail: "A2A server not configured" });
      }
      let body: unknown;
      try {
        body = JSON.parse(await read_body(req));
      } catch (exc) {
        return send_json(
          res,
          200,
          make_jsonrpc_response(
            null,
            { code: ERR_PARSE_ERROR, message: `parse error: ${exc}` },
            null,
          ),
        );
      }
      if (
        typeof body !== "object" ||
        body === null ||
        (body as Record<string, unknown>).jsonrpc !== "2.0"
      ) {
        return send_json(res, 400, {
          detail: "Not a JSON-RPC 2.0 request (missing jsonrpc='2.0')",
        });
      }
      const rpc = body as Record<string, unknown>;
      const rpc_method = typeof rpc.method === "string" ? rpc.method : "";
      const params =
        (typeof rpc.params === "object" && rpc.params !== null
          ? rpc.params
          : {}) as Record<string, unknown>;
      const req_id = (rpc.id ?? null) as string | number | null;

      if (rpc_method === "message/send") {
        const message = wire_to_message(
          (params.message ?? {}) as Record<string, unknown>,
        );
        const metadata = {
          ...((typeof params.metadata === "object" && params.metadata !== null
            ? params.metadata
            : {}) as Record<string, unknown>),
        };
        const session_id = params.sessionId;
        if (typeof session_id === "string" && session_id) {
          metadata.session_id = session_id;
        }
        const task = create_a2a_task({ state: "submitted", message, metadata });
        const result = await server.receive(task, { token });
        return send_json(
          res,
          200,
          make_jsonrpc_response(task_to_wire(result), null, req_id),
        );
      }

      if (rpc_method === "tasks/get") {
        const task_id = params.id;
        if (!task_id) {
          return send_json(
            res,
            200,
            make_jsonrpc_response(null, { code: ERR_INVALID_PARAMS, message: "missing 'id'" }, req_id),
          );
        }
        const status = await server.get_status(String(task_id), { token });
        if (status === null) {
          return send_json(
            res,
            200,
            make_jsonrpc_response(
              null,
              { code: ERR_INVALID_PARAMS, message: `task not found: ${task_id}` },
              req_id,
            ),
          );
        }
        return send_json(
          res,
          200,
          make_jsonrpc_response(task_status_to_wire(status), null, req_id),
        );
      }

      if (rpc_method === "tasks/cancel") {
        const task_id = params.id;
        if (!task_id) {
          return send_json(
            res,
            200,
            make_jsonrpc_response(null, { code: ERR_INVALID_PARAMS, message: "missing 'id'" }, req_id),
          );
        }
        const cancelled = await server.cancel(String(task_id), { token });
        if (cancelled === null) {
          return send_json(
            res,
            200,
            make_jsonrpc_response(
              null,
              { code: ERR_INVALID_PARAMS, message: `task not found: ${task_id}` },
              req_id,
            ),
          );
        }
        return send_json(
          res,
          200,
          make_jsonrpc_response(task_to_wire(cancelled), null, req_id),
        );
      }

      // Método desconocido.
      return send_json(
        res,
        200,
        make_jsonrpc_response(
          null,
          { code: ERR_METHOD_NOT_FOUND, message: `method not found: ${rpc_method}` },
          req_id,
        ),
      );
    }

    // Rutas no expuestas → 404 (equivalente a FastAPI sin la ruta).
    return send_json(res, 404, { detail: "not found" });
  };
}
