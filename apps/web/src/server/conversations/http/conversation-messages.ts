import { conSesion } from "@/server/platform/http/compartido";
import {
  MAX_TEXT_CHARS_ANY_CHANNEL,
  TEXT_TOO_LONG_ANY_CHANNEL,
} from "@/server/channels/capabilities";
import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import { getConversation, listMessages } from "@/server/conversations/inbox/queries";
import { serializeMessage } from "@/server/conversations/inbox/ingest";
import { resolverCitas } from "@/server/conversations/inbox/quotes";
import { reaccionesDe } from "@/server/conversations/inbox/reacciones";
import { SendError, sendStructured, sendText } from "@/server/conversations/inbox/send";
import { pausarIaTrasEnvioDeLaBandeja } from "@/server/conversations/inbox/pausa-manual";
import { consultarEstado } from "@/server/crm/consentimiento/servicio";

/**
 * D-044/D-047 — El aviso de la Bandeja.
 *
 * La supresión NO bloquea una respuesta: la conversación la provocó el
 * contacto, y callarse a quien te escribió no protege a nadie. Lo que hace es
 * AVISAR a la persona antes de que escriba, para que sepa que ese contacto
 * pidió no ser contactado (y que por ahí no salen plantillas ni campañas).
 *
 * Fail-open a propósito y SOLO aquí: si la consulta falla, el hilo se pinta sin
 * aviso. El bloqueo de lo proactivo ya falla cerrado en `sendTemplate`, y una
 * bandeja que no carga por un aviso sería peor que un aviso ausente.
 */
async function estaSuprimido(
  organizationId: string,
  channel: string,
  waIdentity: string
): Promise<boolean> {
  try {
    const estado = await consultarEstado(organizationId, channel, waIdentity);
    return estado.suprimido;
  } catch (err) {
    console.warn(
      "[bandeja] no se pudo leer la supresión del contacto:",
      err instanceof Error ? err.message : err
    );
    return false;
  }
}


type Params = { params: Promise<{ id: string }> };

export const GET = conSesion(async (session, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  const row = await getConversation(session.organizationId, id);
  if (!row) return apiError(404, "not_found", "Conversación no encontrada");

  const url = new URL(req.url);
  const sinceParam = url.searchParams.get("since");
  const since = sinceParam ? new Date(sinceParam) : undefined;
  const messages = await listMessages(
    session.organizationId,
    id,
    since && !Number.isNaN(since.getTime()) ? since : undefined
  );
  // 039: las citas del hilo se resuelven en un solo query.
  const citas = await resolverCitas(
    session.organizationId,
    messages.map((r) => r.message)
  );
  // 072: y sus reacciones, también en uno.
  const reacciones = await reaccionesDe(
    session.organizationId,
    messages.map((r) => r.message.id)
  );
  // D-047: el aviso de «no contactar» viaja con el hilo, no en otra petición.
  const suprimido = await estaSuprimido(
    session.organizationId,
    row.conversation.channel,
    row.contact.waIdentity
  );
  return Response.json({
    contacto: { suprimido },
    messages: messages.map((r) =>
      serializeMessage(
        r.message,
        r.media,
        r.message.replyToWaMessageId
          ? citas.get(r.message.replyToWaMessageId) ?? null
          : null,
        reacciones.get(r.message.id) ?? []
      )
    ),
  });
});

// 039: id LOCAL del mensaje al que se responde citando (opcional).
const replyToMessageId = z.string().trim().min(1).max(64).optional();

// 008: además de texto, el body acepta ubicación y contactos (discriminado
// por `type`; sin `type` sigue siendo texto — compat con clientes previos).
const sendSchema = z.union([
  z.object({
    type: z.literal("text").optional(),
    // 022: el tope de aquí es el del canal que más admite; el de cada
    // canal lo comprueba el envío (`text_too_long`).
    text: z.string().trim().min(1).max(MAX_TEXT_CHARS_ANY_CHANNEL, TEXT_TOO_LONG_ANY_CHANNEL),
    replyToMessageId,
  }),
  z.object({
    type: z.literal("location"),
    location: z.object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      name: z.string().trim().max(1000).optional(),
      address: z.string().trim().max(1000).optional(),
    }),
    replyToMessageId,
  }),
  z.object({
    type: z.literal("contacts"),
    contacts: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(200),
          phone: z.string().trim().min(5).max(30),
        })
      )
      .min(1)
      .max(5),
    replyToMessageId,
  }),
]);

const SEND_ERROR_STATUS: Record<SendError["code"], number> = {
  sandbox_violation: 403,
  not_connected: 409,
  reconnect_required: 409,
  window_closed: 409,
  message_limit: 409,
  text_too_long: 422,
  meta_error: 422,
  meta_unavailable: 503,
  upload_failed: 502,
  reply_unavailable: 422,
};

export const POST = conSesion(async (session, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  const body = await parseBody(req, sendSchema);
  if (!body.ok) return body.response;

  try {
    const data = body.data;
    const result =
      "text" in data
        ? await sendText({
            conversationId: id,
            organizationId: session.organizationId,
            text: data.text,
            replyToMessageId: data.replyToMessageId,
          })
        : data.type === "location"
          ? await sendStructured({
              conversationId: id,
              organizationId: session.organizationId,
              kind: "location",
              location: data.location,
              replyToMessageId: data.replyToMessageId,
            })
          : await sendStructured({
              conversationId: id,
              organizationId: session.organizationId,
              kind: "contacts",
              contacts: data.contacts,
              replyToMessageId: data.replyToMessageId,
            });
    // 068: contestó una persona (desde la Bandeja o, por la API v1, con una
    // llave suya); la IA se hace a un lado, igual que si lo hubiera hecho
    // desde el teléfono. Solo tras un envío que salió.
    await pausarIaTrasEnvioDeLaBandeja(session.organizationId, id);
    return Response.json({ messageId: result.messageId });
  } catch (err) {
    if (err instanceof SendError) {
      return apiError(SEND_ERROR_STATUS[err.code], err.code, err.message);
    }
    throw err;
  }
});
