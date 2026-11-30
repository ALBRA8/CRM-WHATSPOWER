# ADR-001 — Propiedad única de capacidades en el producto modular de 3 niveles

| | |
|---|---|
| **Estado** | **PROPUESTA — pendiente de aprobación expresa del propietario.** Sin ejecutar: ninguna migración, ningún borrado ni cambio en 2A/2B hasta esa aprobación (mandato PARTE B: «entrega un ADR y DETENTE»). La Parte C (adaptador `CrmPort`) queda BLOQUEADA hasta la aprobación. |
| **Fecha** | 2026-12-01 |
| **Alcance** | CRM-WHATSPOWER (base, este repo), WHATSPOWER (2A, flujos, `github.com/ALBRA8/WHATSPOWER`), WHATSPOWER-ULTRA (2B, campañas masivas, `github.com/ALBRA8/WHATSPOWER-ULTRA`). Un solo producto modular de 3 niveles; cada nivel incluye los anteriores. |
| **Reglas globales** | `ALLOW_REAL_DISPATCH=false`; `SENT=0` en todo E2E; sin datos personales ni tokens en el repo; sin force push; sin tocar RLS. Lo compartido vive en el nivel más bajo; no duplicar capacidades ni configuración. CRM-ALBRA congelado (referencia de capacidades, nunca de código — D-008). |
| **Supera a** | Parcialmente a D-009 (la reconstrucción clean-room del motor de campañas NO se hace en este repo — vive en el producto 2B) y a la lectura de D-010 que ubicaba el motor de flujos como servicio de ESTE repo (vive en el producto 2A). Al aprobarse, se registra la superación con una entrada nueva del DECISION_LOG. `packages/contracts` y `services/agent-gateway` NO se tocan: son el nivel más bajo compartido (D-013). |
| **Validación** | Este repo: leído y verificado HOY contra el código (rutas exactas). 2A/2B: nombres tomados de la auditoría F1 (`04_AUDITS/REPOSITORIOS_AUDITORIA.md` §3.4/§3.5) — a re-verificar contra sus repos al ejecutar cada fase (no se pueden leer aquí). |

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

**Fail-closed (inviolable):** si el CRM no responde, **2A y 2B no envían**. La consulta de consentimiento, locks y topes es condicióN de envío, con caché local de corta vida (TTL ≤ 60 s, sugerido) y política de fallo = no enviar (los despidos «optimistas» están prohibidos). Esto formaliza lo que 2B YA hace con el lock de 2A («checks JIT … lock de 2A fail-closed», auditoría §3.5) y lo generaliza al CRM.

## 2. Validación contra el código, capacidad por capacidad

### 2.1 Consentimiento / bajas / no contactar → CRM

- **Duplicado hoy:** el CRM **NO TIENE** la capacidad (verificado: las únicas coincidencias de «consentimiento» en `apps/web/src` son el consentimiento OAuth, otro concepto). La tiene 2B (consentimiento `ACTIVE/REVOKED` con audit trail, supresión por organización v4 en SQLite `db/broadcast.db`) y 2A tiene una pieza de compliance (opt-out tipo Ley 1581 en su `operational.db`). Es decir: la misma regla de negocio, definida dos veces en dos SQLite distintos, sin unicidad.
- **Quién consume:** 2B en sus checks JIT (supresión → consentimiento); 2A en sus flujos de compliance; la Bandeja del CRM debería mostrarlo (hoy no puede).
- **Plan de migración (tras aprobación):** la capacidad NACE en el CRM como parte de la base (modelo `MODELO_MULTI_TENANT.md` §4: tablas org-scoped, RLS dinámica D-019 — sin tocar políticas): `contact_consent` (estado por canal y origen, auditada con `audit_log`) y `contact_suppression` (baja/no contactar con motivo). Se expone por la API interna (`/api/bot/*` + contrato v1) para que 2A/2B consulten. 2A/2B cambian sus checks JIT a leer del CRM (por `CrmPort`, Parte C) con caché ≤ 60 s; sus tablas locales quedan en modo lectura/espéjo mientras dura la transición y se borran al final.
- **Se borrará al final:** en 2B, el módulo de supresión/consentimiento local (v4) y sus tablas; en 2A, la pieza de opt-out local; los CSV de importación dejan de pedir `consent_origin` (el CRM responde).

