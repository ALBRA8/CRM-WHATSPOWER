import { withApiKey, type ApiSession } from "@/server/integrations/api-v1/handler";
import {
  actorDeLlave,
  consentimientoGet,
  consentimientoPost,
} from "@/server/crm/consentimiento/http";

export const dynamic = "force-dynamic";

/**
 * B1 (ADR-001 §1) — API v1 del consentimiento. La organización sale de la
 * llave/token vía `resolveOrganizacion` (D-035) dentro de `withApiKey`.
 * Consultar es `read`; fijar la decisión del negocio es `operate`.
 *
 * GET  /api/v1/consentimiento?contacto=…&channel=whatsapp
 * POST /api/v1/consentimiento {contacto, channel?, consentido, fuente?, nota?}
 */
function de(ctx: ApiSession, req: Request) {
  return { organizationId: ctx.organizationId, req, actor: actorDeLlave(ctx) };
}

export const GET = withApiKey("read", (ctx: ApiSession, req: Request) => {
  const { organizationId, req: r, actor } = de(ctx, req);
  return consentimientoGet(organizationId, r, actor);
});

export const POST = withApiKey("operate", (ctx: ApiSession, req: Request) => {
  const { organizationId, req: r, actor } = de(ctx, req);
  return consentimientoPost(organizationId, r, actor);
});
