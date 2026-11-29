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
  lugar de la Cloud API de Meta. No admite plantillas y WhatsApp puede dejar
  de servirlo. La conexión oficial de Meta **tiene prioridad**: mientras
  existan credenciales de Meta, el envío sale por ahí.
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
| `QR_BRIDGE_HOST` | Interfaz de escucha. **Por defecto el puente SOLO escucha en `127.0.0.1`** (pendiente 6): cámbiala solo para moverlo a una red interna donde el CRM sea el único cliente | `127.0.0.1` |
| `QR_BRIDGE_PORT` | Puerto del servicio | `3002` |
| `QR_BRIDGE_SECRET` | **Obligatoria.** El mismo secreto del CRM | — |
| `QR_SESSIONS_KEY` | **Obligatoria (pendiente 8).** Clave AES-256-GCM con la que se CIFRAN las sesiones en reposo. Hex de 64 caracteres (32 bytes): `openssl rand -hex 32`. Sin ella el puente NO arranca; con una clave distinta de la que cifró, la sesión no reanuda (hay que re-escanear el QR) | — |
| `QR_WEBHOOK_URL` | **Obligatoria para el inbound.** La URL del CRM: `http://app:3000/api/webhooks/wa-qr` | — |
| `QR_WEBHOOK_SECRET` | El secreto con el que el puente firma lo que le manda al CRM | = `QR_BRIDGE_SECRET` |
| `QR_SESSIONS_DIR` | Dónde guardan las sesiones CIFRADAS por organización (`session.enc` por org, directorio a `0700`, archivo a `0600`) | `./sessions` |
| `QR_MEDIA_MAX_MB` | Tope del adjunto que baja/reenvía | `25` |
| `QR_SEND_MAX_PER_MINUTE` | Límite de envíos por minuto POR ORGANIZACIÓN (pendiente 9). Al pasarlo, `/v1/send` responde 429 con el reintento | `30` |
| `QR_SEND_MAX_PER_DAY` | Límite de envíos por día POR ORGANIZACIÓN (pendiente 9). Al pasarlo, `/v1/send` responde 429 | `1000` |
| `QR_SEND_JITTER_MS` | Jitter de cada envío: espera aleatoria entre 0.5x y 1.5x de este valor para que la ráfaga no salga de golpe. `0` lo apaga | `300` |
| `QR_LOG` | `quiet` para menos ruido | — |

## Puesta en marcha

```bash
# 1. Dependencias confinadas (solo la primera vez, o al actualizar)
node services/qr-bridge/install.mjs

# 2. Verificar la instalación (pendiente 10)
node services/qr-bridge/doctor.mjs

# 3. Arrancar el puente
QR_BRIDGE_SECRET=$(openssl rand -hex 24) \
QR_SESSIONS_KEY=$(openssl rand -hex 32) \
QR_WEBHOOK_URL=http://app:3000/api/webhooks/wa-qr \
node services/qr-bridge/daemon.mjs

# 4. En el CRM (.env), con EL MISMO secreto:
#    WA_QR_BRIDGE_URL=http://puente:3002
#    WA_QR_BRIDGE_SECRET=<el mismo valor>
```

En Ajustes → WhatsApp aparece la tarjeta: «Conectar por QR» → se genera el
código → WhatsApp en el teléfono → **Dispositivos vinculados → Vincular un
dispositivo** → escanear. El código se renueva solo si caduca.

## Seguridad de las sesiones (pendientes 7 y 8)

- **Sesiones cifradas en reposo**: las credenciales de Baileys (`creds.json`
  de la librería, con las claves de identidad del número) JAMÁS tocan el
  disco en claro. Todo va en un único `session.enc` por organización,
  cifrado con AES-256-GCM bajo `QR_SESSIONS_KEY` (formato `WQB1` + iv + tag
  + ciphertext). El directorio de sesiones se fuerza a `0700` y el archivo a
  `0600`. Con otra clave, el archivo no descifra (GCM autentica).
- **orgId vallado**: todo `orgId` que entra por la API se valida con
  `/^[A-Za-z0-9_-]{1,64}$/` ANTES de tocar disco; lo que no casa responde
  **400**. Las rutas de disco pasan por `lib/orgid.mjs` (`rutaSesion`), que
  además verifica el confinamiento dentro de `QR_SESSIONS_DIR`: ni `..`,
  `../x` ni rutas absolutas crean nada fuera, y ningún `rmSync` sale del
  directorio de sesiones.
