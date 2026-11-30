import { apiError, parseBody, withAuth } from "@/lib/api";
import {
  esquemaValores,
  guardarValores,
  valoresDeEntidad,
} from "@/server/crm/campos-personalizados";

export const dynamic = "force-dynamic";

/**
 * Los valores de los campos personalizados de UN lead (A.3, D-036).
 * Mismo contrato que en contactos: GET devuelve todos los campos del lead
 * (vacíos si nadie los llenó) y PUT escribe el mapa { clave: valor | null }
 * con validación por tipo. El negocio puede tener SU formulario de trato
 * (monto interno estimado, motivo de la pérdida, proveedor rival…) sin que
 * el esquema del producto cambie por organización.
 */
type Params = { params: Promise<{ id: string }> };

const ID = /^ld_[a-z0-9]{1,60}$/;

export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  if (!ID.test(id)) return apiError(422, "invalid", "id de lead inválido");
  const valores = await valoresDeEntidad(session.organizationId, "lead", id);
  return Response.json({ valores });
});

export const PUT = withAuth(async (session, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  if (!ID.test(id)) return apiError(422, "invalid", "id de lead inválido");
  const body = await parseBody(req, esquemaValores);
  if (!body.ok) return body.response;
  const r = await guardarValores(session.organizationId, session.userId, "lead", id, body.data);
  if ("respuesta" in r) return r.respuesta;
  const valores = await valoresDeEntidad(session.organizationId, "lead", id);
  return Response.json({ escritos: r.escritos.length, valores });
});
