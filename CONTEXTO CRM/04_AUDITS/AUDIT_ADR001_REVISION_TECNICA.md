# AUDIT_ADR001_REVISION_TECNICA — Revisión técnica del ADR-001 antes de pedir aprobación

| | |
|---|---|
| **Estado** | **COMPLETADA (2026-12-01).** Auditoría y diagnóstico exclusivamente: NO se ejecutó ninguna acción del ADR (ni migración, ni borrado, ni migración de datos, ni despliegue, ni avance a la Parte C). El ADR-001 seguía siendo PROPUESTA al cierre de esta auditoría. |
| **Resultado** | **El propietario APROBÓ el ADR-001 con las enmiendas de esta §10 (2026-12-01) — DECISION_LOG D-039.** Las ocho enmiendas quedaron incorporadas en el texto del ADR (traza E-1..E-8 en su §7) y la higiene E-7/H-06 fue ejecutada (lockfile sin los importers obsoletos). La ejecución de B1-B4 sigue esperando orden expresa del propietario; la Parte C conserva su aprobación separada. |
| **Encargo** | «Verifica los motores reales de WHATSPOWER y WHATSPOWER-ULTRA… revisa repositorios y código actual, no te bases únicamente en documentación o en el ADR»; verificar propiedad única, eliminación de esqueletos, contratos/integraciones, riesgos operativos; separar hechos/hallazgos/supuestos; detenerse y esperar decisión. |
| **Revisado** | `CRM-WHATSPOWER` commit `ebad987` (main, checkout local del sandbox, con la Parte A y el propio ADR-001 ya entregados). `WHATSPOWER` (2A) y `WHATSPOWER-ULTRA` (2B) **clonados de `github.com/ALBRA8` en esta sesión** (shallow `--depth 5`, sin modificar nada): 2A @ `6a13578`, 2B @ `4abc7d1`. |
| **Método** | (1) Análisis estático de los tres árboles (grep/lectura de cada módulo relevante). (2) **Ejecución real de las suites de pruebas de los tres repos en el sandbox** (Node v24.22.3, sin red salvo GitHub para clonar; transporte simulado; `SENT=0`). (3) Cruce afirmación por afirmación del ADR-001 contra el código. No se inspectó AGENTE-GENERAL ni CRM-ALBRA en esta revisión (fuera del encargo). |
| **Evidencia de pruebas** | 2A: `npm test` → **304/304 pass, 0 fail** (11,7 s). 2B: `npm test` → **239/239 pass, 0 fail** (39,9 s). CRM `packages/contracts` → **49/49**; `services/agent-gateway` → **11 pass, 8 skipped** (suite `cerebro-real` requiere agente en vivo — omitida por diseño, no por fallo); vigía `apps/web/tests/unit/fronteras-dominios.test.ts` → **9/9**. |

---

## 1. Resumen ejecutivo

**Veredicto: la dirección del ADR-001 se sostiene y es la correcta, pero su inventario de «duplicado hoy» estaba incompleto y dos de sus premisas legales quedaron desactualizadas.** La propuesta de una sola dueña por capacidad sigue siendo viable; lo que cambia tras esta revisión es el tamaño real de la duplicación y el mapa exacto de lo que habría que construir o trasladar.

1. **La duplicación consentimiento/supresión es mayor de lo que el ADR registra.** No es «2B la tiene y 2A una pieza de opt-out»: 2A y 2B tienen **ambos** un `ConsentStore` casi idéntico (copia literal, ~99 % mismo código), sendas tiendas de supresión por organización y **la misma API REST pública de compliance** (`/api/compliance/consent`, `/api/compliance/opt-out`, `/api/compliance/contact-data` GET/DELETE). El CRM no tiene nada (solo el consentimiento OAuth, otro concepto). Hoy existen **dos fuentes de verdad paralelas sin ningún mecanismo de sincronización entre ellas** (H-01/H-05).
2. **2B también tiene stack de transporte Meta Cloud propio completo** — cliente Graph por organización, selector de transporte (mismas reglas que 2A), clasificador de errores Meta (**archivo idéntico** al de 2A), registro de plantillas y tienda de ventana 24 h. El ADR §2.3 solo lo atribuía a 2A (H-02).
3. **El fail-closed «CRM caído → no envío» NO existe hoy**: es una propiedad que nacería con la Parte C. Lo único fail-closed verificado hoy hacia otro servicio es 2B→2A (locks). Los checks de consentimiento/supresión de 2A y 2B son **locales** a su SQLite; no consultan a nadie (H-07).
4. **El CRM no implementa varios receptores de contrato que 2A/2B esperan o consumen** (`/api/whatsapp/daemon-proxy`, `/api/internal/whatsapp/credentials`, `/api/crm/actions`, `/api/crm/stage-change`, reenvío de inbound a `/api/inbound`, ingestión `webhook-lead`). Esos endpoints existían en CRM-ALBRA (era), no en este CRM (H-03). No bloquean la aprobación porque el plan del ADR sustituye esos caminos por el contrato único; sí bloquea cualquier expectativa de «conectar 2A hoy».
5. **La eliminación de `services/flows` y `services/campaigns` está limpia de consumidores** (cero imports en los tres repos, contratos intactos, suites en verde), con **residuos menores**: importers obsoletos en `pnpm-lock.yaml` y dos directorios vacíos con `node_modules` huérfano sin trackear (H-06).
6. **Cambio de premisa legal: 2A y 2B ahora son MIT** (commit `license:` en ambos, Copyright ALBRA). Los hallazgos F-003/L2 («sin LICENSE → clean-room obligatorio») quedaron superados; mover código literal entre niveles ya es decisión de negocio, no legal (H-08).
7. **Riesgo nuevo no registrado en el ADR**: 2B tiene un interruptor (`WHATSPOWER_ENABLED=false`) que sustituye el check fail-closed de locks por un veredicto permisivo `{available:true}` — correcto para su modo standalone, **prohibido** en el producto de 3 niveles (H-04).

---

## 2. Método y evidencia de la revisión

**Comandos ejecutados en esta sesión (salidas reales):**

