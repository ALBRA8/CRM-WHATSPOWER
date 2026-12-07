import { TG_PREFIX } from "@/server/conversations/inbox/identity";
import { ingerirPartes } from "@/server/conversations/inbox/partes";
import { splitInbound } from "@/server/conversations/inbox/remote-media";
import { getTelegramCredentialsByBotId } from "@/server/channels/telegram/credentials";

/**
 * 081 — Adaptador de entrada del canal de Telegram.
 *
 * Telegram entrega updates por webhook; la ruta ya validó el secreto y
 * resolvió el bot, y guarda el evento con el envoltorio
 * `{ botId, update }` — el `update` crudo de la Bot API y el bot que lo
 * recibió, porque el payload de Telegram NO identifica al bot y el dedup
 * necesita la pareja `(bot, update_id)`.
 *
 * De ahí en adelante corre el MISMO núcleo de ingesta que cualquier canal:
 * contacto, conversación, idempotencia y bus de eventos.
 */

export type TelegramIngestEnvelope = {
  botId: string;
  update: TelegramUpdate;
};

export type TelegramUpdate = {
  update_id?: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
  edited_channel_post?: TelegramMessage;
};

type TelegramChat = {
  id?: number | string;
  type?: string;
};

type TelegramFrom = {
  id?: number | string;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
};

type TelegramMessage = {
  message_id?: number;
  date?: number;
  text?: string;
  chat?: TelegramChat;
  from?: TelegramFrom;
};

/**
 * Lo que un `message` de Telegram aporta a la bandeja, ya normalizado.
 * `null` + motivo si el update no trae nada que guardar: el llamador lo
 * descarta con un aviso — jamás reventa el webhook.
 */
export type TelegramNormalizado =
  | {
      ok: true;
      /** El chat, sin prefijo: es a donde contesta el bot. */
      chatId: string;
      /** La persona que escribió, con el prefijo `tg:` (llave del contacto). */
      identity: string;
      profileName: string | null;
      /** Unix seconds, como lo consumen el resto de las ingestas. */
      timestamp: string;
      text: string;
    }
  | { ok: false; motivo: string };

/** Pura: normaliza un update de Telegram a lo que la bandeja sabe guardar. */
export function normalizarUpdate(update: TelegramUpdate): TelegramNormalizado {
  const msg = update.message;
  if (!msg) return { ok: false, motivo: "no es un mensaje (ediciones y posts de canal no alimentan la bandeja)" };

  const chatType = msg.chat?.type;
  // 081/D3: solo chats privados en esta entrega. Un grupo necesita decidir
  // qué es un contacto (¿la persona? ¿el grupo?) antes de crear filas.
  if (chatType !== "private") {
    return {
      ok: false,
      motivo: `chat.type=${chatType ?? "?"}: esta entrega solo recibe chats privados`,
    };
  }

  // Un bot no puede escribirle primero a otro bot: si un bot escribe, no hay
  // contacto que crear ni respuesta que esperar.
  if (msg.from?.is_bot === true) {
    return { ok: false, motivo: "el remitente es otro bot: descartado" };
  }

  const fromId = msg.from?.id;
  if (fromId === undefined || fromId === null || String(fromId).trim() === "") {
    return { ok: false, motivo: "sin from.id: sin identidad utilizable" };
  }

  const chatId = msg.chat?.id;
  if (chatId === undefined || chatId === null || String(chatId).trim() === "") {
    return { ok: false, motivo: "sin chat.id: no hay a dónde contestar" };
  }

  const text = typeof msg.text === "string" && msg.text.trim().length > 0 ? msg.text : null;
  // 081/D4: fotos, documentos y audios entran después, con su camino de
  // descarga (getFile); en esta entrega solo el texto alimenta la bandeja.
  if (!text) {
    return { ok: false, motivo: "sin texto: los adjuntos de Telegram quedan para después (spec 081, D4)" };
  }

  const nombre = [msg.from?.first_name, msg.from?.last_name]
    .filter((n) => typeof n === "string" && n.trim().length > 0)
    .map((n) => (n as string).trim())
    .join(" ");
  const profileName =
    nombre ||
    (msg.from?.username ? `@${msg.from.username}` : null) ||
    null;

  const dateSeconds = Number.isFinite(msg.date) ? Math.floor(msg.date as number) : Math.floor(Date.now() / 1000);

  return {
    ok: true,
    chatId: String(chatId),
    identity: `${TG_PREFIX}${fromId}`,
    profileName,
    timestamp: String(dateSeconds),
    text,
  };
}

/**
 * El id con el que el núcleo de ingesta deduplica: `(bot, update_id)`.
 *
 * El `update_id` de Telegram es único POR BOT — dos bots distintos pueden
 * entregar el mismo número — y el índice único de `wa_message_id` es global,
 * así que el id lleva el bot dentro. El prefijo `tg_` separa el espacio de
 * los ids de WhatsApp e Instagram. El `message_id` de Telegram NO sirve para
 * esto: es por chat.
 */
export function idDeIngesta(botId: string, updateId: number | undefined): string | null {
  if (updateId === undefined || !Number.isInteger(updateId) || updateId < 0) return null;
  return `tg_${botId}_${updateId}`;
}

/** El evento guardado, procesado (la ruta y el barrido llegan aquí). */
export async function processTelegramPayload(payload: unknown): Promise<void> {
  const envoltorio = payload as TelegramIngestEnvelope;
  const botId = envoltorio?.botId;
  const update = envoltorio?.update;
  if (!botId || typeof botId !== "string" || !update || typeof update !== "object") {
    console.warn("[telegram] envoltorio de evento sin botId o sin update: descartado");
    return;
  }

  const creds = await getTelegramCredentialsByBotId(botId);
  if (!creds) {
    console.warn(
      `[telegram] update para un bot desconocido (${botId}): guarda la conexión en Configuración -> Telegram para recibir mensajes`
    );
    return;
  }

  await processTelegramUpdate(creds, botId, update);
}

/** El update ya con su bot: normalizar e ingerir. */
export async function processTelegramUpdate(
  creds: { organizationId: string },
  botId: string,
  update: TelegramUpdate
): Promise<void> {
  const normalizado = normalizarUpdate(update);
  if (!normalizado.ok) {
    console.log(`[telegram] update ${update.update_id ?? "?"} descartado: ${normalizado.motivo}`);
    return;
  }

  const idIngesta = idDeIngesta(botId, update.update_id);
  // Nunca llega aquí sin id: la ruta solo guarda envoltorios con bot_id, y el
  // id se deriva de él. La defensa es por si el flujo cambia algún día.
  if (!idIngesta) {
    console.warn(`[telegram] update ${update.update_id ?? "?"} sin update_id utilizable: descartado`);
    return;
  }

  await ingerirPartes(
    {
      organizationId: creds.organizationId,
      identity: {
        identity: normalizado.identity,
        channel: "telegram",
        phone: null,
        waUserId: null,
        profileName: normalizado.profileName,
      },
      timestamp: normalizado.timestamp,
      threadRef: null,
    },
    idIngesta,
    splitInbound(normalizado.text, null, "telegram")
  );
}
