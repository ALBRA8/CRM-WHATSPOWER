import { withApiKey, type ApiSession } from "@/server/integrations/api-v1/handler";
import { lockDelete, lockGet, lockPost } from "@/server/conversations/http/locks";

export const dynamic = "force-dynamic";

/**
 * B1 (ADR-001 §1) — API v1 de los candados de conversación. Consultar el
 * estado es `read`; adquirir, renovar y liberar es `operate`. El 409
 * `lock_held` es la señal fail-closed: no enviar por ese hilo.
 *
 * GET    /api/v1/lock?conversationId=…
 * POST   /api/v1/lock {conversationId, holder, ttlSegundos?}
 * DELETE /api/v1/lock {conversationId, holder}
 */
export const GET = withApiKey("read", (ctx: ApiSession, req: Request) =>
  lockGet(ctx.organizationId, req)
);

export const POST = withApiKey("operate", (ctx: ApiSession, req: Request) =>
  lockPost(ctx.organizationId, req)
);

export const DELETE = withApiKey("operate", (ctx: ApiSession, req: Request) =>
  lockDelete(ctx.organizationId, req)
);