```text
git clone --depth 5 https://github.com/ALBRA8/WHATSPOWER.git        → OK (commit 6a13578)
git clone --depth 5 https://github.com/ALBRA8/WHATSPOWER-ULTRA.git  → OK (commit 4abc7d1)
cd /tmp/wp2a && npm test   → tests 304 | suites 38 | pass 304 | fail 0
cd /tmp/wp2b && npm test   → tests 239 | suites 50 | pass 239 | fail 0
pnpm --filter @whatspower/contracts --filter @whatspower/agent-gateway test
    → contracts 49/49 pass · agent-gateway 11 pass, 8 skipped (cerebro-real, agente en vivo requerido)
npx vitest run tests/unit/fronteras-dominios.test.ts (apps/web)
    → 9/9 pass
```

**Rutas de código citadas** (prefijo por repo): `crm/…` = CRM-WHATSPOWER, `2a/…` = WHATSPOWER, `2b/…` = WHATSPOWER-ULTRA.

---

## 3. Hechos comprobados (código real, verificado en esta sesión)

### 3.1 CRM-WHATSPOWER (`crm/`, commit `ebad987`)

| Hecho | Evidencia |
|---|---|
| **NO existe consentimiento ni supresión de mensajería** (sin tablas `consent_records`/`suppression_list`, sin módulos, sin migraciones; las coincidencias de «consentimiento» son del flujo OAuth) | `grep -r consent_records|suppression_list apps/web/src` → 0; `apps/web/drizzle/` sin coincidencias (el repo usa Drizzle, no Prisma; la mención a `apps/web/prisma/migrations/` de la primera redacción era un resto de la auditoría anterior — corregido en D-042) |
| **El CRM SÍ es hoy una autoridad de transporte real y completa**: envío Meta Cloud por organización (`graphRequest` + credenciales por org), puente QR, y además Instagram/Messenger/TikTok; ventana de servicio por canal (24 h WhatsApp/IG/Messenger, 48 h TikTok), media/notas de voz, validación de texto | `crm/apps/web/src/server/conversations/inbox/send.ts`; `crm/.../inbox/window.ts`; `crm/.../channels/whatsapp/{credentials,templates,template-events,embedded}.ts` |
| **Topes duros por canal ya en el CRM**: `cabeOtroMensaje` (tope por canal, p. ej. TikTok 10 tras el último entrante) contado en Postgres **antes** de llamar a la plataforma | `crm/.../inbox/outbound-cap.ts` (022) |
| **Contrato del cerebro ya probado**: 13 rutas `/api/bot/*`; `/api/bot/messages` responde 409 tipados `ai_paused · window_closed · sandbox_violation · message_limit`; `/api/bot/llm/*` proxy OpenAI-compatible con la llave de «Ajustes → IA» | `crm/apps/web/src/app/api/bot/messages/route.ts`; `crm/.../api/bot/llm/[...ruta]/route.ts`; `crm/.../server/agents/bot/llm-proxy.ts` |
| **HITL + outbox en Postgres**: lease expirable, UN despacho vivo por conversación (índice único parcial), reanudación tras reinicio | `crm/.../server/agents/dispatch/{outbox,worker}.ts` |
| **Puente QR (Baileys) con salvaguardas**: 127.0.0.1 por defecto, `orgId` vallado `^[A-Za-z0-9_-]{1,64}$`, sesiones cifradas AES-256-GCM con directorio 0700/archivo 0600, ventana 24 h por org persistente, `QR_SEND_MAX_PER_MINUTE/DAY` + jitter, tope de media; webhook de entrada firmado | `crm/services/qr-bridge/daemon.mjs` (líneas 25–87, 262–268, 433–455, 631–640) |
| **`/send` del puente NO consume claves de idempotencia** (confirma el hallazgo B2 citado por el ADR) | `grep -i idempotency crm/services/qr-bridge/daemon.mjs` → 0 coincidencias |
| **Ingesta idempotente y auditoría**: `webhook_event` con huella sha256 única (persistir-antes-de-ACK, 047); `audit_log` append-only con hash encadenado | `crm/apps/web/src/lib/db/schema.ts` (líneas 1497–1530, 1792–1798) |
| **Pausas parciales de IA** (sin locks distribuidos): `contact.ai_paused`, `conversation.ai_paused_until` | `crm/apps/web/src/lib/db/schema.ts` (líneas 194, 484) |
| **Receptores de contrato que 2A espera y el CRM NO tiene**: `/api/whatsapp/daemon-proxy`, `/api/internal/whatsapp/credentials`, `/api/crm/actions`, `/api/crm/stage-change`, reenvío de inbound a `{FLOWS}/api/inbound`, ingestión `webhook-lead` — todos ausentes | `find apps/web/src/app/api` (mapa completo, §2.4 abajo); greps sin coincidencias |
| **Esqueletos `services/flows` y `services/campaigns` eliminados de git** (commit `ebad987`, `git rm`), contratos compartidos intactos | `git show --stat ebad987`; `git ls-files services/` solo `agent-gateway` + `qr-bridge`; `crm/packages/contracts/src/{flows,campaigns}.ts` presentes |

### 3.2 WHATSPOWER (2A, commit `6a13578`)

