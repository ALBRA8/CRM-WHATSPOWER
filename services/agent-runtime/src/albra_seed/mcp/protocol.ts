/**
 * Primitivas de protocolo MCP — envelopes request/response tipo JSON-RPC.
 *
 * Espejo Node de `albra_seed/mcp/protocol.py`: MCPRequest identifica una
 * capacidad por nombre y lleva argumentos serializables a JSON; MCPResponse
 * lleva resultado o error más metadatos de estado. Las capacidades se
 * anuncian como registros MCPCapability.
 */

import { new_id } from "../core/types.ts";

/** Marca temporal UTC (espejo de core.types.utc_now; datetime -> ISO string). */
export function utc_now(): string {
  return new Date().toISOString();
}

/** Espejo de str(exc) de Python: mensaje del error o su representación. */
export function str_of(exc: unknown): string {
  return exc instanceof Error ? exc.message : String(exc);
}

/** Anuncio de una única capacidad expuesta por un servidor MCP. */
export interface MCPCapability {
  name: string;
  description: string;
  version: string;
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  is_async: boolean;
  tags: string[];
}

/** Envelope de solicitud tipo JSON-RPC. */
export interface MCPRequest {
  request_id: string;
  capability: string;
  arguments: Record<string, unknown>;
  timestamp: string;
  requester: string | null;
  timeout_seconds: number | null;
  metadata: Record<string, unknown>;
}

/** Envelope de respuesta tipo JSON-RPC. */
export interface MCPResponse {
  request_id: string;
  success: boolean;
  result: unknown;
  error: string | null;
  error_code: number | null;
  timestamp: string;
  duration_ms: number | null;
  metadata: Record<string, unknown>;
}

/** Entrada de la fábrica de MCPCapability (campos opcionales con default). */
export interface MCPCapabilityInput {
  name: string;
  description?: string;
  version?: string;
  input_schema?: Record<string, unknown> | null;
  output_schema?: Record<string, unknown> | null;
  is_async?: boolean;
  tags?: string[] | null;
}

/** Fábrica de MCPCapability con defaults fieles al modelo pydantic. */
export function new_mcp_capability(input: MCPCapabilityInput): MCPCapability {
  return {
    name: input.name,
    description: input.description ?? "",
    version: input.version ?? "1.0.0",
    input_schema: input.input_schema ?? {},
    output_schema: input.output_schema ?? {},
    is_async: input.is_async ?? false,
    tags: input.tags ?? [],
  };
}

/** Entrada de la fábrica de MCPRequest (campos opcionales con default). */
export interface MCPRequestInput {
  capability: string;
  arguments?: Record<string, unknown> | null;
  requester?: string | null;
  timeout_seconds?: number | null;
  metadata?: Record<string, unknown> | null;
  request_id?: string;
  timestamp?: string;
}

/** Fábrica de MCPRequest; request_id default `req_<hex>` (espejo uuid4().hex). */
export function new_mcp_request(input: MCPRequestInput): MCPRequest {
  return {
    request_id: input.request_id ?? new_id("req"),
    capability: input.capability,
    arguments: input.arguments ?? {},
    timestamp: input.timestamp ?? utc_now(),
    requester: input.requester ?? null,
    timeout_seconds: input.timeout_seconds ?? null,
    metadata: input.metadata ?? {},
  };
}

/**
 * Alias estilo JSON-RPC de `capability` (espejo de la propiedad
 * MCPRequest.method; interfaces TS no soportan getters calculados).
 */
export function mcp_request_method(request: MCPRequest): string {
  return request.capability;
}

/** Opciones de MCPResponse.ok. */
export interface MCPOkOptions {
  duration_ms?: number | null;
  metadata?: Record<string, unknown> | null;
}

/** Opciones de MCPResponse.error_response. */
export interface MCPErrorOptions {
  error_code?: number;
  metadata?: Record<string, unknown> | null;
}

/** Estáticos espejo de los classmethods de MCPResponse (ok / error_response). */
export const MCPResponse = {
  ok(request_id: string, result: unknown, opts?: MCPOkOptions): MCPResponse {
    return {
      request_id,
      success: true,
      result,
      error: null,
      error_code: null,
      timestamp: utc_now(),
      duration_ms: opts?.duration_ms ?? null,
      metadata: opts?.metadata ?? {},
    };
  },
  error_response(
    request_id: string,
    error: string,
    opts?: MCPErrorOptions,
  ): MCPResponse {
    return {
      request_id,
      success: false,
      result: null,
      error,
      error_code: opts?.error_code ?? -32000,
      timestamp: utc_now(),
      duration_ms: null,
      metadata: opts?.metadata ?? {},
    };
  },
};

/** Códigos de error estándar JSON-RPC usados por los transportes MCP. */
export const ERR_PARSE_ERROR = -32700;
export const ERR_INVALID_REQUEST = -32600;
export const ERR_METHOD_NOT_FOUND = -32601;
export const ERR_INVALID_PARAMS = -32602;
export const ERR_INTERNAL_ERROR = -32603;
export const ERR_TIMEOUT = -32001;
export const ERR_UNREACHABLE = -32002;
