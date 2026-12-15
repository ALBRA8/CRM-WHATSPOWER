import type { WebhookPayload } from "@/server/conversations/inbox/webhook";
import { processEchoesValue, processMessagesValue } from "@/server/conversations/inbox/ingest";
import { processTemplateStatusValue } from "@/server/channels/whatsapp/template-events";
import { processAccountUpdateValue } from "@/server/channels/whatsapp/account-events";
import { processMetaInstagramPayload } from "@/server/channels/instagram/ingest";
import { processMetaPagePayload } from "@/server/channels/messenger/ingest";
import { processZernioPayload } from "@/server/channels/zernio/dispatch";
import { processQrEntrega } from "@/server/channels/whatsapp/qr/ingest";
import { processTelegramPayload } from "@/server/channels/telegram/ingest";
import { lanzarFalloDePrueba } from "@/server/platform/dev/webhook-fallo";
import type { FuenteWebhook } from "./eventos";

/**
 * 047 — Quién procesa cada evento guardado. Antes cada ruta llamaba a su
 * procesador dentro de un `after()`; ahora lo llaman igual la ruta (en el
 * caso normal) y el barrido (al reintentar), así que vive en un solo lugar.
 *
 * Lanza si el procesamiento falla: eso es lo que hace que se reintente. Lo
 * que la ingesta descarta a propósito (un tipo no soportado, un mensaje sin
 * identidad) no lanza y no se reintenta.
 */
export async function procesarFuente(
  fuente: FuenteWebhook,
  payload: unknown
): Promise<void> {
  // Solo con mocks: el arnés E2E inyecta fallos aquí (no-op en producción).
  lanzarFalloDePrueba();
  switch (fuente) {
    case "whatsapp":
      return procesarWhatsapp(payload as WebhookPayload);
    case "meta_instagram":
      return processMetaInstagramPayload(payload);
    case "meta_messenger":
      return processMetaPagePayload(payload);
    case "zernio":
      return processZernioPayload(payload);
    case "whatsapp_qr": {
      // 080 — La entrega firmada del puente: mismo camino que Meta, con el
      // orgId que ya validó la ruta.
      return processQrEntrega(payload as Parameters<typeof processQrEntrega>[0]);
    }
    case "telegram":
      // 081 — El envoltorio { botId, update } que armó la ruta del webhook.
      return processTelegramPayload(payload);
  }
}

/** El cuerpo de un webhook de WhatsApp: mensajes, echos de coexistence, estados de plantillas y avisos de la cuenta. */
async function procesarWhatsapp(payload: WebhookPayload): Promise<void> {
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (!change.value) continue;
      if (change.field === "messages") {
        await processMessagesValue(change.value);
      } else if (change.field === "smb_message_echoes") {
        // 008: mensajes enviados a mano desde la app del teléfono (coexistence)
        await processEchoesValue(change.value);
      } else if (change.field === "message_template_status_update") {
        await processTemplateStatusValue(entry.id ?? null, change.value);
      } else if (change.field === "account_update") {
        // 082: el negocio se desconectó (desde la app del teléfono, o Meta por él)
        await processAccountUpdateValue(entry.id ?? null, change.value);
      }
      // otros fields: ignorar sin error
    }
  }
}
