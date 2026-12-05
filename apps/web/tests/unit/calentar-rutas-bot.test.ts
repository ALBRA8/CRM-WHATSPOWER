import { describe, expect, it } from "vitest";
import type { IncomingMessage, ServerResponse } from "node:http";
import http from "node:http";
import net from "node:net";
import {
  CALIENTE_TIMEOUT_POR_RUTA_MS,
  MEMORIA_CRM_DEV_DEFAULT_MB,
  RUTAS_BOT_TURNO,
  calentarRutasBot,
  nodoOptionsCrmDev,
} from "../../../../scripts/calentar-rutas-bot.mjs";

/**
 * TAREA 2026-12-05 A — prueba del helper de calentamiento de las rutas bot
 * del arranque del ecosistema (scripts/calentar-rutas-bot.mjs).
 *
 * Lo que el encargo pide probar:
 *  - URLs y cabeceras correctas: GET a las 4 rutas del turno con `x-api-key`.
 *  - Tolerante a respuestas de error: 401/409/422/500 TAMBIÉN dejan la ruta
 *    compilada (la autenticación corre dentro del handler, no hay middleware
 *    delante) — el helper no falla por el código de respuesta.
 *  - Tolerante a una ruta que no responde (timeout): el calentamiento sigue
 *    con las demás y el arranque no se rompe.
 *
 * Servidor HTTP local (node:http, sin red externa): graba método, ruta y
 * cabecera de cada petición que llega.
 */

interface PeticionGrabada {
  metodo: string;
  ruta: string;
  apiKey: string | undefined;
}

function levantarServidor(
  handler: (req: IncomingMessage, res: ServerResponse, url: URL, indice: number) => void,
): Promise<{ url: string; peticiones: PeticionGrabada[]; cerrar: () => Promise<void> }> {
  return new Promise((resolve) => {
    const peticiones: PeticionGrabada[] = [];
    const servidor = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const indice = peticiones.length;
      peticiones.push({
        metodo: req.method ?? "GET",
        ruta: url.pathname + url.search,
        apiKey:
          typeof req.headers["x-api-key"] === "string"
            ? req.headers["x-api-key"]
            : undefined,
      });
      handler(req, res, url, indice);
    });
    servidor.listen(0, "127.0.0.1", () => {
      const direccion = servidor.address() as net.AddressInfo;
      resolve({
        url: `http://127.0.0.1:${direccion.port}`,
        peticiones,
        cerrar: () =>
          new Promise<void>((ok) => {
            servidor.close(() => ok());
          }),
      });
    });
  });
}

describe("calentarRutasBot (arranque del ecosistema, TAREA 2026-12-05 A)", () => {
  it("golpea las rutas del turno en orden, con GET y x-api-key", async () => {
    const servidor = await levantarServidor((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ organizationId: "org_calentamiento" }));
    });
    try {
      const resultado = await calentarRutasBot({
        baseUrl: servidor.url,
        botApiKey: "llave-de-prueba-0001",
        timeoutPorRutaMs: 5_000,
      });
      expect(servidor.peticiones).toHaveLength(RUTAS_BOT_TURNO.length);
      servidor.peticiones.forEach((p, i) => {
        expect(p.metodo).toBe("GET");
        expect(p.ruta).toBe(RUTAS_BOT_TURNO[i]);
        expect(p.apiKey).toBe("llave-de-prueba-0001");
      });
      // La ruta de contexto del turno mantiene la forma que usa 2B (waIdentity).
      const contexto = servidor.peticiones.find((p) =>
        p.ruta.startsWith("/api/bot/context"),
      );
      expect(contexto?.ruta).toContain("waIdentity=");
      expect(resultado.total).toBe(RUTAS_BOT_TURNO.length);
      expect(resultado.calientes).toBe(RUTAS_BOT_TURNO.length);
      expect(resultado.duracionMs).toBeGreaterThanOrEqual(0);
    } finally {
      await servidor.cerrar();
    }
  });

  it("tolera respuestas de error: 401/409/422/500 también dejan la ruta compilada", async () => {
    const codigos = [401, 409, 422, 500];
    const servidor = await levantarServidor((_req, res, _url, indice) => {
      res.writeHead(codigos[indice] ?? 500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "respuesta_de_error", organizationId: null }));
    });
    try {
      const resultado = await calentarRutasBot({
        baseUrl: servidor.url,
        botApiKey: "llave-de-prueba-0001",
        timeoutPorRutaMs: 5_000,
      });
      expect(servidor.peticiones).toHaveLength(4);
      // El helper NO falla ni marca la ruta como fría por el código de
      // respuesta: todas cuentan como calientes.
      expect(resultado.calientes).toBe(4);
      expect(resultado.total).toBe(4);
      resultado.resultados.forEach((r) => expect(r.respuesta).toBe("compilada"));
    } finally {
      await servidor.cerrar();
    }
  });

  it("tolera una ruta sin respuesta (timeout) y sigue calentando las demás", async () => {
    const servidor = await levantarServidor((_req, res, _url, indice) => {
      if (indice === 0) return; // la primera ruta se queda colgada (timeout)
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    try {
      const resultado = await calentarRutasBot({
        baseUrl: servidor.url,
        botApiKey: "",
        timeoutPorRutaMs: 300,
      });
      expect(resultado.total).toBe(4);
      expect(resultado.calientes).toBe(3);
      expect(resultado.resultados[0]?.respuesta).toBe("sin_respuesta");
      resultado.resultados.slice(1).forEach((r) => expect(r.respuesta).toBe("compilada"));
      expect(resultado.duracionMs).toBeLessThan(10_000);
    } finally {
      await servidor.cerrar();
    }
  });

  it("nodoOptionsCrmDev: 4096 MB por defecto, null si el entorno ya define NODE_OPTIONS", () => {
    expect(MEMORIA_CRM_DEV_DEFAULT_MB).toBe(4096);
    expect(CALIENTE_TIMEOUT_POR_RUTA_MS).toBe(120_000);
    expect(nodoOptionsCrmDev(undefined)).toBe("--max-old-space-size=4096");
    expect(nodoOptionsCrmDev("")).toBe("--max-old-space-size=4096");
    expect(nodoOptionsCrmDev("   ")).toBe("--max-old-space-size=4096");
    expect(nodoOptionsCrmDev("--max-old-space-size=2048")).toBeNull();
    expect(nodoOptionsCrmDev("--inspect")).toBeNull();
  });
});
