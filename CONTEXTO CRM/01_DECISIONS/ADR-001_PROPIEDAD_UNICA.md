# ADR-001 — Propiedad única de capacidades en el producto modular de 3 niveles

| | |
|---|---|
| **Estado** | **APROBADA (2026-12-01) por el propietario, CON LAS ENMIENDAS de la revisión A-012 §10** («aprobar con las enmiendas»), incorporadas en este texto (traza en §7) y registradas en DECISION_LOG D-039. La ejecución de fases se ordena de forma expresa fase a fase: B1 EJECUTADA (D-040), B2/Parte C EJECUTADA (D-041) — ambas con orden expresa del propietario; B3 y B4 sin orden todavía. |
| **Fecha** | 2026-12-01 |
| **Alcance** | CRM-WHATSPOWER (base, este repo), WHATSPOWER (2A, flujos, `github.com/ALBRA8/WHATSPOWER`), WHATSPOWER-ULTRA (2B, campañas masivas, `github.com/ALBRA8/WHATSPOWER-ULTRA`). Un solo producto modular de 3 niveles; cada nivel incluye los anteriores. |
| **Reglas globales** | `ALLOW_REAL_DISPATCH=false`; `SENT=0` en todo E2E; sin datos personales ni tokens en el repo; sin force push; sin tocar RLS. Lo compartido vive en el nivel más bajo; no duplicar capacidades ni configuración. CRM-ALBRA congelado (referencia de capacidades, nunca de código — D-008). |
| **Supera a** | Parcialmente a D-009 (la reconstrucción clean-room del motor de campañas NO se hace en este repo — vive en el producto 2B) y a la lectura de D-010 que ubicaba el motor de flujos como servicio de ESTE repo (vive en el producto 2A). Al aprobarse, se registra la superación con una entrada nueva del DECISION_LOG. `packages/contracts` y `services/agent-gateway` NO se tocan: son el nivel más bajo compartido (D-013). |
| **Validación** | Los TRES repos verificados en código real (revisión A-012, `04_AUDITS/AUDIT_ADR001_REVISION_TECNICA.md`): este repo contra su árbol; 2A @ `6a13578` y 2B @ `4abc7d1` clonados de `github.com/ALBRA8`, leídos módulo a módulo y con sus suites ejecutadas (2A 304/304, 2B 239/239, transporte simulado, `SENT=0`). |

## 1. Decisión propuesta (una sola dueña por capacidad)

| Capacidad | Dueña | Motivo |
|---|---|---|
| Consentimiento, bajas y «no contactar» | **CRM** | Es dato del negocio, con audit trail y vigencia por organización; 2A y 2B lo CONSULTAN, jamás lo definen. |
| Control de la conversación (locks, relevo humano/IA, pausas) | **CRM** | La conversación ya vive en el CRM (`conversations`); los locks de 2A migran a la dueña. |
| Transporte y topes duros (tokens de WhatsApp, ventana 24 h, plantillas, límites de plataforma) | **CRM** | El token jamás sale del CRM (regla de oro 3, D-003/D-007). Hoy ya es así para la Bandeja y el puente del cerebro; 2A/2B se alinean al mismo camino. |
| Política de ritmo, horarios y fatiga (jitter, enfriamiento, horario comercial, 1 difusión/7 días) | **2B** | Es calidad de DESPACHO masivo, no regla del negocio: el operador de ULTRA la sintoniza sin tocar el CRM. |
| Campañas (motor, ciclo de vida, importación, spintax) | **2B** | El producto de campañas masivas ES 2B. |
| Guiones fijos (flujos, secuencias drip, triggers) | **2A** | El producto conversacional ES 2A. |
| IA conversacional | **El agente del CRM (AGENTE-GENERAL)** | Único cerebro (D-003). El nodo de IA de 2A LO INVOCa y pierde su proveedor propio. |
| Configuración (llaves, credenciales, presets, ajustes) | **CRM** | Una sola fuente de verdad por organización; 2A/2B no guardan credenciales. |

