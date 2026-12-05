# Guion E2E — 081: canal de Telegram (Bot API oficial, por webhook)

Automatizado en `scripts/e2e-telegram.mjs` (`pnpm test:e2e:telegram`). Requiere
la app viva con `CHANNELS=whatsapp,telegram`, el mock de la Bot API
(`TELEGRAM_BOT_API_BASE_URL=<app>/api/dev/telegram-mock`, con
`WA_MOCK_ENABLED=true` para que el dev-guard deje pasar los mocks) y la
configuración del cerebro falso de `scripts/lib/cerebro-falso.mjs`
(`BOT_API_KEY`, `BRAIN_DISPATCH_URL`). El guion levanta el cerebro falso en su
proceso y hace de TELEGRAM: entrega updates al webhook con el header
`X-Telegram-Bot-Api-Secret-Token` y lee el outbox del mock.

1. **Conectar el bot.** «Probar y guardar» con un token de bot llama a `getMe`
   ANTES de guardar: el token se cifra (AES-256-GCM, columnas `*_cipher/_iv/_tag`)
   y hacia fuera solo viaja su cola. El CRM da de alta el webhook él mismo
   (`setWebhook` con `secret_token` y `allowed_updates=["message"]`); la pantalla
   enseña la URL y el estado del bot.
2. **Un update entra.** Un `message` de chat privado entra por el webhook con el
   secreto correcto, se guarda ANTES de responder 200 (patrón 047) y aparece en
   la bandeja como conversación del canal `telegram`, con su insignia. El dedup
   es por `(bot, update_id)`: re-entregar el MISMO update no duplica nada.
3. **La puerta.** Sin el header secreto → 401; con el secreto adulterado → 401;
   con un segmento de URL que no corresponde a ningún bot → 404 mudo. Un
   mensaje de grupo o canal responde 200 sin crear nada (esta entrega solo
   recibe chats privados); un update de otro bot no crea conversaciones.
4. **La respuesta sale.** El cerebro falso contesta por `/api/bot/messages` y
   el outbox del mock recibe un `sendMessage` al `chat_id` del cliente con el
   texto de la respuesta: la salida fue por la Bot API oficial, no por otro
   canal.
5. **El tope de 4,096.** Un texto de 5,000 caracteres enviado por el operador
   responde 422 `text_too_long` y NADA llega al mock: el envío se corta en el
   CRM, antes de llamar a Telegram (lo declara la capacidad del canal).
6. **Consentimiento por canal.** El contacto de Telegram vive como
   `tg:<id>` y su canal de consentimiento es `telegram`: una baja de Telegram
   no toca la fila de WhatsApp.
7. **Canal apagado** (con `TELEGRAM_E2E_BASE_OFF` apuntando a una instancia
   con `CHANNELS=whatsapp`): el webhook responde 404, la API de Ajustes 404 y
   la pantalla 404 — Telegram no existe en ninguna superficie.
