# 080 — «Conectar por QR»: la segunda modalidad de configuración de WhatsApp

**Created**: 2026-11-29

**Status**: Implementada; typecheck, lint y pruebas unitarias en verde. Sin
verificar todavía contra una sesión real de WhatsApp (ver «Pendiente»).

**Input**: el propietario pide que la conexión por QR exista como opción de
configuración formal («algo como conectar por qr»), no como «modo de
prueba», porque estaba en el plan de implementación y en el sistema no se
veía. Constatado en el árbol: el único modo de pruebas que existe es el mock
interno (`WA_MOCK_ENABLED`, spec 001) y la conexión real solo aceptaba la vía
oficial de Meta. **No había QR: se implementa.**

**Carril**: ciclo ligero. Ruta pública nueva (`/api/webhooks/wa-qr`), rutas
de settings nuevas (`/api/settings/whatsapp/qr`), una tabla nueva y dos
variables de entorno nuevas. **Migración aditiva**: `0034_conectar_por_qr`
(nueva tabla `qr_connection`; nada se altera ni se borra).

## Decisión de licencia (la que condiciona todo lo demás)

Una conexión QR real requiere el protocolo de WhatsApp Web, cuya
implementación de referencia es Baileys — y libsignal, su base criptográfica,
es **GPL-3.0**. La constitución del proyecto (riesgo L3) excluye Baileys del
producto comercial. La solución respeta las dos cosas con la higiene que la
auditoría (F1) ya destacó como «correcta y digna de replicar» (era la de
CRM-WHATSAPP):

- **El transporte vive en un servicio aparte y opcional**,
  `services/qr-bridge`, que NO es dependencia de `apps/web` ni de ningún
  package.json del monorepo. Sus dependencias GPL se descargan a demanda con
  `install.mjs` a `vendor/` (git-ignored): nunca entran al árbol ni a la
  distribución.
- El CRM solo habla con él por HTTP firmado con HMAC (el mismo contrato del
  agent-gateway). Sin el puente en la instancia, la superficie entera
  responde 404 y no se menciona — el mismo trato que Embedded Signup (066)
  da a sus variables de Meta.
- La atribución queda en `THIRD_PARTY_NOTICES.md` §4.

## H1 — La tarjeta «Conectar por QR» en Ajustes → WhatsApp

Arriba del formulario manual, debajo de «Conectar con Meta», aparece la
tarjeta **Conectar por QR** cuando la instancia tiene las dos variables:

| Variable | Qué es |
|---|---|
| `WA_QR_BRIDGE_URL` | La URL base del puente (ej. `http://puente:3002`) |
| `WA_QR_BRIDGE_SECRET` | El secreto HMAC compartido (mínimo 16 caracteres) |

Si falta cualquiera, la tarjeta no se dibuja, `GET`/`POST`/`DELETE
/api/settings/whatsapp/qr` responden 404 y el webhook del puente también.
Solo quien configura la instancia (`owner` o `admin`, `canConfigure`) puede
conectar o desconectar.

Estados que la tarjeta pinta, con sondeo cada 3 s mientras hay QR vivo:

- **desconectado** → botón «Conectar por QR»: pide al puente la sesión y el
  código.
- **waiting_qr** → la imagen del QR (PNG data URL que genera el puente) con
  la guía de tres pasos (Dispositivos vinculados). El código se renueva solo:
  si caduca, el puente manda uno nuevo y el sondeo lo pinta.
- **connecting** → «QR vinculado: preparando la sesión…».
- **conectado** → el número, su nombre de perfil, badge y «Desconectar».
- **reconnect_required** → la sesión dejó de servir (se cerró desde el
  teléfono o el puente la perdió): aviso ámbar y «Conectar de nuevo».

La tarjeta se denomina SIEMPRE «Conectar por QR». No existe en la UI el
término «modo de prueba»: eso era el mock interno de self-test y no tiene
nada que ver.

## H2 — El puente (`services/qr-bridge`)

Servicio Node independiente (puerto por defecto 3002) con sesiones por
organización (`sessions/<orgId>/`):

- `POST /v1/connect { orgId }` → genera la sesión y el QR.
- `GET /v1/status?orgId=…` → `{ state, phone, pushName, qr, lastError }`.
- `POST /v1/disconnect { orgId }` → logout + borrado de credenciales.
- `POST /v1/send { orgId, to, text | media{kind,mimeType,dataB64,…} }` →
  `{ waMessageId }`.
- `GET /v1/health` (sin firma) → `{ ok, sesiones }`.

Reanudación perezosa: si el puente se reinicia, la sesión guardada en disco
se reanuda sola al primer `/v1/status` — sin eso, el CRM la habría marcado
como caída por error. Las caídas de red reintentan con backoff; un logout
(401/403) borra la sesión y queda desconectada con el aviso honesto.

