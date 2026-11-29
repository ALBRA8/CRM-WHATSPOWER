import { eq, sql } from "drizzle-orm";
import { registrarAuditoria, ACCIONES_AUDIT } from "@/lib/audit";
import { getDb, schema } from "@/lib/db";
import { contarOrganizacionesReales } from "@/lib/db/instancia";
import { newId } from "@/lib/db/ids";
import { HORAS_REACTIVACION_NUEVAS } from "@/server/conversations/inbox/reactivacion";

/** Etapas sembradas del pipeline (US2). */
export const SEED_STAGES: { name: string; kind: "open" | "won" | "lost" }[] = [
  { name: "Nuevo", kind: "open" },
  { name: "En conversación", kind: "open" },
  { name: "Interesado", kind: "open" },
  { name: "Cliente", kind: "won" },
  { name: "Perdido", kind: "lost" },
];

/**
 * Primer registro de la instancia: crea la organización, deja al usuario como
 * propietario y siembra pipeline + perfil del agente.
 *
 * Solo actúa si NO existe ninguna organización REAL (las cuentas de equipo las
 * crea el propietario y reciben su membresía explícita). La organización demo
 * (D-032/D-033) no cuenta: si una instalación llegó a crearla al entrar al
 * demo, no bloquea ni roba el primer registro real. Un advisory lock evita
 * que dos registros simultáneos en instancia vacía creen dos organizaciones.
 */
export async function onUserCreated(userId: string, userName: string) {
  const db = getDb();
  await db.transaction(async (tx) => {
    // Lock transaccional de "primer arranque" (clave arbitraria fija):
    // dos registros simultáneos en instancia vacía → solo uno crea la org.
    await tx.execute(sql`select pg_advisory_xact_lock(874201)`);
    if ((await contarOrganizacionesReales(tx)) > 0) return;

    const orgId = newId("organization");
    await tx.insert(schema.organization).values({
      id: orgId,
      name: userName ? `Negocio de ${userName}` : "Mi negocio",
      slug: "principal",
    });
    await tx.insert(schema.member).values({
      id: newId("member"),
      organizationId: orgId,
      userId,
      role: "owner",
    });
    await tx.insert(schema.pipelineStage).values(
      SEED_STAGES.map((s, i) => ({
        id: newId("stage"),
        organizationId: orgId,
        name: s.name,
        position: i,
        kind: s.kind,
      }))
    );
    await tx.insert(schema.agentProfile).values({
      id: newId("agentProfile"),
      organizationId: orgId,
      // 076: un negocio NUEVO nace con la IA que vuelve sola a las 24 h sin
      // respuesta del equipo; el de una instalación que actualiza, en «nunca».
      reactivateAfterHours: HORAS_REACTIVACION_NUEVAS,
    });

    // Pendiente 2 — el registro queda en la bitácora, EN LA MISMA transacción
    // (el evento nace y muere con la organización que lo causó). El actor es
    // la cuenta que acaba de crearse; el meta lleva ids, no datos de contacto.
    await registrarAuditoria(
      {
        organizationId: orgId,
        actorType: "user",
        actorId: userId,
        action: ACCIONES_AUDIT.registro,
        entity: "user",
        entityId: userId,
        meta: { organizacion: orgId, rol: "owner", slug: "principal" },
      },
      tx
    );
  });
}

/** Organización activa de un usuario (su primera membresía). */
export async function resolveActiveOrganizationId(
  userId: string
): Promise<string | null> {
  return (await resolveMembership(userId))?.organizationId ?? null;
}

export async function resolveMembership(
  userId: string
): Promise<{ organizationId: string; role: string } | null> {
  const db = getDb();
  const rows = await db
    .select({
      organizationId: schema.member.organizationId,
      role: schema.member.role,
    })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .limit(1);
  return rows[0] ?? null;
}
