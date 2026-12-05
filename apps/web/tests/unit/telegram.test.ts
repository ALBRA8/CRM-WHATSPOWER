import { describe, expect, it } from "vitest";
import { botIdDeToken, nuevoWebhookToken } from "@/server/channels/telegram/credentials";
import {
  idDeIngesta,
  normalizarUpdate,
  type TelegramUpdate,
} from "@/server/channels/telegram/ingest";
import {
  hashDeWebhookToken,
  secretoCoincide,
} from "@/server/channels/telegram/webhook-secreto";
import {
  capabilitiesFor,
  textFits,
  textLimitMessage,
  windowMsFor,
  MAX_TEXT_CHARS_ANY_CHANNEL,
} from "@/server/channels/capabilities";

/**
 * 081 — El canal de Telegram, en sus piezas puras: el secreto del webhook en
 * dos capas, el dedup por (bot, update_id), la normalización del update y lo
 * que la capacidad declara (sin ventana, tope de 4,096 caracteres).
 */

describe("el secreto del webhook se verifica en dos capas", () => {
  const secreto = "kX3_9pQwLzTm-BcV1aR7sYfH2nJdEuIoPqWgZxMbCa5";
  const segmento = secreto;

  it("el mismo secreto tiene el mismo hash: por él se busca la fila", () => {
    expect(hashDeWebhookToken(secreto)).toBe(hashDeWebhookToken(secreto));
    expect(hashDeWebhookToken(secreto)).not.toBe(hashDeWebhookToken("otro"));
  });

  it("header que coincide con el segmento: pasa (Telegram devuelve el secret_token)", () => {
    expect(secretoCoincide(secreto, segmento)).toBe(true);
  });

  it("header ausente: no pasa", () => {
    expect(secretoCoincide(null, segmento)).toBe(false);
  });

  it("header adulterado: no pasa, carácter a carácter y en longitud", () => {
    expect(secretoCoincide("x" + secreto.slice(1), segmento)).toBe(false);
    expect(secretoCoincide(secreto + "x", segmento)).toBe(false);
    expect(secretoCoincide("", segmento)).toBe(false);
  });
});

describe("el dedup de la ingesta es por (bot, update_id)", () => {
  it("el mismo update de la misma entrega dos veces lleva al MISMO id", () => {
    expect(idDeIngesta("555000111", 9001)).toBe("tg_555000111_9001");
    expect(idDeIngesta("555000111", 9001)).toBe(idDeIngesta("555000111", 9001));
  });

  it("update_id es único POR BOT: dos bots con el mismo número son dos mensajes", () => {
    // El índice único de wa_message_id es global: sin el bot en el id, dos
    // bots distintos con el mismo update_id colisionarían y se comerían un
    // mensaje. El riesgo declarado en la PR, congelado aquí.
    expect(idDeIngesta("555000111", 9001)).not.toBe(idDeIngesta("555000222", 9001));
  });

  it("sin update_id (o con uno absurdo) no hay id y la ingesta descarta", () => {
    expect(idDeIngesta("555000111", undefined)).toBeNull();
    expect(idDeIngesta("555000111", 1.5)).toBeNull();
    expect(idDeIngesta("555000111", -3)).toBeNull();
  });
});