### 2.2 Control de la conversación (locks, relevo, pausas) → CRM

- **Duplicado hoy:** locks atómicos de conversación con TTL 15 min en 2A (SQLite) y el check «lock de 2A fail-closed» en 2B. En el CRM hay control parcial SIN locks distribuidos: `contact.ai_paused` y `conversation.ai_paused_until` (`src/lib/db/schema.ts`), pausa manual con timeout (`conversations/inbox`), despacho HITL al cerebro (`agents/dispatch/`).
- **Quién consume:** 2A (sus flujos y su scheduler), 2B (check JIT de locks), la Bandeja del CRM.
- **Plan:** tabla `conversation_lock` en el CRM (org-scoped, TTL, dueño, motivo — patrón de los locks de 2A, reconstrucción propia); la Bandeja y las pausas existentes se integran con ella. 2A/2B piden y liberan locks por el contrato (`CrmPort`), con expiración del lado del CRM como árbitro único.
- **Se borrará al final:** la tabla de locks de 2A en SQLite y su lógica de arbitraje (2A conserva SOLO el cliente del contrato).

### 2.3 Transporte y topes duros → CRM

- **Duplicado hoy (el punto más sensible):** 2A tiene TRES transportes propios: proxy del daemon del CRM, **Meta Cloud API por organización** (Graph v21, token por org) y mock; además su clasificación SENT/REJECTED/UNCERTAIN. 2B despacha con su propio worker y clasificación honesta. El CRM ya posee el transporte real: credenciales por org (`channels/whatsapp/credentials.ts`), envío con ventana de 24 h y guard de sandbox (`conversations/inbox/send.ts`, `window.ts`), plantillas y Embedded Signup (`channels/whatsapp/`), QR opcional confinado (`channels/qr`, D-034) y el puente del cerebro (`agents/bot/messages` — «el token de WhatsApp nunca sale del CRM»). El top duro de plataforma (límite de plantilla, ventana) ya lo aplica el CRM a cada envío.
- **Quién consume:** 2A/2B al despachar; la Bandeja; el cerebro.
- **Plan:** 2A y 2B despachan ÚNICAMENTE a través del CRM por el contrato existente (`POST /api/bot/messages` ya responde 409 tipados: `window_closed`, `ai_paused`, `message_limit`, `sandbox_violation` — el camino del cerebro externo AGENTE-GENERAL, probado en F5). Sus proveedores propios se apagan; el «proxy del daemon» de 2A muere con el daemon. La clasificación SENT/UNCERTAIN local de cada satélite **se conserva a propósito** (defensa en profundidad, §3): es su registro de resultados, no una segunda fuente de verdad.
- **Se borrará al final:** el cliente Meta Cloud API por org de 2A, su mock de envío y el proxy del daemon; el despacho directo de 2B al proveedor (queda solo el CRM como puerta).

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
- **Plan:** cancelar el esqueleto YA (§4). 2A conserva su motor COMPLETO (es su producto); lo que pierde es el despacho directo y su IA propia (§2.3, §2.7). Sus triggers de pipeline del CRM pasan del `POST /api/crm/stage-change` propio al contrato del CRM.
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
| Caché local de consentimiento/locks (TTL ≤ 60 s) en 2A/2B | 2A y 2B | Rendimiento con fail-closed: la caché solo ACOTA hacia abajo (lo que expira se trata como «no consentido / sin lock» = no enviar), jamás autoriza. |
| Anti-replay durable y lease de idempotencia | 2A (inbound) y CRM (webhooks, persist-before-ACK 047) | Cada puerta firma y recuerda SU entrada; la defensa es por capa, no por delegación. |
| Idempotencia de envío (`sha256(campaignId_phone)` en 2B) | 2B | La clave natural del despacho masivo es de 2B; el CRM además deduplica por su lado. |

Todo lo demás NO se duplica: una capacidad, una dueña.

## 4. Esqueletos cancelados en CRM-WHATSPOWER y qué los sustituye

Con este ADR se CANCELAN los dos esqueletos de contrato creados en F4 (hito S4.1, PROJECT_STATE §Hito Fase 4 punto 6) que ya no tienen lugar en el producto de 3 niveles:

