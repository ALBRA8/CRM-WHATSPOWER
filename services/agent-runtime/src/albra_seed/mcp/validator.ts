/**
 * MCPValidator — valida que un servidor/cliente MCP sea alcanzable y
 * responda correctamente a un sondeo de descubrimiento + eco sin efectos
 * secundarios.
 *
 * Espejo Node de `albra_seed/mcp/validator.py`.
 */

import type { MCPCapability } from "./protocol.ts";
import { new_mcp_request, str_of, utc_now } from "./protocol.ts";
import { MCPClient } from "./client.ts";
import { MCPServer } from "./server.ts";

/**
 * Resultado de un sondeo de validación MCP (dataclass con propiedad `ok`).
 */
export class ValidationResult {
  readonly reachable: boolean;
  readonly healthy: boolean;
  readonly capabilities_seen: string[];
  readonly error: string | null;
  readonly checked_at: string;

  constructor(init: {
    reachable: boolean;
    healthy: boolean;
    capabilities_seen?: string[];
    error?: string | null;
    checked_at?: string;
  }) {
    this.reachable = init.reachable;
    this.healthy = init.healthy;
    this.capabilities_seen = init.capabilities_seen ?? [];
    this.error = init.error ?? null;
    this.checked_at = init.checked_at ?? utc_now();
  }

  /** Espejo de la propiedad `ok`: reachable && healthy && sin error. */
  get ok(): boolean {
    return this.reachable && this.healthy && this.error === null;
  }
}

/** Valida un servidor o un cliente MCP. */
export class MCPValidator {
  private readonly probe: string;

  /**
   * @param probe_capability nombre no-op bien conocido. Los servidores no
   *   están obligados a registrarlo; si falta, reachable sigue siendo true.
   */
  constructor(probe_capability = "__mcp_probe__") {
    this.probe = probe_capability;
  }

  // -- lado servidor --------------------------------------------------
  async validate_server(server: MCPServer): Promise<ValidationResult> {
    let healthy: boolean;
    try {
      healthy = await server.health();
    } catch (exc) {
      return new ValidationResult({
        reachable: false,
        healthy: false,
        error: `health error: ${str_of(exc)}`,
      });
    }
    let caps: MCPCapability[];
    try {
      caps = server.list_capabilities();
    } catch (exc) {
      return new ValidationResult({
        reachable: healthy,
        healthy: false,
        error: `list error: ${str_of(exc)}`,
      });
    }
    const names = caps.map((c) => c.name);
    // Sondea la primera capacidad registrada para confirmar que el despacho
    // funciona de punta a punta. Sólo lista cuando no hay ninguna registrada.
    if (names.length > 0) {
      try {
        const req = new_mcp_request({ capability: names[0], arguments: {} });
        const resp = await server.handle_request(req);
        if (!resp.success) {
          return new ValidationResult({
            reachable: true,
            healthy: false,
            capabilities_seen: names,
            error: `probe failed: ${resp.error}`,
          });
        }
      } catch (exc) {
        return new ValidationResult({
          reachable: true,
          healthy: false,
          capabilities_seen: names,
          error: `probe error: ${str_of(exc)}`,
        });
      }
    }
    return new ValidationResult({
      reachable: true,
      healthy,
      capabilities_seen: names,
    });
  }

  // -- lado cliente ---------------------------------------------------
  async validate_client(client: MCPClient): Promise<ValidationResult> {
    let healthy: boolean;
    try {
      healthy = await client.health_check();
    } catch (exc) {
      return new ValidationResult({
        reachable: false,
        healthy: false,
        error: `health error: ${str_of(exc)}`,
      });
    }
    if (!healthy) {
      return new ValidationResult({
        reachable: false,
        healthy: false,
        error: "health_check returned False",
      });
    }
    let caps: MCPCapability[];
    try {
      caps = await client.discover();
    } catch (exc) {
      return new ValidationResult({
        reachable: true,
        healthy: false,
        error: `discover error: ${str_of(exc)}`,
      });
    }
    return new ValidationResult({
      reachable: true,
      healthy: true,
      capabilities_seen: caps.map((c) => c.name),
    });
  }

  async validate(target: MCPServer | MCPClient): Promise<ValidationResult> {
    if (target instanceof MCPServer) {
      return this.validate_server(target);
    }
    if (target instanceof MCPClient) {
      return this.validate_client(target);
    }
    // Espejo del fallback Python: `type(target).__name__` para objetos ajenos.
    const type_name =
      (target as { constructor?: { name?: string } } | null)?.constructor?.name ??
      "unknown";
    return new ValidationResult({
      reachable: false,
      healthy: false,
      error: `unsupported target type: ${type_name}`,
    });
  }
}
