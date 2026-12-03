/**
 * Router mínimo para node:http — patrones con `:param` (p. ej.
 * /api/v1/approvals/:id/decision). Sin dependencias.
 */

export type HttpHandler = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, params: Record<string, string>) => Promise<void> | void;

interface Route {
  method: string;
  segments: string[];
  handler: HttpHandler;
}

export class Router {
  private routes: Route[] = [];

  add(method: string, path: string, handler: HttpHandler): void {
    const segments = path.split("/").filter((s) => s.length > 0);
    this.routes.push({ method: method.toUpperCase(), segments, handler });
  }

  /**
   * Registra una ruta con PRECEDENCIA sobre las ya registradas (equivalente
   * al orden de resolución de FastAPI cuando la especialización monta su
   * propia versión de un endpoint). Mecanismo GENÉRICO: quien lo usa decide
   * la forma del wire; la semilla no conoce el dominio.
   */
  override(method: string, path: string, handler: HttpHandler): void {
    const segments = path.split("/").filter((s) => s.length > 0);
    this.routes.unshift({ method: method.toUpperCase(), segments, handler });
  }

  get(path: string, handler: HttpHandler): void {
    this.add("GET", path, handler);
  }

  post(path: string, handler: HttpHandler): void {
    this.add("POST", path, handler);
  }

  /** Empareja método+ruta; devuelve handler y params, o null. */
  match(method: string, pathname: string): { handler: HttpHandler; params: Record<string, string> } | null {
    const parts = pathname.split("/").filter((s) => s.length > 0);
    let method_matched = false;
    for (const route of this.routes) {
      if (route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < route.segments.length; i++) {
        const pattern = route.segments[i]!;
        const actual = parts[i]!;
        if (pattern.startsWith(":")) {
          params[pattern.slice(1)] = decodeURIComponent(actual);
        } else if (pattern !== actual) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      if (route.method !== method.toUpperCase()) {
        method_matched = true;
        continue;
      }
      return { handler: route.handler, params };
    }
    if (method_matched) {
      // Ruta existe pero método incorrecto -> señal de 405.
      return { handler: method_not_allowed_handler, params: {} };
    }
    return null;
  }
}

async function method_not_allowed_handler(
  _req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
): Promise<void> {
  send_error_405(res);
}

import { send_error } from "./http_utils.ts";

function send_error_405(res: import("node:http").ServerResponse): void {
  send_error(res, 405, "method_not_allowed", "método no permitido para esta ruta");
}