**Fail-closed (inviolable):** si el CRM no responde, **2A y 2B no envían**. La consulta de consentimiento, locks y topes es condición de envío, con caché local de corta vida (TTL ≤ 60 s, sugerido) y política de fallo = no enviar (los despidos «optimistas» están prohibidos). **Enmienda E-2 (H-07, revisión A-012): esta propiedad NO existe hoy en ningún satélite** — los checks de consentimiento/supresión de 2A y 2B son locales a su SQLite y la única dependencia fail-closed entre servicios verificada es 2B→2A (locks). No es la «generalización» de algo existente: es una propiedad NUEVA que nace con la Parte C (Fase B2) y debe demostrarse con pruebas («CRM responde lento / expira la caché → no envía») antes de declarar paridad. La única vía de apagado por falta de CRM es el fallo explícito del contrato con su health-check — nunca un flag de despliegue. **Prohibición explícita (E-2/H-04):** el interruptor `WHATSPOWER_ENABLED=false` de 2B (StandaloneLockChecker que responde siempre `{available:true}`) está PROHIBIDO para campañas de origen CRM y para cualquier despliegue del producto de 3 niveles; solo es válido para 2B vendido standalone sin CRM. **Precisión de la caché (E-9, D-042):** la caché de corta vida solo puede retener estados que BLOQUEAN (`contactable:false`, `locked:true`); los estados que AUTORIZAN (`contactable:true`, `locked:false`) jamás se cachean — la lectura que autoriza es siempre fresca al dueño (corregido en 2A `0645cbe` y 2B `14f81d6`; el texto original no lo precisaba y la primera implementación de B2 lo incumplía).

**Desglose de «topes» (enmienda E-4, H-09 — para que B3/B4 no mezclen conceptos):** bajo «topes duros» conviven TRES semánticas que NO se unifican entre sí: (a) **ventana de servicio 24 h por contacto** — existe hoy en 4 sitios (CRM en Postgres, puente QR por org en JSON, 2A y 2B en sus SQLite); la dueña única será el CRM y los satélites consultan; (b) **tope de mensajes por canal por conversación** (CRM, `outbound-cap.ts`, p. ej. TikTok 10 tras el último entrante) — ya única y correcta en el CRM, no se toca; (c) **pacing/fatiga de despacho masivo** (jitter, enfriamiento, horario, 1 difusión/7 días) — NO es un tope duro: es política de 2B (§2.4) y queda en 2B.

## 2. Validación contra el código, capacidad por capacidad

### 2.1 Consentimiento / bajas / no contactar → CRM

- **Duplicado hoy (corregido por la revisión A-012, E-1/H-01):** el CRM **NO TIENE** la capacidad (verificado: las únicas coincidencias de «consentimiento» en `apps/web/src` son el consentimiento OAuth, otro concepto). NO es «2B la tiene y 2A una pieza de opt-out»: 2A y 2B tienen **ambos** un `ConsentStore` casi idéntico (copia literal, ~99 % del mismo código: `2a/src/safety/consent-store.ts` 257 líneas vs `2b/src/safety/consent-store.ts` 249), sendas tiendas de supresión por organización y **la misma API REST pública de compliance** (`/api/compliance/consent`, `/api/compliance/opt-out`, `/api/compliance/contact-data` GET/DELETE — 4 rutas en cada `server.ts`). Hoy existen DOS fuentes de verdad paralelas sin ningún mecanismo de sincronización entre ellas (H-05). La cantidad a retirar de 2A al final es mayor de lo estimado en la versión original de este ADR.
- **Quién consume:** 2B en sus checks JIT (supresión → consentimiento); 2A en sus flujos de compliance; la Bandeja del CRM debería mostrarlo (hoy no puede).
- **Plan de migración (tras aprobación):** la capacidad NACE en el CRM como parte de la base (modelo `MODELO_MULTI_TENANT.md` §4: tablas org-scoped, RLS dinámica D-019 — sin tocar políticas): `contact_consent` (estado por canal y origen, auditada con `audit_log`) y `contact_suppression` (baja/no contactar con motivo). Se expone por la API interna (`/api/bot/*` + contrato v1) para que 2A/2B consulten. 2A/2B cambian sus checks JIT a leer del CRM (por `CrmPort`, Parte C) con caché ≤ 60 s; sus tablas locales quedan en modo lectura/espejo mientras dura la transición y se borran al final.
- **Se borrará al final (lista ampliada por E-1/H-01):** en 2A: `src/safety/consent-store.ts`, `src/suppression/suppression-store.ts` y sus 4 rutas `/api/compliance/*`; en 2B: `src/safety/consent-store.ts`, `src/safety/suppression.ts` y sus 4 rutas `/api/compliance/*` con sus tablas SQLite; los CSV de importación de 2B dejan de pedir `consent_origin` (el CRM responde).