- **Escucha por defecto en loopback** (pendiente 6): `QR_BRIDGE_HOST`
  cambia la interfaz; si lo sacas de `127.0.0.1`, el arranque te lo advierte
  en el log.

## Límites de envío y ventana de 24 h (pendiente 9)

- **Ventana de 24 h por contacto**: el puente registra el último mensaje
  ENTRANTE de cada contacto (por organización, en `ventanas.json` junto a la
  sesión, a `0600`). Fuera de las 24 h desde esa entrada, `/v1/send`
  responde **403**: **por QR no hay plantillas y no hay contacto en frío** —
  para escribirle a alguien por aquí, ese alguien tiene que haber escrito
  (o responder) dentro de la ventana. Sin registro → cerrada (fail-closed),
  y un reinicio del puente no reabre ventanas que ya cerraron.
- **Límites por organización**: cupos configurables por minuto y por día
  (`QR_SEND_MAX_PER_MINUTE`, `QR_SEND_MAX_PER_DAY`). El que pasa el cupo
  recibe **429** con el tiempo de reintento; el cupo de una organización no
  toca el de otra.
- **Jitter**: cada envío espera entre 0.5x y 1.5x de `QR_SEND_JITTER_MS`,
  para que una ráfaga de bandeja no salga ametrallada.

## Actualizar Baileys (pendiente 10)

La versión de Baileys está FIJA y EXACTA (sin `^` ni `~`) en
`lib/versiones.mjs`, y `install.mjs` descarga exactamente esa versión,
verificando el pin al terminar. Procedimiento:

1. Lee el changelog del upstream y `THIRD_PARTY_NOTICES.md` (la licencia GPL
   y el confinamiento no cambian por una versión nueva).
2. Cambia `BAILEYS_VERSION` en `lib/versiones.mjs` a una versión EXACTA.
3. `node services/qr-bridge/install.mjs` — borra `vendor/` y reinstala la
   versión del pin; si lo instalado no casa con el pin, FALLA.
4. `node services/qr-bridge/doctor.mjs` — verifica pin, instalación,
   variables, permisos de sesiones y ausencia de `creds.json` en claro.
5. Prueba el escaneo de QR real antes de desplegar: una versión nueva de
   Baileys puede romper el protocolo aunque compile.

## Doctor del puente (pendiente 10)

`node services/qr-bridge/doctor.mjs` revisa, una línea por comprobación:
secreto HMAC, `QR_SESSIONS_KEY` utilizable, webhook del CRM, `vendor/` en la
versión EXACTA del pin, permisos `0700` del directorio de sesiones y que no
exista ningún `creds.json` en claro debajo, y (informativo) si el daemon vivo
responde `/v1/health`. Sale con 1 si algo obligatorio falla.

## Contrato

Los dos sentidos usan la firma del contrato estándar (§2 de
`CONTRATOS_INTEGRACION.md`, la misma que el agent-gateway):

```
X-Timestamp:  unix (segundos)
X-Signature:  HMAC-SHA256(cuerpo + timestamp, secreto)
```

con ventana de ±300 s. Entregas fuera de la ventana se rechazan sin efectos.

- **CRM → puente**: `POST /v1/connect`, `GET /v1/status?orgId=…`,
  `POST /v1/disconnect`, `POST /v1/send` (texto o adjunto en base64). Un
  `orgId` que no casa con `/^[A-Za-z0-9_-]{1,64}$/` responde **400** en las
  cuatro rutas.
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

- **Ventana de 24 h**: aplica igual que en la Cloud API — fuera de la ventana
  el puente NO envía (403). No hay plantillas por QR: son una función de la
  Cloud API de Meta. Para recontactar a alguien fuera de ventana, la conexión
  oficial de Meta con plantillas es el camino.
- No se pueden mandar ubicaciones ni contactos desde la bandeja (se avisa
  claro si se intenta).
- Grupos y listas: fuera de alcance (v1 solo chats 1:1).
- Ediciones de mensajes desde el teléfono: no se procesan (llegarían como
  mensaje nuevo sin vista, 074).
