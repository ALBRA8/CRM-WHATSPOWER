import { conCors, errorOAuth, leerFormulario, negocioOAuth, noExiste, preflight } from "@/server/integrations/oauth/puerta";
import { revocarToken } from "@/server/integrations/oauth/servidor";

export const dynamic = "force-dynamic";

/**
 * RFC 7009 — Revocación. Siempre 200, exista o no el token: así no sirve para
 * averiguar qué tokens son válidos. Un refresco desconecta la app entera.
 */
export async function POST(req: Request) {
  // El client_id se lee antes para los modos dinámicos (D-035); el orden de
  // respuestas en modo `instancia` no cambia: 404 primero, 400 después.
  const f = await leerFormulario(req);
  const negocio = await negocioOAuth(req, f?.client_id ?? null);
  if (!negocio) return noExiste();
  if (!f?.token) return errorOAuth(400, "invalid_request", "Falta token");
  await revocarToken(negocio.id, f.token, f.client_id);
  return conCors(new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } }));
}

export const OPTIONS = preflight;