### 2.2 Control de la conversación (locks, relevo, pausas) → CRM

- **Duplicado hoy:** locks atómicos de conversación con TTL 15 min en 2A (SQLite) y el check «lock de 2A fail-closed» en 2B. En el CRM hay control parcial SIN locks distribuidos: `contact.ai_paused` y `conversation.ai_paused_until` (`src/lib/db/schema.ts`), pausa manual con timeout (`conversations/inbox`), despacho HITL al cerebro (`agents/dispatch/`).
- **Quién consume:** 2A (sus flujos y su scheduler), 2B (check JIT de locks), la Bandeja del CRM.
- **Plan:** tabla `conversation_lock` en el CRM (org-scoped, TTL, dueño, motivo — patrón de los locks de 2A, reconstrucción propia); la Bandeja y las pausas existentes se integran con ella. 2A/2B piden y liberan locks por el contrato (`CrmPort`), con expiración del lado del CRM como árbitro único.
- **Se borrará al final:** la tabla de locks de 2A en SQLite y su lógica de arbitraje (2A conserva SOLO el cliente del contrato).

### 2.3 Transporte y topes duros → CRM

- **Duplicado hoy (el punto más sensible):** 2A tiene TRES transportes propios: proxy del daemon del CRM, **Meta Cloud API por organización** (Graph v21, token por org) y mock; además su clasificación SENT/REJECTED/UNCERTAIN. **2B TAMBIÉN tiene stack Meta Cloud propio completo** (corregido por A-012, E-1/H-02 — la versión original de este §2.3 solo lo atribuía a 2A): dispatcher Meta por organización, selector de transporte con las mismas reglas que 2A, clasificador de errores Meta **idéntico byte a byte** al de 2A, registro de plantillas y tienda de ventana 24 h. 2B despacha con su propio worker y clasificación honesta. El CRM ya posee el transporte real: credenciales por org (`channels/whatsapp/credentials.ts`), envío con ventana de 24 h y guard de sandbox (`conversations/inbox/send.ts`, `window.ts`), plantillas y Embedded Signup (`channels/whatsapp/`), QR opcional confinado (`channels/qr`, D-034) y el puente del cerebro (`agents/bot/messages` — «el token de WhatsApp nunca sale del CRM»). El top duro de plataforma (límite de plantilla, ventana) ya lo aplica el CRM a cada envío.
- **Quién consume:** 2A/2B al despachar; la Bandeja; el cerebro.
- **Plan:** 2A y 2B despachan ÚNICAMENTE a través del CRM por el contrato existente (`POST /api/bot/messages` ya responde 409 tipados: `window_closed`, `ai_paused`, `message_limit`, `sandbox_violation` — el camino del cerebro externo AGENTE-GENERAL, probado en F5). Sus proveedores propios se apagan; el «proxy del daemon» de 2A muere con el daemon. La clasificación SENT/UNCERTAIN local de cada satélite **se conserva a propósito** (defensa en profundidad, §3): es su registro de resultados, no una segunda fuente de verdad.
- **Se borrará al final (lista ampliada por E-1):** en 2A: `meta-cloud-org-transport.ts`, su mock de envío, el proxy del daemon y, por paralelismo (H-02), `messaging-window.ts`, `template-registry.ts`, `meta-error-classifier.ts` y `transport-selector.ts`; en 2B: `meta-cloud-dispatcher.ts`, `transport-selector.ts`, `meta-error-classifier.ts`, `template-registry.ts`, `messaging-window.ts` y el `HttpCrmDaemonDispatcher` (queda solo el CRM como puerta). La clasificación local SENT/REJECTED/UNCERTAIN de cada satélite NO se borra (defensa en profundidad, §3).

