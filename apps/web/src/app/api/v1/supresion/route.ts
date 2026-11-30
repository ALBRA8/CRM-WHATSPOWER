import { withApiKey, type ApiSession } from "@/server/integrations/api-v1/handler";
import { actorDeLlave, supresionDelete, supresionPost } from "@/server/crm/consentimiento/http";

export const dynamic = "force-dynamic";

/**
 * B1 (ADR-001 §1) — API v1 de la lista de supresión («no contactar»).
 * Añadir/quitar es `operate`: cambia la condición de envío del negocio.
 *
 * POST   /api/v1/supresion {contacto, channel?, motivo?, fuente?, nota?}
 * DELETE /api/v1/supresion {contacto, channel?}
 */
export const POST = withApiKey("operate", (ctx: ApiSession, req: Request) =>
  supresionPost(ctx.organizationId, req, actorDeLlave(ctx))
);

export const DELETE = withApiKey("operate", (ctx: ApiSession, req: Request) =>
  supresionDelete(ctx.organizationId, req, actorDeLlave(ctx))
);
