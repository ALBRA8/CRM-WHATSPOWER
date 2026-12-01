import { apiError, parseBody } from "@/lib/api";
import {
  consultarEstado,
  fijarConsentimiento,
  quitarSupresion,
  suprimirContacto,
  type ActorDecision,
} from "./servicio";
import {
  consentimientoConsultaSchema,
  consentimientoPostSchema,
  supresionDeleteSchema,
  supresionPostSchema,
} from "./modelo";

/**
 * B1 (ADR-001 §1) — HTTP del consentimiento y la supresión, compartido por
 * las DOS puertas de la superficie:
 *
 * - `/api/bot/*` (cerebros y, desde B2, el CrmPort de 2A/2B): `requireBotKey`
 *   + `resolveOrganizacion` viven en la route; aquí entra la organización YA
 *   resuelta.
 * - `/api/v1/*` (llaves `vk_` / OAuth): `withApiKey` resuelve credencial y
 *   organización y llama a los mismos handlers.
 *
 * El actor distingue quién deja la decisión en la bitácora.
 *
 * B2 (D-041): TODA respuesta 200 confirma la organización en el campo
 * `organizationId` — es el eco que el CrmPort de 2A/2B exige para aceptar
 * una respuesta (TENANT_UNVERIFIED / TENANT_MISMATCH, el mismo contrato que
 * ya aplican las superficies internas de 2A). Sin ese eco, una respuesta
 * ambigua se rechaza: jamás se acepta una escritura o lectura no verificada.
 */

export function actorBot(): ActorDecision {
  return { tipo: "agent", id: "bot-api", fuente: "bot-api" };
}

export function actorDeLlave(ctx: { userId: string; organizationId: string }): ActorDecision {
  return { tipo: "api_key", id: ctx.userId || ctx.organizationId, fuente: "api-v1" };
}

/** El contacto que se pidió por query, ya validado, o la Response del error. */
function queryDe(req: Request): { ok: true; data: { contacto: string; channel: string } } | { ok: false; response: Response } {
  const q = new URL(req.url).searchParams;
  const parsed = consentimientoConsultaSchema.safeParse({
    contacto: q.get("contacto") ?? "",
    channel: q.get("channel") ?? undefined,
  });
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "query"}: ${i.message}`)
      .join("; ");
    return { ok: false, response: apiError(422, "invalid_params", detail || "parámetros inválidos") };
  }
  return { ok: true, data: parsed.data };
}

/**
 * La consulta que condición de envío (B2, checks JIT): `contactable` es LA
 * palabra. Si la base falla, la respuesta es fail-closed — 503 y
 * `contactable:false`: quien consulta NO envía (los despidos «optimistas»
 * están prohibidos por el ADR-001).
 */
export async function consentimientoGet(
  organizationId: string,
  req: Request,
  _actor?: ActorDecision
): Promise<Response> {
  const q = queryDe(req);
  if (!q.ok) return q.response;
  try {
    const estado = await consultarEstado(organizationId, q.data.channel, q.data.contacto);
    return Response.json({ ok: true, organizationId, channel: q.data.channel, ...estado });
  } catch (err) {
    console.error("[consentimiento] consulta fallida (fail-closed):", err instanceof Error ? err.message : err);
    return Response.json(
      { ok: false, contactable: false, consentido: null, suprimido: false, reason: "db_unavailable" },
      { status: 503 }
    );
  }
}

export async function consentimientoPost(
  organizationId: string,
  req: Request,
  actor: ActorDecision
): Promise<Response> {
  const body = await parseBody(req, consentimientoPostSchema);
  if (!body.ok) return body.response;
  try {
    const estado = await fijarConsentimiento(organizationId, body.data, actor);
    return Response.json({ ok: true, organizationId, channel: body.data.channel, ...estado });
  } catch (err) {
    console.error("[consentimiento] escritura fallida:", err instanceof Error ? err.message : err);
    return Response.json(
      { ok: false, contactable: false, reason: "db_unavailable" },
      { status: 503 }
    );
  }
}

export async function supresionPost(
  organizationId: string,
  req: Request,
  actor: ActorDecision
): Promise<Response> {
  const body = await parseBody(req, supresionPostSchema);
  if (!body.ok) return body.response;
  try {
    const estado = await suprimirContacto(organizationId, body.data, actor);
    return Response.json({ ok: true, organizationId, channel: body.data.channel, ...estado });
  } catch (err) {
    console.error("[supresion] escritura fallida:", err instanceof Error ? err.message : err);
    return Response.json(
      { ok: false, contactable: false, reason: "db_unavailable" },
      { status: 503 }
    );
  }
}

export async function supresionDelete(
  organizationId: string,
  req: Request,
  actor: ActorDecision
): Promise<Response> {
  const body = await parseBody(req, supresionDeleteSchema);
  if (!body.ok) return body.response;
  try {
    const estado = await quitarSupresion(organizationId, body.data, actor);
    return Response.json({ ok: true, organizationId, channel: body.data.channel, ...estado });
  } catch (err) {
    console.error("[supresion] borrado fallido:", err instanceof Error ? err.message : err);
    return Response.json(
      { ok: false, contactable: false, reason: "db_unavailable" },
      { status: 503 }
    );
  }
}
