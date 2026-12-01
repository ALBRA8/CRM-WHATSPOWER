import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { ACCIONES_AUDIT, registrarAuditoria, type ActorAudit } from "@/lib/audit";
import { normalizarContacto, parseCanal } from "./modelo";

/**
 * B1 (ADR-001 §1) — capa de BD del consentimiento y la supresión. Es la
 * ÚNICA implementación de la capacidad en el producto de 3 niveles: la
 * consulta la sirven /api/bot/* y API v1 (resolveOrganizacion, D-035) y,
 * desde la Fase B2, 2A/2B la consumen vía CrmPort. Nadie más escribe estas
 * dos tablas: una decisión sin audit trail sería una segunda fuente de
 * verdad.
 */

/** Quien fija la decisión: el cerebro externo («agent»), una llave v1, la UI… */
export type ActorDecision = { tipo: ActorAudit; id: string; fuente: string };

export type EstadoContacto = {
  contacto: string;
  consentido: boolean | null;
  suprimido: boolean;
  contactable: boolean;
  consentFuente: string | null;
  consentActualizado: Date | null;
};

/** Lee la decisión vigente de un contacto (org + canal + contacto). */
export async function consultarEstado(
  organizationId: string,
  channel: string,
  contactoRaw: string
): Promise<EstadoContacto> {
  const canal = parseCanal(channel);
  const contacto = normalizarContacto(contactoRaw);
  const db = getDb();
  const consent = await db
    .select()
    .from(schema.contactConsent)
    .where(
      and(
        eq(schema.contactConsent.organizationId, organizationId),
        eq(schema.contactConsent.channel, canal),
        eq(schema.contactConsent.contacto, contacto)
      )
    )
    .limit(1);
  const supr = await db
    .select()
    .from(schema.contactSuppression)
    .where(
      and(
        eq(schema.contactSuppression.organizationId, organizationId),
        eq(schema.contactSuppression.channel, canal),
        eq(schema.contactSuppression.contacto, contacto)
      )
    )
    .limit(1);
  const consentido = consent[0] ? consent[0].consentido : null;
  const suprimido = supr.length > 0;
  // Fail-closed: sin consentimiento positivo explícito NO es contactable.
  const contactable = consentido === true && !suprimido;
  return {
    contacto,
    consentido,
    suprimido,
    contactable,
    consentFuente: consent[0]?.fuente ?? null,
    consentActualizado: consent[0]?.updatedAt ?? null,
  };
}

/** Fija (otorga o revoca) el consentimiento. La historia queda en audit_log. */
export async function fijarConsentimiento(
  organizationId: string,
  decision: {
    contacto: string;
    channel: string;
    consentido: boolean;
    fuente?: string;
    nota?: string;
  },
  actor: ActorDecision
): Promise<EstadoContacto> {
  const canal = parseCanal(decision.channel);
  const contacto = normalizarContacto(decision.contacto);
  const db = getDb();
  await db
    .insert(schema.contactConsent)
    .values({
      id: newId("contactConsent"),
      organizationId,
      channel: canal,
      contacto,
      consentido: decision.consentido,
      fuente: decision.fuente ?? actor.fuente,
      nota: decision.nota ?? null,
      registradoPor: actor.id,
    })
    .onConflictDoUpdate({
      target: [
        schema.contactConsent.organizationId,
        schema.contactConsent.channel,
        schema.contactConsent.contacto,
      ],
      set: {
        consentido: decision.consentido,
        fuente: decision.fuente ?? actor.fuente,
        nota: decision.nota ?? null,
        registradoPor: actor.id,
        updatedAt: new Date(),
      },
    });
  // Mejor esfuerzo: un fallo de auditoría jamás tumba la decisión de negocio
  // (contrato de src/lib/audit.ts) — pero la decisión siempre deja huella
  // intentada, con el actor y el canal, sin la nota (dato de negocio).
  await registrarAuditoria({
    organizationId,
    actorType: actor.tipo,
    actorId: actor.id,
    action: ACCIONES_AUDIT.consentimientoFijado,
    entity: "contact_consent",
    entityId: contacto,
    meta: { canal, consentido: decision.consentido, fuente: decision.fuente ?? actor.fuente },
  });
  return consultarEstado(organizationId, canal, contacto);
}

/** Añade/actualiza la supresión («no contactar») de un contacto. */
export async function suprimirContacto(
  organizationId: string,
  decision: {
    contacto: string;
    channel: string;
    motivo: string;
    fuente?: string;
    nota?: string;
  },
  actor: ActorDecision
): Promise<EstadoContacto> {
  const canal = parseCanal(decision.channel);
  const contacto = normalizarContacto(decision.contacto);
  const db = getDb();
  await db
    .insert(schema.contactSuppression)
    .values({
      id: newId("contactSuppression"),
      organizationId,
      channel: canal,
      contacto,
      motivo: decision.motivo,
      fuente: decision.fuente ?? actor.fuente,
      nota: decision.nota ?? null,
      registradoPor: actor.id,
    })
    .onConflictDoUpdate({
      target: [
        schema.contactSuppression.organizationId,
        schema.contactSuppression.channel,
        schema.contactSuppression.contacto,
      ],
      set: {
        motivo: decision.motivo,
        fuente: decision.fuente ?? actor.fuente,
        nota: decision.nota ?? null,
        registradoPor: actor.id,
        updatedAt: new Date(),
      },
    });
  await registrarAuditoria({
    organizationId,
    actorType: actor.tipo,
    actorId: actor.id,
    action: ACCIONES_AUDIT.supresionAnadida,
    entity: "contact_suppression",
    entityId: contacto,
    meta: { canal, motivo: decision.motivo, fuente: decision.fuente ?? actor.fuente },
  });
  return consultarEstado(organizationId, canal, contacto);
}

/**
 * Quita la supresión. NO devuelve el consentimiento: si se revocó, hay
 * que volver a otorgarlo explícitamente — la baja y el «sí» son decisiones
 * independientes y el fail-closed lo exige.
 */
export async function quitarSupresion(
  organizationId: string,
  datos: { contacto: string; channel: string },
  actor: ActorDecision
): Promise<EstadoContacto> {
  const canal = parseCanal(datos.channel);
  const contacto = normalizarContacto(datos.contacto);
  const db = getDb();
  const borradas = await db
    .delete(schema.contactSuppression)
    .where(
      and(
        eq(schema.contactSuppression.organizationId, organizationId),
        eq(schema.contactSuppression.channel, canal),
        eq(schema.contactSuppression.contacto, contacto)
      )
    )
    .returning({ id: schema.contactSuppression.id });
  if (borradas.length > 0) {
    await registrarAuditoria({
      organizationId,
      actorType: actor.tipo,
      actorId: actor.id,
      action: ACCIONES_AUDIT.supresionQuitada,
      entity: "contact_suppression",
      entityId: contacto,
      meta: { canal, fuente: actor.fuente },
    });
  }
  return consultarEstado(organizationId, canal, contacto);
}