### 2.4 Política de ritmo / horarios / fatiga → 2B

- **Duplicado hoy:** SOLO 2B la tiene (jitter 15-35 s, enfriamiento 5 min cada 25 envíos, horario comercial 08:00-18:00 America/Bogota, fatiga 1 difusión/7 días por contacto, pacing durable por org). El CRM no tiene nada equivalente y no debe tenerlo.
- **Quién consume:** el worker de 2B (checks JIT de pacing).
- **Plan:** NO migrar. La única enmienda propuesta: el horario comercial y la fatiga pasan a ser configuración POR ORGANIZACIÓN leída del CRM (nivel más bajo para config, §2.8), mientras el ALGORITMO y el estado de pacing quedan en 2B.
- **Se borrará al final:** nada de 2B en esta capacidad; en el CRM nada se añade (quedaría duplicado).

### 2.5 Campañas → 2B

- **Duplicado hoy:** en ESTE repo quedan los esqueletos `services/campaigns` (máquina de estados + reexport de contratos, F4) y el dominio stub `apps/web/src/server/campaigns/` (solo README, vigilado). El motor real fue planeada para Fase 9 aquí (D-009) — se CANCELA: vive en el producto 2B (WHATSPOWER-ULTRA), que ya tiene el motor verificada (worker, claims atómicos, recuperación de crash, paridad 20/20).
- **Quién consume:** el esqueleto no tiene consumidores fuera de sus propios tests (`@whatspower/campaigns` no lo importa ningún otro paquete — verificado).
- **Plan:** cancelar el esqueleto YA (ver §4); el dominio stub `server/campaigns/README.md` del CRM se mantiene como frontera vigilada hasta decidir su futuro al aprobar la Parte C (hoy es honesto: «sin código»).
- **Se borrará al final:** en este repo, nada más (los esqueletos se van con este ADR); en 2B, tras aprobar, los paneles que solapan con un CRM (contactos CRUD/kanban/chat de su dashboard — la auditoría ya los marcó como solapamiento) pasan a consumir el CRM.

### 2.6 Guiones fijos (flujos, secuencias, triggers) → 2A

- **Duplicado hoy:** en ESTE repo quedan los esqueletos `services/flows` (contrato + HMAC de puente, F4) y el dominio stub `server/automation/`. El motor real (12 nodos, `flow_waits`, secuencias, idempotencia atómica por `(org, eventId)`) existe en el producto 2A.
- **Quién consume:** el esqueleto no tiene consumidores (`@whatspower/flows` no lo importa nadie más — verificado).
- **Plan:** cancelar el esqueleto YA (§4). 2A conserva su motor COMPLETO (es su producto); lo que pierde es el despacho directo y su IA propia (§2.3, §2.7). Sus triggers de pipeline del CRM pasan del `POST /api/crm/stage-change` propio al contrato del CRM. **Receptor decidido en la aprobación (E-5/H-03):** los receptores de las capacidades huérfanas de contrato (triggers `stage-change`, escritura tipo `/api/crm/actions`, reenvío de inbound CRM→2A) NO recrean los endpoints de la era CRM-ALBRA — hoy el CRM no implementa ninguno (verificado en A-012) y no se va a revivir esa superficie: se sirven desde la superficie que la Fase B1 construye/expone por el contrato del bot (`/api/bot/*`) + API v1 con `resolveOrganizacion` (D-035), y 2A/2B los consumen a través del `CrmPort` de la Parte C (B2, aprobación separada). El texto original asumía un receptor que no existe; este párrafo lo nombra.
- **Se borrará al final:** en este repo, nada más; en 2A, su enrutador de inbound duplicado cuando el CRM sea la única puerta (transición).

### 2.7 IA conversacional → el agente del CRM (el nodo de IA de 2A lo invoca)

