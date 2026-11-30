import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { TTL_DEFAULT, TTL_MAX, TTL_MIN, limitarTtl } from "@/server/conversations/locks";

/**
 * B1 (ADR-001 §1) — candados de conversación por arrendamiento. Lo puro
 * aquí; la adquisición atómica contra Postgres real, en el arnés
 * `scripts/b1-contra-postgres.ts` (dos holders corriendo a la vez, vencidos,
 * liberaciones ajenas).
 */

describe("el TTL del arrendamiento se acota", () => {
  it("default 300 s y clamped entre 5 s y 1 h", () => {
    expect(TTL_DEFAULT).toBe(300);
    expect(limitarTtl()).toBe(300);
    expect(limitarTtl(undefined)).toBe(300);
    expect(limitarTtl(1)).toBe(TTL_MIN);
    expect(limitarTtl(0)).toBe(TTL_MIN);
    expect(limitarTtl(-10)).toBe(TTL_MIN);
    expect(limitarTtl(3600)).toBe(TTL_MAX);
    expect(limitarTtl(100000)).toBe(TTL_MAX);
    expect(limitarTtl(88.9)).toBe(88);
  });

  it("lo que no es número cae al default (jamás un lease infinito)", () => {
    expect(limitarTtl(Number.NaN)).toBe(TTL_DEFAULT);
    expect(limitarTtl(Number.POSITIVE_INFINITY)).toBe(TTL_DEFAULT);
  });
});

describe("la adquisición es UNA sentencia atómica fail-closed", () => {
  const fuente = readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "src", "server", "conversations", "locks.ts"),
    "utf8"
  ).replace(/\s+/g, " ");

  it("el ON CONFLICT solo reemplaza al vencido o al mismo holder", () => {
    expect(fuente).toContain(
      "WHERE conversation_lock.lease_until <= now() OR conversation_lock.holder = EXCLUDED.holder"
    );
  });

  it("el perdedor de la carrera ve el candado vivo del ganador (0 filas del RETURNING)", () => {
    expect(fuente).toContain("RETURNING holder, lease_until, acquired_at, (xmax = 0) AS nuevo");
    expect(fuente).toContain("const vivo = await estadoCandado(organizationId, conversationId)");
  });

  it("liberar solo lo puede el holder vivo; vencido, no queda nada que liberar", () => {
    expect(fuente).toContain("(holder = $3 OR lease_until <= now())");
  });

  it("la expiración es el apagado: ningún flag de despliegue en el dominio", () => {
    expect(fuente.toUpperCase()).not.toContain("WHATSPOWER_ENABLED");
    expect(fuente.toUpperCase()).not.toContain("FORCE_UNLOCK");
  });
});
