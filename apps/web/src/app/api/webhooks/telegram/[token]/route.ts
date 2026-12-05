import { channelDisabledResponse, isChannelEnabled } from "@/server/channels/enabled";
import {
  getTelegramCredentialsByWebhookTokenHash,
  type TelegramCredentials,
} from "@/server/channels/telegram/credentials";
import { hashDeWebhookToken, secretoCoincide } from "@/server/channels/telegram/webhook-secreto";
import { recibirEvento } from "@/server/channels/webhooks/recibir";

/**
 * 081 — Webhook público de Telegram.
 *
 * Dos capas, con el mismo secreto:
 * 1. El segmento `[token]` de la URL: su SHA-256 busca la fila de
 *    credenciales que debe recibir la entrega. Sin fila → 404 mudo, como
 *    cualquier canal apagado o URL inventada.
 * 2. El header `X-Telegram-Bot-Api-Secret-Token`, que Telegram devuelve con
 *    el `secret_token` dado de alta en `setWebhook`: debe coincidir con el
 *    segmento (comparación a tiempo constante). Si no → 401.
 *
 * Con el canal apagado la ruta NO existe: 404 antes de mirar nada (ADR-001),
 * igual que el resto de superficies de un canal desactivado.
 *
 * Telegram no hace handshake de verificación: no hay GET.
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }> };

export async function POST(req: Request, { params }: Params) {
  // Un canal apagado no tiene webhook: 404 mudo, sin revelar nada.
  if (!isChannelEnabled("telegram")) return channelDisabledResponse();

  const { token: segmento } = await params;
  const creds: TelegramCredentials | null =
    await getTelegramCredentialsByWebhookTokenHash(hashDeWebhookToken(segmento));
  if (!creds) {
    return new Response(null, { status: 404 });
  }

  // Capa 2: el secreto que Telegram devuelve por header.
  if (!secretoCoincide(req.headers.get("x-telegram-bot-api-secret-token"), segmento)) {
    return new Response(null, { status: 401 });
  }

  const rawBody = await req.text();
  let update: unknown;
  try {
    update = JSON.parse(rawBody);
  } catch {
    // body ilegible: 200 igualmente (Telegram reintenta y terminaría desactivando)
    return Response.json({ received: true });
  }

  // El update no identifica al bot: el envoltorio lleva el bot que la capa 1
  // resolvió. Con él se enruta el evento guardado y se deduplica la ingesta
  // por (bot, update_id).
  return recibirEvento(
    "telegram",
    { botId: creds.botId, update },
    rawBody,
    "telegram"
  );
}