- **Duplicado hoy:** 2A tiene un proveedor de IA propio con fallback (`ai_response` + `AI_UNAVAILABLE_FALLBACK` honesto). El CRM ya tiene EXACTAMENTE el camino que se propone: la IA del cerebro se sirve desde el CRM con la llave de «Ajustes → IA» (`/api/bot/llm/*`, `aiCredentials`, proxy compatible OpenAI — «el CRM piensa por el cerebro», 036) y el despacho HITL va a AGENTE-GENERAL (`agents/dispatch/` + `services/agent-gateway`, firma HMAC). D-003 ya lo fija: UN solo cerebro.
- **Quién consume:** el nodo `ai_response` de 2A; el cerebro externo (hoy).
- **Plan:** el nodo de IA de 2A apunta su `base_url` al CRM (`/api/bot/llm`) con `BOT_API_KEY` — el mismo contrato que AGENTE-GENERAL usa hoy (probado: `bot-llm-proxy`). Se elimina el proveedor propio de 2A (sus env vars de proveedor y su fallback local; el fallback pasa a ser «IA no disponible» del CRM, que ya existe). La memoria y el firewall siguen en AGENTE-GENERAL (D-003) — nada de eso se copia a 2A ni al CRM.
- **Se borrará al final:** el cliente de proveedor de IA de 2A (providers, env vars, fallback local) y cualquier llave de proveedor almacenada en su SQLite.

### 2.8 Configuración → CRM

- **Duplicado hoy:** credenciales y ajustes repartidos: el CRM centraliza credenciales de canal y IA (`aiCredentials`, `capi_settings`, credenciales de WhatsApp con token cifrado, `infra/SECRETOS.md`), pero 2A guarda `service_credentials` (hashes) y 2B guarda su config de despacho en sus SQLite. `packages/presets` (perfiles sectoriales, herencia MIT de CRM-WHATSAPP) ya vive en el nivel más bajo — bien.
- **Quién consume:** todos los niveles.
- **Plan:** el CRM es la ÚNICA fuente de credenciales y configuración de negocio; 2A/2B solo tienen su configuración OPERATIVA local (puertos, workers, flags de despliegue — no configuración del negocio). Las llaves por organización que hoy clava el operador en cada producto pasan a entregarse desde el CRM (llave de bot por organización, `BOT_API_KEY_<ORG>`, D-035 ya la soporta).
- **Se borrará al final:** `service_credentials` de 2A y su tabla de credenciales (queda la referencia a la llave entregada por el CRM).

## 3. Defensa en profundidad: lo que DEBE quedar duplicado a propósito

| Capacidad duplicada | Dónde | Por qué a propósito |
|---|---|---|
| Guard `ALLOW_REAL_DISPATCH=false` | 2A y 2B | El seguro de vida del operador: aunque el CRM esté comprometido o mal configurado, ningún satélite puede despachar de verdad por sí solo. `SENT=0` en E2E exige este guard local. |
| Clasificación local SENT / REJECTED / UNCERTAIN | 2A y 2B | El resultado de CADA envío se clasifica en el satélite (es su registro y su reintento honesto); el CRM es la puerta, no la bitácora del satélite. Prohibido reintentar ciegamente lo UNCERTAIN (regla heredada). |
| Rate limits y presupuesto de llamadas locales | CRM (`bot-api` 1200/min, fallos 30/min) y 2A (120/min inbound) | Cubren superficies distintas: el CRM protege su API; 2A protege su ingestión. Un límite no sustituye al otro. |
| Caché local de consentimiento/locks (TTL ≤ 60 s) en 2A/2B | 2A y 2B | Rendimiento con fail-closed: la caché solo ACOTA hacia abajo (lo que expira se trata como «no consentido / sin lock» = no enviar), jamás autoriza. **Nota (2026-12-01, A-013/D-042):** esta propiedad **no se cumplía** en la primera implementación de B2 — los adaptadores de 2A y 2B cacheaban también `contactable:true`, es decir podían alargar un «sí» y retrasar una baja; se corrigió en código y quedó congelada por prueba (ver la precisión de la caché en §1). La frase se conserva como invariante exigible, no como descripción de lo entregado en B2. |
| Anti-replay durable y lease de idempotencia | 2A (inbound) y CRM (webhooks, persist-before-ACK 047) | Cada puerta firma y recuerda SU entrada; la defensa es por capa, no por delegación. |
| Idempotencia de envío local (añadido por E-3) | 2A (`daemon_send_idempotency`: única `(organization_id, idempotency_key)`, registro durable previo al envío + reconciliación `/api/internal/idempotency/{uncertain,reconcile}`) y 2B (`sha256(campaignId_phone)`) | Con el CRM como puerta única, el reintento seguro exige que cada satélite recuerde lo SUYO (el `/send` del puente QR no deduplica — verificado en A-012); el CRM además deduplica por su lado. La de 2A estaba ausente del ADR original y se añade junto a la de 2B. |

