# SESIÓN 2026-12-01 — FASE B2 ejecutada (Parte C: el CrmPort)

## 1. Objetivo y alcance autorizado

El propietario ordenó continuar («Continua») manteniendo el ritmo «continuo seguido» confirmado al aprobar la Fase B1. El alcance es la **Fase B2 = Parte C** del §5 del ADR-001 (D-039):

> **Fase B2 — adaptador (Parte C, aprobación separada):** puerto `CrmPort` con adaptadores `albra` (sin cambios) y `whatspower-crm` en 2A y 2B; consentimiento, bajas y locks leídos/escritos en el CRM con caché fail-closed; pruebas de contrato por operación, de reintentos/idempotencia y de caída del CRM; E2E autocontenido con los tres servicios y WhatsApp simulado (`SENT=0`, Windows y Linux).

**Fuera de alcance (respetado):** B3 (2A: transporte único, IA al proxy, triggers por contrato y borrados «al final») y B4 (2B: despacho por el CRM y borrados «al final») sin orden; `packages/contracts` y `services/agent-gateway` intactos (D-013); RLS sin editar políticas; `ALLOW_REAL_DISPATCH=false` en todo momento; sin datos personales ni tokens en el repo (contactos sintéticos `5731020000xx`); sin force push.

**Nota de entorno al inicio:** el sandbox se recicló entre sesiones — el clon local quedó en `938c865` con 155 cambios de solo-permiso y los `node_modules` vacíos. Recuperación: `git fetch` + `git reset --hard origin/main` (el remoto conservaba los 3 commits B1 `5c6f134/30fff03/3415a57`), `core.fileMode=false` local, `pnpm install`, y re-arranque del PostgreSQL 16.4 embebido (`pgtest/`, puerto 5433) recreando los directorios vacíos que el reciclaje pierde (`pg_notify`, `pg_tblspc`, …). Verificación previa a tocar nada: **CRM 1897/1897 · 2A 304/304 · 2B 239/239**, BD con 38 migraciones y tablas B1 pobladas.

## 2. Hechos con evidencia

### 2.1 CRM: el contrato que el CrmPort exige (commit `4a07f36`)

Dos adiciones quirúrgicas a la superficie B1 (la semántica no cambia):

1. **Eco de organización en TODAS las respuestas 200 (y en el 409 `lock_held`)** de las 6 rutas B1 (`/api/bot` + `/api/v1` de consentimiento, supresión y lock): es la verificación de tenant que los satélites ya exigen a sus superficies internas (TENANT_UNVERIFIED / TENANT_MISMATCH, reparaciones 4.D/5.A de la era CRM-ALBRA).
2. **`GET /lock?contacto=…` como llave alternativa a `?conversationId=`**: resuelve la conversación vigente del contacto con la MISMA regla publicada de `/api/bot/context` (`findContactByIdentity` + primera conversación no-test; sin aristas nuevas entre dominios — el vigía del grafo congelado lo confirmó). Sin conversación responde `locked:false` con `conversationId:null` (respuesta definida, no error). Adquisición y liberación siguen exigiendo `conversationId` explícito: no se crean conversaciones desde la superficie del candado.

OpenAPI bot y v1 actualizados (ambos, 7 operaciones); `tests/unit/superficie-b2.test.ts` (6 pruebas nuevas: eco, resolución por contacto, 422 con las dos llaves). Verificación: suite **1903/1903**, arnés B1 **28/28** contra Postgres real, doctor **0 ✗**.

### 2.2 2A — WHATSPOWER (`commit 12e2b10` + `9b2c1a0`): el puerto y su wiring