| Hecho | Evidencia |
|---|---|
| **Consentimiento completo** (Ley 1581): grant/revoke/export/delete + audit trail inmutable; **casi byte a byte el mismo archivo que el de 2B** (solo difiere el comentario de cabecera y 2 líneas de comentario) | `2a/src/safety/consent-store.ts` (257 líneas) vs `2b/src/safety/consent-store.ts` (249) |
| **Supresión por organización** con detección de palabras clave de baja («baja», «stop», «cancelar», …) que revoca consentimiento automáticamente en el router de inbound | `2a/src/suppression/suppression-store.ts`; `2a/src/engine/router.ts` (líneas 549–572) |
| **API REST de compliance expuesta** (la misma superficie que 2B): `POST /api/compliance/consent`, `POST /api/compliance/opt-out`, `GET/DELETE /api/compliance/contact-data` | `2a/src/server.ts` (líneas 813–906) |
| **Tres transportes propios**: proxy del daemon del CRM (`HttpAlbraTransportSender` → `/api/whatsapp/daemon-proxy`), **Meta Cloud por organización** (`meta-cloud-org-transport.ts`, token por org en memoria), mock; clasificación SENT/REJECTED/UNCERTAIN (4xx=REJECTED, 5xx/timeout/ilegible=UNCERTAIN); guard `ALLOW_REAL_DISPATCH !== 'true'` → REJECTED; degradación explícita de contenido enriquecido | `2a/src/adapters/{transport,meta-cloud-org-transport,transport-selector}.ts` |
| **Idempotencia de envío local**: tabla `daemon_send_idempotency` única `(organization_id, idempotency_key)` + registro durable previo al envío + endpoints de reconciliación `/api/internal/idempotency/{uncertain,reconcile}` — compensación explícita del hecho de que el daemon no deduplica | `2a/src/adapters/transport.ts` (líneas 117–123); `2a/src/server.ts` (907, 993) |
| **Locks de conversación con TTL 900 s** (15 min) y handoff prolongado (24 h o hasta cierre), expuestos por `/api/internal/locks/{phone}` (GET + release) **con eco de organización** — hoy es la autoridad de hecho de los locks | `2a/src/state/lock-manager.ts` (línea 4: `LOCK_TTL_SECONDS = 900`); `2a/src/server.ts` (707–812) |
| **Proveedor de IA propio** (OpenAI-compatible por env `AI_API_KEY/AI_API_URL/AI_MODEL`, fail-closed honesto) usado por el nodo `ai_response` del motor de flujos; **cero referencias** al proxy del CRM `/api/bot/llm` | `2a/src/engine/ai-provider.ts`; `2a/src/engine/flow-engine.ts` (líneas 12, 87); grep `api/bot` en `2a/src` → solo su propio inbound |
| **Cliente de escritura al CRM** con verificación estricta de tenant (exige `orgId` en la respuesta: sin eco → `TENANT_UNVERIFIED`, distinto → `TENANT_MISMATCH`, fail-closed) hacia `/api/crm/actions` — receptor ausente en este CRM | `2a/src/adapters/crm-client.ts` (líneas 110–180) |
| **Registro de conexiones WhatsApp con el CRM como fuente de verdad declarada** (`GET {CRM}/api/internal/whatsapp/credentials`, token solo en memoria con TTL) + fallback env standalone — receptor ausente en este CRM | `2a/src/org-wa-registry.ts` (líneas 15–24, 166–186) |
| **Triggers de pipeline** con dedup por org (`stage_change_dedup`) que consumen un endpoint `stage-change` del CRM — receptor ausente en este CRM | `2a/src/engine/crm-triggers.ts` (líneas 13–120, 360, 444) |
| **Anti-replay durable propio** (HMAC con timestamp dentro de la MAC + `DurableReplayCache` SQLite) y secretos de webhook dual/per-org | `2a/src/security.ts`; `2a/src/server.ts` (líneas 120–129) |
| **Ventana 24 h, registro de plantillas y clasificador de errores Meta** — cada uno paralelo al de 2B | `2a/src/safety/{messaging-window,template-registry}.ts`; `2a/src/adapters/meta-error-classifier.ts` (**idéntico** al de 2B) |
| **Suite completa en verde en el sandbox** | `npm test` → 304/304 |

### 3.3 WHATSPOWER-ULTRA (2B, commit `4abc7d1`)

| Hecho | Evidencia |
|---|---|
| **Motor de campañas completo**: máquina de estados con transiciones condicionales atómicas (`UPDATE … WHERE status IN <orígenes legales>` y org en el mismo UPDATE), CANCELLED/COMPLETED terminales | `2b/src/queue/campaign-lifecycle.ts` (líneas 16–48) |
| **Worker persistente con claims atómicos** y checks JIT en este orden: supresión → consentimiento (`SKIPPED_NO_CONSENT`, Ley 1581) → lock 2A (`ABORTED_LOCK_ACTIVE` / `SKIPPED_LOCK_UNAVAILABLE` fail-closed) → re-chequeo pre-despacho → cuarentena B4 | `2b/src/queue/{broadcast-worker,persistent-worker}.ts` (líneas 372–432, 25–26) |
| **Clasificación de fallos permanente vs retransmitible** (4xx/config/tenant = FAILED_FATAL sin reintentos; red/429 = FAILED_RETRYABLE) y **UNCERTAIN → estado `UNCERTAIN_DISPATCH` SIN reenvío automático a ciegas** (exige reconciliación previa) | `2b/src/queue/broadcast-worker.ts` (líneas 29–56, 551 y siguientes) |
| **Pacing/horarios/fatiga**: throttler con jitter 15–35 s, lote 25, enfriamiento 5 min, horario comercial 08:00–18:00 `America/Bogota` (ajustable por env), `FatigueManager` 7 días por organización | `2b/src/queue/throttler.ts` (líneas 20–30); `2b/src/safety/suppression.ts` (líneas 192–203) |
| **Supresión por org + lista global RESTRINGIDA y auditable** (motivo documentado ≥ 8 caracteres obligatorio) con migración conservadora de opt-outs pre-v4 | `2b/src/safety/suppression.ts` (líneas 6–30, 41–80) |
| **Consent store**: copia del de 2A (mismo esquema y operaciones) | `2b/src/safety/consent-store.ts` |
| **Despacho dual**: `HttpCrmDaemonDispatcher` → `POST {daemon}/send` (:3002, `X-Org-Id` obligatorio, guard `allowRealDispatch=false` por defecto, timeout→`uncertain`) **y** `meta-cloud-dispatcher` Meta Cloud por organización (sin token global) + selector de transporte con las mismas reglas que 2A | `2b/src/adapters/{dispatcher,meta-cloud-dispatcher,transport-selector}.ts` |
| **Lock check hacia 2A fail-closed** (timeout 1.5 s, eco de organización obligatorio: `TENANT_UNVERIFIED`/`TENANT_MISMATCH`; credencial por org sin la cual ni se llama) **con excepción documentada**: `WHATSPOWER_ENABLED=false` → `StandaloneLockChecker` responde SIEMPRE `{available:true}` | `2b/src/safety/lock-checker.ts` (líneas 11–15, 28–125) |
| **Anti-replay durable HMAC v2 por org** + idempotencia de ítem `sha256(campaignId_phone)` | `2b/src/security.ts` (líneas 4–25, 114–145); `2b/src/queue/broadcast-worker.ts` (líneas 139, 439) |
| **IA «neuromarketing» NO es un proveedor LLM**: es un catálogo local + reglas para generar plantillas/spintax de campaña (sin `fetch` a ningún proveedor) — no entra en conflicto con «un solo cerebro» | `2b/src/ai/neuromarketing-engine.ts` (sin llamadas de red); `2b/src/ai/neuromarketing-catalog.ts` |
| **Suite completa en verde en el sandbox** | `npm test` → 239/239 (incluye W2P-05 «claims expirados → UNCERTAIN_DISPATCH sin reenvío a ciegas») |

