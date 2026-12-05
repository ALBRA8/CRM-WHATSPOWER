# 081 — Canal de Telegram en la bandeja

**Feature Branch**: `feat/canal-telegram`

**Created**: 2026-12-05

**Status**: Implementado y verde en sandbox (typecheck/lint/test/build con
conteos reales + e2e con el mock de la Bot API). **Prueba en vivo pendiente de
verificación humana**: conectar un bot real de BotFather y recibir un update
real de Telegram (requiere un APP_BASE_URL público en https). El canal va
apagado por defecto.

**Input**: encargo del propietario `CONTEXTO CRM/08_SESSIONS/TAREA_2026-12-05_TELEGRAM.md`
(2026-12-05). Moldes: [014](../014-canal-instagram/spec.md),
[017](../017-canal-messenger/spec.md) y [022](../022-canal-tiktok/spec.md).
Los límites del canal salen de la documentación de la Telegram Bot API
(`sendMessage`, `setWebhook`, `X-Telegram-Bot-Api-Secret-Token`), leída el
2026-12-05.

**Carril**: capacidad nueva ligera, tras bandera. Toca el modelo de datos (tabla
`telegram_credentials`, migración aditiva `0038`, y el valor nuevo de `channel`
en las columnas TEXT de contacto/conversación/consentimiento), el enum de canal
del catálogo y del consentimiento, y añade una fuente al evento de webhook.
No toca el contrato de `/api/bot/*` ni el evento de despacho: Telegram viaja
por el mismo núcleo de ingesta y despacho que los demás canales.

## Problema

Un negocio que atiende por WhatsApp, Instagram, Messenger y TikTok recibe
también mensajes de clientes en Telegram (soporte directo, grupos de venta
convertidos en chats privados, clientes que no dan su teléfono) y hoy los
atiende desde la app de Telegram: fuera de la bandeja, del pipeline, de la
ficha del contacto y del agente.

## Lo que Telegram impone

No son decisiones nuestras; el producto tiene que decirlas claro en vez de
dejar que el operador las descubra con un error de la plataforma.

- **Solo la Bot API oficial**, por webhook. Nada de polling, MTProto,
  librerías no oficiales ni terceros (arquitectura P5).
- **Sin ventana de 24 h y sin plantillas.** El canal declara
  `windowMs: null` — `windowMsFor` devuelve Infinity y la puerta de la ventana
  nunca cierra. Ninguna regla de WhatsApp en el camino genérico de envío.
- **Tope de texto: 4,096 CARACTERES** (`sendMessage`). La capacidad lo declara
  en `maxTextChars` y `sendText` falla con `text_too_long` (422) ANTES de
  llamar a Telegram.
- **`update_id` es único POR BOT**: el dedup de la ingesta es
  `tg_<botId>_<updateId>` — el índice único de `wa_message_id` es global y dos
  bots distintos pueden entregar el mismo número. El `message_id` es por chat:
  jamás se usa como llave.
- **Un bot no inicia conversación**: toda conversación nace de un entrante.
  Se documenta como límite del canal; el pre-vuelo de envío no lo maquilla.
- **Rotar el token sin downtime**: `botId` (el prefijo numérico del token) es
  la llave estable del bot; reconectar con el token nuevo renueva el secreto
  del webhook y el `setWebhook`, y los mensajes no se interrumpen.

## Decisiones

- **D1 — Credenciales con el patrón de Instagram**: tabla explícita
  `telegram_credentials` (`bot_token_cipher/_iv/_tag`, `username`, `bot_id`,
  `status`), AES-256-GCM compartido, el token solo enseña sus últimos 4. El
  secreto del webhook va cifrado MÁS su SHA-256 en claro: por ese índice único
  se encuentra la fila que recibe una entrega, sin descifrar nada.
- **D2 — Webhook en dos capas con un secreto**: el segmento de la URL
  (`/api/webhooks/telegram/<secreto>`) busca la fila por hash; el header
  `X-Telegram-Bot-Api-Secret-Token` que Telegram devuelve debe coincidir con
  el segmento (comparación a tiempo constante). Canal apagado → la ruta entera
  responde 404 mudo antes de mirar nada (ADR-001).
- **D3 — Solo chats privados en esta entrega.** Un grupo necesita decidir qué
  es un contacto (¿la persona? ¿el grupo?) antes de crear filas: los updates
  de grupo/canal se descartan con aviso. El contacto vive como `tg:<userId>`
  (llave `wa_identity`, mismo convención que `ig:` / `fb:` / `tt:`).
- **D4 — Solo texto entra en esta entrega.** Fotos, documentos y audios de
  Telegram necesitan el camino de descarga (`getFile`): quedan para después,
  descartados con aviso — nunca un mensaje vacío fingiendo que entró todo.
- **D5 — Dedup con el núcleo, no con una tabla nueva**: el envoltorio
  `{ botId, update }` que la ruta guarda en `webhook_event` resuelve la
  organización por `botId` y alimenta la ingesta; la idempotencia del mensaje
  la da el índice único de `wa_message_id` con `tg_<botId>_<updateId>`, igual
  que Instagram dedup por `ig_<mid>`.
- **D6 — El alta del webhook la hace el CRM** (`setWebhook` con
  `secret_token` y `allowed_updates=["message"]`): no hay nada que pegar a
  mano en un panel. Desconectar llama `deleteWebhook` y borra la fila.
- **D7 — El transporte de salida implemental los tres métodos de texto y
  media** (`sendMessage`/`sendPhoto`/`sendDocument`), pero el envío de
  adjuntos del CRM queda CERRADO (`outboundMedia: false`) hasta que exista el
  camino de subida por URL/multipart: habilitarlo debe ser declarar la
  capacidad, no escribir transporte nuevo.
- **D8 — Sin ventana de 24 h**: no hay estrategia fuera de ventana que
  aplicar, no se pide etiqueta de agente humano y el texto de la IA sale
  limpio (`textFormat: "plain"` — el MarkdownV2 de Telegram escapa distinto
  del formato de WhatsApp; escaparlo bien es una decisión propia, no un
  accidente).

## Fuera de alcance

- Grupos y canales de Telegram; ediciones de mensajes
  (`edited_message`); reacciones; media entrante y saliente;
  `parse_mode` de Telegram; mini-apps, teclados y botones de la Bot API;
  PRUEBA_MODE (acceso de prueba; fuera de alcance); los otros repos del
  ecosistema (2A/2B no hablan de canales: el canal vive en el CRM).

## Pruebas

- **Unitarias** (`tests/unit/telegram.test.ts` + `channels.test.ts` +
  `consentimiento.test.ts`): catálogo y bandera, capacidades (sin ventana,
  4,096, plain, sin acuses), secreto del webhook (válido / ausente /
  adulterado), dedup por (bot, update_id), normalización del update (privado
  con texto / grupo / bot / sin texto / ediciones), `botIdDeToken` y
  `nuevoWebhookToken`.
- **E2E** (`scripts/e2e-telegram.mjs` + guion `tests/e2e/us-telegram.md`,
  patrón wa-mock): conectar el bot por el mock de la Bot API
  (`api/dev/telegram-mock/*`), un update entra por el webhook y aparece en la
  bandeja, el cerebro falso contesta y la respuesta sale por el outbox del
  mock, dedup de re-entrega, 401/404 de la puerta, grupo sin efectos, tope de
  4,096 cortado antes de llamar a Telegram, y con `TELEGRAM_E2E_BASE_OFF` el
  canal apagado responde 404 en webhook/API/pantalla.
- **Compatibilidad**: la suite completa sigue en verde y `ecosistema:smoke`
  (13 pasos) no cambia.
