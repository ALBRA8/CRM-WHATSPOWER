import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import {
  ENTIDADES,
  esquemaDefinicion,
  crearDefinicion,
  listarDefiniciones,
  serializarDefinicion,
} from "@/server/crm/campos-personalizados";

export const dynamic = "force-dynamic";

/**
 * Campos personalizados por organización (A.3, D-036) — definiciones.
 *
 * GET lista (todas las entidades, o `?entity=contact|lead`) y POST crea, con
 * la configuración reservada a quien configura la instancia (`canConfigure`,
 * como Ajustes → Equipo): un miembro no inventa el formulario del negocio.
 * El catálogo es DE la organización: una org no ve ni toca las definiciones
 * de otra (scoped en toda query).
 */

const querySchema = z.object({
  entity: z.enum(ENTIDADES).optional(),
});

export const GET = withAuth(async (session, req: Request) => {
  const url = new URL(req.url);
  const q = querySchema.safeParse({ entity: url.searchParams.get("entity") ?? undefined });
  if (!q.success) {
    return apiError(422, "invalid_body", "entity debe ser contact o lead");
  }
  const defs = await listarDefiniciones(session.organizationId, q.data.entity);
  return Response.json({ campos: defs.map(serializarDefinicion) });
});

export const POST = withAuth(async (session, req: Request) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el propietario o un administrador configura campos");
  }
  const body = await parseBody(req, esquemaDefinicion);
  if (!body.ok) return body.response;
  const r = await crearDefinicion(session.organizationId, session.userId, body.data);
  if ("respuesta" in r) return r.respuesta;
  return Response.json({ campo: serializarDefinicion(r.def) }, { status: 201 });
});
