# TAREA 2026-12-05 — Canal Telegram (C13 / F6): integrarlo como canal oficial

**Alcance autorizado:** construir el canal **Telegram** en el CRM como capacidad
nueva, completa y tras bandera. Una rama nueva, un PR contra `main`. Sin force
push. Sin tocar los canales existentes. Sin secretos ni datos personales en el
repo.

---

## 1. Estado real (medido, no supuesto)

Telegram **no está integrado**. No es un canal apagado: el código no existe.

```
apps/web/src/lib/channels.ts      type Channel = "whatsapp" | "instagram" | "messenger" | "tiktok"
apps/web/tests/unit/channels.test.ts   expect(isChannel("telegram")).toBe(false)
                                      expect(channelMark("telegram" as never)).toBeNull()
apps/web/tests/unit/consentimiento.test.ts   { channel: "telegram" } → rechazado
```

No hay adaptador, ni tabla de credenciales, ni ruta de webhook, ni pantalla de
Ajustes, ni mención en `apps/web/src`.

Lo que **sí** existe es el diseño y el hueco reservado:

- `ARQUITECTURA_MAESTRA_CRM.md` P5: «Solo APIs oficiales de canales… **Telegram
  Bot API**».
- La tabla de canales de la arquitectura ya prevé `telegram_credentials`.
- `MATRIZ_PARIDAD_VOCERO.md` **C13**: «No estaba en VOCERO · Nueva
  (omnicanalidad objetivo) · Channels · **F6**».
- La bandera `CHANNELS` ya es genérica: `parseChannels` acepta «cualquier canal
  del catálogo» y `channels/enabled.ts` no tiene lista escrita a mano.

## 2. Piezas que hay que construir

| Pieza | Archivo(s) esperado(s) |
|---|---|
| Catálogo | `src/lib/channels.ts`: `Channel`, orden, etiqueta, `channelMark`, color |
| Capacidades | `src/server/channels/capabilities.ts`: entrada `telegram` en `CHANNEL_CAPABILITIES` |
| Credenciales | migración aditiva + `telegram_credentials` (`bot_token_cipher/_iv/_tag`, `username`, `status`) y `src/server/telegram/credentials.ts` |
| Ingesta | `src/server/telegram/ingest.ts` (normaliza `update` → mensaje de dominio, dedup por `update_id`/`message_id`) |
| Envío | `src/server/telegram/send.ts` (sendMessage/sendPhoto/sendDocument por Bot API) |
| Webhook | `src/app/api/webhooks/telegram/[token]/route.ts` con `X-Telegram-Bot-Api-Secret-Token` |
| Consentimiento | ampliar el enum de canales (migración aditiva) y su validación |
| Ajustes | pantalla Telegram (conectar/probar/desconectar), entrada en `lib/nav.ts` |
| Bandeja | insignia del canal y filtro, **solo** con el canal encendido |
| Estado | «Estado» de conexiones por canal |

## 3. Decisiones de producto que NO se negocian

1. **Solo Telegram Bot API oficial.** Prohibido MTProto, librerías de cliente no
   oficiales o terceros intermedios (P5). Nada de polling: el canal usa
   **webhook**.
2. **Sin ventana de 24 h y sin plantillas.** Telegram no las tiene. El adaptador
   lo **declara** en `CHANNEL_CAPABILITIES` y el núcleo lo pregunta — no se
   incrustan reglas de WhatsApp en el camino genérico.
3. **Límite de texto: 4096 caracteres** (el del Bot API). Si el canal declara
   tope, `sendText` lo respeta y falla antes de llamar a Telegram.
4. **Consentimiento por canal.** El enum de consentimiento hoy rechaza
   `telegram`: hay que ampliarlo con migración **aditiva** y validarlo. Una baja
   de Telegram no es una baja de WhatsApp.
5. **Credenciales cifradas en reposo** (AES-256-GCM, columnas `*_cipher`,
   `*_iv`, `*_tag`), con el patrón de `instagram_credentials`. El token solo
   enseña sus últimos 4.
6. **Apagado por defecto.** Sin `CHANNELS=…,telegram` no existe: ni pantalla, ni
   webhook (404 mudo), ni insignia. `CHANNELS=whatsapp` (default) no cambia.
7. **Cero cambios de comportamiento en los canales existentes.** WhatsApp,
   Instagram, Messenger y TikTok deben quedar byte a byte.

## 4. Lo que NO se toca

- Los otros canales, sus adaptadores y sus pruebas.
- `PRUEBA_MODE` (acceso de prueba; fuera de alcance).
- `main` directo: solo se avanza por PR fusionada; sin force push.
- Los otros repos del ecosistema (2A, 2B) salvo que el canal lo exija y lo
  justifiques; si es así, PR aparte.
- Sin secretos, tokens ni datos personales en el repo.

## 5. Pruebas exigidas

- **Unitarias:** catálogo (`isChannel`, `channelMark`, orden), capacidades
  (ventana, formato, 4096, estados por webhook), firma del webhook con el header
  secreto (válido / ausente / adulterado), dedup por `update_id`, normalización
  de `update` a mensaje, envío con límite de longitud y error de la Bot API.
- **E2E con mock** (patrón `wa-mock`): un `api/dev/telegram-mock/*` que reciba el
  `sendMessage` y un `scripts/e2e-telegram.mjs` que simule un `update` entrante,
  compruebe que entra en la bandeja, que la respuesta sale por el mock y que el
  canal apagado responde 404. El repo exige guion para comportamiento nuevo.
- **Compatibilidad:** la suite completa sigue en verde y el
  `ecosistema:smoke` (13 pasos) no cambia.

## 6. Criterios de aceptación

1. `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test` y `pnpm -r build` en verde
   con conteos reales.
2. Con `CHANNELS=whatsapp` (default): **nada** de Telegram visible y el webhook
   responde 404.
3. Con `CHANNELS=whatsapp,telegram`: la bandeja muestra su insignia, la pantalla
   de Ajustes conecta un bot, un `update` entra y una respuesta sale (por el
   mock), y el consentimiento distingue el canal.
4. `spec.md` ligero en `specs/NNN-telegram/` (el repo lo pide para capacidad
   nueva), incluido en el mismo PR.
5. Un solo PR. Commits limpios, con comando y salida real. Separa lo verificado
   en tu sandbox de lo que queda para la máquina del propietario.

## 7. Riesgos que debes declarar en la PR

- `update_id` es único por bot, no global: el dedup debe serlo por
  `(id del bot, update_id)`.
- Los `message_id` de Telegram son por chat, no globales.
- Un bot no puede iniciar conversación con quien no le escribió antes: eso se
  documenta como límite del canal, no se maquilla.
- El token del bot da control total del bot: rotarlo debe ser posible sin
  downtime (compatibilidad con un token anterior mientras se valida).
