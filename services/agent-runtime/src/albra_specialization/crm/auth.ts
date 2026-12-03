/**
 * Autenticación del puente CRM (especialización) — Bearer compartido.
 *
 * A diferencia de DevTokenAuthenticator (kind "dev", que las rutas de la
 * semilla deniegan en producción), este autenticador es kind "external": vale
 * en development Y en production con `AGENT_API_KEY`. La comparación es
 * timing-safe sobre el token completo (misma regla que `requireBotKey` del
 * CRM). El fallback a `dev_token` sólo existe en development sin
 * `AGENT_API_KEY` (ver serve_main.ts).
 */

import type { Principal } from "../../albra_seed/core/types.ts";
import { timing_safe_equal_str } from "../../albra_seed/security/auth.ts";

/** Permisos del gateway del CRM sobre el runtime (default-deny sin ellos). */
export function crm_gateway_principal(extra?: Partial<Principal>): Principal {
  return {
    subject: extra?.subject ?? process.env["ALBRA_CRM_GATEWAY_SUBJECT"] ?? "crm-gateway",
    roles: extra?.roles ?? ["reviewer"],
    org_id: extra?.org_id ?? null,
    permissions: extra?.permissions ?? [
      "crm:dispatch",
      "execution:read:any",
      "approval:list",
      "approval:decide",
    ],
    token_kind: "external",
  };
}

export class SharedSecretAuthenticator {
  readonly name = "agent_api_key";
  readonly kind = "external" as const;
  private readonly token: string;
  private readonly principal: Principal;

  constructor(token: string, principal?: Partial<Principal>) {
    const trimmed = token.trim();
    if (!trimmed) {
      throw new Error("SharedSecretAuthenticator: AGENT_API_KEY vacía (fail-closed)");
    }
    this.token = trimmed;
    this.principal = crm_gateway_principal(principal);
  }

  async verify(token: string | null): Promise<Principal | null> {
    if (!token) return null;
    if (!timing_safe_equal_str(token, this.token)) return null;
    return { ...this.principal };
  }
}
