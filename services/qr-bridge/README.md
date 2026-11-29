# 080 — Puente QR de WhatsApp (`services/qr-bridge`)

El **puente QR** es la segunda modalidad de conexión de WhatsApp que ofrece el
CRM en **Ajustes → WhatsApp → Conectar por QR**: en vez del alta oficial con
Meta (WABA + token o Embedded Signup), el número queda conectado escaneando un
código QR desde el teléfono, como en WhatsApp Web.

## Qué es y qué no es

- **Es una opción de configuración**, no un modo de prueba: con la sesión
  vinculada, el CRM entra y sale mensajes reales (bandeja, IA, acuses).
- **Es opcional**: si la instancia no configura las variables de abajo, la
  superficie entera responde 404 y nada más cambia.
- **Es transporte no oficial**: usa el protocolo de WhatsApp Web (Baileys) en
  lugar de la Cloud API de Meta. No admite plantillas ni ubicaciones
  entrantes estructuradas de la misma forma, y WhatsApp puede dejar de
  servirlo. La conexión oficial de Meta **tiene prioridad**: mientras existan
  credenciales de Meta, el envío sale por ahí.
- **Está confinado por licencia**: Baileys depende de libsignal (GPL-3.0).
  Por la decisión del proyecto (MATRIZ_LICENCIAS.md, riesgo L3) NO es
  dependencia del producto: se descarga a demanda a `vendor/` (git-ignored) y
  nunca entra al árbol ni a la distribución.

## Variables de entorno del CRM (apps/web)

| Variable | Qué es |
|---|---|
| `WA_QR_BRIDGE_URL` | La URL base del puente, ej. `http://puente:3002` (red de Coolify o localhost) |
| `WA_QR_BRIDGE_SECRET` | El secreto HMAC compartido (mínimo 16 caracteres). Firma los dos sentidos |

Con las dos, la tarjeta «Conectar por QR» aparece en Ajustes → WhatsApp.

## Variables del puente (este servicio)

| Variable | Qué es | Default |
|---|---|---|
| `QR_BRIDGE_PORT` | Puerto del servicio | `3002` |
| `QR_BRIDGE_SECRET` | **Obligatoria.** El mismo secreto del CRM | — |
| `QR_WEBHOOK_URL` | **Obligatoria para el inbound.** La URL del CRM: `http://app:3000/api/webhooks/wa-qr` | — |
| `QR_WEBHOOK_SECRET` | El secreto con el que el puente firma lo que le manda al CRM | = `QR_BRIDGE_SECRET` |
| `QR_SESSIONS_DIR` | Dónde guardan las sesiones cifradas por organización | `./sessions` |
| `QR_MEDIA_MAX_MB` | Tope del adjunto que baja/reenvía | `25` |
| `QR_LOG` | `quiet` para menos ruido | — |

## Puesta en marcha

```bash
# 1. Dependencias confinadas (solo la primera vez, o al actualizar)
node services/qr-bridge/install.mjs

# 2. Arrancar el puente
QR_BRIDGE_SECRET=$(openssl rand -hex 24) \
QR_WEBHOOK_URL=http://app:3000/api/webhooks/wa-qr \
node services/qr-bridge/daemon.mjs

# 3. En el CRM (.env), con EL MISMO secreto:
#    WA_QR_BRIDGE_URL=http://puente:3002
#    WA_QR_BRIDGE_SECRET=<el mismo valor>
```

En Ajustes → WhatsApp aparece la tarjeta: «Conectar por QR» → se genera el
código → WhatsApp en el teléfono → **Dispositivos vinculados → Vincular un
dispositivo** → escanear. El código se renueva solo si caduca.

## Contrato

Los dos sentidos usan la firma del contrato estándar (§2 de
`CONTRATOS_INTEGRACION.md`, la misma que el agent-gateway):

```
X-Timestamp:  unix (segundos)
X-Signature:  HMAC-SHA256(cuerpo + timestamp, secreto)
```

con ventana de ±300 s. Entregas fuera de la ventana se rechazan sin efectos.

- **CRM → puente**: `POST /v1/connect`, `GET /v1/status?orgId=…`,
  `POST /v1/disconnect`, `POST /v1/send` (texto o adjunto en base64).
- **Puente → CRM**: `POST /api/webhooks/wa-qr` con
  `{ orgId, value }` — el `value` es el MISMO objeto que Meta manda en su
  webhook (`messages`, `statuses`, `contacts`), con una diferencia honesta:
  los adjuntos llegan con `data_b64` (los bytes ya bajados de la sesión) en
  vez de un id de Graph.

Después de validar la firma, el evento entra por el mismo camino que Meta
(047): se guarda antes de responder 200 y se procesa fuera de la ruta; si
falla, el barrido lo reintenta.

## Qué hereda del pipeline oficial

- Contactos y conversaciones por identidad (003), con el nombre del perfil
  como `profile.name`.
- Texto, imágenes, videos, notas de voz, documentos, stickers, ubicaciones,
  contactos y reacciones (072).
- Respuestas citando (039) y acuses de entrega/lectura (`statuses`).
- Echo manual: mensajes que el dueño manda a mano desde la app del teléfono
  llegan como `message_echoes` y pausan la IA (008).
- Despacho al cerebro, Sandbox del Laboratorio, barrido de reintentos.

## Límites conocidos (v1)

- Sin plantillas: son una función de la Cloud API de Meta. La ventana de 24 h
  no aplica por QR (el protocolo manda texto libre a cualquier hora).
- No se pueden mandar ubicaciones ni contactos desde la bandeja (se avisa
  claro si se intenta).
- Grupos y listas: fuera de alcance (v1 solo chats 1:1).
- Ediciones de mensajes desde el teléfono: no se procesan (llegarían como
  mensaje nuevo sin vista, 074).
