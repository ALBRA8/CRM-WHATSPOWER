import { normalizeMx } from "@/lib/meta/client";
import type {
  WebhookMediaPayload,
  WebhookMessage,
  WebhookValue,
} from "@/server/conversations/inbox/webhook";
import { citaDelWebhook } from "@/server/conversations/inbox/quotes";
import { resolveIdentity } from "@/server/conversations/inbox/identity";
import { applyStatusUpdate } from "@/server/conversations/inbox/status";
import {
  ingestInboundMessage,
  ingestManualEcho,
  mediaInputFrom,
  tipoDeEntrante,
  contenidoEntrante,
  type MediaInput,
} from "@/server/conversations/inbox/ingest";
import { registrarReaccionWhatsApp } from "@/server/conversations/inbox/reacciones";
import { registrarEdicionWhatsApp } from "@/server/conversations/inbox/ediciones";
import { anuncioDeWhatsapp } from "@/server/attribution/referral";
import { getQrConnectionByOrg, markQrReconnectRequired, saveQrConnection } from "./credentials";
import type { EstadoPuente } from "./bridge";

/**
 * 080 — Ingesta de los eventos que entrega el puente QR.
 *
 * El puente manda el MISMO objeto `value` que Meta manda por su webhook
 * (messages, statuses, contacts), más dos diferencias honestas:
 *
 * 1. La organización no se resuelve por phone_number_id (una conexión QR no
 *    tiene uno): llega en el cuerpo firmado de la entrega, que la ruta ya
 *    validó. Aquí se confía en ese orgId y se comprueba que la organización
 *    tenga la conexión QR (si la soltó mientras el puente seguía entregando,
 *    el evento se descarta).
 * 2. Los adjuntos no tienen id de Graph: el puente los baja de la sesión y
 *    los manda en base64 (`data_b64` en el payload del adjunto). Se escriben
 *    al volumen al registrar el asset, sin descarga posterior.
 *
 * El resto es el mismo camino que la vía oficial: reacciones, citas, anuncios,
 * acuses, despacho al cerebro — todo lo hereda.
 */

/** El cuerpo que el puente entrega en POST /api/webhooks/wa-qr. */
export type EntregaQr = {
  orgId: string;
  event?: "logged_out";
  /** El `value` con la forma del webhook de Meta. */
  value: WebhookValue;
};

/**
 * El adjunto QR: como el de Meta (`mime_type`, `caption`, `filename`) pero
 * con los bytes en vez de un id de Graph.
 */
type MediaPayloadQr = WebhookMediaPayload & { data_b64?: string };

/** true si el payload de un adjunto trae los bytes del puente. */
function dataB64De(msg: WebhookMessage): string | null {
  const media =
    msg.image ?? msg.video ?? msg.audio ?? msg.document ?? msg.sticker;
  const data = (media as MediaPayloadQr | undefined)?.data_b64;
  return typeof data === "string" && data.length > 0 ? data : null;
}

/**
 * El MediaInput de un adjunto QR. La forma del mensaje es la de Meta, así que
 * `mediaInputFrom` vale para todo menos por el id: si el payload trae bytes,
 * se sustituye por el camino de «ya llegó al disco» (080).
 */
export function mediaInputQr(msg: WebhookMessage): MediaInput | null {
  const base = mediaInputFrom(msg);
  const dataB64 = dataB64De(msg);
  if (base) {
    if (!dataB64) return base;
    return { ...base, bytesB64: dataB64, fetchStatus: "available" };
  }
  // Sin base puede haber adjunto igual: por QR el payload no lleva id de
  // Graph (por eso `mediaInputFrom` lo suelta), pero si trae bytes, esos
  // bytes SON el adjunto.
  if (!dataB64) return null;
  const kind = msg.type;
  if (!["image", "video", "audio", "document", "sticker"].includes(kind)) return null;
  const media = msg[kind as "image" | "video" | "audio" | "document" | "sticker"] as
    | WebhookMediaPayload
    | undefined;
  if (!media) return null;
  return {
    kind: kind as MediaInput["kind"],
    waMediaId: null,
    mimeType: media.mime_type ?? null,
    fileName: media.filename ?? null,
    caption: media.caption ?? null,
    payload: null,
    fetchStatus: "available",
    bytesB64: dataB64,
  };
}

/**
 * Procesa una entrega del puente ya autenticada. La organización viene del
 * cuerpo firmado; si su conexión QR ya no está (la soltaron en Configuración
 * mientras el puente seguía entregando), se descarta con un aviso — igual
 * que la vía oficial hace con un phone_number_id desconocido.
 */
