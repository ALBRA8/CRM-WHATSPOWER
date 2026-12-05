/**
 * 081 — Estado del mock de la Bot API de Telegram.
 *
 * Igual que `wa-mock-state`: el cliente de producción apunta aquí con
 * `TELEGRAM_BOT_API_BASE_URL=<app>/api/dev/telegram-mock` y no sabe que habla
 * con un mock. En globalThis porque en dev los módulos se evalúan más de una
 * vez y todas las copias deben compartir un solo estado.
 *
 * Solo vive con `WA_MOCK_ENABLED=true` y fuera de producción (dev-guard): la
 * ruta responde 404 en cualquier otro caso.
 */

export type MetodoMock = "getMe" | "setWebhook" | "deleteWebhook" | "sendMessage" | "sendPhoto" | "sendDocument";

export type EnvioMock = {
  method: MetodoMock;
  chatId: string;
  text: string | null;
  photo: string | null;
  document: string | null;
  at: string;
};

type EstadoMock = {
  /** Lo que el CRM registró con setWebhook (url + secret_token). */
  webhook: { url: string; secretToken: string } | null;
  /** El bot que el mock hace pasar: `getMe` responde esto. */
  bot: { id: number; username: string };
  /** Los envíos en orden; el e2e busca su respuesta aquí. */
  outbox: EnvioMock[];
  /** Contador de message_id: por chat en la realidad, aquí da igual. */
  nextMessageId: number;
};

const g = globalThis as unknown as { __whatspowerTelegramMock?: EstadoMock };

function estado(): EstadoMock {
  if (!g.__whatspowerTelegramMock) {
    g.__whatspowerTelegramMock = {
      webhook: null,
      bot: { id: 555000111, username: "whatspower_e2e_bot" },
      outbox: [],
      // Los message_id de Telegram son por chat y crecientes. El contador
      // nace de un valor por-proceso (época) para que un reinicio de la app
      // de pruebas no re-use ids que ya quedaron en la base: chocarían contra
      // el índice único de wa_message_id y el e2e vería un 500 ajeno al canal.
      nextMessageId: 1_000_000_000 + (Date.now() % 100_000_000),
    };
  }
  return g.__whatspowerTelegramMock;
}

export function botDelMock(): { id: number; username: string } {
  return estado().bot;
}

export function registrarWebhook(url: string, secretToken: string): void {
  estado().webhook = { url, secretToken };
}

export function webhookRegistrado(): { url: string; secretToken: string } | null {
  return estado().webhook;
}

export function registrarEnvio(envio: Omit<EnvioMock, "at">): number {
  const e = estado();
  const id = e.nextMessageId++;
  e.outbox.push({ ...envio, at: new Date().toISOString() });
  return id;
}

export function outbox(): EnvioMock[] {
  return estado().outbox;
}

/** El arnés limpia entre corridas. El contador NO se toca: los ids siguen creciendo, como en Telegram. */
export function resetMock(): void {
  const e = estado();
  e.webhook = null;
  e.outbox = [];
}
