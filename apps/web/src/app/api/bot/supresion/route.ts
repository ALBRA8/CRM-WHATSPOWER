import { apiError } from "@/lib/api";
import { requireBotKey } from "@/server/agents/bot/auth";
import { resolveOrganizacion } from "@/server/organizations/resolucion-org";
import { actorBot, supresionDelete, supresionPost } from "@/server/crm/consentimiento/http";

export const dynamic = "force-dynamic";

/**
 * B1 (ADR-001 §1) — lista de supresión («bajas» y «no contactar»), dueña:
 * el CRM. Mientras la fila viva, el contacto NO es contactable aunque tenga
 * consentimiento. Quitar la supresión NO devuelve el consentimiento.
 *
 * POST   /api/bot/supresion {contacto, channel?, motivo?, fuente?, nota?}
 * DELETE /api/bot/supresion {contacto, channel?}
 */
export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  const organizationId = await resolveOrganizacion(req);
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }
  return supresionPost(organizationId, req, actorBot());
}

export async function DELETE(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  const organizationId = await resolveOrganizacion(req);
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }
  return supresionDelete(organizationId, req, actorBot());
}