---

## 4. Hallazgos (lo que el ADR-001 no registraba o registraba incompleto)

| # | Severidad | Hallazgo |
|---|---|---|
| **H-01** | Alta | **El consent store de 2A es una copia literal del de 2B** (mismo esquema SQL, mismas operaciones, mismas clases), no «una pieza de opt-out» como dice el ADR §2.1. La duplicación es de implementación completa + API REST pública idéntica (`/api/compliance/*` en ambos `server.ts`). Al migrar, la cantidad a retirar de 2A es mayor de la estimada. |
| **H-02** | Alta | **2B tiene su propio stack Meta Cloud completo** (dispatcher por org + selector + clasificador de errores idéntico byte a byte + template registry + messaging window). El ADR §2.3 solo registraba este punto para 2A («2B despacha con su propio worker»). El borrado final en 2B (fase B4) debe listar también estos módulos. |
| **H-03** | Alta | **El CRM no implementa los receptores que 2A/2B esperan del «CRM»** (heredados de la era CRM-ALBRA): `/api/whatsapp/daemon-proxy` (transporte Baileys de 2A), `/api/internal/whatsapp/credentials` (credenciales por org de 2A), `/api/crm/actions` (escritura de 2A), `/api/crm/stage-change` (triggers de 2A), reenvío de inbound CRM→2A (`POST {FLOWS}/api/inbound` — documentado en `CONTRATOS_INTEGRACION.md` pero sin implementación en el CRM), ingestión `webhook-lead`. Hoy 2A/2B solo funcionan conectados al CRM en modo standalone (env) o apuntando a una instancia que ya no es este repo. **Consecuencia**: la única integración CRM↔satélites que existe REALMENTE hoy es la del contrato `/api/bot/*` (cerebro) y el webhook de entrada del puente QR. |
| **H-04** | Alta | **Interruptor que desactiva el fail-closed de locks en 2B**: `WHATSPOWER_ENABLED=false` → `StandaloneLockChecker` devuelve `{available:true}` sin consultar a nadie (modo «plug & play standalone», documentado en el propio código). Correcto para 2B vendido solo; **peligroso en el producto de 3 niveles**: un flag de despliegue no debe poder apagar el control de conversación. El ADR debe prohibirlo explícitamente en su alcance. |
| **H-05** | Alta | **Cero sincronización de consentimiento/supresión entre 2A y 2B** (ni entre ellos ni con el CRM). Una baja procesada en la bandeja de 2A deja a 2B creyendo que el contacto está activo, y viceversa. Hoy la única salvaguarda es que cada motor evalúa su copia local — exactamente el «modelo de fuentes paralelas» que el ADR quiere eliminar. Refuerza la necesidad de la dueña única, pero implica que **durante toda la transición B1→B4 convivirán dos fuentes** y hay que documentar el riesgo interino. |
| **H-06** | Baja | **Residuos de la eliminación de esqueletos**: `pnpm-lock.yaml` conserva los importers de `services/campaigns` y `services/flows` (la CI usa `--frozen-lockfile=false`, así que no rompe, pero el lockfile queda desincronizado del workspace); los directorios `services/flows/` y `services/campaigns/` siguen en disco con `node_modules` huérfano (sin trackear, invisibles para git). Higiene pendiente, sin impacto funcional. |
| **H-07** | Alta (aclaración) | **El fail-closed «CRM caído → no envían» no existe hoy**: los checks de consentimiento/supresión de 2A y 2B son locales; la única dependencia fail-closed entre servicios hoy es 2B→2A (locks). La propiedad del ADR §1 es una propiedad **nueva** que nace con la Parte C; el ADR lo formula como «generalización» de lo que 2B ya hace, lo cual es cierto solo para los locks. Debe reformularse para no sobrevender el estado actual. |
| **H-08** | Media (premisa) | **2A y 2B ahora tienen licencia MIT** (commits `license:` en ambos, «Copyright (c) 2026 ALBRA»). Los hallazgos F-003/L2 y el plan «reconstrucción clean-room» quedaron superados: ya es legal copiar/adaptar código entre los tres niveles con atribución (THIRD_PARTY_NOTICES). Esto simplifica las fases B3/B4 (se puede portar el `ConsentStore` literal al CRM en vez de reconstruirlo). El DECISION_LOG y `MATRIZ_LICENCIAS.md` quedaron desactualizados. |
| **H-09** | Media | **Conviven TRES semánticas de «tope»** que el ADR agrupa bajo «topes duros» y hay que nombrar por separado para no unificar cosas distintas: (a) ventana de servicio 24 h por contacto (CRM en Postgres, puente QR por org en JSON, 2A y 2B en sus SQLite) — la unificaría la dueña CRM; (b) tope de mensajes por canal por conversación (CRM, `outbound-cap.ts`, p. ej. TikTok 10) — ya única y correcta en el CRM; (c) pacing/fatiga de despacho masivo (2B) — no es tope duro, es política de 2B. |
| **H-10** | Baja | La IA de 2B («neuromarketing») es generación por catálogo/reglas sin LLM: **no** es una quinta implementación de IA conversacional. La duplicación real de IA sigue siendo 2A (proveedor OpenAI-compatible propio) vs CRM (`/api/bot/llm` + AGENTE-GENERAL), como decía el ADR §2.7 — verificado. |