- **`src/crmport/`** (5 módulos): `tipos.ts` (puerto + `CapaSupresion` + `SupresionNoDisponible`), `adaptador-albra.ts` (tiendas locales envueltas SIN cambios de comportamiento), `adaptador-crm-whatspower.ts` (HTTP con credencial POR ORGANIZACIÓN, eco obligatorio, UN reintento solo por fallo de red — todas las operaciones idempotentes: upserts y lease del mismo holder = renovación—, caché fail-closed de lecturas con TTL acotado 5..60 s, vencida se re-consulta, el error jamás se cachea, escritura invalida la llave), `fabrica.ts` (selección por `CRM_PORT_MODE` con fail-fast de arranque), `capa-supresion.ts` (el shim de las compuertas).
- **Wiring env-seleccionado (default `albra` = byte a byte el comportamiento histórico):** router (la palabra clave de baja escribe CRM + espejo local — una baja jamás se pierde—; la lectura de supresión de las compuertas es CRM con unión conservadora del espejo: el espejo SOLO ACOTA, jamás autoriza), runners de secuencias/esperas (fail-closed → `skipped_suppression_unavailable`), panel (503 al dueño caído), endpoints internos (503 en lectura fail-closed), compliance consent (PRIMERO el dueño, espejo best-effort; 503 si el dueño no responde — jamás un «sí» que la dueña no conozca).
- **Estados nuevos honestos:** `actionTaken: 'suppression_unavailable'` (router) y `skipped_suppression_unavailable` (runners).
- **El candado de 2A queda implementado por el puerto (probado por contrato) pero su corte a la dueña es B3** (así lo fija el ADR §5: B3 borra los locks locales «al final»).
- **Env documentado:** `CRM_PORT_MODE`, `WHATSPOWER_CRM_URL`, `WHATSPOWER_CRM_BOT_API_KEYS`/`WHATSPOWER_CRM_BOT_API_KEY`, `WHATSPOWER_CRM_CACHE_TTL_MS` (además del gap preexistente de `WHATSPOWER_ORG_CREDENTIALS` en 2B).

### 2.3 2B — WHATSPOWER-ULTRA (`commit f8e9798`): checks JIT al dueño

- Mismo módulo `src/crmport/` (núcleo idéntico por contrato) + `capas-crm.ts` con los TRES shims de los checks JIT: `SupresionPorCrmPort` (firma `(phone, org)` de 2B; lanza `SupresionNoDisponible` → el catch existente lo convierte en `SKIPPED_SUPPRESSION_UNAVAILABLE`), `ConsentimientoPorCrmPort` (async; el local era sync) y `CandadosPorCrmPort` (`checkLock` por contacto; fail-closed → `SKIPPED_LOCK_UNAVAILABLE` por el camino existente).
- **Wiring en `worker-main.ts` y `server.ts`:** en modo `whatspower-crm` los checks JIT D1/D1.5/D2 y el chat del panel leen AL DUEÑO; el modo NO usa el puente 2A ni el interruptor standalone (E-2/H-04: prohibido para campañas de origen CRM). Compliance: consent escribe PRIMERO al dueño; export/erasure siguen sobre el espejo local (superficie CRM de erasure/export pendiente para B3/B4 — registrado en PENDIENTES).
- **D1.5 ahora es async y gana su estado fail-closed propio `SKIPPED_CONSENT_UNAVAILABLE`.** Hallazgo y corrección: `SKIPPED_NO_CONSENT` se usaba en el worker pero NO estaba en la unión `CampaignItemStatus` — gap preexistente del contrato, cerrado en esta entrega.
- **Corrección operativa (alineación server↔worker):** el server de 2B ignoraba `BROADCAST_DB_PATH` (solo el worker lo leía); ahora ambos honran la variable — es el patrón documentado de despliegue (server + worker comparten el MISMO archivo SQLite). Con `tsc` y la suite en verde.
- **Env documentado** en `.env.example` (incluye el `WHATSPOWER_ORG_CREDENTIALS` que se usaba sin estar listado).

### 2.4 E2E tri-servicio (`commit 4334dbb`): la propiedad demostrada con los tres servicios reales

`apps/web/scripts/e2e-triservicio.mjs` — conduce por HTTP el CRM (`next dev`, `ORG_RESOLUCION=llave`, llave por org `BOT_API_KEY_ORG_B2_E2E`), 2A (`:3003`, `TRANSPORT=mock`, `CRM_PORT_MODE=whatspower-crm`) y 2B (`:3004` + worker, `ALLOW_REAL_DISPATCH=false`). Único acceso directo a BD: la siembra de la organización sintética del arnés (`org_b2_e2e`, contacto y conversación de prueba).

| Escenario | Verificación | Resultado |
|---|---|---|
| S0 | salud de los TRES servicios | OK |
| S1 | el CRM fija el «sí»; 2A lo lee por el puerto (eco + no suprimido) | OK |
| S2 | «baja» por palabra clave en 2A llega AL DUEÑO; el espejo local la respalda | OK |
| S3 | la reactivación desde el CRM deja el espejo CONSERVADOR (E-8: solo acota — corte completo de fuente única en B3); la reactivación POR 2A sincroniza al dueño | OK |
| S4 | candados: la dueña arbitra (resolución por contacto, lease, 409 para otro holder, liberación ajena rechazada, liberación propia) | OK |
| S5 | los checks JIT de una campaña de 2B leen el consentimiento AL DUEÑO y la salvaguarda física bloquea el envío real | OK |
| S6 | silencio ≠ consentimiento → `SKIPPED_NO_CONSENT` | OK |