Todo lo demás NO se duplica: una capacidad, una dueña.

## 4. Esqueletos cancelados en CRM-WHATSPOWER y qué los sustituye

Con este ADR se CANCELAN los dos esqueletos de contrato creados en F4 (hito S4.1, PROJECT_STATE §Hito Fase 4 punto 6) que ya no tienen lugar en el producto de 3 niveles:

| Esqueleto borrado | Lo sustituye |
|---|---|
| `services/flows` (validador HMAC ±300 s + reexport de `FLOW_*`) | El MOTOR de flujos vive en el **producto 2A (WHATSPOWER)**; el contrato compartido sigue en `packages/contracts` (`FLOW_ROUTES`, `FLOW_INBOUND`, `CRM_ACTIONS`, `FLOW_EFFECT_RESULT` — nivel más bajo). El patrón de puente firmado ya está probado y disponible en `services/agent-gateway` (HMAC + reintentos + health) y no se duplica. |
| `services/campaigns` (máquina de estados declarativa + reexport de `CAMPAIGN_*`) | El MOTOR de campañas vive en el **producto 2B (WHATSPOWER-ULTRA)** (ya verificado en auditoría: ciclo de vida con transiciones condicionales atómicas y recuperación de crash); el contrato compartido sigue en `packages/contracts` (`CAMPAIGN_STATES`, `canTransitionCampaign`, `JIT_CHECKS`, …). |

**Acción ejecutada con este ADR:** `git rm -r services/flows services/campaigns`, actualización del vigía de fronteras (la lista de satélites que consumen `@whatspower/contracts` pasa a ser `agent-gateway`) y del árbol del README. `pnpm-workspace.yaml` no cambia (patrón `services/*`). NINGÚN otro paquete consumía los esqueletos (verificado: cero imports de `@whatspower/flows` y `@whatspower/campaigns` fuera de sí mismos). `packages/contracts` conserva los contratos y su suite: siguen siendo el nivel más bajo que 2A/2B comparten.

## 5. Plan de migración (APROBADO 2026-12-01; la EJECUCIÓN de cada fase requiere orden expresa del propietario)

