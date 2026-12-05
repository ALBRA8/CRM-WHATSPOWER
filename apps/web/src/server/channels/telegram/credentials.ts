import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { decryptSecret, encryptSecret } from "@/lib/crypto";

/**
 * 081 — Credenciales del canal de Telegram.
 *
 * Mismo contrato que las de Instagram y Messenger (server/channels/<canal>/credentials.ts):
 * el token viaja descifrado solo en memoria y nunca sale en una respuesta de
 * la API — hacia fuera se expone únicamente su cola.
 *
 * Dos piezas más que en los canales de Meta:
 * - `botId` (el prefijo numérico del token) es la llave estable del bot: el
 *   `update_id` de Telegram es único POR BOT, así que el dedup de la ingesta
 *   lleva el bot en el id, y el evento guardado se enruta por él. También
 *   sobrevive a la rotación del token: rotar el bot solo cambia la cola.
 * - `webhookToken` es el secreto que esta instancia elige al conectar y que
 *   Telegram devuelve en `X-Telegram-Bot-Api-Secret-Token`. Se guarda cifrado
 *   (se re-usa para re-registrar el webhook) y con su SHA-256 en claro: por
 *   ese índice se encuentra la fila que debe recibir una entrega, sin
 *   descifrar nada.
 */

export type TelegramCredentials = {
  id: string;
  organizationId: string;
  botId: string;
  username: string | null;
  status: "connected" | "reconnect_required";
  botToken: string;
  webhookToken: string;
};

type Row = typeof schema.telegramCredentials.$inferSelect;

function toCredentials(row: Row): TelegramCredentials {
  return {
    id: row.id,
    organizationId: row.organizationId,
    botId: row.botId,
    username: row.username,
    status: row.status,
    botToken: decryptSecret({
      cipher: row.botTokenCipher,
      iv: row.botTokenIv,
      tag: row.botTokenTag,
    }),
    webhookToken: decryptSecret({
      cipher: row.webhookTokenCipher,
      iv: row.webhookTokenIv,
      tag: row.webhookTokenTag,
    }),
  };
}

export async function getTelegramCredentialsByOrg(
  organizationId: string
): Promise<TelegramCredentials | null> {
  const rows = await getDb()
    .select()
    .from(schema.telegramCredentials)
    .where(eq(schema.telegramCredentials.organizationId, organizationId))
    .limit(1);
  return rows[0] ? toCredentials(rows[0]) : null;
}

/** Enrutado del evento guardado: el ingoable trae el bot que lo recibió. */
export async function getTelegramCredentialsByBotId(
  botId: string
): Promise<TelegramCredentials | null> {
  const rows = await getDb()
    .select()
    .from(schema.telegramCredentials)
    .where(eq(schema.telegramCredentials.botId, botId))
    .limit(1);
  return rows[0] ? toCredentials(rows[0]) : null;
}

/** Enrutado de la entrega: el hash del secreto del webhook es único. */
export async function getTelegramCredentialsByWebhookTokenHash(
  webhookTokenHash: string
): Promise<TelegramCredentials | null> {
  const rows = await getDb()
    .select()
    .from(schema.telegramCredentials)
    .where(eq(schema.telegramCredentials.webhookTokenHash, webhookTokenHash))
    .limit(1);
  return rows[0] ? toCredentials(rows[0]) : null;
}

/**
 * Ids de la Bot API: `<bot_id>:<secreto>`. El prefijo es público por
 * naturaleza (viaja en las URLs de la propia API) y estable entre rotaciones.
 */
export function botIdDeToken(token: string): string | null {
  const prefijo = token.split(":")[0] ?? "";
  return /^\d{4,}$/.test(prefijo) ? prefijo : null;
}

/**
 * Genera el secreto del webhook: lo que Telegram exige para el par
 * (URL, `secret_token`) — 1..256 de `[A-Za-z0-9_-]`. Es el segmento de la URL
 * y el valor del header; dos capas con un solo secreto.
 */
export function nuevoWebhookToken(): string {
  const alfabeto = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < 48; i++) {
    out += alfabeto[Math.floor(Math.random() * alfabeto.length)];
  }
  return out;
}

/**
 * Guarda (o reconecta) las credenciales del bot de la organización.
 * Un bot ya conectado por otro negocio se rechaza ANTES de llamar aquí: el
 * índice `telegram_credentials_bot_uq` es la última barrera.
 */
export async function saveTelegramCredentials(input: {
  organizationId: string;
  botId: string;
  username: string | null;
  botToken: string;
  webhookToken: string;
  webhookTokenHash: string;
}): Promise<void> {
  const db = getDb();
  const token = encryptSecret(input.botToken);
  const webhook = encryptSecret(input.webhookToken);
  const existing = await getTelegramCredentialsByOrg(input.organizationId);

  const values = {
    organizationId: input.organizationId,
    botId: input.botId,
    username: input.username,
    botTokenCipher: token.cipher,
    botTokenIv: token.iv,
    botTokenTag: token.tag,
    webhookTokenCipher: webhook.cipher,
    webhookTokenIv: webhook.iv,
    webhookTokenTag: webhook.tag,
    webhookTokenHash: input.webhookTokenHash,
    status: "connected" as const,
    updatedAt: new Date(),
  };

  if (existing) {
    await db
      .update(schema.telegramCredentials)
      .set(values)
      .where(eq(schema.telegramCredentials.id, existing.id));
    return;
  }
  await db
    .insert(schema.telegramCredentials)
    .values({ id: newId("credentials"), ...values });
}

/** El token murió (rotado o revocado): se pausan los envíos y la UI pide reconectar. */
export async function markTelegramReconnectRequired(
  organizationId: string
): Promise<void> {
  await getDb()
    .update(schema.telegramCredentials)
    .set({ status: "reconnect_required", updatedAt: new Date() })
    .where(eq(schema.telegramCredentials.organizationId, organizationId));
}

/** Desconectar: la fila se va, el webhook queda huérfano hasta que Telegram lo deje de llamar. */
export async function deleteTelegramCredentials(
  organizationId: string
): Promise<void> {
  await getDb()
    .delete(schema.telegramCredentials)
    .where(eq(schema.telegramCredentials.organizationId, organizationId));
}

export function tokenLast4(token: string): string {
  return token.slice(-4);
}