describe("el update de Telegram se normaliza a un mensaje de la bandeja", () => {
  const update = (sobre: Partial<TelegramUpdate["message"]> = {}, updateId = 42): TelegramUpdate => ({
    update_id: updateId,
    message: {
      message_id: 7,
      date: 1_765_000_000,
      text: "Hola, ¿tienen existencias?",
      chat: { id: 987654321, type: "private" },
      from: { id: 987654321, is_bot: false, first_name: "Ada", last_name: "Lovelace" },
      ...sobre,
    },
  });

  it("un chat privado con texto entra completo: identidad, chat, nombre y fecha", () => {
    const n = normalizarUpdate(update());
    expect(n.ok).toBe(true);
    if (!n.ok) return;
    expect(n.identity).toBe("tg:987654321");
    expect(n.chatId).toBe("987654321");
    expect(n.profileName).toBe("Ada Lovelace");
    expect(n.text).toBe("Hola, ¿tienen existencias?");
    expect(n.timestamp).toBe("1765000000");
  });

  it("sin apellido, el nombre es el first_name; sin nada, el @usuario", () => {
    const soloNombre = normalizarUpdate(update({ from: { id: 1, is_bot: false, first_name: "Ada" } }));
    expect(soloNombre.ok && soloNombre.profileName).toBe("Ada");
    const soloUsuario = normalizarUpdate(
      update({ from: { id: 1, is_bot: false, username: "ada" } })
    );
    expect(soloUsuario.ok && soloUsuario.profileName).toBe("@ada");
  });

  it("grupos y canales se descartan: esta entrega solo recibe chats privados", () => {
    const grupo = normalizarUpdate(update({ chat: { id: -100200, type: "group" } }));
    expect(grupo.ok).toBe(false);
    const canal = normalizarUpdate(update({ chat: { id: -100300, type: "channel" } }));
    expect(canal.ok).toBe(false);
  });

  it("un bot como remitente se descarta: un bot no puede iniciar conversación", () => {
    const n = normalizarUpdate(update({ from: { id: 55, is_bot: true, first_name: "Otro bot" } }));
    expect(n.ok).toBe(false);
  });

  it("sin texto (foto, sticker…) se descarta con aviso, no se inventa un mensaje vacío", () => {
    const n = normalizarUpdate(update({ text: undefined }));
    expect(n.ok).toBe(false);
  });

  it("updates que no son `message` (ediciones, posts) no alimentan la bandeja", () => {
    const edicion: TelegramUpdate = { update_id: 43, edited_message: { text: "editado" } };
    expect(normalizarUpdate(edicion).ok).toBe(false);
    const post: TelegramUpdate = { update_id: 44, channel_post: { text: "post" } };
    expect(normalizarUpdate(post).ok).toBe(false);
  });
});

describe("lo que la capacidad de Telegram declara", () => {
  it("sin ventana de 24 h ni plantillas: la puerta nunca cierra", () => {
    const caps = capabilitiesFor("telegram");
    expect(caps.windowMs).toBeNull();
    expect(windowMsFor("telegram")).toBe(Number.POSITIVE_INFINITY);
    expect(caps.outsideWindow).toBe("none");
    expect(caps.humanAgentWindowMs).toBeNull();
    expect(caps.maxOutboundPerWindow).toBeNull();
  });

  it("el tope de la Bot API es de 4,096 CARACTERES: sendText falla antes de llamar a Telegram", () => {
    const caps = capabilitiesFor("telegram");
    expect(caps.maxTextChars).toBe(4096);
    expect(textFits("telegram", "a".repeat(4096))).toBe(true);
    expect(textFits("telegram", "a".repeat(4097))).toBe(false);
    // Contando caracteres como una persona: 4,096 acentos son 4,096 puntos
    // de código y caben, aunque pesen el doble en bytes.
    expect(textFits("telegram", "é".repeat(4096))).toBe(true);
    expect(textLimitMessage("telegram")).toContain("4,096");
  });

  it("sin acuses de entrega ni citas: la aceptación de la Bot API es la confirmación", () => {
    const caps = capabilitiesFor("telegram");
    expect(caps.deliveryReceipts).toBe(false);
    expect(caps.quoteReplies).toBe(false);
    expect(caps.outboundMedia).toBe(false);
    expect(caps.textFormat).toBe("plain");
  });

  it("el tope global de la API sigue siendo el de TikTok (6,000): Telegram no lo baja", () => {
    expect(MAX_TEXT_CHARS_ANY_CHANNEL).toBe(6000);
  });
});

describe("el token del bot y su secreto de webhook", () => {
  it("botIdDeToken: el prefijo numérico del token es la llave estable del bot", () => {
    expect(botIdDeToken("555000111:AAE2E-mock-token-telegram-081")).toBe("555000111");
    expect(botIdDeToken("no-es-un-token")).toBeNull();
    expect(botIdDeToken(":sinprefijo")).toBeNull();
  });

  it("nuevoWebhookToken: 48 caracteres del alfabeto que Telegram acepta", () => {
    const s = nuevoWebhookToken();
    expect(s).toMatch(/^[A-Za-z0-9_-]{48}$/);
    expect(nuevoWebhookToken()).not.toBe(nuevoWebhookToken());
  });
});