- **Fase B1 — base lista (este repo) — EJECUTADA 2026-12-01 (D-040, orden expresa del propietario):** tablas de consentimiento/supresión y `conversation_lock` en el CRM (migración aditiva 0037, RLS dinámica sin tocar políticas), superficie por el contrato del bot + API v1 con `resolveOrganizacion` (D-035 ya soporta multi-org), doctor informando la nueva superficie. Nada de 2A/2B cambió. Evidencia: `08_SESSIONS/SESSION_2026-12-01_FASE_B1.md` (batería 26/26, arnés 28/28, suite 1897/1897).
- **Fase B2 — adaptador (Parte C) — EJECUTADA 2026-12-01 (D-041, orden expresa del propietario):** puerto `CrmPort` con adaptadores `albra` (default, SIN cambios de comportamiento — suites 2A 320/320, 2B 252/252) y `whatspower-crm` (HTTP contra las superficies B1 con eco de organización, un reintento solo por red, caché fail-closed ≤ 60 s) en 2A y 2B; wiring por `CRM_PORT_MODE`; pruebas de contrato por operación, de reintentos/idempotencia y de caída del CRM; **E2E autocontenido con los tres servicios reales y WhatsApp simulado (`SENT=0`): 24/24 · exit=0** (`apps/web/scripts/e2e-triservicio.mjs`). Cortes diferidos con justificación (el ADR los sitúa en B3/B4): candado de 2A y consentimiento JIT de 2A; export/erasure de compliance sobre el espejo hasta la superficie CRM. Evidencia: `08_SESSIONS/SESSION_2026-12-01_FASE_B2.md`.
- **Fase B3 — 2A:** transporte único por el CRM, nodo de IA apuntando al proxy del CRM, triggers por contrato; borrado de su proveedor de IA, Meta client y locks locales AL FINAL, cuando la paridad esté demostrada.
- **Fase B4 — 2B:** checks JIT leyendo consentimiento/locks del CRM (fail-closed, caché ≤ 60 s), despacho por el CRM; borrado de su supresión local y del despacho directo AL FINAL.
- **Riesgo de transición (E-8/H-05, documentado):** durante TODA la transición B1→B4 convivirán DOS fuentes de consentimiento/supresión (la copia local de cada motor y la nueva del CRM) — verificado en A-012: hoy hay CERO sincronización entre 2A y 2B, así que una baja procesada en un motor no llega al otro mientras duren las copias locales. Mitigación acordada: los espejos locales quedan en modo lectura y el corte a la fuente única se hace por fase, nunca de golpe; ninguna fase avanza sin la paridad de la anterior.
- **Criterio de parada de cada fase (se MANTIENE):** paridad demostrada con pruebas reales (matriz `00_MASTER/MATRIZ_PARIDAD_VOCERO.md` + suites de cada repo). Ningún borrado «al final» se ejecuta sin evidencia de paridad.

## 6. Consecuencias

1. **Una sola dueña por capacidad** y un único camino de envío real: el CRM. 2A y 2B se vuelven «motores sobre contratos», coherente con D-003 y D-013.
2. **El CRM queda como la base donde lo compartido vive** (consentimiento, locks, transporte, config) — que es exactamente la PARTE A ya entregada (guía de extensión, campos por org, resolución multi-org).
3. **2B conserva su política de ritmo** y 2A su motor de guiones: la propuesta no los diluye en el CRM.
4. **Riesgos:** dependencia operativa del CRM para enviar (mitigada por fail-closed explícito y health checks del contrato); acoplamiento de despliegues (mitigado por contratos versionados y caché fail-closed ≤ 60 s); la migración toca tres repos (mitigado por fases con paridad demostrada antes de borrar).
5. **Sin tocar RLS:** las tablas nuevas de la Fase B1 siguen la regla org-scoped y la RLS dinámica D-019 las cubre al re-ejecutar `infra/sql/003_rls_policies.sql` — ninguna política se edita.
6. **Premisa legal actualizada (E-6/H-08):** 2A y 2B ahora son MIT («Copyright (c) 2026 ALBRA», commits `license:` — verificado en A-012). Los hallazgos F-003/L2 («sin LICENSE → clean-room obligatorio») quedaron SUPERADOS: portar código entre los tres niveles es decisión de negocio con atribución (`THIRD_PARTY_NOTICES`), no cuestión legal. `DECISION_LOG` (D-039) y `MATRIZ_LICENCIAS.md` quedan actualizados al aprobar. CRM-ALBRA sigue congelado y sin licencia (D-008 intacto).

## 7. Registro de aprobación y enmiendas incorporadas (2026-12-01)

**Aprobación:** el propietario aprobó este ADR el 2026-12-01 «con las enmiendas» de la revisión técnica A-012 (`04_AUDITS/AUDIT_ADR001_REVISION_TECNICA.md` §10). Registro en DECISION_LOG: **D-039**. Estado anterior: PROPUESTA (D-038). Al cerrar esta entrega, NINGUNA fase del plan §5 se ha ejecutado (ese era el estado al aprobar; después se ejecutaron **B1 (D-040)** y **B2/Parte C (D-041)**, y lo posterior quedó en **D-042**; **B3/B4 siguen sin ejecutar**).

