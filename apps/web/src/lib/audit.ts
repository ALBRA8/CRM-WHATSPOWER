import { getDb, schema } from "@/lib/db";

/**
 * Pendiente 2 — escritor de la bitácora de auditoría (audit_log,
 * MODELO_MULTI_TENANT §2: «auditoría propia, append-only tamper-evident»).
 *
 * Vive en lib/ y no en el dominio audit (sigue siendo un stub sin código: su
 * vigía de fronteras exige que contenga solo su README) y NO abre aristas
 * nuevas del grafo congelado: registro (identity), llaves de API y ajustes
 * (integrations) y borrados (conversations) lo importan igual que cualquier
 * helper de lib.
 *
 * Reglas:
 * - El hash encadenado lo calcula el TRIGGER de la base (002/0035): aquí solo
 *   se inserta. La columna `hash` nunca viaja desde la app.
 * - El encaje lo decide la base: prev_hash = hash de la fila anterior de la
 *   MISMA organización (verificar-restauracion.mjs V3 lo comprueba tras una
 *   restauración real).
 * - Un fallo de auditoría NUNCA tumba la operación de negocio: se deja en el
 *   log con la acción que se perdió, a propósito, para que se vea.
 * - Meta lleva IDs, nunca secretos ni tokens ni contenido de mensajes.
 */

export const ACCIONES_AUDIT = {
  registro: "auth.signup",
  llaveCreada: "api_key.created",
  llaveRevocada: "api_key.revoked",
  miembroAnadido: "team.member_added",
  rolCambiado: "team.role_changed",
  conversacionBorrada: "conversation.deleted",
  contactoBorrado: "contact.deleted",
  // B1 (ADR-001 §1) — consentimiento y supresión: decisiones del negocio
  // con audit trail. Los candados de conversación NO se auditan: son
  // operativos y de alta frecuencia (cada intento de despacho los toca);
  // su historia vive en conversation_lock, no en la bitácora.
  consentimientoFijado: "contact.consent_updated",
  supresionAnadida: "contact.suppressed",
  supresionQuitada: "contact.unsuppressed",
} as const;

export type ActorAudit = "user" | "api_key" | "agent" | "webhook" | "system";

export type EventoAudit = {
  organizationId: string;
  actorType: ActorAudit;
  actorId: string;
  action: string;
  entity: string;
  entityId?: string | null;
  requestId?: string | null;
  meta?: Record<string, unknown>;
};

/**
 * Ejecutor: la instancia drizzle completa (`getDb()`) o la transacción de
 * donde viene el evento — ambos exponen `insert` con la misma firma. Pasar la
 * transacción es lo correcto cuando el evento nace dentro de una (el registro
 * de D-033): el evento queda o todo junto o nada.
 */
type EjecutorAudit = Pick<ReturnType<typeof getDb>, "insert">;

/**
 * La fila SIN `hash`: el trigger de la base lo calcula en BEFORE INSERT y la
 * app jamás lo manda (verificar-rol-runtime R6 y verificar-restauracion V3 lo
 * comprueban contra Postgres real).
 */
export function eventoAudit(
  evento: EventoAudit
): Omit<typeof schema.auditLog.$inferInsert, "hash"> {
  return {
    organizationId: evento.organizationId,
    actorType: evento.actorType,
    actorId: evento.actorId,
    action: evento.action,
    entity: evento.entity,
    entityId: evento.entityId ?? null,
    requestId: evento.requestId ?? null,
    meta: evento.meta ?? {},
  };
}

/** Inserta el evento. Mejor esfuerzo: jamás lanza. */
export async function registrarAuditoria(
  evento: EventoAudit,
  ejecutor?: EjecutorAudit
): Promise<void> {
  const fila = eventoAudit(evento);
  try {
    // El cast es solo de TIPOS: `hash` es NOT NULL en la tabla pero el trigger
    // `trg_audit_log_hash` (002/0035) lo calcula en BEFORE INSERT, antes de la
    // validación de la constraint — la fila jamás lleva hash desde la app
    // (verificar-rol-runtime R6 y verificar-restauracion V3 lo comprueban
    // contra Postgres real).
    await (ejecutor ?? getDb())
      .insert(schema.auditLog)
      .values(fila as typeof schema.auditLog.$inferInsert);
  } catch (err) {
    // El mensaje lleva acción, organización y actor — nunca el meta ni el
    // cuerpo del error completo (puede traer SQL con datos de negocio).
    console.error(
      `[audit] EVENTO PERDIDO action=${evento.action} org=${evento.organizationId} ` +
        `actor=${evento.actorType}:${evento.actorId}: ` +
        (err instanceof Error ? err.message : "error desconocido")
    );
  }
}
