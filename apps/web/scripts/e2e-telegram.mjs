/**
 * Self-test E2E del canal de Telegram (081) — el circuito completo por el
 * mock de la Bot API.
 *
 * Conduce la app real con `CHANNELS=whatsapp,telegram` y el mock de la Bot
 * API (`TELEGRAM_BOT_API_BASE_URL=<app>/api/dev/telegram-mock`) y hace de
 * TELEGRAM: entrega updates al webhook con su `X-Telegram-Bot-Api-Secret-Token`
 * y mira el outbox del mock para afirmar que la respuesta SALIÓ por Telegram.
 *
 * La respuesta del cliente sale por el MISMO camino genérico de envío que
 * usaría el cerebro (`sendText` → adaptador de Telegram): un texto del
 * operador por `POST /api/conversations/{id}/messages`. (El cerebro falso de
 * los demás guiones quedó atrás del contrato de despacho del cableado —
 * `firmaOk:false` en main, ajeno a este canal; ver la PR.)
 *
 * Uso:
 *   node --env-file=.env scripts/e2e-telegram.mjs
 *   (o `pnpm test:e2e:telegram`)
 *
 * Con `TELEGRAM_E2E_BASE_OFF=<url>` (una segunda instancia con
 * `CHANNELS=whatsapp`, sin Telegram) se comprueba además que el canal
 * apagado no existe: webhook 404, API 404 y pantalla 404.
 *
 * Sale con código 1 si algún check falla. Guion: tests/e2e/us-telegram.md.
 */

const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const BASE_OFF = process.env.TELEGRAM_E2E_BASE_OFF ?? "";
const BOT_TOKEN = "555000111:AAE2E-mock-token-telegram-081";
const RUN = Date.now().toString(36);
const MARCA = `#${RUN}`;
const CHAT_ID = String(9_900_000 + (Date.now() % 100_000));
// update_id único por corrida: el dedup es (bot, update_id) y reusar los de
// una corrida anterior es un caso que ya no entra (correctamente).
const UPDATE_BASE = 1_000_000 + (Date.now() % 900_000);

let cookie = "";
let failures = 0;
let checks = 0;