| # | Enmienda aprobada (A-012 §10) | Dónde quedó aplicada |
|---|---|---|
| E-1 | Actualizar el inventario de duplicados con H-01 (el consent store de 2A es copia literal del de 2B + API REST idéntica) y H-02 (2B tiene stack Meta Cloud completo) | §2.1 «Duplicado hoy» y «Se borrará al final»; §2.3 «Duplicado hoy» y «Se borrará al final» |
| E-2 | Reformular el fail-closed como propiedad NUEVA que nace con la Parte C (H-07) y prohibir explícitamente `WHATSPOWER_ENABLED=false` para campañas de origen CRM (H-04) | §1 «Fail-closed» |
| E-3 | Añadir a la defensa en profundidad §3 la idempotencia de envío local de 2A (`daemon_send_idempotency`) | §3, fila de idempotencia |
| E-4 | Añadir el desglose de topes de H-09 (ventana 24 h = CRM; tope por canal = CRM; pacing = 2B, no es tope duro) | §1, bloque «Desglose de topes» |
| E-5 | Nombrar el receptor de las capacidades huérfanas de contrato (H-03): stage-change de 2A, escritura `/api/crm/actions`, reenvío de inbound CRM→2A | §2.6 «Receptor decidido en la aprobación» |
| E-6 | Registrar el hallazgo de licencias (H-08): F-003/L2 superados por MIT; actualizar DECISION_LOG y MATRIZ_LICENCIAS.md | §6 punto 6; D-039; `MATRIZ_LICENCIAS.md` |
| E-7 | Autorizar la higiene menor post-eliminación (H-06): importers obsoletos fuera de `pnpm-lock.yaml`; directorios vacíos con `node_modules` huérfano fuera de disco | Ejecutada en esta entrega: `pnpm-lock.yaml` sin los importers de `services/flows`/`services/campaigns`; los directorios huérfanos no existen en el checkout actual |
| E-8 | Documentar el riesgo de transición H-05 (dos fuentes de consentimiento hasta B4) manteniendo el criterio de paridad | §5 bloque «Riesgo de transición» |
| E-9 | **Enmienda posterior (D-042, 2026-12-01):** registrar que la caché del puerto **no cumplía** §3 en la primera implementación de B2 (2A y 2B cacheaban `contactable:true`); el código se corrigió (`0645cbe`, `14f81d6`) y quedó congelado por prueba, y la invariante «solo acota hacia abajo» se conserva como exigencia, no como descripción de lo entregado | §1 (precisión de la caché) y §3, fila «Caché local de consentimiento/locks» (nota) |
| E-10 | **Enmienda posterior (orden del propietario, 2026-12-05; D-049):** guarda de DESPLIEGUE / CRM_PORT_MODE en 2B — matriz de ARRANQUE fail-fast: antes de construir ningún adaptador, servidor y worker validan la combinación (DESPLEGUE × CRM_PORT_MODE × URL del dueño) y una fila inválida NO arranca (una prueba por fila con proceso hijo, R1-R8 + W1 + X1). Sin `DESPLIEGUE` el comportamiento histórico queda byte a byte (el standalone actual NO cambia). `/api/health` de 2B reporta `despliegue`, `crm_port_mode` y `mode_verified`; **`mode_verified` NO es una sonda de red** — la única vía de apagado por falta del dueño sigue siendo el fallo explícito del contrato con su health-check (§1), nunca un flag de despliegue | `src/crmport/guarda.ts` + `src/server.ts` + `src/worker-main.ts` de 2B (PR ULTRA #8, T4, commit `5ccde78`, en espera de fusión); detalle en `08_SESSIONS/SESSION_2026-12-05_WORKER_2B_GUARDAS_T1_T4.md` §7 |

**Vigente sin cambios:** `ALLOW_REAL_DISPATCH=false`; `SENT=0` en todo E2E; sin datos personales ni tokens en el repo; sin force push; sin tocar RLS; `packages/contracts` y `services/agent-gateway` intactos (D-013).
