import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import {
  borrarDefinicion,
  editarDefinicion,
  esquemaEdicionDefinicion,
  serializarDefinicion,
} from "@/server/crm/campos-personalizados";

export const dynamic = "force-dynamic";

/**
 * Una definición de campo personalizado (A.3, D-036): PATCH edita
 * (etiqueta/tipo/opciones/requerido/posición — la clave y la entidad son
 * estables) y DELETE borra la definición con SUS valores (cascade). Ambos
 * bajo `canConfigure`, siempre dentro de la organización de la sesión.
 */
type Params = { params: Promise<{ id: string }> };

const ID = /^cf_[a-z0-9]{1,40}$/;

export const PATCH = withAuth(async (session, req: Request, ctx: Params) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el propietario o un administrador configura campos");
  }
  const { id } = await ctx.params;
  if (!ID.test(id)) return apiError(422, "invalid", "id de campo inválido");
  const body = await parseBody(req, esquemaEdicionDefinicion);
  if (!body.ok) return body.response;
  const r = await editarDefinicion(session.organizationId, session.userId, id, body.data);
  if ("respuesta" in r) return r.respuesta;
  return Response.json({ campo: serializarDefinicion(r.def) });
});

export const DELETE = withAuth(async (session, _req: Request, ctx: Params) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el propietario o un administrador configura campos");
  }
  const { id } = await ctx.params;
  if (!ID.test(id)) return apiError(422, "invalid", "id de campo inválido");
  const r = await borrarDefinicion(session.organizationId, session.userId, id);
  if ("respuesta" in r) return r.respuesta;
  return new Response(null, { status: 204 });
});
