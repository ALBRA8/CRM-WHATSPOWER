import { eq } from "drizzle-orm";
import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { ACCIONES_AUDIT, registrarAuditoria } from "@/lib/audit";
import { getAuth, runInternalSignup } from "@/lib/auth";
import { canConfigure } from "@/lib/auth/roles";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";

export const dynamic = "force-dynamic";

export const GET = withAuth(async (session) => {
  const db = getDb();
  const members = await db
    .select({
      id: schema.member.id,
      role: schema.member.role,
      createdAt: schema.member.createdAt,
      name: schema.user.name,
      email: schema.user.email,
    })
    .from(schema.member)
    .innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
    .where(scoped(schema.member.organizationId, session.organizationId));
  return Response.json({
    members: members.map((m) => ({
      id: m.id,
      role: m.role,
      name: m.name,
      email: m.email,
      createdAt: m.createdAt.toISOString(),
    })),
  });
});

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
});

/** Alta de cuenta de equipo (owner only): email + contraseña temporal (FR-061). */
export const POST = withAuth(async (session, req: Request) => {
  if (session.role !== "owner") {
    return apiError(403, "forbidden", "Solo el propietario puede crear cuentas");
  }
  const body = await parseBody(req, createSchema);
  if (!body.ok) return body.response;

  const auth = getAuth();
  let newUserId: string;
  try {
    const result = await runInternalSignup(() =>
      auth.api.signUpEmail({
        body: {
          name: body.data.name,
          email: body.data.email,
          password: body.data.password,
        },
      })
    );
    newUserId = result.user.id;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "No se pudo crear la cuenta";
    if (/exist/i.test(message)) {
      return apiError(409, "duplicate", "Ya existe una cuenta con ese correo");
    }
    return apiError(422, "invalid", message);
  }

  const db = getDb();
  const [membresia] = await db
    .insert(schema.member)
    .values({
      id: newId("member"),
      organizationId: session.organizationId,
      userId: newUserId,
      role: "member",
    })
    .onConflictDoNothing()
    .returning({ id: schema.member.id });

  // Pendiente 2 — el alta de un miembro es una asignación de rol: queda en la
  // bitácora con su actor (ids, nunca el correo ni la contraseña temporal).
  if (membresia) {
    await registrarAuditoria({
      organizationId: session.organizationId,
      actorType: "user",
      actorId: session.userId,
      action: ACCIONES_AUDIT.miembroAnadido,
      entity: "member",
      entityId: membresia.id,
      meta: { usuario: newUserId, rol: "member" },
    });
  }

  return Response.json({ ok: true }, { status: 201 });
});

/**
 * Pendiente 2 — CAMBIO DE ROL auditado: owner cambia el rol de un miembro de
 * su organización entre `admin` y `member`. Reglas honestas:
 * - Solo quien configura (owner).
 * - Nadie cambia su PROPIO rol (evita el último owner sin quien lo quite).
 * - El rol de un owner no se toca por aquí (transferencia de titularidad es
 *   otra operación, con su propio proceso); a un owner solo lo baja otro
 *   proceso deliberado.
 * - La bitácora recoge antes/después con actor y fecha (hash encadenado por
 *   el trigger de audit_log).
 */
const patchSchema = z.object({
  memberId: z.string().min(1).max(64),
  role: z.enum(["admin", "member"]),
});

export const PATCH = withAuth(async (session, req: Request) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el propietario cambia roles");
  }
  const body = await parseBody(req, patchSchema);
  if (!body.ok) return body.response;

  const db = getDb();
  const [miembro] = await db
    .select({ id: schema.member.id, userId: schema.member.userId, role: schema.member.role })
    .from(schema.member)
    .where(
      scoped(
        schema.member.organizationId,
        session.organizationId,
        eq(schema.member.id, body.data.memberId)
      )
    )
    .limit(1);
  if (!miembro) return apiError(404, "not_found", "Miembro no encontrado");
  if (miembro.userId === session.userId) {
    return apiError(422, "invalid", "No puedes cambiar tu propio rol");
  }
  if (miembro.role === "owner") {
    return apiError(
      422,
      "invalid",
      "El rol del propietario no se cambia aquí: es la titularidad de la organización"
    );
  }
  if (miembro.role === body.data.role) {
    return Response.json({ ok: true, role: miembro.role, sin_cambio: true });
  }

  const [actualizado] = await db
    .update(schema.member)
    .set({ role: body.data.role })
    .where(
      scoped(
        schema.member.organizationId,
        session.organizationId,
        eq(schema.member.id, miembro.id),
        // Dos cambiando a la vez: la condición evita escribir sobre un rol
        // que ya cambió (bloqueo optimista por valor conocido).
        eq(schema.member.role, miembro.role)
      )
    )
    .returning({ id: schema.member.id });
  if (!actualizado) {
    return apiError(409, "conflict", "El rol cambió mientras lo editabas; recarga");
  }

  await registrarAuditoria({
    organizationId: session.organizationId,
    actorType: "user",
    actorId: session.userId,
    action: ACCIONES_AUDIT.rolCambiado,
    entity: "member",
    entityId: miembro.id,
    meta: { usuario: miembro.userId, antes: miembro.role, despues: body.data.role },
  });

  return Response.json({ ok: true, role: body.data.role });
});