---

## 5. Supuestos y límites de esta revisión

1. **Sin runtime de producción**: se ejecutaron las suites con transporte simulado (`SENT=0`). No se probó ningún envío real, ninguna credencial Meta real ni ningún despliegue (mandato: «no hagas despliegues»). Que 304 y 239 pruebas pasen demuestra que los motores funcionan **en condiciones simuladas**, no en producción.
2. **Clones shallow (`--depth 5`)**: se audita el código vigente, no la historia completa de los repos externos.
3. **AGENTE-GENERAL no re-inspeccionado** en esta revisión (repo aparte). La afirmación «el agente del CRM consume `/api/bot/llm`» está verificada por el LADO del CRM (ruta, proxy y llave) y por las suites del CRM (F5); el lado del agente se hereda de la auditoría F1 (A-006).
4. **CRM-ALBRA congelado**: no tocado ni re-verificado; se toma como referencia de capacidades (D-008).
5. **Rendimiento/escala de SQLite** en 2A/2B bajo carga real: no probado (riesgo D3 del ADR heredado de F1, sigue abierto).
6. La coincidencia «casi byte a byte» de `consent-store.ts` y «idéntico» de `meta-error-classifier.ts` se comprobó con `diff` real entre los clones de esta sesión.

---

## 6. Matriz comparativa por capacidad

Leyenda de «Dueña propuesta»: la del ADR-001 con veredicto de esta revisión (✅ se sostiene; ✏️ se sostiene con enmienda).

| # | Capacidad | CRM (hoy) | 2A (hoy) | 2B (hoy) | ¿Duplicada? | Más completa | Dueña propuesta |
|---|---|---|---|---|---|---|---|
| 1 | Consentimiento (registro/revocación/export/borrado + audit) | ❌ nada | ✅ completo + API REST | ✅ completo (copia de 2A) + API REST | **Sí, ×2 idénticas** | 2A = 2B (equivalentes) | **CRM ✏️** — nace en B1 |
| 2 | Bajas/opt-out y supresión | ❌ nada | ✅ por org + keywords + revoca consentimiento | ✅ por org + lista global restringida + fatiga 7 días | **Sí, ×2** | **2B** (supresión v4 más rica) | **CRM ✏️** — migrar la de 2B como especificación |
| 3 | Ventana de servicio 24 h | ✅ Postgres por canal | ✅ SQLite por org | ✅ SQLite por org | **Sí, ×4** (incl. puente QR) | CRM (por canal, multi-red social) | **CRM ✏️** — única fuente; satélites consultan |
| 4 | Plantillas Meta (HSM) | ✅ sync + eventos (`channels/whatsapp/templates*`) | ✅ registro local | ✅ registro local | **Sí, ×3** | CRM (sincroniza con Meta) | **CRM ✅** — registro único; 2A/2B consultan |
| 5 | Clasificador de errores de proveedor | parcial (errores tipados del inbox) | ✅ archivo dedicado | ✅ **idéntico byte a byte** | **Sí, ×2 idénticas** | cualquiera (son iguales) | Defensa en profundidad **a conservar** por satélite (registra SU resultado) |
| 6 | Transporte WhatsApp (envío real) | ✅ Meta Cloud por org + puente QR + 3 redes sociales + HITL outbox | ✅ ×3 transportes propios | ✅ ×2 despachos propios (daemon + Meta por org) | **Sí — el punto más sensible** | **CRM** (multi-canal, topes, ventana, credenciales cifradas) | **CRM ✅** — único camino de envío en el producto; satélites conservan clasificación local |
| 7 | Topes duros de plataforma | ✅ por canal por conversación (`outbound-cap`) | ventana 24 h propia | ventana 24 h propia | parcial (H-09) | CRM | **CRM ✅** para (a)/(b); pacing NO es tope duro |
| 8 | Pacing/horarios/fatiga de masivo | ❌ (no debe tenerlo) | ❌ | ✅ jitter/cooldown/horario/fatiga 7 días | No (única) | 2B | **2B ✅** — sin cambios; parámetros por org leídos del CRM |
| 9 | Campañas (motor, ciclo de vida, importación, spintax) | esqueleto eliminado; stub README vigilado | ❌ | ✅ motor completo (239 pruebas) | No | 2B | **2B ✅** — contrato compartido en `packages/contracts` |
| 10 | Guiones fijos (flujos, secuencias, triggers) | esqueleto eliminado | ✅ motor completo (304 pruebas) | ❌ | No | 2A | **2A ✅** — pierde despacho directo e IA propia (§7) |
| 11 | Locks de conversación | pausas parciales (`ai_paused`), sin locks distribuidos | ✅ locks atómicos TTL 15 min + API interna | consume 2A fail-closed (+ bypass standalone H-04) | **Sí (de facto autoridad = 2A)** | 2A (árbitro hoy) | **CRM ✏️** — `conversation_lock` en B1; hoy la autoridad de hecho es 2A |
| 12 | Conversaciones/bandeja/ingesta inbound | ✅ bandeja completa, in Multi-canal, webhook_event idempotente, HITL | ❌ (recibe inbound propio) | ❌ | No | CRM | **CRM ✅** — el reenvío CRM→2A queda POR CONSTRUIR (H-03) |
| 13 | IA conversacional (LLM) | ✅ proxy `/api/bot/llm` + llave de Ajustes + HITL a AGENTE-GENERAL | ✅ proveedor propio (env) | ❌ (neuromarketing = reglas, sin LLM) | **Sí, ×2** | CRM (un solo cerebro D-003) | **CRM ✅** — 2A apunta su `base_url` al proxy; su proveedor se retira |
| 14 | Credenciales/config por organización | ✅ credenciales cifradas, API keys, aiCredentials | ❌ guarda hashes de servicio (`service_credentials`) + tokens en memoria | ❌ credenciales de servicio por env | parcial | CRM | **CRM ✅** — satélites solo config operativa local |
| 15 | Ingesta de leads (webhooks) | ❌ `webhook-lead` ausente | ❌ | ✅ `audiences/webhook-{lead,message}` HMAC v2 | No | 2B | **2B ✅** para campañas; el CRM no duplica |
| 16 | Idempotencia/anti-replay durable | ✅ `webhook_event` huella única; HMAC puente cerebro | ✅ durable SQLite (inbound) + idempotencia de envío local | ✅ durable SQLite HMAC v2 + `sha256(campaignId_phone)` | Sí — **pero por capa, a propósito** | — | Defensa en profundidad **a conservar** (ADR §3, verificado correcto) |
| 17 | Escritura al CRM (clientes/oportunidades/notas) | ❌ `/api/crm/actions` sin receptor | ✅ cliente con verificación de tenant estricta | ❌ | No (una sola dirección) | 2A (cliente) | ✏️ decidir: receptor en CRM por contrato v1/bot, o CrmPort (Parte C) |