**Resultado: 24/24 checks OK · exit=0 · SENT=0 verificado a nivel de BD** (todos los ítems con `dispatched_at: null`; los `FAILED_FATAL` mueren con `DISPATCH_BLOCKED_BY_SAFETY_GUARD` — el guard local de 2B, defensa en profundidad §3 del ADR, intacta).

Hallazgos de entorno durante el arnés (NO defectos de producto, mismos de la era F5/cierre): el `DATABASE_URL` global del sandbox pisa el `.env` de `next dev` (D-CP-1 ya documentado; aquí se resolvió con la variable inline); el horario comercial de 2B (08:00-18:00 America/Bogota, correcto por diseño) pausa las campañas fuera de ventana — el arnés arranca el server/worker con `BUSINESS_HOURS_START=0 BUSINESS_HOURS_END=24` para el laboratorio.

## 3. Resultados de verificación

| Verificación | Resultado |
|---|---|
| Suite CRM (Postgres real) | **157/157 archivos · 1903/1903** (6 pruebas B2 nuevas) |
| Arnés B1 | **28/28 · exit=0** (re-ejecutado tras los cambios de contrato) |
| Doctor CRM | 0 ✗ (10 ✓ · 1 aviso de orgs de prueba) |
| Suite 2A + `tsc` | **320/320** (304 + 11 contrato + 5 wiring) · typecheck limpio |
| Suite 2B + `tsc` | **252/252** (239 + 6 contrato + 7 wiring) · typecheck limpio |
| E2E tri-servicio | **24/24 · exit=0 · SENT=0** (dispatched_at null en TODOS los ítems) |
| Vigías CRM | en verde: rutas 157 (sin rutas nuevas), dominios 15, grafo SIN aristas nuevas, OpenAPI bot 16 / v1 28, ACCIONES_AUDIT 10 |

## 4. Decisiones tomadas (D-041)

1. **El eco de organización es parte del contrato B2** (adición al CRM): una respuesta sin eco o desajustada se rechaza — el mismo estándar que 2A/2B ya aplican entre sí.
2. **La llave del candado por contacto es GET-only**; acquire/release exigen `conversationId` explícito y no crean conversaciones.
3. **El espejo local SOLO ACOTA** (unión conservadora en la lectura): una baja jamás se pierde y una reactivación hecha SOLO en el dueño no autoriza al satélite hasta el corte completo de fuente única (B3/B4). Documentado en el E2E S3.
4. **El consentimiento JIT de 2A NO se enciende en B2**: 2A hoy solo tiene check JIT de supresión (verificado en A-012); el corte de consentimiento de 2A llega con B3 (con el sembrado/migración de decisiones del dueño). El puerto ya lo implementa y lo prueba — es una decisión de calendario de corte, no de capacidad.
5. **Compliance export/erasure siguen sobre el espejo local** (no hay superficie CRM para ello en B1); registrado como pendiente de B3/B4.
6. **`SKIPPED_NO_CONSENT` entra al contrato de 2B** (gap preexistente) junto al nuevo `SKIPPED_CONSENT_UNAVAILABLE`.
7. **El server de 2B ahora honra `BROADCAST_DB_PATH`** (alineado con el worker; patrón de despliegue documentado).

## 5. Pendientes y próximo paso

1. **Fase B3 (2A):** transporte único por el CRM, nodo de IA al proxy del CRM, triggers por contrato; corte del candado de 2A a la dueña; borrado de su proveedor de IA, Meta client y locks locales AL FINAL con paridad demostrada. Requiere orden expresa.
2. **Fase B4 (2B):** despacho por el CRM; borrado de su supresión local y del despacho directo AL FINAL. Requiere orden expresa.
3. Pendiente registrado: superficie CRM para export/erasure de datos de contacto (compliance Ley 1581) antes del borrado de los espejos (B3/B4).
4. P-1..P-5 de A-012 §11: el E2E tri-servicio (P-1) queda DEMOSTRADO en esta entrega; el resto (lado AGENTE-GENERAL de `/api/bot/*` y `/api/bot/llm`, throughput de `/api/bot/messages`, escala SQLite, historia de los repos externos) sigue abierto.
5. La ejecución E2E de esta entrega corrió en Linux (sandbox); el arnés es Node estándar sin dependencias nativas — reproducible en Windows con la misma receta del encabezado.

## 6. Sin secretos

Ningún token ni credencial en el repo; las llaves del arnés son locales de laboratorio (`botkey_…e2e…`, `cred_2a_e2e…`, `sec_webhook_2a_e2e…`) y viven en la receta del encabezado del script; el `.env` del sandbox está fuera del control de versiones; contactos sintéticos.
