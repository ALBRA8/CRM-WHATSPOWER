/**
 * Authenticator + Principal — autenticación Bearer con comparación
 * timing-safe.
 *
 * - DevTokenAuthenticator: token compartido de DESARROLLO. En producción el
 *   pipeline responde 503 antes de llamarlo (fail-closed).
 * - NoopAuthenticator: NUNCA autentica. Es el default honesto: sin
 *   autenticador real registrado, los endpoints autenticados responden 503.
 */

import { timingSafeEqual } from "node:crypto";

import type { Principal } from "../core/types.ts";

export interface Authenticator {
  readonly name: string;
  readonly kind: "dev" | "noop" | "external";
  verify(token: string | null): Promise<Principal | null>;
}

/** Comparación en tiempo constante (evita timing attacks en el token). */
export function timing_safe_equal_str(a: string, b: string): boolean {
  const buffer_a = Buffer.from(a, "utf8");
  const buffer_b = Buffer.from(b, "utf8");
  if (buffer_a.length !== buffer_b.length) {
    // Compara igualmente para mantener el tiempo estable.
    timingSafeEqual(buffer_a, buffer_a);
    return false;
  }
  return timingSafeEqual(buffer_a, buffer_b);
}

export class DevTokenAuthenticator implements Authenticator {
  readonly name = "dev_token";
  readonly kind = "dev" as const;
  private readonly token: string;
  private readonly principal: Principal;

  constructor(token: string, principal?: Partial<Principal>) {
    this.token = token;
    this.principal = {
      subject: principal?.subject ?? "dev-user",
      roles: principal?.roles ?? ["admin"],
      org_id: principal?.org_id ?? null,
      // Grants directos del principal (p. ej. permisos propios de una
      // especialización, sin tocar ROLES de la semilla).
      permissions: principal?.permissions,
      token_kind: "dev",
    };
  }

  async verify(token: string | null): Promise<Principal | null> {
    if (!token) return null;
    if (!timing_safe_equal_str(token, this.token)) return null;
    return { ...this.principal };
  }
}

export class NoopAuthenticator implements Authenticator {
  readonly name = "noop";
  readonly kind = "noop" as const;

  async verify(_token: string | null): Promise<Principal | null> {
    return null;
  }
}