---

## 7. Detalle por capacidad: conservar / integrar / retirar, dependencias y qué falta comprobar

### 7.1 Consentimiento, bajas y «no contactar» → CRM (✏️ se sostiene con enmienda)

- **Dónde existe hoy:** 2A (`safety/consent-store.ts`, `suppression/suppression-store.ts`, 4 endpoints REST) y 2B (`safety/consent-store.ts` copia, `safety/suppression.ts` más rica, 4 endpoints REST idénticos). CRM: nada.
- **Más completa:** la pareja de 2B para **supresión** (lista global restringida auditable + migración conservadora + fatiga); equivalentes para **consentimiento**.
- **Conservar:** el diseño Ley 1581 (quién/cuándo/canal/texto/fuente + audit trail) y la política 5.B por organización — se portan como especificación a las tablas `contact_consent`/`contact_suppression` del CRM (con MIT ya pueden portarse también como código, H-08).
- **Integrar:** las bajas que hoy detecta 2A por keyword en la conversación deben escribir en el CRM (fuente única) y leer de él al reanudar.
- **Retirar (al final, con paridad demostrada):** ambos consent stores, ambos suppression stores, las 8 rutas `/api/compliance/*` (4 + 4) y las tablas SQLite.
- **Dependencias que podrían romperse:** los checks JIT de 2B (`SKIPPED_NO_CONSENT`), el router de 2A (opt-out por keyword) y cualquier operador que hoy gestione bajas desde el panel de 2B — hasta B4 seguirán funcionando sobre su copia local (espejo), nunca se corta de golpe.
- **Falta comprobar:** rendimiento de la consulta de consentimiento desde un satélite con la latencia real del CRM (la caché ≤ 60 s es propuesta, no código); comportamiento con una org con miles de bajas (paginación del API).

### 7.2 Control de la conversación (locks, relevo, pausas) → CRM (✏️)

- **Dónde existe hoy:** autoridad de hecho = 2A (`lock-manager.ts` TTL 900 s, handoff 24 h, API `/api/internal/locks/*` con eco de org); 2B la consulta fail-closed (timeout 1,5 s). CRM: pausas parciales sin locks distribuidos.
- **Conservar:** la semántica de TTL y el eco de organización (contrato probado por las suites de 2B).
- **Integrar:** tabla `conversation_lock` en el CRM (patrón de 2A, reconstrucción propia) y conexión con las pausas HITL existentes.
- **Retirar:** el arbitraje SQLite de 2A (2A conserva solo el cliente).
- **Dependencias que podrían romperse:** 2B — hoy si 2A no responde, no despacha (`SKIPPED_LOCK_UNAVAILABLE`); al mover el árbitro al CRM, la misma política debe apuntar al CRM. **H-04:** prohibir `WHATSPOWER_ENABLED=false` en el producto de 3 niveles.
- **Falta comprobar:** latencia CRM→2B comparable a la de 2A→2B (1,5 s de timeout puede quedarse corto si el CRM es una app Next.js completa).

### 7.3 Transporte y topes duros → CRM (✅ el punto más sensible)

- **Dónde existe hoy:** CRM: Meta Cloud por org + puente QR + 3 redes sociales + topes por canal + ventana por canal + credenciales cifradas (la más completa). 2A: 3 transportes propios + idempotencia de envío local + reconciliación. 2B: daemon `/send` + Meta por org.
- **Conservar:** (1) la clasificación local SENT/REJECTED/UNCERTAIN de cada satélite — ya registrada como defensa en profundidad en el ADR §3, ahora con evidencia; (2) el guard `ALLOW_REAL_DISPATCH` en cada satélite; (3) la idempotencia local de envío de 2A (`daemon_send_idempotency`) — **añadirla a la lista de defensa en profundidad del ADR**, porque con el CRM como puerta única el reintento seguro exige que el satélite recuerde lo suyo.
- **Retirar (al final):** `meta-cloud-org-transport.ts` de 2A, `meta-cloud-dispatcher.ts` + selector + ventana + template-registry de 2B, `HttpCrmDaemonDispatcher` de 2B (el «proxy del daemon» de 2A muere con el daemon).
- **Dependencias que podrían romperse:** si 2B deja de despachar directo a Meta y pasa por el CRM, el camino debe garantizar las MISMAS garantías que hoy tiene Meta directo (token por org, guard local, clasificación B2) vía `/api/bot/messages` (los 409 tipados ya existen y están verificados). El puente QR no deduplica (`/send` sin idempotencia) — con UNCERTAIN sin reenvío automático en ambos satélites el riesgo de duplicado está acotado, no eliminado.
- **Falta comprobar:** throughput del envío por `/api/bot/*` para campañas masivas (hoy ese contrato está diseñado para el ritmo de un cerebro conversacional, no para picos de campaña; hay que medirlo antes de B4).

### 7.4 Pacing/horarios/fatiga → 2B (✅ sin cambios)

Única implementación en 2B, verificación completa. Única enmienda ya propuesta por el ADR: horario comercial y umbral de fatiga como configuración por organización leída del CRM (el algoritmo y el estado de pacing quedan en 2B). **Falta comprobar:** nada nuevo.

