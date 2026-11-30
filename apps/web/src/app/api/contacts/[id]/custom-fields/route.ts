import { apiError, parseBody, withAuth } from "@/lib/api";
import {
  esquemaValores,
  guardarValores,
  valoresDeEntidad,
} from "@/server/crm/campos-personalizados";

export const dynamic = "force-dynamic";

/**
 * Los valores de los campos personalizados de UN contacto (A.3, D-036).
 * GET devuelve TODOS sus campos (definidos por esta organización), con valor
 * o vacíos; PUT escribe el mapa { clave: valor | null } (upsert, validado por
 * el tipo de cada definición; null vacía, salvo requerido). La persona
 * opera: quien atiende la Bandeja puede llenar el formulario del negocio;
 * DEFINIR campos es cosa de quien configura (Ajustes → Campos).
 */
type Params = { params: Promise<{ id: string }> };

const ID = /^ct_[a-z0-9]{1,60}$/;

export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  if (!ID.test(id)) return apiError(422, "invalid", "id de contacto inválido");
  const valores = await valoresDeEntidad(session.organizationId, "contact", id);
  return Response.json({ valores });
});

export const PUT = withAuth(async (session, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  if (!ID.test(id)) return apiError(422, "invalid", "id de contacto inválido");
  const body = await parseBody(req, esquemaValores);
  if (!body.ok) return body.response;
  const r = await guardarValores(session.organizationId, session.userId, "contact", id, body.data);
  if ("respuesta" in r) return r.respuesta;
  const valores = await valoresDeEntidad(session.organizationId, "contact", id);
  return Response.json({ escritos: r.escritos.length, valores });
});
