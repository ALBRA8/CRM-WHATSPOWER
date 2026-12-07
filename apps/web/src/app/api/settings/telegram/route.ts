import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { getEnv } from "@/lib/env";
import { MetaApiError } from "@/lib/meta/client";
import { isChannelEnabled, channelDisabledResponse } from "@/server/channels/enabled";
import {
  botIdDeToken,
  deleteTelegramCredentials,
  getTelegramCredentialsByBotId,
  getTelegramCredentialsByOrg,
  nuevoWebhookToken,
  saveTelegramCredentials,
  tokenLast4,
} from "@/server/channels/telegram/credentials";
import { deleteTelegramWebhook, getTelegramBot, setTelegramWebhook } from "@/server/channels/telegram/send";
import { hashDeWebhookToken } from "@/server/channels/telegram/webhook-secreto";

export const dynamic = "force-dynamic";

/**
 * 081 — Estado de la conexión de Telegram (el token nunca sale entero; el
 * secreto del webhook solo viaja dentro de su URL, que es la misma pieza que
 * la Bot API ya conoce).
 */
export const GET = withAuth(async (session) => {
  if (!isChannelEnabled("telegram")) return channelDisabledResponse();
  const creds = await getTelegramCredentialsByOrg(session.organizationId);
  if (!creds) return Response.json({ connection: null });
  return Response.json({
    connection: {
      botId: creds.botId,
      username: creds.username,
      status: creds.status,
      tokenLast4: tokenLast4(creds.botToken),
      webhookUrl: telegramWebhookUrl(creds.webhookToken),
    },
  });
});

const putSchema = z.object({
  // La Bot API espera `<bot_id>:<secreto>`; se valida la forma ANTES de llamar.
  token: z
    .string()
    .trim()
    .regex(/^\d{4,}:[A-Za-z0-9_-]{20,}$/, "El token no tiene la forma de un bot token de Telegram"),
});

/**
 * Conecta el bot: se prueba contra la Bot API ANTES de guardar (un token que
 * no sirve no llega a la base), se genera el secreto del webhook, se guarda
 * cifrado y se da de alta el webhook con `setWebhook`. Solo el propietario.
 */
export const PUT = withAuth(async (session, req: Request) => {
  if (!isChannelEnabled("telegram")) return channelDisabledResponse();
  if (session.role !== "owner") {
    return apiError(403, "forbidden", "Solo el propietario puede conectar el bot");
  }
  const body = await parseBody(req, putSchema);
  if (!body.ok) return body.response;

  const token = body.data.token;
  const botIdDelToken = botIdDeToken(token);
  if (!botIdDelToken) {
    return apiError(422, "invalid_token", "El token no tiene la forma de un bot token de Telegram");
  }

  // ¿Lo quiere otro negocio? El índice único sería la última barrera; el
  // mensaje claro va antes: un bot solo puede entregar updates a UN webhook.
  const tomado = await getTelegramCredentialsByBotId(botIdDelToken);
  if (tomado && tomado.organizationId !== session.organizationId) {
    return apiError(
      409,
      "bot_taken",
      "Ese bot ya está conectado en otra organización: un bot entrega sus updates a un solo webhook"
    );
  }

  let me: { botId: string; username: string | null };
  try {
    me = await getTelegramBot({ botToken: token });
  } catch (err) {
    return translate(err, "El token no corresponde a un bot válido o la Bot API no respondió");
  }
  if (me.botId !== botIdDelToken) {
    return apiError(
      422,
      "id_mismatch",
      `El token pertenece al bot ${me.botId}, no a ${botIdDelToken}`
    );
  }

  // El secreto del webhook se RENUEVA en cada conexión: rotar el token del
  // bot (o reconectar) invalida la URL anterior sin downtime — Telegram deja
  // de entregar a la vieja y empieza con la nueva tras el setWebhook.
  const webhookToken = nuevoWebhookToken();
  const url = telegramWebhookUrl(webhookToken);

  try {
    await setTelegramWebhook({ botToken: token, webhookToken }, url);
  } catch (err) {
    return translate(
      err,
      "La Bot API rechazó el alta del webhook: revisa que APP_BASE_URL sea pública y https"
    );
  }

  await saveTelegramCredentials({
    organizationId: session.organizationId,
    botId: me.botId,
    username: me.username,
    botToken: token,
    webhookToken,
    webhookTokenHash: hashDeWebhookToken(webhookToken),
  });

  return Response.json({ ok: true, botId: me.botId, username: me.username, webhookUrl: url });
});

/** Desconecta: baja el webhook en la Bot API y borra las credenciales. */
export const DELETE = withAuth(async (session) => {
  if (!isChannelEnabled("telegram")) return channelDisabledResponse();
  if (session.role !== "owner") {
    return apiError(403, "forbidden", "Solo el propietario puede desconectar el bot");
  }
  const creds = await getTelegramCredentialsByOrg(session.organizationId);
  if (creds) {
    // Best-effort: si la Bot API no responde, se desconecta igual — sin fila,
    // el webhook local ya no entrega nada.
    try {
      await deleteTelegramWebhook(creds);
    } catch (err) {
      console.warn(
        "[telegram] no se pudo bajar el webhook en la Bot API; se desconecta igual:",
        err instanceof Error ? err.message : String(err)
      );
    }
    await deleteTelegramCredentials(session.organizationId);
  }
  return Response.json({ ok: true });
});

function telegramWebhookUrl(webhookToken: string): string {
  const base = getEnv().APP_BASE_URL.replace(/\/$/, "");
  return `${base}/api/webhooks/telegram/${webhookToken}`;
}

function translate(err: unknown, invalidMessage: string): Response {
  if (err instanceof MetaApiError) {
    if (err.isAuthError) {
      return apiError(422, "invalid_token", invalidMessage);
    }
    if (err.status === 0 || err.status >= 500) {
      return apiError(
        503,
        "platform_unavailable",
        "No se pudo contactar la Bot API de Telegram; intenta de nuevo"
      );
    }
    return apiError(422, "invalid_token", err.message);
  }
  throw err;
}