### 7.5 Campañas → 2B (✅ sin cambios)

Motor completo verificado (ciclo de vida atómico, claims, recuperación, UNCERTAIN sin reenvío ciego). En este repo los esqueletos ya se cancelaron (§8). **Falta comprobar:** nada nuevo en esta capacidad.

### 7.6 Guiones fijos → 2A (✅ sin cambios)

Motor completo verificado (304 pruebas, incl. esperas, secuencias, salida segura). Pierde transporte directo e IA propia (fases B3). Sus triggers esperan un receptor `stage-change` que el CRM no tiene (H-03) — el ADR §2.6 ya preveía pasarlos «al contrato del CRM»; hay que definir cuál (v1 API o bot contract) antes de B3. **Falta comprobar:** cuál contrato CRM recibirá los triggers.

### 7.7 IA conversacional → agente del CRM (✅)

2A tiene proveedor propio por env (verificado, sin referencias al proxy del CRM); el CRM tiene el proxy `/api/bot/llm` operativo con llave de Ajustes. El cambio propuesto (apuntar `base_url` de 2A al proxy) es mecánico y el contrato ya lo usa AGENTE-GENERAL. La IA de 2B no es LLM (H-10) — fuera de alcance. **Falta comprobar:** comportamiento de `AI_TIMEOUT_MS` de 2A (20 s) contra `maxDuration = 300` del proxy del CRM (coherente, pero hay que probarlo con un modelo lento real).

### 7.8 Configuración → CRM (✅)

El CRM centraliza credenciales (cifradas) y llaves; 2A guarda hashes de servicio y 2B credenciales de servicio por env. Migración tal como está en el ADR. **Falta comprobar:** el mecanismo de entrega de llaves por organización (`BOT_API_KEY_<ORG>`, D-035) contra 2A/2B reales.

### 7.9 Ingesta de leads y escritura al CRM (✏️ nuevas decisiones)

- `webhook-lead` (2B, HMAC v2) es capacidad de 2B: el CRM NO debe duplicarla. Pero la atribución de leads hacia el CRM (crear contacto/oportunidad) hoy no tiene receptor en el CRM (`/api/crm/actions` ausente, H-03).
- **Decisión abierta para el propietario:** ¿se construye el receptor en el CRM como parte de B1 (contrato v1 o bot), o se deja para el `CrmPort` de la Parte C? Recomendación de esta auditoría: definirlo en el ADR antes de aprobar, para que B3/B4 no queden con un hueco de contrato.

---

## 8. Verificación de la eliminación de `services/flows` y `services/campaigns`

**Encargo: «no basta con decir que nadie los importaba: evidencia de que no se dejó ninguna capacidad desconectada».**

| Verificación | Resultado |
|---|---|
| ¿Qué eliminó el commit? | `git show --stat ebad987`: 4 archivos de `services/campaigns` + 5 de `services/flows` (package.json, src, tests, tsconfig, vitest.config) — borrados con `git rm` |
| ¿Queda algo trackeado? | `git ls-files services/` → solo `agent-gateway` y `qr-bridge`. En disco quedan dos directorios vacíos con `node_modules` huérfano **sin trackear** (H-06) |
| ¿Algún import de `@whatspower/flows` o `@whatspower/campaigns` en todo el repo? | **Cero** (grep en `*.ts`, `*.json`, `*.mjs`, `*.md`, excluyendo node_modules y CONTEXTO CRM, donde solo se los menciona como decisión) |
| ¿Referencias a las rutas `services/flows|campaigns`? | Solo: un comentario explicativo en `apps/web/tests/unit/fronteras-dominios.test.ts:331` (el vigía actualizado) y los importers obsoletos del `pnpm-lock.yaml` (H-06) |
| ¿El patrón workspace quedó coherente? | `pnpm-workspace.yaml` usa globs `services/*` — no necesitó cambio (como decía el ADR §4) |
| ¿Las capacidades de los esqueletos tienen dueño vivo? | **Sí, verificadas**: (a) la máquina de estados de campaña que el esqueleto esbozaba existe COMPLETA y más estricta en 2B (`campaign-lifecycle.ts`, transiciones condicionales atómicas, 239 pruebas); (b) el patrón de puente firmado HMAC que esbozaba `flows/hmac.ts` existe en `services/agent-gateway` (11 pruebas) y en los `security.ts` de 2A/2B (HMAC v2 + anti-replay durable); (c) los contratos compartidos `FLOW_*`/`CAMPAIGN_*`/`JIT_CHECKS` siguen en `packages/contracts/src/{flows,campaigns}.ts` con su suite (49/49) |
| ¿Las suites del CRM siguen verdes tras el borrado? | contracts 49/49; agent-gateway 11 pass + 8 skipped (por diseño); vigía fronteras-dominios 9/9 |
| Conclusión | **No quedó capacidad desconectada**: todo lo que los esqueletos esbozaba tiene implementación real y probada en 2A/2B o en `agent-gateway`, y los contratos siguen siendo el nivel más bajo. Residuo: higiene del lockfile y de los directorios vacíos (H-06) |

---

## 9. Riesgos operativos y de seguridad del ADR-001 (revisión punto por punto)

