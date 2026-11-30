import { withAuth, parseBody } from "@/lib/api";
import { esquemaNueva, crear, listar, serializar } from "@/lib/adaptaciones/cotizaciones/servicio";
import { habilitado } from "@/lib/adaptaciones/cotizaciones/bandera";

export const dynamic = "force-dynamic";

/**
 * Adaptación de EJEMPLO «cotizaciones» (A.4, D-037) — la referencia ejecutable
 * de CONTEXTO CRM/09_KNOWLEDGE/GUIA_EXTENSION.md.
 *
 * Patrón 066 de la guía §1.3: el módulo es OPCIONAL y sin su bandera la
 * superficie NO EXISTE (404 mudo, no delata nada). Con MODULO_COTIZACIONES=on,
 * la sesión de la Bandeja basta para operar: listar y crear cotizaciones DE
 * ESTA organización (scoped en el servicio, auditado con las acciones del
 * módulo). Los tests de la guía viven en tests/unit/adaptacion-cotizaciones.test.ts.
 */

export const GET = withAuth(async (session) => {
  if (!habilitado()) return new Response(null, { status: 404 });
  const filas = await listar(session.organizationId);
  return Response.json({ cotizaciones: filas.map(serializar) });
});

export const POST = withAuth(async (session, req: Request) => {
  if (!habilitado()) return new Response(null, { status: 404 });
  const body = await parseBody(req, esquemaNueva);
  if (!body.ok) return body.response;
  const r = await crear(session.organizationId, session.userId, body.data);
  if ("respuesta" in r) return r.respuesta;
  return Response.json({ cotizacion: serializar(r.cot) }, { status: 201 });
});
