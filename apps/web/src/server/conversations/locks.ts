import { and, eq } from "drizzle-orm";
import { getDb, getSql, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { findContactByIdentity } from "@/server/conversations/inbox/identity";

/**
 * B1 (ADR-001 §1) — candados de conversación, propiedad del CRM. La
 * conversación vive aquí (tabla `conversation`); los locks de 2A migran a
 * la dueña (Fase B3 los borra de 2A cuando la paridad esté demostrada) y
 * 2B los consulta JIT (Fase B4) con caché fail-closed ≤ 60 s.
 *
 * Semántica de arrendamiento (lease):
 * - UN dueño por conversación (unicidad org+conversación).
 * - `lease_until` es el fin del arrendamiento: `lease_until <= now()` es
 *   candado libre. La expiración ES el apagado — jamás un flag de despliegue
 *   (E-2/H-04 del ADR-001).
 * - La adquisición es UNA sentencia atómica: inserta, o reemplaza SOLO si
 *   el candado anterior está vencido o es del mismo holder. Dos servicios
 *   que llegan a la vez NO pueden ganar los dos: el perdedor ve el candado
 *   vivo del ganador y NO envía (fail-closed).
 * - Liberar solo lo hace el holder del candado vivo (o cualquiera si ya
 *   venció — entonces no queda nada que liberar).
 *
 * Alta frecuencia operativa: los candados NO escriben en audit_log
 * (ver src/lib/audit.ts); su estado vivo está en la tabla.
 */

/** TTL del arrendamiento: por defecto 5 min, entre 5 s y 1 h. */
export const TTL_DEFAULT = 300;
export const TTL_MIN = 5;
export const TTL_MAX = 3600;

export function limitarTtl(segundos?: number): number {
  const s = segundos ?? TTL_DEFAULT;
  if (!Number.isFinite(s)) return TTL_DEFAULT;
  return Math.min(TTL_MAX, Math.max(TTL_MIN, Math.floor(s)));
}

export type EstadoCandado = {
  locked: boolean;
  holder: string | null;
  leaseUntil: Date | null;
};

/** Estado vivo del candado de una conversación (vencido = libre). */
export async function estadoCandado(
  organizationId: string,
  conversationId: string
): Promise<EstadoCandado> {
  const filas = await getSql().unsafe(
    `SELECT holder, lease_until FROM conversation_lock
       WHERE organization_id = $1 AND conversation_id = $2
       LIMIT 1`,
    [organizationId, conversationId]
  );
  const f = filas[0] as { holder: string; lease_until: Date } | undefined;
  if (!f) return { locked: false, holder: null, leaseUntil: null };
  const leaseUntil = new Date(f.lease_until);
  if (leaseUntil.getTime() <= Date.now()) {
    return { locked: false, holder: f.holder, leaseUntil };
  }
  return { locked: true, holder: f.holder, leaseUntil };
}

export type Adquisicion =
  | { ok: true; holder: string; leaseUntil: Date; acquiredAt: Date; renovado: boolean }
  /** Candado vivo de OTRO dueño: el solicitante NO lo toma. */
  | { ok: false; holder: string; leaseUntil: Date };

/**
 * Adquiere o renueva el candado en UNA sentencia atómica. Si otra transacción
 * gana la carrera, esta ve 0 filas del RETURNING y responde el candado vivo
 * del ganador: fail-closed, sin reintentos ciegos ni despidos optimistas.
 */
export async function adquirirCandado(
  organizationId: string,
  conversationId: string,
  holder: string,
  ttlSegundos?: number
): Promise<Adquisicion> {
  const ttl = limitarTtl(ttlSegundos);
  const filas = await getSql().unsafe(
    `INSERT INTO conversation_lock
       (id, organization_id, conversation_id, holder, lease_until, acquired_at, updated_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5::int), now(), now())
     ON CONFLICT (organization_id, conversation_id) DO UPDATE
       SET holder = EXCLUDED.holder,
           lease_until = EXCLUDED.lease_until,
           acquired_at = now(),
           updated_at = now()
     WHERE conversation_lock.lease_until <= now()
        OR conversation_lock.holder = EXCLUDED.holder
     RETURNING holder, lease_until, acquired_at, (xmax = 0) AS nuevo`,
    [newId("conversationLock"), organizationId, conversationId, holder, ttl]
  );
  const f = filas[0] as
    | { holder: string; lease_until: Date; acquired_at: Date; nuevo: boolean }
    | undefined;
  if (f) {
    return {
      ok: true,
      holder: f.holder,
      leaseUntil: new Date(f.lease_until),
      acquiredAt: new Date(f.acquired_at),
      renovado: !f.nuevo,
    };
  }
  const vivo = await estadoCandado(organizationId, conversationId);
  return {
    ok: false,
    holder: vivo.holder ?? "?",
    leaseUntil: vivo.leaseUntil ?? new Date(0),
  };
}

export type Liberacion = { ok: true } | { ok: false; holder: string; leaseUntil: Date };

/**
 * Libera el candado. Solo el holder vivo puede liberarlo; si ya venció, no
 * queda nada que liberar y se responde ok (el candado muerto no bloquea).
 */
export async function liberarCandado(
  organizationId: string,
  conversationId: string,
  holder: string
): Promise<Liberacion> {
  const borradas = await getSql().unsafe(
    `DELETE FROM conversation_lock
       WHERE organization_id = $1 AND conversation_id = $2
         AND (holder = $3 OR lease_until <= now())
     RETURNING id`,
    [organizationId, conversationId, holder]
  );
  if (borradas.length > 0) return { ok: true };
  const vivo = await estadoCandado(organizationId, conversationId);
  if (vivo.locked) {
    return { ok: false, holder: vivo.holder ?? "?", leaseUntil: vivo.leaseUntil ?? new Date(0) };
  }
  return { ok: true };
}

/** La conversación existe y pertenece a la organización (404 si no). */
export async function conversacionDeLaOrg(
  organizationId: string,
  conversationId: string
): Promise<boolean> {
  const filas = await getDb()
    .select({ id: schema.conversation.id })
    .from(schema.conversation)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, conversationId)
      )
    )
    .limit(1);
  return filas.length > 0;
}

/**
 * B2 (D-041) — la conversación vigente de un CONTACTO, para quien llega al
 * candado por teléfono/identidad (los satélites 2A/2B hablan de
 * (organización, contacto), el candado del CRM va por conversación). La
 * regla es EXACTAMENTE la de `/api/bot/context` (misma resolución publicada):
 * contacto por identidad (con la reconciliación de la ingesta) y su primera
 * conversación real (la del Laboratorio jamás se resuelve por identidad).
 * `null` = sin conversación: NO puede haber candado, la lectura responde
 * `locked:false` con `conversationId:null` — no es un error.
 */
export async function conversacionDeContacto(
  organizationId: string,
  contacto: string
): Promise<string | null> {
  // findContactByIdentity normaliza la identidad por sí misma (parseIdentity:
  // teléfono → la misma normalización del webhook; prefijos bsuid:/ig:/fb:/tt:).
  const contactoDb = await findContactByIdentity(organizationId, contacto);
  if (!contactoDb) return null;
  const filas = await getDb()
    .select({ id: schema.conversation.id })
    .from(schema.conversation)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.contactId, contactoDb.id),
        eq(schema.conversation.isTest, false)
      )
    )
    .limit(1);
  return filas[0]?.id ?? null;
}