| Riesgo del encargo | Qué dice el ADR | Verificación | Veredicto |
|---|---|---|---|
| **CRM caído** | «2A y 2B no envían», caché ≤ 60 s solo acota hacia abajo | **La propiedad NO existe hoy** (H-07): los checks de consent/supresión son locales; la única dependencia inter-servicios fail-closed es 2B→2A locks. Con la Parte C pasaría a ser real | Correcto como **propuesta**; reformular como propiedad nueva, no como «generalización» de lo existente. Además: exigir health-check del contrato + que el apagado por falta de CRM sea explícito (no un flag como H-04) |
| **SENT/UNCERTAIN** | Clasificación local conservada como defensa; prohibido reintentar UNCERTAIN a ciegas | Verificado en los tres: 2A (B2: 4xx=REJECTED, 5xx/timeout/ilegible=UNCERTAIN + reconciliación sin reenvío), 2B (`UNCERTAIN_DISPATCH` sin reenvío automático, prueba W2P-05), CRM (409 tipados del bot API) | **Sólido**. Matiz para B4: el contrato por `/api/bot/*` debe preservar la semántica (timeout del CRM = UNCERTAIN, no REJECTED) — hay que escribirlo en el contrato |
| **Topes** | Topes duros en CRM; pacing en 2B | Tres semánticas conviven (H-09); los topes por canal y la ventana ya son del CRM; la ventana 24 h está en 4 sitios | Correcto; añadir al ADR el desglose de H-09 para no «unificar» conceptos distintos |
| **Caché fail-closed** | TTL ≤ 60 s, solo acota hacia abajo | No existe aún en ningún satélite (propuesta). Lo único cacheado hoy son tokens WhatsApp en memoria (2A, TTL corto) | Propuesta coherente y por construir; exigir en la Parte C pruebas de «CRM responde lento/expira caché → no envía» |
| **Anti-replay** | Por capa: 2A y CRM durables; webhook-lead 2B HMAC v2 | Verificado: `DurableReplayCache` SQLite en 2A y 2B (sobrevive reinicios), `webhook_event` con huella única en el CRM, HMAC dual/per-org en 2A | **Correcto y bien duplicado a propósito** (defensa por capa) |
| **Envíos duplicados** | At-least-once + registro durable previo al envío; reconciliación sin reenvío automático | Confirmado: el puente `/send` no deduplica (grep sin coincidencias); 2A lo compensa con `daemon_send_idempotency` + reconciliación; 2B no reintenta UNCERTAIN. Riesgos residuales: (1) el flag standalone de 2B (H-04), (2) el throughput de `/api/bot/*` para masivo (§7.3), (3) durante la transición B1→B4 cada motor sigue con su copia local de consentimiento (H-05) | **Acotado, no eliminado**. Las mitigaciones propuestas son las correctas; añadir H-04 al ADR |
| **Licencias** | ADR hereda F-003/L2 (clean-room) | 2A y 2B ahora MIT (H-08) | Actualizar DECISION_LOG/MATRIZ_LICENCIAS; el plan de migración puede portar código (con atribución) en vez de reconstruir |

---

## 10. Enmiendas propuestas al ADR-001 antes de su aprobación

(No se editó el ADR — quedan aquí para que el propietario decida.)

1. **Actualizar el inventario de duplicados** (§2.1 y §2.3) con H-01 y H-02: la lista de «se borrará al final» de 2A debe añadir `consent-store.ts`, `suppression-store.ts`, las 4 rutas `/api/compliance/*`, `messaging-window.ts`, `template-registry.ts`, `meta-error-classifier.ts` y `transport-selector.ts`; la de 2B debe añadir `meta-cloud-dispatcher.ts`, `transport-selector.ts`, `meta-error-classifier.ts`, `template-registry.ts` y `messaging-window.ts`.
2. **Reformular el fail-closed §1** como propiedad nueva que nace con la Parte C (H-07), y **prohibir explícitamente** `WHATSPOWER_ENABLED=false` para campañas de origen CRM (H-04).
3. **Añadir a la defensa en profundidad §3** la idempotencia de envío local de 2A (`daemon_send_idempotency`) junto a la de 2B (ya listada).
4. **Añadir el desglose de topes de H-09** (ventana 24 h = CRM; tope por canal = CRM; pacing = 2B) para que las fases B3/B4 no mezclen conceptos.
5. **Decidir el receptor de las capacidades huérfanas de contrato** (H-03): `stage-change` de 2A, escritura `/api/crm/actions`, reenvío de inbound CRM→2A — ¿B1 con contrato v1/bot o CrmPort en Parte C? (El ADR debe nombrarlo; hoy el §2.6 asume un receptor que no existe.)
6. **Registrar el hallazgo de licencias** (H-08): F-003/L2 superados por MIT; actualizar `DECISION_LOG` y `MATRIZ_LICENCIAS.md` al aprobar.
7. **Autorizar la higiene menor post-eliminación** (H-06): regenerar `pnpm-lock.yaml` y eliminar los dos directorios vacíos con `node_modules` huérfano (cambio sin riesgo, pero requiere un commit — hoy no lo hice por el mandato de no modificar).
8. **Documentar el riesgo de transición H-05** (dos fuentes de consentimiento conviven hasta B4) y el criterio de corte: ninguna fase avanza sin paridad demostrada de la anterior (ya está en §5 del ADR — mantenerlo).

---

## 11. PENDIENTE — lo que esta revisión NO pudo demostrar

| # | Pendiente | Por qué |
|---|---|---|
| P-1 | Comportamiento en runtime de los tres servicios conectados entre sí (CRM + 2A + 2B + WhatsApp simulado, `SENT=0`) | El E2E tri-servicio es parte de la Parte C (aprobación separada). Esta revisión ejecutó las suites de cada repo por separado |
| P-2 | Lado AGENTE-GENERAL del contrato `/api/bot/*` y `/api/bot/llm` | Repo externo no re-inspeccionado en esta revisión; el lado CRM está verificado y sus suites (F5) pasan |
| P-3 | Throughput de `/api/bot/messages` para el ritmo de campañas masivas | Requiere un experimento de carga; sin despliegue no es demostrable |
| P-4 | Escala SQLite de 2A/2B en producción (riesgo D3 heredado de F1) | Igual que P-3 |
| P-5 | Historia completa de los repos externos (clones shallow) | Irrelevante para el veredicto; el código vigente es el que migra |

---

**Este informe no ejecutó ninguna acción del ADR-001. La Parte C siguió bloqueada y el ADR seguía siendo PROPUESTA al cierre de la auditoría. La siguiente acción correspondía al propietario: aprobar, aprobar con las enmiendas de la §10, o corregir el alcance.**

**Actualización 2026-12-01:** decisión del propietario — **APROBADO con las enmiendas de la §10** (DECISION_LOG D-039). El párrafo anterior se conserva como registro histórico del estado al cierre de la auditoría; el estado vigente está en el ADR (`01_DECISIONS/ADR-001_PROPIEDAD_UNICA.md`, §7).
