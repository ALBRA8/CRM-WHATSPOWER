import { getEnv } from "@/lib/env";
import { MetaApiError } from "@/lib/meta/client";
import type { TelegramCredentials } from "@/server/channels/telegram/credentials";

/**
 * 081 — Frontera de salida del canal de Telegram (Constitución II: todo
 * request a una plataforma pasa por un único módulo).
 *
 * Telegram Bot API OFICIAL, y solo ella (arquitectura P5): nada de MTProto,
 * clientes no oficiales ni terceros. Nada de polling: el canal recibe por
 * webhook y contesta por aquí.
 *
 * La respuesta de la Bot API siempre es `{ ok: true, result }` o
 * `{ ok: false, error_code, description }`: se traduce al `MetaApiError` que
 * el resto del CRM ya sabe interpretar (incluido `isAuthError`, que pausa
 * envíos y pide reconectar).
 */

export function telegramBotApiBase(): string {
  return getEnv().TELEGRAM_BOT_API_BASE_URL.replace(/\/$/, "");
}

/** El tope del Bot API para un texto, en CARACTERES (los cuenta la plataforma). */
export const TELEGRAM_TEXT_MAX_CHARS = 4096;

export function fitsTelegramText(text: string): boolean {
  return [...text].length <= TELEGRAM_TEXT_MAX_CHARS;
}

export type TelegramSendResult = { platformMessageId: string };

/** Llamada genérica a un método de la Bot API: `{ ok: true, result }`. */
async function callBotApi<T>(
  credentials: Pick<TelegramCredentials, "botToken">,
  method: string,
  body: Record<string, unknown>
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${telegramBotApiBase()}/bot${credentials.botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (cause) {
    throw new MetaApiError("No se pudo contactar la Bot API de Telegram", {
      status: 0,
      details: cause,
    });
  }

  const text = await res.text();
  let json: { ok?: boolean; result?: unknown; error_code?: number; description?: string } | null =
    null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // respuesta no-JSON: se conserva como detalles del error
  }

  if (!res.ok || !json?.ok) {
    throw new MetaApiError(json?.description ?? `HTTP ${res.status}`, {
      status: res.status,
      code: json?.error_code ?? null,
      details: json ?? text,
    });
  }
  return json.result as T;
}

/**
 * `getMe`: quién es el bot detrás del token. Es la prueba de conexión
 * («probar y guardar»): un token que no sirve no llega a la base.
 */
export async function getTelegramBot(
  credentials: Pick<TelegramCredentials, "botToken">
): Promise<{
  botId: string;
  username: string | null;
}> {
  const me = await callBotApi<{ id?: number; username?: string }>(credentials, "getMe", {});
  if (typeof me?.id !== "number") {
    throw new MetaApiError("La Bot API no devolvió la identidad del bot", {
      status: 500,
    });
  }
  return { botId: String(me.id), username: me.username ?? null };
}

/**
 * Da de alta el webhook del bot apuntando aquí, con el secreto que Telegram
 * devolverá en `X-Telegram-Bot-Api-Secret-Token`. Solo `message`: los demás
 * updates (ediciones, reacciones de canales…) no alimentan la bandeja.
 */
export async function setTelegramWebhook(
  credentials: Pick<TelegramCredentials, "botToken" | "webhookToken">,
  url: string
): Promise<void> {
  await callBotApi(credentials, "setWebhook", {
    url,
    secret_token: credentials.webhookToken,
    allowed_updates: ["message"],
    // Reconectar no debe reventar mensajes que quedaron en cola del bot.
    drop_pending_updates: false,
  });
}

/** Baja del webhook (desconectar): Telegram deja de entregar de inmediato. */
export async function deleteTelegramWebhook(
  credentials: Pick<TelegramCredentials, "botToken">
): Promise<void> {
  await callBotApi(credentials, "deleteWebhook", { drop_pending_updates: false });
}

/** Texto libre: el método del envío. El tope de 4,096 lo comprueba `sendText` ANTES. */
export async function sendTelegramMessage(input: {
  credentials: TelegramCredentials;
  /** El chat al que se contesta, sin el prefijo `tg:`. */
  chatId: string;
  text: string;
}): Promise<TelegramSendResult> {
  if (!fitsTelegramText(input.text)) {
    throw new MetaApiError(`El texto pasa de ${TELEGRAM_TEXT_MAX_CHARS} caracteres`, {
      status: 400,
    });
  }
  const res = await callBotApi<{ message_id?: number }>(
    input.credentials,
    "sendMessage",
    { chat_id: input.chatId, text: input.text }
  );
  return {
    // `message_id` es por CHAT, no global: nunca se usa como llave única.
    platformMessageId: String(res?.message_id ?? `tg_${Date.now()}`),
  };
}

/**
 * 081/D7 — Fotos y documentos por la Bot API (transporte listo, envío del CRM
 * cerrado: `outboundMedia: false` hasta que exista el camino de subida por URL
 * o multipart). Los métodos están aquí, probados en unitarias, para que
 * habilitarlos sea declarar la capacidad, no escribir transporte nuevo.
 */
export async function sendTelegramPhoto(input: {
  credentials: TelegramCredentials;
  chatId: string;
  /** URL pública de la foto (Telegram la descarga él mismo). */
  photoUrl: string;
  caption?: string;
}): Promise<TelegramSendResult> {
  const res = await callBotApi<{ message_id?: number }>(input.credentials, "sendPhoto", {
    chat_id: input.chatId,
    photo: input.photoUrl,
    caption: input.caption,
  });
  return { platformMessageId: String(res?.message_id ?? `tg_${Date.now()}`) };
}

export async function sendTelegramDocument(input: {
  credentials: TelegramCredentials;
  chatId: string;
  documentUrl: string;
  caption?: string;
}): Promise<TelegramSendResult> {
  const res = await callBotApi<{ message_id?: number }>(
    input.credentials,
    "sendDocument",
    { chat_id: input.chatId, document: input.documentUrl, caption: input.caption }
  );
  return { platformMessageId: String(res?.message_id ?? `tg_${Date.now()}`) };
}
