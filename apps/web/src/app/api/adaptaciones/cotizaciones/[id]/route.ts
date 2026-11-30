import { withAuth, parseBody } from "@/lib/api";
import { RE_ID_COTIZACION, borrar, editar, esquemaEdicion, porId, serializar } from "@/lib/adaptaciones/cotizaciones/servicio";
import { habilitado } from "@/lib/adaptaciones/cotizaciones/bandera";

export const dynamic = "force-dynamic";

/**
 * Una cotización de la adaptación de ejemplo (A.4, D-037): GET/PATCH/DELETE
 * por id, siempre dentro de la organización de la sesión y con la bandera
 * MODULO_COTIZACIONES encendida (sin ella, 404 mudo — la superficie no existe).
 */
type Params = { params: Promise<{ id: string }> };

export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  if (!habilitado()) return new Response(null, { status: 404 });
  const { id } = await ctx.params;
  if (!RE_ID_COTIZACION.test(id)) return new Response(null, { status: 404 });
  const cot = await porId(session.organizationId, id);
  if (!cot) return new Response(null, { status: 404 });
  return Response.json({ cotizacion: serializar(cot) });
});

export const PATCH = withAuth(async (session, req: Request, ctx: Params) => {
  if (!habilitado()) return new Response(null, { status: 404 });
  const { id } = await ctx.params;
  if (!RE_ID_COTIZACION.test(id)) return new Response(null, { status: 404 });
  const body = await parseBody(req, esquemaEdicion);
  if (!body.ok) return body.response;
  const r = await editar(session.organizationId, session.userId, id, body.data);
  if ("respuesta" in r) return r.respuesta;
  return Response.json({ cotizacion: serializar(r.cot) });
});

export const DELETE = withAuth(async (session, _req: Request, ctx: Params) => {
  if (!habilitado()) return new Response(null, { status: 404 });
  const { id } = await ctx.params;
  if (!RE_ID_COTIZACION.test(id)) return new Response(null, { status: 404 });
  const r = await borrar(session.organizationId, session.userId, id);
  if ("respuesta" in r) return r.respuesta;
  return new Response(null, { status: 204 });
});
