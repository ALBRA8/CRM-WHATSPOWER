/**
 * Subpaquete MCP — servidor/cliente/registro/validador del Model Context Protocol.
 *
 * Espejo Node de `albra_seed/mcp/__init__.py`. La semilla sólo trae el
 * protocolo + una implementación en proceso de servidor/cliente y un
 * registro que audita cada llamada. NO se incluyen servidores de dominio:
 * las capas de especialización registran sus propias capacidades.
 */

export * from "./protocol.ts";
export * from "./client.ts";
export * from "./server.ts";
export * from "./registry.ts";
export * from "./validator.ts";