| Esqueleto borrado | Lo sustituye |
|---|---|
| `services/flows` (validador HMAC ±300 s + reexport de `FLOW_*`) | El MOTOR de flujos vive en el **producto 2A (WHATSPOWER)**; el contrato compartido sigue en `packages/contracts` (`FLOW_ROUTES`, `FLOW_INBOUND`, `CRM_ACTIONS`, `FLOW_EFFECT_RESULT` — nivel más bajo). El patrón de puente firmado ya está probado y disponible en `services/agent-gateway` (HMAC + reintentos + health) y no se duplica. |
| `services/campaigns` (máquina de estados declarativa + reexport de `CAMPAIGN_*`) | El MOTOR de campañas vive en el **producto 2B (WHATSPOWER-ULTRA)** (ya verificado en auditoría: ciclo de vida con transiciones condicionales atómicas y recuperación de crash); el contrato compartido sigue en `packages/contracts` (`CAMPAIGN_STATES`, `canTransitionCampaign`, `JIT_CHECKS`, …). |

**Acción ejecutada con este ADR:** `git rm -r services/flows services/campaigns`, actualización del vigía de fronteras (la lista de satélites que consumen `@whatspower/contracts` pasa a ser `agent-gateway`) y del árbol del README. `pnpm-workspace.yaml` no cambia (patrón `services/*`). NINGÚN otro paquete consumía los esqueletos (verificado: cero imports de `@whatspower/flows` y `@whatspower/campaigns` fuera de sí mismos). `packages/contracts` conserva los contratos y su suite: siguen siendo el nivel más bajo que 2A/2B comparten.

## 5. Plan de migración propuesto (SOLO tras aprobación; hoy nada se ejecuta)

- **Fase B1 — base lista (este repo):** tablas de consentimiento/supresión y `conversation_lock` en el CRM (migraciones aditivas, RLS dinámica sin tocar políticas), superficie por el contrato del bot + API v1 con `resolveOrganizacion` (D-035 ya soporta multi-org), doctor informando la nueva superficie. Nada de 2A/2B cambia todavía.
- **Fase B2 — adaptador (Parte C, aprobación separada):** puerto `CrmPort` con adaptadores `albra` (sin cambios) y `whatspower-crm` en 2A y 2B; consentimiento, bajas y locks leídos/escritos en el CRM con caché fail-closed; pruebas de contrato por operación, de reintentos/idempotencia y de caída del CRM; E2E autocontenido con los tres servicios y WhatsApp simulado (`SENT=0`, Windows y Linux).
- **Fase B3 — 2A:** transporte único por el CRM, nodo de IA apuntando al proxy del CRM, triggers por contrato; borrado de su proveedor de IA, Meta client y locks locales AL FINAL, cuando la paridad esté demostrada.
- **Fase B4 — 2B:** checks JIT leyendo consentimiento/locks del CRM (fail-closed, caché ≤ 60 s), despacho por el CRM; borrado de su supresión local y del despacho directo AL FINAL.
- **Criterio de parada de cada fase:** paridad demostrada con pruebas reales (matriz `00_MASTER/MATRIZ_PARIDAD_VOCERO.md` + suites de cada repo). Ningún borrado «al final» se ejecuta sin evidencia de paridad.

## 6. Consecuencias

1. **Una sola dueña por capacidad** y un único camino de envío real: el CRM. 2A y 2B se vuelven «motores sobre contratos», coherente con D-003 y D-013.
2. **El CRM queda como la base donde lo compartido vive** (consentimiento, locks, transporte, config) — que es exactamente la PARTE A ya entregada (guía de extensión, campos por org, resolución multi-org).
3. **2B conserva su política de ritmo** y 2A su motor de guiones: la propuesta no los diluye en el CRM.
4. **Riesgos:** dependencia operativa del CRM para enviar (mitigada por fail-closed explícito y health checks del contrato); acoplamiento de despliegues (mitigado por contratos versionados y caché fail-closed ≤ 60 s); la migración toca tres repos (mitigado por fases con paridad demostrada antes de borrar).
5. **Sin tocar RLS:** las tablas nuevas de la Fase B1 siguen la regla org-scoped y la RLS dinámica D-019 las cubre al re-ejecutar `infra/sql/003_rls_policies.sql` — ninguna política se edita.
