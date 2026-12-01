import { apiError } from "@/lib/api";
import { requireBotKey } from "@/server/agents/bot/auth";
import { resolveOrganizacion } from "@/server/organizations/resolucion-org";
import { lockDelete, lockGet, lockPost } from "@/server/conversations/http/locks";

export const dynamic = "force-dynamic";

/**
 * B1 (ADR-001 §1) — candados de conversación, dueña: el CRM. Un dueño por
 * hilo por arrendamiento (lease); vencido el lease, el candado queda libre
 * — la expiración es el apagado, jamás un flag. Los locks de 2A migran a la
 * dueña (B3) y 2B consulta JIT (B4).
 *
 * GET    /api/bot/lock?conversationId=…   (o ?contacto=… — B2, D-041)
 * POST   /api/bot/lock {conversationId, holder, ttlSegundos?}
 * DELETE /api/bot/lock {conversationId, holder}
 *
 * 409 lock_held: la señal fail-closed — mientras el lease viva, el que no
 * lo retiene NO envía por ese hilo.
 */
export async function GET(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  const organizationId = await resolveOrganizacion(req);
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }
  return lockGet(organizationId, req);
}

export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  const organizationId = await resolveOrganizacion(req);
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }
  return lockPost(organizationId, req);
}

export async function DELETE(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  const organizationId = await resolveOrganizacion(req);
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }
  return lockDelete(organizationId, req);
}
