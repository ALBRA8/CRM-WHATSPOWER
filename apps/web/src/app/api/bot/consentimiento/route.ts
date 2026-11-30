import { apiError } from "@/lib/api";
import { requireBotKey } from "@/server/agents/bot/auth";
import { resolveOrganizacion } from "@/server/organizations/resolucion-org";
import { actorBot, consentimientoGet, consentimientoPost } from "@/server/crm/consentimiento/http";

export const dynamic = "force-dynamic";

/**
 * B1 (ADR-001 §1) — superficie del consentimiento para cerebros y, desde
 * la Fase B2, para el CrmPort de 2A/2B. El CRM es el único dueño de la
 * capacidad: aquí se CONSULTA (condición de envío, fail-closed) y se fija
 * la decisión del negocio.
 *
 * GET  /api/bot/consentimiento?contacto=…&channel=whatsapp
 * POST /api/bot/consentimiento {contacto, channel?, consentido, fuente?, nota?}
 */
export async function GET(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  const organizationId = await resolveOrganizacion(req);
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }
  return consentimientoGet(organizationId, req, actorBot());
}

export async function POST(req: Request) {
  const denied = requireBotKey(req);
  if (denied) return denied;
  const organizationId = await resolveOrganizacion(req);
  if (!organizationId) {
    return apiError(409, "no_org", "La instancia aún no tiene organización");
  }
  return consentimientoPost(organizationId, req, actorBot());
}