Inbound: cada evento sale hacia `QR_WEBHOOK_URL` (el CRM) como el MISMO
objeto `value` que Meta manda en su webhook, con `orgId` de la sesión:
mensajes (`messages`), acuses (`statuses`), nombre de perfil (`contacts`) y
echo manual del teléfono (`message_echoes`, fromMe → pausa la IA, 008). Los
adjuntos llegan con `data_b64` (los bytes ya bajados) en vez de un id de
Graph — la única diferencia honesta con la forma de Meta. Grupos y listas:
fuera de alcance en v1.

## H3 — El webhook del CRM (`POST /api/webhooks/wa-qr`)

Capa 1: la firma HMAC del contrato (`X-Signature` = HMAC-SHA256(cuerpo +
timestamp), `X-Timestamp` unix, ventana ±300 s, comparación en tiempo
constante). Sin la variable o con firma inválida: 404/401 sin efectos.

Capa 2: entra por el mismo camino que Meta (047) con la nueva fuente
`whatsapp_qr`: el evento se guarda en `webhook_event` ANTES de responder 200,
se procesa fuera de la ruta y el barrido reintenta los fallidos. La
organización no se busca por phone_number_id: viene en el cuerpo firmado. La
ingesta (`processQrEntrega`) reutiliza TODA la tubería oficial — reacciones
(072), citas (039), anuncios (016), estados con orden monotónico, adjuntos
con bytes propios (080), despacho al cerebro (036), sandbox del Laboratorio.

## H4 — El envío por QR

`prepareSend` resuelve el transporte en este orden, para el canal de
WhatsApp:

1. **Meta** si hay credenciales — la oficial manda SIEMPRE que exista. Una
   conexión `reconnect_required` NO se cruza a QR: se arregla o se suelta
   (comportamiento determinista, sin sorpresas).
2. **QR** si no hay Meta y existe una `qr_connection` `connected` del
   `services/qr-bridge` — texto y adjuntos por el puente; cita (039) incluida.
   Fuera de ventana: el texto libre vale a cualquier hora — la ventana de
   24 h y las plantillas son política de la Cloud API de Meta, y el QR no
   tiene plantillas que mandar.
3. **Sin ninguna** → `not_connected` como siempre.

Los acuses del envío llegan después por el webhook del puente
(`statuses` → orden monotónico de `status.ts`). Adjunto por QR: el archivo
viaja al puente en base64; el asset ya está en disco (la preview no depende
del envío). Ubicaciones y contactos por QR: rechazadas con mensaje claro en
v1 (el puente no las manda; se dice en vez de fingir).

## H5 — Modelo de datos

Tabla nueva `qr_connection` (una por organización, única):

```
id · organization_id (FK organization, ON DELETE CASCADE) · phone ·
push_name · status (connected | reconnect_required) · timestamps
```

La sesión cifrada (el equivalente al token) NO vive en la base: vive en el
puente. En la fila solo queda lo que la bandeja y el wizard muestran. La
fila se crea/renueva cuando el puente reporta la sesión conectada y se
borra al desconectar (que además pide el logout al puente — idempotente).

## Historias de aceptación

1. **Given** una instancia SIN `WA_QR_BRIDGE_URL`, **When** abro Ajustes →
   WhatsApp, **Then** no hay ninguna mención a QR y las rutas responden 404;
   el resto del wizard queda como hoy.
2. **Given** la instancia con el puente encendido, **When** pulso «Conectar
   por QR», **Then** veo el código, lo escaneo con el teléfono y la tarjeta
   pasa a «Número conectado por QR» con el número real.
3. **Given** la organización conectada SOLO por QR, **When** un cliente
   escribe al número, **Then** la conversación aparece en la bandeja con su
   nombre de perfil, la IA contesta (si está encendida) y el acuse de lectura
   llega al hilo.
4. **Given** la misma organización, **When** contesto desde la bandeja o la
   IA despacha, **Then** el mensaje sale por el puente y WhatsApp lo entrega
   al teléfono del cliente.
5. **Given** la organización con la vía oficial de Meta conectada Y el QR,
   **When** se envía un mensaje de WhatsApp, **Then** sale por Meta (la
   oficial tiene prioridad) y la tarjeta del QR lo dice en su texto.
6. **Given** alguien cierra la sesión desde el teléfono, **When** el puente
   recibe el logout, **Then** borra la sesión, la fila pasa a
   `reconnect_required` y el envío por QR falla con un motivo que se
   entiende.

## Límites declarados (v1)

- Sin plantillas (no existen en el protocolo de WhatsApp Web) y sin envío de
  ubicaciones/contactos.
- Grupos y listas fuera de alcance.
- Ediciones de mensajes desde el teléfono: llegan como mensaje nuevo sin
  vista (074), no como edición.
- WhatsApp puede dejar de servir el protocolo en cualquier momento: el
  transporte es no oficial. La vía oficial de Meta sigue siendo la
  recomendada para cuentas de clientes en producción.

## Pendiente

- Verificación real con una sesión viva (QR escaneado, ida y vuelta de
  mensajes, acuses) en el despliegue del propietario: este sandbox no tiene
  número de WhatsApp ni red saliente al teléfono.
- Coexistencia por QR (historial, contactos sincronizados) — superficie
  aparte si algún caso de la raíz la pide.
