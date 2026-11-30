import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import {
  adquirirCandado,
  conversacionDeLaOrg,
  estadoCandado,
  liberarCandado,
  limitarTtl,
} from "@/server/conversations/locks";

/**
 * B1 (ADR-001 §1) — HTTP de los candados de conversación, compartido por
 * `/api/bot/lock` (cerebros y CrmPort desde B2) y `/api/v1/lock` (llaves).
 * La organización entra YA resuelta (requireBotKey/withApiKey +
 * resolveOrganizacion viven en las routes).
 *
 * Fail-closed en el contrato: un 409 `lock_held` NO es un error del cliente
 * sino la señal de no enviar por ese hilo mientras el lease viva.
 */

const holderSchema = z
  .string()
  .trim()
  .min(1, "falta el holder (quién retiene el candado)")
  .max(64, "el holder no puede pasar de 64 caracteres");

const lockConsultaSchema = z.object({ conversationId: z.string().trim().min(1) });

const lockPostSchema = z.object({
  conversationId: z.string().trim().min(1),
  holder: holderSchema,
  ttlSegundos: z.number().int().min(1).max(3600).optional(),
});

const lockDeleteSchema = z.object({
  conversationId: z.string().trim().min(1),
  holder: holderSchema,
});

function lockVivo(holder: string, leaseUntil: Date): Response {
  return Response.json(
    {
      error: {
        code: "lock_held",
        message: `La conversación está retenida por ${holder} hasta ${leaseUntil.toISOString()}`,
      },
      locked: true,
      holder,
      leaseUntil: leaseUntil.toISOString(),
    },
    { status: 409 }
  );
}

function queryDe(req: Request): { ok: true; data: { conversationId: string } } | { ok: false; response: Response } {
  const q = new URL(req.url).searchParams;
  const parsed = lockConsultaSchema.safeParse({ conversationId: q.get("conversationId") ?? "" });
  if (!parsed.success) {
    return {
      ok: false,
      response: apiError(422, "invalid_params", "conversationId: falta el id de la conversación"),
    };
  }
  return { ok: true, data: parsed.data };
}

/** GET /api/bot/lock?conversationId=… — estado vivo del candado. */
export async function lockGet(organizationId: string, req: Request): Promise<Response> {
  const q = queryDe(req);
  if (!q.ok) return q.response;
  try {
    if (!(await conversacionDeLaOrg(organizationId, q.data.conversationId))) {
      return apiError(404, "not_found", "Conversación no encontrada");
    }
    const estado = await estadoCandado(organizationId, q.data.conversationId);
    return Response.json({
      ok: true,
      conversationId: q.data.conversationId,
      locked: estado.locked,
      holder: estado.holder,
      leaseUntil: estado.leaseUntil ? estado.leaseUntil.toISOString() : null,
    });
  } catch (err) {
    // Estado desconocido → fail-closed: quien pregunta no puede asumir «libre».
    console.error("[locks] consulta fallida (fail-closed):", err instanceof Error ? err.message : err);
    return Response.json({ ok: false, reason: "db_unavailable" }, { status: 503 });
  }
}

/**
 * POST /api/bot/lock — adquiere o renueva el arrendamiento.
 * 200 {locked:true, holder, leaseUntil, renovado} · 409 lock_held (otro dueño).
 */
export async function lockPost(organizationId: string, req: Request): Promise<Response> {
  const body = await parseBody(req, lockPostSchema);
  if (!body.ok) return body.response;
  let r: Awaited<ReturnType<typeof adquirirCandado>>;
  try {
    if (!(await conversacionDeLaOrg(organizationId, body.data.conversationId))) {
      return apiError(404, "not_found", "Conversación no encontrada");
    }
    r = await adquirirCandado(
      organizationId,
      body.data.conversationId,
      body.data.holder,
      body.data.ttlSegundos === undefined ? undefined : limitarTtl(body.data.ttlSegundos)
    );
  } catch (err) {
    // Sin respuesta del CRM no se sabe si el hilo está libre: NO se envía.
    console.error("[locks] adquisición fallida (fail-closed):", err instanceof Error ? err.message : err);
    return Response.json({ ok: false, reason: "db_unavailable" }, { status: 503 });
  }
  if (!r.ok) return lockVivo(r.holder, r.leaseUntil);
  return Response.json({
    ok: true,
    conversationId: body.data.conversationId,
    locked: true,
    holder: r.holder,
    leaseUntil: r.leaseUntil.toISOString(),
    acquiredAt: r.acquiredAt.toISOString(),
    renovado: r.renovado,
  });
}

/**
 * DELETE /api/bot/lock — libera el candado (solo el holder vivo).
 * 200 {locked:false} · 409 lock_held (otro dueño lo retiene).
 */
export async function lockDelete(organizationId: string, req: Request): Promise<Response> {
  const body = await parseBody(req, lockDeleteSchema);
  if (!body.ok) return body.response;
  let r: Awaited<ReturnType<typeof liberarCandado>>;
  try {
    if (!(await conversacionDeLaOrg(organizationId, body.data.conversationId))) {
      return apiError(404, "not_found", "Conversación no encontrada");
    }
    r = await liberarCandado(organizationId, body.data.conversationId, body.data.holder);
  } catch (err) {
    console.error("[locks] liberación fallida:", err instanceof Error ? err.message : err);
    return Response.json({ ok: false, reason: "db_unavailable" }, { status: 503 });
  }
  if (!r.ok) return lockVivo(r.holder, r.leaseUntil);
  return Response.json({ ok: true, conversationId: body.data.conversationId, locked: false });
}