function ok(name, cond, extra = "") {
  checks++;
  if (cond) console.log(`  OK  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function api(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(cookie ? { cookie } : {}),
      ...(opts.headers ?? {}),
    },
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  if (setCookie.length) cookie = setCookie.map((c) => c.split(";")[0]).join("; ");
  let json = null;
  try {
    json = await res.clone().json();
  } catch {}
  return { res, json };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function hasta(cond, ms = 15000, paso = 200) {
  const fin = Date.now() + ms;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() > fin) return null;
    await sleep(paso);
  }
}

/** Telegram entrega un update al webhook del bot (con su secreto en el header). */
async function entregar(update, conSecret = true) {
  const { json } = await api("/api/settings/telegram");
  const url = json?.connection?.webhookUrl ?? "";
  if (!url) return { res: { status: 0 }, json: null };
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(conSecret ? { "x-telegram-bot-api-secret-token": url.split("/").pop() } : {}),
    },
    body: JSON.stringify(update),
  }).then(async (res) => ({ res, json: await res.json().catch(() => null) }));
}

const conversaciones = async () => (await api("/api/conversations")).json?.conversations ?? [];
const mensajesDe = async (id) => (await api(`/api/conversations/${id}/messages`)).json?.messages ?? [];
const outbox = async () => (await api("/api/dev/telegram-mock/outbox")).json?.outbox ?? [];

async function main() {
  await preparar();
  const conv = await cicloCompleto();
  await dedup(conv);
  await guardas();
  await apagadoEnOtraInstancia();
  console.log(`\n${checks - failures}/${checks} checks en verde`);
  process.exit(failures > 0 ? 1 : 0);
}

async function preparar() {
  const email = "e2e@whatspower.test";
  const password = "password-e2e-123";
  let su = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email, password, name: "Operador E2E" }),
  });
  if (!su.res.ok) {
    su = await api("/api/auth/sign-in/email", { method: "POST", body: JSON.stringify({ email, password }) });
  }
  ok("registro o login del operador", su.res.ok, JSON.stringify(su.json));
  await api("/api/dev/telegram-mock/outbox", { method: "DELETE" });
}

/** 081 §6.3 — conectar el bot, un update entra, una respuesta sale por el mock. */
async function cicloCompleto() {
  console.log("\n== 081: conexión del bot ==");
  const con = await api("/api/settings/telegram", {
    method: "PUT",
    body: JSON.stringify({ token: BOT_TOKEN }),
  });
  ok("el bot se conecta (getMe del mock probó el token)", con.res.ok, JSON.stringify(con.json));
  ok("el mock reporta el @usuario del bot", con.json?.username === "whatspower_e2e_bot", JSON.stringify(con.json));

  const estado = await api("/api/settings/telegram");
  ok(
    "el estado enseña la cola del token y la URL del webhook, jamás el token",
    estado.json?.connection?.tokenLast4 === "-081" && estado.json?.connection?.webhookUrl?.includes("/api/webhooks/telegram/"),
    JSON.stringify(estado.json)
  );

  console.log("\n== 081: un update entra por el webhook ==");
  const textoEntrante = `hola, ¿tienen la talla mediana? ${MARCA}`;
  const entrada = await entregar({
    update_id: UPDATE_BASE + 1,
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      text: textoEntrante,
      chat: { id: CHAT_ID, type: "private" },
      from: { id: Number(CHAT_ID), is_bot: false, first_name: "Ada", last_name: `Telegram ${MARCA}` },
    },
  });
  ok("la entrega del webhook responde 200 received", entrada.res.status === 200, JSON.stringify(entrada.json));

  const contacto = `Ada Telegram ${MARCA}`;
  const conv = await hasta(async () => (await conversaciones()).find((c) => c.contact.name === contacto));
  ok("el update entra en la bandeja como conversación de Telegram", Boolean(conv));
  if (!conv) return null;
  ok("la conversación es del canal telegram", conv.channel === "telegram", conv.channel);

  console.log("\n== 081: la respuesta sale por el mock de la Bot API ==");
  const respuesta = `talla mediana hay, la mando hoy ${MARCA}`;
  const enviada = await api(`/api/conversations/${conv.id}/messages`, {
    method: "POST",
    body: JSON.stringify({ text: respuesta }),
  });
  ok("el operador contesta por la API de la bandeja", enviada.res.status === 200, String(enviada.res.status));
  const salida = await hasta(async () =>
    (await outbox()).find((m) => m.method === "sendMessage" && m.chatId === CHAT_ID)
  );
  ok("el envío llega al mock (sendMessage al chat del cliente)", Boolean(salida));
  ok("lo que salió por Telegram lleva la respuesta", salida?.text === respuesta, JSON.stringify(salida));

  return conv;
}

/** El mismo update dos veces: una fila, no dos — dedup por (bot, update_id). */
async function dedup(conv) {
  if (!conv) return;
  console.log("\n== 081: la re-entrega del mismo update no duplica nada ==");
  const antes = (await mensajesDe(conv.id)).length;
  const repetida = await entregar({
    // El MISMO update de la entrega: una sola fila (índice único con el bot dentro).
    update_id: UPDATE_BASE + 1,
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      text: `hola, ¿tienen la talla mediana? ${MARCA}`,
      chat: { id: CHAT_ID, type: "private" },
      from: { id: Number(CHAT_ID), is_bot: false, first_name: "Ada", last_name: `Telegram ${MARCA}` },
    },
  });
  ok("la re-entrega responde 200 (Telegram no debe reintentar)", repetida.res.status === 200);
  await sleep(600);
  const despues = (await mensajesDe(conv.id)).length;
  ok("la bandeja no recibe una segunda copia", antes === despues, `${antes} -> ${despues}`);

  console.log("\n== 081: el secreto del webhook protege la puerta ==");
  const sinSecret = await entregar(
    { update_id: UPDATE_BASE + 10, message: { text: "x", chat: { id: CHAT_ID, type: "private" } } },
    false
  );
  ok("sin X-Telegram-Bot-Api-Secret-Token → 401", sinSecret.res.status === 401, String(sinSecret.res.status));
  const webhookUrl = (await api("/api/settings/telegram")).json?.connection?.webhookUrl ?? "";
  const conSecretMalo = await fetch(webhookUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": "secreto-adulterado-que-no-coincide",
    },
    body: JSON.stringify({ update_id: UPDATE_BASE + 11 }),
  });
  ok("con el secreto adulterado → 401", conSecretMalo.status === 401, String(conSecretMalo.status));

  console.log("\n== 081: lo que no es un chat privado no crea nada ==");
  const grupo = await entregar({
    update_id: UPDATE_BASE + 12,
    message: {
      message_id: 2,
      date: Math.floor(Date.now() / 1000),
      text: "mensaje de grupo",
      chat: { id: -100999, type: "group" },
      from: { id: 777, is_bot: false, first_name: "Gina" },
    },
  });
  ok("la entrega del grupo responde 200 sin efectos", grupo.res.status === 200);
  await sleep(600);
  ok("el grupo no abrió conversación", !(await hasta(async () => (await conversaciones()).find((c) => c.contact.name === "Gina"), 1500)));

  console.log("\n== 081: el tope de 4,096 caracteres falla antes de llamar a Telegram ==");
  const fuera = (await outbox()).filter((m) => m.method === "sendMessage").length;
  const largo = await api(`/api/conversations/${conv.id}/messages`, {
    method: "POST",
    body: JSON.stringify({ text: "a".repeat(5000) }),
  });
  ok("un texto de 5,000 caracteres → 422 text_too_long", largo.res.status === 422, String(largo.res.status));
  const fueraDespues = (await outbox()).filter((m) => m.method === "sendMessage").length;
  ok("nada llegó a la Bot API: el envío se cortó en el CRM", fuera === fueraDespues);
}

/** Con el canal encendido, una superficie que no corresponde sigue 404. */
async function guardas() {
  console.log("\n== 081: la puerta solo abre para el webhook del bot conectado ==");
  const inventada = await fetch(`${BASE}/api/webhooks/telegram/segmento-que-no-existe`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "segmento-que-no-existe" },
    body: JSON.stringify({ update_id: 1 }),
  });
  ok("una URL de webhook desconocida → 404 mudo", inventada.status === 404, String(inventada.status));
}

/**
 * Con `TELEGRAM_E2E_BASE_OFF`: la MISMA app sin `telegram` en CHANNELS no
 * tiene ni webhook, ni API, ni pantalla (criterio 2 del encargo). La sesión
 * de la instancia principal sirve aquí (mismo dominio, mismo secreto auth,
 * misma base): la constancia es para quien PUEDE configurar — y aun así el
 * canal no existe.
 */
async function apagadoEnOtraInstancia() {
  if (!BASE_OFF) return;
  console.log("\n== 081: con CHANNELS=whatsapp, Telegram no existe ==");
  const webhook = await fetch(`${BASE_OFF}/api/webhooks/telegram/cualquier-secreto`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "cualquier-secreto" },
    body: JSON.stringify({ update_id: 1, message: { text: "hola", chat: { id: 1, type: "private" }, from: { id: 1 } } }),
  });
  ok("el webhook responde 404 (mudo, sin sesión que pedir)", webhook.status === 404, String(webhook.status));
  const apiTg = await fetch(`${BASE_OFF}/api/settings/telegram`, {
    headers: cookie ? { cookie } : {},
  });
  ok("la API de Ajustes responde 404 al operador", apiTg.status === 404, String(apiTg.status));
  const pantalla = await fetch(`${BASE_OFF}/settings/telegram`, {
    headers: cookie ? { cookie } : {},
    redirect: "manual",
  });
  ok("la pantalla responde 404 al operador", pantalla.status === 404, String(pantalla.status));
}

main();