export async function processQrEntrega(entrega: EntregaQr): Promise<void> {
  const { orgId, value } = entrega;
  if (!orgId || !value) return;

  // La organización tiene que tener la conexión QR: si la soltó en
  // Configuración mientras el puente seguía entregando, el evento se
  // descarta con su aviso — igual que la vía oficial hace con un
  // phone_number_id desconocido.
  const fila = await getQrConnectionByOrg(orgId).catch(() => null);
  if (!fila) {
    console.warn(
      `[qr-webhook] evento para organización sin conexión QR (${orgId}): descartado`
    );
    return;
  }

  if (entrega.event === "logged_out") {
    await markQrReconnectRequired(orgId).catch(() => {});
    return;
  }

  // El número quedó vinculado al escanear el QR: guardar la fila si la
  // entrega la confirma (idempotente).
  const phone = value.metadata?.display_phone_number;
  if (phone && (value.messages?.length || value.message_echoes?.length)) {
    const pushName = value.contacts?.[0]?.profile?.name ?? null;
    await saveQrConnection({
      organizationId: orgId,
      phone: normalizeMx(phone),
      pushName,
    }).catch(() => {});
  }

  for (const status of value.statuses ?? []) {
    await applyStatusUpdate(orgId, status);
  }

  for (const echo of value.message_echoes ?? []) {
    // 008 en QR: el dueño mandó a mano desde la app del teléfono (fromMe).
    const clase = tipoDeEntrante(echo.type);
    if (clase === "edicion") {
      await registrarEdicionWhatsApp(orgId, echo, { tipo: "negocio" });
      continue;
    }
    if (clase !== "normal" && clase !== "sin_vista") continue;
    if (!echo.to) {
      console.warn(`[qr-webhook] echo ${echo.id} sin destinatario: descartado`);
      continue;
    }
    try {
      await ingestManualEcho(orgId, echo);
    } catch (err) {
      console.error(`[qr-webhook] error procesando echo ${echo.id}:`, err);
    }
  }

  for (const msg of value.messages ?? []) {
    await procesarMensajeQr(orgId, msg, value);
  }
}

/** Un mensaje entrante por QR, mismo trato que el webhook oficial. */
async function procesarMensajeQr(
  organizationId: string,
  msg: WebhookMessage,
  value: WebhookValue
): Promise<void> {
  const clase = tipoDeEntrante(msg.type);
  if (clase === "reaccion") {
    await registrarReaccionWhatsApp(organizationId, msg, value.contacts);
    return;
  }
  if (clase === "ignorar") return;
  if (clase === "edicion") {
    await registrarEdicionWhatsApp(organizationId, msg, {
      tipo: "cliente",
      contacts: value.contacts,
    });
    return;
  }
  if (clase === "sin_vista") {
    const quien = resolveIdentity(msg, value.contacts);
    if (!quien) {
      console.warn(`[qr-webhook] mensaje ${msg.id} sin identidad utilizable: descartado`);
      return;
    }
    console.log(
      `[qr-webhook] mensaje ${msg.id} de tipo «${msg.type}»: se guarda sin vista propia`
    );
    await ingestInboundMessage({
      organizationId,
      identity: quien,
      waMessageId: msg.id,
      type: msg.type,
      text: null,
      timestamp: msg.timestamp,
      media: null,
      replyToWaMessageId: citaDelWebhook(msg),
      anuncio: anuncioDeWhatsapp(msg.referral),
      despertar: false,
    });
    return;
  }

  const contenido = contenidoEntrante(msg);
  if (!contenido) {
    console.warn(
      `[qr-webhook] respuesta de botón ${msg.id} (${msg.type}) sin rótulo ni identificador: descartada`
    );
    return;
  }
  const resolved = resolveIdentity(msg, value.contacts);
  if (!resolved) {
    console.warn(
      `[qr-webhook] mensaje ${msg.id} sin identidad utilizable (sin from ni from_user_id): descartado`
    );
    return;
  }
  await ingestInboundMessage({
    organizationId,
    identity: resolved,
    waMessageId: msg.id,
    type: contenido.type,
    text: contenido.text,
    timestamp: msg.timestamp,
    media: mediaInputQr(msg),
    replyToWaMessageId: citaDelWebhook(msg),
    anuncio: anuncioDeWhatsapp(msg.referral),
  });
}

/**
 * El puente confirmó que la sesión quedó vinculada tras el escaneo: guarda (o
 * renueva) la fila de la organización con el número conectado. La llama la
 * ruta de settings cuando el estado del puente pasa a `connected`.
 */
export function sincronizarConexionQrDesdeEstado(
  organizationId: string,
  estado: EstadoPuente
): Promise<void> {
  if (estado.state !== "connected" || !estado.phone) return Promise.resolve();
  return saveQrConnection({
    organizationId,
    phone: normalizeMx(estado.phone),
    pushName: estado.pushName,
  }).catch(() => {});
}
