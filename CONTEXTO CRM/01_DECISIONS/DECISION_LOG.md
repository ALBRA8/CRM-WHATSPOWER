# DECISION LOG — CRM WHATSPOWER (WhatsPower)

Formato: D-XXX · Estado · Decisión · Motivo/Evidencia. Las decisiones aquí no
se revierten sin nueva entrada que documente motivo e impacto.

## D-001 — Producto único SaaS sobre la base funcional de VOCERO
- **Estado:** VERIFIED (vigente).
- **Decisión:** construir UN producto CRM SaaS (WhatsPower) tomando VOCERO como base funcional completa; no una suma de seis repositorios ni un launcher de herramientas.
- **Motivo:** el mandato exige un SaaS empresarial completo, no una colección de módulos desconectados.

## D-002 — Conservación total de VOCERO (156 capacidades)
- **Estado:** VERIFIED (vigente).
- **Decisión:** migrar VOCERO 2.12.0 íntegro a `apps/web` sin cambios de comportamiento; toda adaptación conserva el resultado funcional y queda en la matriz de paridad.
- **Evidencia:** `apps/web/PROVENANCE.md` (commit `aa90a81`), matriz en `00_MASTER/`.

## D-003 — AGENTE-GENERAL único cerebro, independiente
- **Estado:** VERIFIED (vigente).
- **Decisión:** razonamiento, memoria, herramientas, skills, MCP, workflows, firewall, HITL y observabilidad viven SOLO en AGENTE-GENERAL; WhatsPower se conecta por contratos y adaptadores versionados. Las especializaciones son configuración por organización, no motores separados.
- **Motivo:** prohibición de crear un segundo agente que compita.

## D-004 — Stack base: el de VOCERO
- **Estado:** VERIFIED (vigente).
- **Decisión:** Next.js 15 + React 19 + TypeScript + Drizzle ORM + better-auth + PostgreSQL 16 + Zod; Tailwind en UI. Los satélites se adaptan a este stack vía contratos (no se fuerzan a un mismo runtime).
- **Motivo:** minimizar el riesgo de regresión al conservar VOCERO.

## D-005 — Monorepo pnpm con límites de módulos
- **Estado:** VERIFIED (vigente).
- **Decisión:** workspace pnpm: `apps/web` (núcleo), `packages/contracts` (contratos versionados), `packages/tenant` (contexto), `services/agent-gateway|flows|campaigns` (satélites), `infra/` (BD, RLS). Dependencias entre paquetes solo vía `@whatspower/*`.
- **Motivo:** separación de responsabilidades exigida por la instrucción maestra §3.

## D-006 — Multi-tenant: PostgreSQL compartido + RLS + doble valla
- **Estado:** VERIFIED (vigente).
- **Decisión:** RLS por `organization_id` con `FORCE`, rol `app_runtime` sin DDL, `SET LOCAL app.current_org` por transacción, contexto en AsyncLocalStorage, batería T1-T15 en CI sobre PostgreSQL real. Schema/BD por tenant quedan como variante enterprise futura.
- **Motivo:** aislamiento demostrable, no filtros de frontend.

## D-007 — Canales: solo APIs oficiales
- **Estado:** VERIFIED (vigente).
- **Decisión:** exclusión de Baileys/libsignal (GPL-3.0) del producto comercial; WhatsApp vía Meta Cloud API; webhooks con doble autenticación (token de URL timing-safe + firma del proveedor) y persistencia antes del ACK.
- **Motivo:** licencias incompatibles + políticas de plataforma.

## D-008 — CRM-ALBRA: especificaciones sí, código no
- **Estado:** VERIFIED (vigente).
- **Decisión:** CRM-ALBRA no tiene licencia → su código NO se reutiliza; sus capacidades (RBAC fino, switch-organization, especs comerciales) se reconstruyen con implementación independiente.
- **Motivo:** matriz de licencias; riesgo legal L1.

## D-009 — WHATSPOWER-ULTRA: reconstrucción clean-room
- **Estado:** VERIFIED (vigente).
- **Decisión:** sin licencia → se heredan solo especificaciones funcionales (locks de conversación, checks JIT fail-closed <50 ms, supresión, pacing como calidad, anti-replay durable, clasificación SENT/REJECTED/UNCERTAIN); implementación nueva en `services/campaigns` (Fase 9).
- **Motivo:** riesgo legal L2.

## D-010 — WHATSPOWER (MIT): motor de flujos como servicio independiente
- **Estado:** VERIFIED (vigente).
- **Decisión:** el motor de flujos (12 nodos, locks, idempotencia, MIT) se integra como servicio satélite con contrato HMAC; el CRM no espera su resultado para mostrar el mensaje en bandeja.
- **Motivo:** degradación limpia: la indisponibilidad del motor no afecta bandeja ni pipeline.

## D-011 — CRM-WHATSAPP (MIT): presets e instalador reutilizables
- **Estado:** VERIFIED (vigente).
- **Decisión:** perfiles sectoriales copiados a `packages/presets` con atribución; instalador/plantillas se reutilizan en F8.
- **Motivo:** MIT permite reuso con licencia conservada.

## D-012 — Marca provisional «WhatsPower»
- **Estado:** SUPERADA por D-030 (marca única «CRM WhatsPower», 2026-11-28). Se conserva como registro histórico.
- **Decisión:** nombre de trabajo WhatsPower; paleta base #0B2447 + tipografía Inter/Archivo (OFL) según arquitectura maestra. Confirmación final pendiente del propietario; no bloquea construcción.
- **Impacto:** cambio de marca afectaría solo tokens de UI y naming comercial, no contratos.

## D-013 — Contratos versionados y catálogo único de errores
- **Estado:** VERIFIED (vigente).
- **Decisión:** rutas `/v1/…`; incompatible → `/v2` + deprecación. Los códigos de error existentes (`ai_paused`, `window_closed`, `sandbox_violation`, `sin_cerebro`, …) NO se renombran. Todo cambio se publica en `packages/contracts` con prueba de vigía.
- **Motivo:** compatibilidad con agentes ya conectados al contrato VOCERO.

## D-014 — Memoria del agente aislada por organización
- **Estado:** VERIFIED (vigente).
- **Decisión:** identidad `agent_id = "org:<organizationId>#<agenteLogico>"`, dominio `crm`; backend de memoria en Postgres del CRM (tablas org-scoped con RLS); prohibida la memoria SQLite de producción para datos de negocio; conocimiento comercial desacoplado en `kb_entry` consumible por `GET /v1/knowledge`.
- **Motivo:** AGENTE-GENERAL no tiene org_id nativo; activación en producción exige este aislamiento (mandato §5).

## D-015 — Sesión 2026-11-27: estructura inicial de contracts
- **Estado:** VERIFIED.
- **Decisión:** `packages/contracts` implementa con Zod: catálogo de errores, contexto de tenant, despacho, bot API v1, API v1, flujos, campañas, agenda y eventos; incluye prueba de vigía que congela los códigos de error (D-013).
- **Evidencia:** `packages/contracts`, resultados en `05_TESTS/TEST_INDEX.md`.

## D-016 — Rebrand VOCERO → WhatsPower
- **Estado:** VERIFIED (vigente).
- **Decisión:** se renombró la marca del producto en toda su superficie (UI, docs, specs, fixtures, infra, env vars `WHATSPOWER_*`, imagen del cerebro en el namespace ALBRA8); paquete `vocero-crm` → `@whatspower/web`; README y CHANGELOG reescritos.
- **Motivo:** identidad propia del producto comercial; la base funcional y el comportamiento quedan intactos (misma suite verde, mismas rutas).
- **Evidencia:** sesión S4.2 §2.2 (commit `c370cc4`); suite 1.801 verde; 142 rutas intactas (diff vacío vs baseline).

## D-017 — Fronteras de dominios S4.2 (src/server)
- **Estado:** VERIFIED (vigente).
- **Decisión:** `analytics/` → `platform/` (reportes transversales, no hay dominio Analytics en la maestra); capa `http/` disuelta hacia `<dominio>/http/` con compartidos (`compartido.ts`, `enlaces.ts`) en Platform; `events/bus.ts` → Conversations (SSE de hilo); `lab/` → Agents; dominios sin código (audit/billing/campaigns/automation) con README stub. Interfaces públicas intactas: mismos handlers, mismas rutas, mismos códigos de error.
- **Evidencia:** sesión S4.2; suite 1.801 verde; diff de rutas vacío.

## D-018 — Endpoints del cerebro en ejemplos/defaults → contrato AGENTE-GENERAL
- **Estado:** VERIFIED (vigente).
- **Decisión:** ejemplos y defaults de `BRAIN_DISPATCH_URL`=`http://agente:8000/crm/dispatch` y `BRAIN_HEALTH_URL`=`http://agente:8000/health` (derivación `/health` del código intacta); servicio compose `agente` con imagen `ghcr.io/albra8/agente-general` (pendiente de publicar: R-AG-1).
- **Motivo:** coherencia con `packages/contracts` §4 (despacho firmado) y con el cliente de `services/agent-gateway`.

## D-019 — RLS dinámica sobre TODA tabla org-scoped (corrige D-S43-1)
- **Estado:** VERIFIED (vigente).
- **Decisión:** `infra/sql/003_rls_policies.sql` ya no lleva una lista fija de 22 nombres: descubre dinámicamente toda tabla de `public` con columna `organization_id` y le aplica `ENABLE + FORCE ROW LEVEL SECURITY` + política `tenant_isolation` fail-closed (`current_setting('app.current_org', true)`). El script además ABORTA si queda cualquier tabla org-scoped sin RLS. Se añade `infra/sql/004_grants.sql` (privilegios DML del rol `app_runtime` + privilegios por defecto para tablas futuras), completando el modelo de roles §4.1 del MODELO_MULTI_TENANT.
- **Motivo:** la batería real demostró que solo 15 de 39 tablas org-scoped tenían RLS (24 sin aislar, incluidas las 7 de credenciales y las 3 de OAuth). La lista fija se desalineaba de los nombres reales de las migraciones.
- **Evidencia:** batería multi-tenant 26/26 en PostgreSQL 16 real (`apps/web/scripts/bateria-multi-tenant.mjs`, `pnpm test:multi-tenant`); cobertura 39/39.

## D-020 — Ciclos de import heredados congelados por vigía, sin refactor en S4.3
- **Estado:** VERIFIED (vigente).
- **Decisión:** la prueba `fronteras-dominios.test.ts` congela el grafo de dependencias entre dominios (38 aristas) y los ciclos de archivo: en RUNTIME el único ciclo de valores es `conversations/inbox` (`ingest→reacciones→send→ingest`, heredado de VOCERO, verificado en el baseline pre-S4.2 `c370cc4`) y en FUENTE existe además el ciclo benigno de solo-tipos `integrations/mcp` (se borra en runtime). Cualquier arista o ciclo NUEVO rompe la prueba. No se refactorizó: el mandato S4.3 prohíbe refactors no demostrados por defectos de comportamiento; la reducción de acoplamiento (eventos de dominio) queda para su etapa.
- **Motivo:** congelar la frontera impide que el acoplamiento heredado crezca sin decisión consciente, sin arriesgar el comportamiento conservado.

## D-021 — `invitation.created_at` (corrige D-S43-3, defecto latente de VOCERO)
- **Estado:** VERIFIED (vigente).
- **Decisión:** se añade `created_at` a la tabla `invitation` (schema Drizzle + migración aditiva `0033_next_captain_stacy.sql`). better-auth (plugin organization) exige la columna y el registro/invitación devolvía 500 `SCHEMA_MISMATCH` contra PostgreSQL real; el defecto era invisible en unitarios (sin BD) y en el flujo documentado se manifiesta al primer E2E real.
- **Motivo:** defecto demostrado por la prueba E2E; corrección mínima y aditiva (una columna con default `now()`), sin tocar comportamiento existente.
- **Evidencia:** self-test E2E: registro y 269 verificaciones verdes tras la corrección; sin ella, 0 verificaciones posibles.

## D-022 — El puente CRM vive en la capa de especialización del cerebro (R-AG-1)
- **Estado:** VERIFIED (vigente).
- **Decisión:** el endpoint `/crm/dispatch` se implementa en `src/albra_specialization/crm/bridge.py` (capa de especialización de AGENTE-GENERAL, patrón `albra_specialization/youtube`) y se monta mediante el hook genérico `extra_extensions` de `create_app` (callables `extension(app, ctx)`). El seed universal (`src/albra_seed/`) NO importa módulos de dominio; su vigía de contaminación (keyword `crm`) permanece en 0 hallazgos críticos. El endpoint cumple el contrato versionado §4: HMAC-SHA256(cuerpo+timestamp) ±300 s timing-safe, eco de organización + identidad D-014 (`tenant_mismatch`), RBAC `crm:dispatch` default-deny, veredictos de ActionFirewall (`firewall_denied`/`no_matching_rule`/`approval_required`), envelope del catálogo congelado (D-013), idempotencia por `(org, conversación, event_id)`, rate limit por org, persistencia del turno en memoria de tenant antes del ACK.
- **Motivo:** la primera implementación dentro de `src/albra_seed/` rompió el vigía de contaminación (55 hallazgos) — la frontera seed↔especialización es un invariant verificado del cerebro que no se negocia.
- **Evidencia:** `AGENTE-GENERAL/tests/integration/test_crm_dispatch.py` (25 pruebas contra la app real); `services/agent-gateway/tests/cerebro-real.test.ts` (9/9 contra el uvicorn real, incluido despacho 200, idempotencia, firma manipulada 401 y org cruzada 403 tipado); suite del cerebro 821/821.

## D-023 — T9: dimensión de organización en la memoria del cerebro
- **Estado:** VERIFIED (vigente).
- **Decisión:** la memoria de AGENTE-GENERAL añade `org_id` como PRIMERA componente de la clave de aislamiento `(org_id, agent_id, domain, user_id, context_id)`: campo en `MemoryRecord`, `MemoryIsolator.validate_org_id` (formato `org_<id>` fail-closed) y `assert_org_consistent` (si el `agent_id` lleva el prefijo D-014 `org:<X>`, un `org_id` explícito distinto es `PermissionError`), filtrado por cubeta de org en los tres stores (SQLite/InMemory/Vector) y validación en cada operación del `MemoryManager` (incluidas lecturas/borrados por `record_id`). Migración aditiva de BD pre-S4.4 (`ALTER TABLE ADD COLUMN org_id`; los registros existentes quedan en la cubeta legacy `""` que jamás se mezcla con una org) con el formato de índice legacy preservado byte-a-byte. `render_app.py` registra SQLite + MemoryManager y el health reporta `memory_store`/`memory_manager` configurados. El puente CRM escribe cada turno con `domain="crm"` y la org del evento firmado; el agent loop propaga `org_id` vía `Session`→`RunContext`.
- **Motivo:** bloqueador D-014/T9 para activar el agente; sin dimensión de organización, dos tenants podrían compartir cubeta si el `agent_id` no lleva prefijo.
- **Evidencia:** `AGENTE-GENERAL/tests/unit/test_memory_org_isolation.py` (15 pruebas, incluida migración legacy real y negativas cruzadas por store); pruebas de integración HTTP con org A/org B; suite del cerebro 821/821 sin perder ningún test de memoria preexistente.

## D-024 — Backplane SSE vía LISTEN/NOTIFY de la misma PostgreSQL (F5, cierra A1)
- **Estado:** VERIFIED (vigente).
- **Decisión:** con `SSE_BACKPLANE=postgres` el bus de eventos de bandeja atraviesa instancias usando LISTEN/NOTIFY de la MISMA base de datos (canal `whatspower_sse`, conexión dedicada por proceso, reconexión con reintentos exponenciales). `publish()` en modo backplane NO emite localmente: el propio publicador recibe su evento por LISTEN y cada instancia entrega cada evento exactamente una vez. Payload ≤7900 bytes en claro; mayor → gzip+base64 automático; si aún excede, reparto local de respaldo + contador `droppedOversize` (el cliente hace catch-up con `since=`, contrato sse.md). `off` (default) conserva el EventEmitter in-process de S3/S4 byte-a-byte. Estado visible en `/api/health` (`sse.*`).
- **Motivo:** riesgo A1 heredado (mono-instancia) era bloqueador de producción multi-replica; la Constitución prohíbe servicios nuevos de cola, y la propia BD del CRM ya es el punto de encuentro natural entre instancias.
- **Evidencia:** `apps/web/tests/unit/sse-backplane.test.ts` 6/6 contra PostgreSQL 16.16 real (pg_notify de OTRA instancia llega al suscriptor local; exactly-once; compresión >7900 bytes íntegra; filtro por org) — F5.

## D-025 — Rol LOGIN de runtime `whatspower_runtime` (F5, operativo sobre el riesgo de S4.4 §7.2)
- **Estado:** VERIFIED (vigente).
- **Decisión:** `infra/sql/005_runtime_login.sql` crea el rol LOGIN `whatspower_runtime`, miembro del grupo `app_runtime` (DML de 004), con `NOSUPERUSER/NOCREATEDB/NOCREATEROLE/NOREPLICATION/NOBYPASSRLS`. La app conecta con `DATABASE_URL_RUNTIME` si el despliegue la define (`apps/web/src/lib/db/index.ts`); sin ella usa `DATABASE_URL` como siempre. Verificación real: `apps/web/scripts/verificar-rol-runtime.mjs` 24/24 (solo DML+secuencias; DDL prohibido; RLS muerde sin contexto/cruzado; DML en su org; audit append-only; app operativa). El corte completo del HTTP al rol runtime exige propagar `app.current_org` por transacción en el pool (MODELO_MULTI_TENANT §5.3) — trabajo operativo declarado, no hecho en F5.
- **Motivo:** el runtime nunca debe ser dueño de los objetos; S4.4 dejó el cambio «como trabajo operativo de F5».
- **Evidencia:** batería multi-tenant 26/26 + verificador R1-R7 contra PostgreSQL real; `/api/health` reporta `dbRole:"owner"|"runtime"` según el despliegue.

## D-026 — Backups `pg_dump -Fc` con restauración verificada obligatoria (F5)
- **Estado:** VERIFIED (vigente).
- **Decisión:** respaldo en formato CUSTOM (`pg_dump -Fc`, restaurable y verificable con `pg_restore --list`), retención por días configurable, bitácora; restauración a base APARTE y verificación comparativa obligatoria (`verificar-restauracion.mjs`: conteos por tabla 44/44, RLS 39/39 con FORCE, cadena de hash de audit_log, migraciones). Ciclos repetibles en `infra/backup/` (backup.sh, restaurar.sh, prueba-respaldo-restauracion.sh, prueba-persistencia-recuperacion.sh). Programación con cron/systemd documentada; el `.dump` a almacenamiento externo (regla 3-2-1).
- **Motivo:** «un respaldo que nunca se restauró es una esperanza, no un respaldo»; riesgo O1 heredado.
- **Evidencia:** ciclo completo 5/5 (44 tablas idénticas, RLS restaurada, hash íntegro, 34 migraciones) y persistencia/crash PASS sobre PostgreSQL 16.16 real — F5.

## D-027 — Arista `platform→conversations` +1: /api/health observa el backplane
- **Estado:** VERIFIED (vigente).
- **Decisión:** el grafo congelado de `fronteras-dominios.test.ts` pasa de `platform->conversations: 1` a `2` con comentario: la segunda arista es `/api/health` leyendo el estado del backplane (read-only, observabilidad). Además `SseEvent` se extrae a `server/conversations/events/types.ts` para que bus y backplane compartan el tipo SIN ciclo de import nuevo (el vigía de ciclos siguió en 2, sin ciclo nuevo).
- **Motivo:** el vigía exige que todo acoplamiento nuevo sea una decisión consciente y documentada, no un accidente.
- **Evidencia:** `fronteras-dominios.test.ts` 9/9 tras la edición consciente; suite 1.825/1.825.

## D-028 — Checklist de producción del puente como puerta de salida de F5
- **Estado:** VIGENTE (por ejecutar en el despliegue real).
- **Decisión:** `CONTEXTO CRM/06_INTEGRATIONS/CHECKLIST_PRODUCCION_PUENTE.md` (A1-A4 secretos/rotación, B1-B7 cerebro, C1-C7 CRM, D1-D6 datos/operación) es la puerta de salida operativa: cada ítem exige evidencia verificable. La exposición pública queda PROHIBIDA sin autorización expresa (mandato F5 §7); el E2E completo (302) debe correrse en el host de despliegue (≥8 GB).
- **Motivo:** F5 autoriza preparación y validación de producción, no activación; el checklist deja explícito qué falta ejecutar FUERA del sandbox.
- **Evidencia:** documento con estado por ítem y límites declarados de F5.

## D-029 — Contabilidad honesta de checks E2E: total dinámico con evidencia individual (cierre post-F5)
- **Estado:** VERIFIED (vigente).
- **Decisión:** los informes de E2E usan el total EN EJECUCIÓN con evidencia individual por check; el guion 036 tiene 301 puntos `ok()` (302 contando la definición), pero el total real es dinámico (bucles que emiten por iteración y ramas por banderas). «302/302» solo se declara con UNA corrida continua completa en host ≥8 GB (checklist D6). Estado publicado: 270 (F5, corrida B) + 11 (R11, primera ejecución real) = **281 checks con evidencia individual, 0 FAIL acumulado**.
- **Motivo:** no declarar aprobado lo no ejecutado; presentar un total fijo de un total dinámico induce a error de lectura.
- **Evidencia:** `ENTREGA_CIERRE_POSTF5.md` §contabilidad; `scripts/e2e-r11-postf5.mjs` 11/11; `05_TESTS/TEST_INDEX.md` §CIERRE POST-F5.

## D-030 — Identidad de marca única: CRM WhatsPower
- **Estado:** VERIFIED (vigente).
- **Decisión:** renombrado completo de la marca del producto a **CRM WhatsPower** en toda la superficie del repositorio (383 archivos + renombres de ruta vía `git mv`): UI (marca por defecto `WhatsPower`, temas, favicon, `sw.js`), paquetes pnpm (raíz `crm-whatspower`, scope `@whatspower/*` y lockfile), variables de entorno (`WHATSPOWER_API_KEY`, `CRM_WHATSPOWER_VERSION`), cabeceras del contrato CRM del puente (`x-whatspower-signature`, `x-whatspower-dispatch-id`, `x-whatspower-organization`, `x-whatspower-event`, arnés `cerebro-falso` y E2E incluidos), MCP (servidor `crm-whatspower`, herramienta `configurar_whatspower`, realm `whatspower`), infra (imagen `ghcr.io/albra8/crm-whatspower` — se normaliza el typo heredado `crm-whatpower` —, DB/volúmenes `crm-whatspower-db`/`whatspower_*`, bucket `whatspower`), specs (`001-whatspower-core`), plugin Claude (`plugin/whatspower` + skill `configurar-whatspower`) y toda la documentación (README, ENTREGA, specs, CONTEXTO CRM). Correspondencia aplicada en todas las variantes de caja y composición del nombre anterior: identificadores y slugs en minúscula (`whatspower`, `crm-whatspower`, `whatspower.app`, `crm-whatspower-db`, `@whatspower/*`, correo E2E `@whatspower.test`), marca en CamelCase (`WhatsPower`) y constantes/env en MAYÚSCULAS (`WHATSPOWER_API_KEY`, `CRM_WHATSPOWER_VERSION`).
- **Motivo:** orden del propietario (2026-11-28): el proyecto se llama CRM WhatsPower y el nombre anterior ya no existe; una sola identidad evita enredos y confusiones entre los repositorios del ecosistema.
- **No cambia:** el protocolo del cerebro real (AGENTE-GENERAL usa `x-albra-metadata`; las cabeceras renombradas son del contrato CRM-side, actualizadas junto con su arnés y sus E2E), los contratos funcionales, las rutas de negocio, los estados publicados (`ff691d9` CRM / `7f6e908` cerebro) ni el historial git (sin rewrite; renombres con `git mv`). El trazo visual de marca se conserva (el nombre es lo que cambia; `isWhatsPowerName` compara «whatspower»).
- **Evidencia:** verificación del nombre anterior: 0 coincidencias en el árbol rastreado post-renombrado; los `.json` rastreados reparsean (incl. `openapi.json` de docs y api-v1); sesión `08_SESSIONS/SESSION_2026-11-28-c_REBRAND_CRM_WHATSPOWER.md`.

## D-031 — Acceso al demo sin registro: `DEMO_MODE` + `/api/demo/sesion`
- **Estado:** VERIFIED (vigente).
- **Decisión:** interruptor opcional `DEMO_MODE` (mismo patrón que `AGENDA`/`ATRIBUCION`/`API_V1`: el código viaja en main y la variable de despliegue decide si existe). Encendido, el login muestra «Entrar al demo»: `POST /api/demo/sesion` garantiza cuenta demo (`demo@whatspower.test`, contraseña fija SOLO server-side) y organización demo aislada (`slug: demo`, con semillas de pipeline y perfil de agente idénticas a un negocio nuevo), inicia sesión vía `auth.api.signInEmail({ asResponse: true })` y devuelve las cookies. Rate limit propio con la misma política de login/registro (FR-062, llave `/demo/sesion:<ip>` separada). Apagado: la ruta responde 404 mudo y el botón no se pinta.
- **Motivo:** pedido del propietario (2026-11-28): «ponle un botón para poder iniciar sin registro». El registro público sigue cerrado (FR-060): el demo NO abre registro, entra a una organización aislada por RLS que no toca los datos del negocio real.
- **Frontera:** el vigía de fronteras se actualizó a propósito: conteo de rutas API del núcleo 142 → 143 (comentario en `fronteras-dominios.test.ts`, estilo D-027). El grafo NO cambia: `HORAS_REACTIVACION_NUEVAS` se reexporta desde `on-signup.ts` y el demo toma la constante por ahí, evitando una segunda arista `identity->conversations`. La cuenta demo atraviesa `runInternalSignup` (bypass interno ya existente) PERO se rechaza en instancia virgen (409 `ErrorInstanciaSinInicializar`): en una instalación nueva el demo jamás roba la primera organización al propietario real.
- **Evidencia:** `tests/unit/demo-sesion.test.ts` 23/23; `fronteras-dominios.test.ts` 9/9; typecheck limpio; suite apps/web 1.748/1.752 (los 4 restantes son los de `sse-backplane`, que exigen PostgreSQL real y no corren en sandbox).

## D-032 — El demo entra también en instancia virgen: la organización demo no decide el arranque
- **Estado:** VERIFIED (vigente). Sustituye la frontera «409 en instancia virgen» de D-031 (que queda como histórico).
- **Decisión:** `POST /api/demo/sesion` funciona desde la PRIMERA visita, sin registro previo del propietario. Tres piezas:
  1. **Alta sin arranque**: la cuenta demo se crea vía `auth.api.signUpEmail` envuelta en `runWithoutOnboarding` + `runInternalSignup` (`lib/auth/index.ts`, mismo patrón AsyncLocalStorage en globalThis que el bypass de registro): el hook `user.create.after` (ahora `alCrearUsuario`, exportado para poder probarlo) NO dispara `onUserCreated`, así que el demo jamás queda como dueño de la primera organización.
  2. **La org demo no decide el arranque**: `contarOrganizacionesReales` (nueva, en `lib/db/instancia.ts`) cuenta organizaciones con `slug <> 'demo'` y la usan `onUserCreated` (dentro del tx del advisory lock 874201) e `isPublicSignupAllowed` (FR-060): el propietario real conserva su primer registro y el registro público sigue abierto hasta que exista SU organización. «demo» es slug reservado.
  3. **La org demo no es la de la instancia**: `resolveInstanceOrg` (bot/API), y las ramas sin sesión de branding y apariencia, filtran `slug <> 'demo'` — en una instalación donde solo se entró al demo, el bot/OAuth quedan sin organización (los consumidores ya tratan el null, y null no se cachea) y el login muestra marca/tema de fábrica.
- **Motivo:** pedido del propietario (2026-11-28): «al parecer es obligatorio hacer registro, podemos saltar eso para seguir el proceso normal?». El diseño D-031 bloqueaba el demo en una instalación nueva para proteger la primera organización; con el arranque suprimido esa protección se logra sin bloquear la entrada.
- **Frontera:** el grafo congelado del vigía NO cambia: la regla vive en `lib/db/instancia.ts` porque la consumen tres dominios (identity, agents, platform) y los imports por `lib/` no son aristas del grafo (`fronteras-dominios.test.ts` solo mapea `src/server`). La ruta `/api/demo/sesion` ya contaba en el 143 (D-031).
- **Evidencia:** `tests/unit/alta-demo-sin-arranque.test.ts` 4/4 (hook suprimido, sin fugas de contexto); `tests/unit/demo-sesion.test.ts` 23/23 (incl. instancia virgen → 200 con cuenta+org+semillas); `tests/unit/registration.test.ts` 5/5 (solo la org demo → registro abierto); typecheck limpio; suite apps/web 1.753/1.757 (los 4 restantes son los ambientales de `sse-backplane`, que exigen PostgreSQL real).

## D-033 — Acceso de PRUEBA sin registro: el proceso real de principio a fin (sustituye el demo aislado de D-031/D-032)
- **Estado:** VERIFIED (vigente). TEMPORAL por diseño: es una puerta de pruebas que el propietario quitará («para pruebas no más»).
- **Decisión:** con `PRUEBA_MODE=on` (legacy `DEMO_MODE=on`, mismo efecto: despliegues vivos no cambian nada), el login muestra «Entrar sin registro» → `POST /api/prueba/sesion`:
  1. **Alta por el camino REAL**: en una instancia virgen crea la cuenta propietaria (`prueba@whatspower.test`, contraseña fija SOLO server-side) vía `auth.api.signUpEmail` dentro de `runInternalSignup`, SIN suprimir el hook: `onUserCreated` crea la organización de la instancia (`slug: principal`), siembra pipeline/perfil y la guía de inicio sale como a cualquier propietario. NO hay organización demo ni datos de ejemplo: lo configurado durante la prueba queda en la organización real (aclaración del propietario: «no es pasar directo al dashboard sino que me permita seguir el proceso sin registro»).
  2. **Solo instancia virgen**: si `contarOrganizacionesReales > 0` y no existe la cuenta de prueba → 409 `ya_inicializada` sin crear nada (nadie entra a la organización de otro). Con la cuenta de prueba ya creada el botón es REENTRADA (solo `signInEmail`, idempotente, seguro aunque la instancia esté inicializada).
  3. **Se renombra el mecanismo**: módulo `identity/auth/demo.ts` → `prueba.ts`, ruta `/api/demo/sesion` → `/api/prueba/sesion` (el conteo del vigía sigue 143), botón «Entrar al demo» → «Entrar sin registro». La maquinaria de supresión del hook de D-032 (`runWithoutOnboarding`/`alCrearUsuario`) se elimina: nada la usa. El filtro de organizaciones demo (`contarOrganizacionesReales`, D-032) SE CONSERVA: las instalaciones que llegaron a crear la org demo entre D-032 y D-033 siguen contando como vírgenes y pueden bootstrappear la organización real.
  4. **Salida**: al quitar la bandera, la instancia queda inicializada tal cual; para dejarla con una cuenta propia se reinicia la BD y se registra el propietario, o se actualiza el correo/contraseña de la cuenta de prueba en la BD.
- **Motivo:** aclaración del propietario (2026-11-28): el demo de D-031/D-032 llevaba a una organización aparte con datos de ejemplo; lo que se necesita es recorrer el PROCESO NORMAL (organización, guía, configuración) sin registrarse, y quitar la puerta después.
- **Frontera:** el grafo congelado NO cambia (la regla de conteo sigue en `lib/db/instancia.ts`; `identity->conversations` queda en 1 con el import directo de `on-signup.ts`, ya que desaparece el reexport que solo consumía el demo). Conteo de rutas 143 (renombrada, no nueva).
- **Evidencia:** `tests/unit/prueba-sesion.test.ts` (bandera+legacy, 404 mudo, 429 con llave propia, virgen→alta real+sesión, ya inicializada→409 sin tocar nada, reentrada solo sign-in, carrera benigna); `fronteras-dominios.test.ts` 9/9; typecheck limpio; suite apps/web completa con solo los 4 fallos ambientales de `sse-backplane` (PostgreSQL real).

## D-034 — Conectar por QR: transporte no oficial confinado en `services/qr-bridge` (opcional)
- **Estado:** VERIFIED (vigente). Opción de configuración formal (spec 080), NO un modo de prueba.
- **Decisión:** el número de WhatsApp se conecta de DOS maneras en Ajustes → WhatsApp: la oficial de Meta (manual + Embedded Signup, 066) y la nueva «Conectar por QR» (protocolo de WhatsApp Web). El transporte QR vive en un servicio aparte y opcional (`services/qr-bridge`, puerto 3002) con sesiones por organización; la app solo habla con él por HTTP firmado con HMAC (mismo contrato del agent-gateway: X-Signature = HMAC-SHA256(cuerpo+timestamp), ±300 s). Con `WA_QR_BRIDGE_URL` + `WA_QR_BRIDGE_SECRET` aparece la tarjeta y la superficie existe; sin ellas todo responde 404 mudo (patrón 066) y el CRM no cambia. En el envío, la vía oficial de Meta SIEMPRE tiene prioridad: QR solo se usa sin credenciales de Meta; una conexión Meta `reconnect_required` no se cruza a QR. La ventana de 24 h y las plantillas son política de la Cloud API: por QR el texto libre vale a cualquier hora (no hay plantillas en el protocolo de WhatsApp Web). La ingesta QR reutiliza TODA la tubería oficial (047 persist-before-ACK con nueva fuente `whatsapp_qr`, 003 identidad, 072 reacciones, 039 citas, 008 echo manual del teléfono, acuses, despacho al cerebro 036, sandbox); los adjuntos llegan con `data_b64` (bytes ya bajados por el puente) en vez de id de Graph.
- **Motivo:** pedido del propietario (2026-11-29): la conexión por QR estaba en el plan de implementación y en el sistema no existía ningún QR (el «modo de prueba» real era el mock interno `WA_MOCK_ENABLED`, spec 001); pidió tenerla «como opción de configuración o algo como conectar por qr», no como modo de prueba, y subirla al repo.
- **Licencia (riesgo L3, MATRIZ_LICENCIAS):** una conexión QR real requiere Baileys/libsignal (GPL-3.0). Se replica la higiene GPL que la auditoría F1 destacó como «correcta y digna de replicar» (la de CRM-WHATSAPP): Baileys NO es dependencia de ningún package.json del monorepo; `install.mjs` lo descarga a demanda a `services/qr-bridge/vendor/` (git-ignored, fuera del árbol y de la distribución); el puente corre como proceso propio. `THIRD_PARTY_NOTICES.md` §4 documenta la excepción confinada y el papel del operador al ejecutarla.
- **Frontera:** el vigía de fronteras se actualizó a propósito (fronteras-dominios.test.ts): `channels->conversations` 9 → 10 (la ingesta QR reutiliza la tubería de conversations, dirección ya documentada), arista NUEVA `channels->attribution` = 1 (el anuncio de origen, 016, como ya lo hace la ingesta oficial; par bidireccional 12 → 13), conteo de rutas API 143 → 145 (`/api/settings/whatsapp/qr` + `/api/webhooks/wa-qr`, ambas 404 mudo sin el puente). Sin ciclos nuevos de archivos (verificación real 9/9 del vigía).
- **Datos:** migración aditiva `0034_conectar_por_qr` (tabla `qr_connection`: org única, phone, push_name, status; la sesión cifrada vive SOLO en el puente, nunca en la BD). La fuente `webhook_event.fuente` gana `whatsapp_qr` (solo tipo TS; columna text).
- **Evidencia:** tests nuevos `qr-bridge-firma` 6/6 (firma, ventana ±300 s, configuración), `qr-ingest` 9/9 (adjuntos con bytes, estados, reacción, echo, descartes), `qr-send` 6/6 (QR por puente, prioridad Meta, ventana solo-oficial, not_connected, puente caído); vigía 9/9; typecheck y lint limpios. Pendiente honesto: verificación con sesión real (escaneo + ida y vuelta de mensajes) en el despliegue del propietario — el sandbox no tiene número ni red al teléfono.

## D-035 — Estrategia intercambiable de resolución de organización (ChatX, PENDIENTES.md §1)
- **Estado:** VERIFIED (vigente). Cierra el pendiente 1 de PENDIENTES.md.
- **Decisión:** la resolución de la organización de API v1 (`/api/v1/*`), `/api/bot/*` y el OAuth del MCP deja de ser una función fija en `agents/bot/auth.ts` y pasa a una ESTRATEGIA intercambiable en el dominio `organizations` (`src/server/organizations/resolucion-org.ts`), elegida con `ORG_RESOLUCION`:
  1. **`instancia` (default): byte a byte el comportamiento de siempre** — `resolveInstanceOrg()`, la organización principal no-demo más antigua (`ORDER BY created_at, id`), cacheada, con su aviso en consola y en el doctor si hay más de una. La petición y las opciones del resolutor se IGNORAN (congelado por pruebas de regresión).
  2. **`llave`: la credencial porta su organización.** En `/api/v1/*` la llave/token ya autenticado porta la suya (`orgDeLlave`; el pin contra la instancia desaparece porque la comparación `orgResuelta === llave.organizationId` solo pasa con la propia); en `/api/bot/*` valen llaves por organización `BOT_API_KEY_<ORG>` (comparación en tiempo constante; el mismo valor en dos organizaciones → null y aviso, nunca al azar) y la llave global `BOT_API_KEY` sigue valiendo para la principal (compat); en `/api/oauth/*` el cliente OAuth del consentimiento porta la suya. Fail-closed: credencial desconocida → null.
  3. **`sesion`: la sesión o el consentimiento porta su organización.** En `/api/oauth/*` el cliente OAuth o la sesión del que autoriza; en el resto, la sesión Better Auth y su membresía (`resolveActiveOrganizationId`, identity). Las superficies de máquina sin sesión responden `no_org`/401 — el operador de máquinas usa `llave`. Fail-closed: sin sesión → null.
  Un valor de `ORG_RESOLUCION` desconocido NO activa nada: avisa una vez y se queda en `instancia` (el modo más conservador).
- **Motivo:** pendiente 1 de PENDIENTES.md: soportar múltiples organizaciones en una misma instancia (ChatX) por llave de API o por sesión/consentimiento OAuth sin alterar el modo de instalación única.
- **Frontera (grafo congelado revisado a propósito en `fronteras-dominios.test.ts`):** `agents->organizations` 2→3 (`auth.ts` consume el modo y reexporta `resolveInstanceOrg` para no romper a quien la importaba), NUEVA `organizations->identity` = 1 (membresía de la sesión), `integrations->agents` 2→0 (handler y puerta dejan de clavar la instancia), NUEVA `integrations->organizations` = 2, `platform->organizations` 1→2 (el doctor informa el modo activo). `organizations->agents` queda en 1 (onboarding). Sin ciclos nuevos (vigía 9/9).
- **Evidencia:** `tests/unit/resolucion-org.test.ts` (23 pruebas: modo default/parse/desconocido; regresión exacta del modo instancia — aviso, caché, null sin cachear, req/opciones ignoradas; cadenas fail-closed de llave y sesión; llave repetida en dos orgs; autenticación de /api/bot/* consciente del modo), `instance-org.test.ts` 2/2 intacto, `api-v1.test.ts` 20/20, bot-* 38/38, vigía 9/9; suite apps/web 1.829/1.833 (solo los 4 ambientales de `sse-backplane`, que exigen PostgreSQL real); typecheck y lint limpios. Los 15 archivos del pendiente (auth.ts + handler.ts + puerta.ts + 12 rutas bot) usan el resolutor; las 4 rutas `/api/oauth/*` pasan `req`/`client_id` a `negocioOAuth(req, clientId)` sin cambiar el orden de sus respuestas (404 antes que 400 en modo default).

## D-036 — Campos personalizados por organización (PARTE A.3; el equivalente de los custom fields de CRM-ALBRA)
- **Estado:** VERIFIED (vigente). Capacidad de base: siempre presente, sin bandera.
- **Decisión:** cada organización define SUS campos sobre `contact` o `lead` (texto, número, fecha, booleano o selección con opciones propias) y sus valores viven aparte:
  - `custom_field` (definición): org + entidad + clave estable `/^[a-z][a-z0-9_]{0,39}$/` (única por org+entidad), etiqueta, tipo, opciones, requerido, posición. Borrarla borra sus valores (cascade).
  - `custom_field_value` (valor): único por (org, campo, entidad), guardado CANÓNICO en texto; `null` = vacío honesto, nunca `""`. Unicidad compuesta por organización a propósito (RLS dinámica D-019 la cubre sin nada especial).
  - API de sesión: `GET/POST /api/settings/custom-fields` + `PATCH/DELETE /api/settings/custom-fields/[id]` (configurar = `canConfigure`, como Ajustes → Equipo) y `GET/PUT /api/contacts/[id]/custom-fields` + `GET/PUT /api/pipeline/leads/[id]/custom-fields` (operar = cualquiera del equipo; PUT es upsert del mapa `{clave: valor|null}` validado por tipo). La definición es de la organización: otra org no ve ni toca nada (scoped en toda query).
  - Auditoría con acciones literales `custom_field.created|updated|deleted|values_updated` — `ACCIONES_AUDIT` queda intacto (está congelado por vigía; las acciones de un módulo no lo mutan, GUIA_EXTENSION.md §1.5).
- **Motivo:** PARTE A.3 del mandato (2026-12-01): campos personalizados por organización equivalentes a los de CRM-ALBRA (D-008: especificaciones sí, código no) para que cada negocio forme su propio formulario sin tocar el esquema del producto.
- **Frontera:** contador de rutas del vigía 145 → 149 (decisión consciente, comentada en `fronteras-dominios.test.ts`); migración aditiva `0036_campos_personalizados.sql` con journal del núcleo (capacidad de BASE, no adaptación); sin aristas nuevas entre dominios (el módulo vive en `crm/` y solo usa lib/); typecheck y lint limpios.
- **Evidencia:** `tests/unit/campos-personalizados.test.ts` 23/23 (validación canónica por tipo, unicidad por organización, fail-closed ante clave ajena/valor inválido/entidad ajena/requerido vacío, upsert con conflicto (org, field, entity), auditoría por escritura, vallado scoped en toda query). El aislamiento REAL de filas lo prueba la batería T1-T15 contra PostgreSQL en CI (mismo criterio del resto del producto); suite apps/web 1.852/1.856 (solo los 4 ambientales de sse-backplane).

## D-037 — Adaptación de EJEMPLO «cotizaciones»: la guía de extensión demostrada (PARTE A.4)
- **Estado:** VERIFIED (vigente). Módulo OPCIONAL (`MODULO_COTIZACIONES=on`); sin la bandera TODO responde 404 mudo.
- **Decisión:** existe una adaptación ejecutable que sigue GUIA_EXTENSION.md AL PIE DE LA LETRA y sirve de plantilla:
  1. **Tablas** en `apps/web/src/lib/adaptaciones/cotizaciones/tablas.ts` (`adapt_cotizacion__cotizacion`, FK a organization/contact importadas del núcleo, unicidad (org, numero), índices org-first). `schema.ts` del núcleo INTACTO.
  2. **Migración** en `apps/web/migraciones-adaptaciones/cotizaciones/0001_cotizacion.sql` con journal propio (`_adaptacion_cotizaciones_migraciones`) aplicada por el runner genérico `scripts/adaptacion-migrate.mjs` (idempotente, transaccional por archivo, vallado: rechaza SQL no-aditivo fuera del prefijo adapt_). Carpeta `drizzle/` del núcleo INTACTA → un `git pull` del núcleo nunca choca. Tras aplicar, re-ejecutar `infra/sql/003_rls_policies.sql` (RLS dinámica D-019 cubre la tabla sin tocar políticas).
  3. **Rutas** `GET/POST /api/adaptaciones/cotizaciones` y `GET/PATCH/DELETE /api/adaptaciones/cotizaciones/[id]` con 404 mudo sin bandera (patrón 066) y sesión de la Bandeja para operar. La ÚNICA línea del núcleo tocada: el contador del vigía 149 → 151 (decisión consciente, comentada).
  4. **Pantalla** `(app)/adaptaciones/cotizaciones/page.tsx` + componente en `components/adaptaciones/cotizaciones/`; accesible por URL, sin tocar `lib/nav.ts` (la entrada de la barra lateral es la integración opcional de la guía §0.2).
  5. **Auditoría** con acciones PROPIAS del módulo `adaptacion.cotizacion.created|updated|deleted` — `ACCIONES_AUDIT` del núcleo intacto (congelado por vigía).
  6. **Servicio** con `scoped()` en toda query, máquina de estados simple (borrador→enviada→aceptada/rechazada, terminales sin salida → 422 ante transición ilegal), número único POR organización con 409 honesto, monto en centavos (convención del núcleo) e id propio del módulo (`cotq_…`) sin tocar `ids.ts`.
- **Motivo:** PARTE A.4 del mandato (2026-12-01): una adaptación de ejemplo que demuestre que la guía funciona, sin duplicar capacidades ni tocar el núcleo.
- **Frontera:** contador del vigía 149→151; sin aristas nuevas entre dominios (el módulo vive en `lib/adaptaciones/`, fuera del grafo, y solo consume `@/lib/*`); `next build` real en verde (la validación de exports de rutas de Next 15 pasa).
- **Evidencia:** `tests/unit/adaptacion-cotizaciones.test.ts` 16/16 (bandera 066, vallado de org en toda query, 404 ante contacto ajeno, 409 de número por organización, máquina de estados 422, auditoría propia, tabla con prefijo y org-first, vallado del runner de migraciones); vigía 9/9; suite apps/web 1.868/1.872 (solo los 4 ambientales de sse-backplane); typecheck, lint y build limpios.

## D-038 — Propiedad única de capacidades en el producto de 3 niveles (PARTE B) — ADR-001
- **Estado:** **APROBADA (2026-12-01) con las enmiendas de la revisión A-012 §10 — ver D-039.** El ADR quedó APROBADO con sus enmiendas incorporadas; la ejecución de las fases B1-B4 se ordena de forma expresa fase a fase, y la Parte C (adaptador CrmPort, Fase B2) conserva su aprobación separada según §5 del ADR.
- **Propuesta:** una sola dueña por capacidad — consentimiento/bajas/no contactar, control de la conversación y transporte/topes duros → CRM; política de ritmo/horarios/fatiga → 2B; campañas → 2B; guiones fijos → 2A; IA conversacional → el agente del CRM (el nodo de IA de 2A lo invoca por `/api/bot/llm` y pierde su proveedor propio); configuración → CRM. Para cada capacidad el ADR lista tablas/archivos duplicados HOY, quién consume, plan de migración y qué se borrará al final, con lo que queda duplicado A PROPÓSITO marcado como defensa en profundidad (guard `ALLOW_REAL_DISPATCH`, clasificación local SENT/UNCERTAIN, cachés fail-closed ≤ 60 s, anti-replay por puerta). Fail-closed inviolable: si el CRM no responde, 2A y 2B no envían.
- **Validado contra el código:** este repo leído y verificado hoy (el CRM NO tiene consentimiento/supresión todavía — se construye en la Fase B1; el transporte ya es del CRM: `channels/whatsapp/credentials.ts`, `conversations/inbox/send.ts` con ventana 24 h, `agents/bot/llm` proxy de IA, `agents/dispatch/` HITL, QR en `channels/qr`). 2A/2B según la auditoría F1 §3.4/§3.5 (a re-verificar en sus repos al ejecutar cada fase).
- **Esqueletos cancelados YA (orden expresa del mandato):** `services/flows` y `services/campaigns` (creados como esqueletos de contrato en F4). Los sustituye: el motor de flujos vive en el producto 2A (WHATSPOWER), el de campañas en el 2B (WHATSPOWER-ULTRA); el contrato compartido sigue en `packages/contracts` (nivel más bajo, D-013) y el puente firmado probado es `services/agent-gateway`. Verificado: ningún paquete importaba `@whatspower/flows` ni `@whatspower/campaigns`. El vigía de satélites queda en `agent-gateway` y el árbol del README se actualiza.
- **Superación parcial (a registrar como definitiva al aprobar):** D-009 (el motor de campañas NO se reconstruye en este repo) y la lectura de D-010 que ubicaba el motor de flujos como servicio de este repo.
- **Evidencia del cierre de esqueletos:** `fronteras-dominios.test.ts` 9/9; `packages/contracts` 49/49; `services/agent-gateway` 11/11 (+8 ambientales skip); suite apps/web 1.868/1.872 (solo los 4 de sse-backplane, PostgreSQL real); typecheck limpio.

## D-039 — Aprobación del ADR-001 con las enmiendas de la revisión A-012 (PARTE B)
- **Estado:** VERIFIED (vigente). Cierra el ciclo «entregar → auditar → aprobar» del ADR-001.
- **Decisión:** el propietario APRUEBA el ADR-001 (2026-12-01) «con las enmiendas» de la revisión técnica A-012 (`04_AUDITS/AUDIT_ADR001_REVISION_TECNICA.md` §10; el cierre del informe ofrecía «aprobar / aprobar con las enmiendas de la §10 / corregir el alcance» y se eligió la segunda). Las OCHO enmiendas quedan incorporadas al texto del ADR, con la traza E-1..E-8 en su §7: inventario de duplicados corregido con H-01/H-02; fail-closed reformulado como propiedad NUEVA de la Parte C con prohibición explícita de `WHATSPOWER_ENABLED=false` para campañas de origen CRM (H-04/H-07); idempotencia local de 2A (`daemon_send_idempotency`) añadida a la defensa en profundidad; desglose de topes de H-09; receptor de los contratos huérfanos NOMBRADO (superficie `/api/bot/*` + API v1 de la Fase B1, consumida vía `CrmPort` en B2 — no se recrean los endpoints de la era CRM-ALBRA, H-03); hallazgo de licencias H-08 registrado; higiene H-06 autorizada y ejecutada; riesgo de transición H-05 documentado con el criterio de paridad intacto.
- **Premisa legal actualizada (H-08):** WHATSPOWER (2A) y WHATSPOWER-ULTRA (2B) son MIT («Copyright (c) 2026 ALBRA», commits `license:` — verificado en A-012 contra los clones `6a13578`/`4abc7d1`). Los hallazgos F-003/L2 quedan SUPERADOS: el plan B3/B4 puede PORTAR código con atribución en `THIRD_PARTY_NOTICES` en vez de reconstruirlo clean-room. `MATRIZ_LICENCIAS.md` actualizada en esta misma entrega. CRM-ALBRA sigue congelado y sin licencia (D-008 sin cambios).
- **Superaciones definitivas (anunciadas en la fila «Supera a» del ADR):** D-009 (el motor de campañas NO se reconstruye en este repo — vive en 2B) y la lectura de D-010 que ubicaba el motor de flujos como servicio de este repo (vive en 2A).
- **Límites de esta aprobación:** aprueba la DECISIÓN y su plan (§5 del ADR); NO ejecuta ninguna fase. B1 (base de consentimiento/supresión/locks en el CRM), B3 y B4 requieren orden expresa del propietario para ejecutarse; B2/Parte C (`CrmPort`) conserva SU APROBACIÓN SEPARADA según §5. Los pendientes de verificación P-1..P-5 de A-012 §11 siguen abiertos.
- **Evidencia:** ADR `01_DECISIONS/ADR-001_PROPIEDAD_UNICA.md` (estado APROBADA + §7 con la traza E-1..E-8); A-012 COMPLETADA con suites en verde (2A 304/304, 2B 239/239, contracts 49/49, agent-gateway 11+8 skip, fronteras 9/9); `pnpm-lock.yaml` sin los importers obsoletos de `services/flows`/`services/campaigns` (E-7/H-06); `AUDIT_INDEX.md` A-012 y `MATRIZ_LICENCIAS.md` actualizados.

## D-040 — Ejecución de la Fase B1: base lista del dueño único (ADR-001 §5)
- **Estado:** VERIFIED (vigente). Ejecuta la Fase B1 del plan APROBADO en D-039, con orden expresa del propietario («Fase B1 ya», ritmo continuo) del 2026-12-01.
- **Decisión:** el CRM queda como dueño ÚNICO operativo de consentimiento/bajas/«no contactar» y de los candados de conversación, con la superficie que 2A/2B consumirán desde la Fase B2 vía `CrmPort`:
  1. **Tablas (migración aditiva `0037_consentimiento_supresion_candados.sql`):** `contact_consent` (última decisión por org+canal+contacto, con fuente/nota/registradoPor), `contact_suppression` (motivo baja|queja|supresion|error), `conversation_lock` (lease con `holder`+`lease_until`, FK a conversation cascade). Unicidades compuestas por organización, índices org-first, GRANT DML a `app_runtime`. El snapshot 0037 queda completo (corrige el desfase de snapshots de 0035/0036, escritas a mano) para que futuras generaciones salgan limpias.
  2. **Semántica fail-closed congelada por pruebas:** silencio ≠ consentimiento (`contactable = consentido===true && !suprimido`); si la BD no responde, la consulta contesta 503 con `contactable:false` — jamás un «sí» optimista. Candado: adquisición en UNA sentencia atómica (`ON CONFLICT … WHERE lease_until <= now() OR holder = EXCLUDED.holder`), expirado = libre (la expiración ES el apagado — E-2/H-04), liberar solo el holder vivo, TTL 5..3600 s (default 300).
  3. **Superficie (6 rutas, todas con `resolveOrganizacion` D-035):** `/api/bot/{consentimiento,supresion,lock}` (cerebros y CrmPort desde B2) y `/api/v1/{consentimiento,supresion,lock}` (llaves; read/operate). Contratos OpenAPI actualizados (bot 13→16, v1 25→28) bajo el vigía.
  4. **Audit trail:** `contact.consent_updated` / `contact.suppressed` / `contact.unsuppressed` (ACCIONES_AUDIT 7→10). Los candados NO auditan: alta frecuencia operativa (documentado en `audit.ts`).
  5. **Doctor:** nueva sección «Consentimiento y candados (B1)» — tablas presentes (FAIL con arreglo si faltan), conteos y superficie informada.
- **Frontera (decisión consciente, vigías actualizados con cita a D-039/D-040):** rutas del núcleo 151→157; SIN dominio nuevo (consentimiento vive en `crm/`, candados en `conversations/`); grafo de imports entre dominios SIN aristas nuevas; `packages/contracts` y `services/agent-gateway` intactos; RLS sin editar ninguna política (003 dinámica cubre las 3 nuevas).
- **Evidencia (PostgreSQL 16.4 real):** migraciones 38/38 aplicadas (`OK 0037… (16 sentencias)`); RLS dinámica `44 tablas aisladas` (3 nuevas con `tenant_isolation` FORCE); batería multi-tenant **26/26 exit=0**; arnés B1 **28/28 exit=0** (incluida carrera de 8 holders → 1 ganador + 7 fail-closed, y RLS runtime: sin contexto 0 filas / con contexto filas exactas de la org); suite unitaria **156/156 archivos · 1897/1897** (25 pruebas B1 nuevas; con Postgres real también pasan las 4 ambientales de sse-backplane); doctor 12 ✓ · 0 ✗ · 1 aviso (orgs de prueba del arnés). Detalle en `08_SESSIONS/SESSION_2026-12-01_FASE_B1.md`.
- **Límites:** nada de 2A/2B cambió; B2/Parte C conserva SU APROBACIÓN SEPARADA; P-1..P-5 de A-012 §11 siguen abiertos.

## D-041 — Ejecución de la Fase B2 (Parte C): el CrmPort conecta 2A/2B al dueño único (ADR-001 §5)
- **Estado:** VERIFIED (vigente). Ejecuta la Fase B2 del plan APROBADO en D-039, con orden expresa del propietario («Continua», ritmo «continuo seguido» confirmado al aprobar B1) del 2026-12-01.
- **Decisión:** 2A y 2B consumen el consentimiento, las bajas y los candados del CRM-WHATSPOWER por el puerto `CrmPort`, con DOS adaptadores y corte por entorno (`CRM_PORT_MODE`):
  1. **`albra` (DEFAULT):** las tiendas locales envueltas SIN cambios de comportamiento — congelado por las suites (2A 320/320, 2B 252/252). En 2B el acquire/liberar de candados NO está soportado (2B jamás adquirió locks): fail-closed explícito, jamás un éxito fingido.
  2. **`whatspower-crm`:** HTTP contra las superficies B1 (`/api/bot/{consentimiento,supresion,lock}`) con credencial POR ORGANIZACIÓN (`WHATSPOWER_CRM_BOT_API_KEYS`, una llave jamás sirve a otra org), verificación del eco de organización en cada respuesta (TENANT_UNVERIFIED / TENANT_MISMATCH), UN reintento solo ante fallo de red (todas las operaciones idempotentes) y caché fail-closed de lecturas con TTL acotado 5..60 s — la caché SOLO acota hacia abajo: vencida se re-consulta, el error jamás se cachea, la escritura invalida la llave.
- **Contrato CRM ampliado para el puerto (adición consciente, commit `4a07f36`):** eco de `organizationId` en TODA respuesta 200 (y en el 409 `lock_held`) de las 6 rutas B1, y `GET /lock?contacto=…` como llave alternativa que resuelve la conversación vigente con la regla de `/api/bot/context` (sin conversación → `locked:false` con `conversationId:null`; acquire/release exigen `conversationId` explícito).
- **Wiring env-seleccionado (nada se corta «de golpe», E-8):** router de 2A (baja por palabra clave → CRM + espejo local, una baja jamás se pierde; compuertas leen al dueño con unión conservadora del espejo), runners y panel de 2A (fail-closed → `suppression_unavailable`/`skipped_suppression_unavailable`/503), compliance de 2A/2B escribe PRIMERO en el dueño (503 si no responde — jamás un «sí» que la dueña no conozca), worker y panel de 2B (checks JIT D1/D1.5/D2 al dueño; `SKIPPED_SUPPRESSION_UNAVAILABLE` / `SKIPPED_CONSENT_UNAVAILABLE` / `SKIPPED_LOCK_UNAVAILABLE` / `ABORTED_LOCK_ACTIVE`). El modo `whatspower-crm` NO usa `WHATSPOWER_ENABLED=false` ni el puente 2A (E-2/H-04).
- **Propiedad NUEVA demostrada (E-2/H-07):** «el CRM responde lento / está caído → NO SE ENVÍA» — congelada por pruebas de contrato, de wiring y por el E2E tri-servicio (24/24, SENT=0 con `dispatched_at` null en TODOS los ítems).
- **Cortes diferidos con justificación (no son omisiones):** el candado de 2A queda implementado por el puerto pero su corte es B3 (el ADR §5 fija el borrado de locks locales «al final»); el consentimiento JIT de 2A se enciende en B3 (2A no lo tiene hoy — verificado en A-012 — y su corte exige el sembrado del dueño); export/erasure de compliance siguen sobre el espejo local hasta que el CRM tenga la superficie (pendiente registrado).
- **Correcciones menores incluidas:** `SKIPPED_NO_CONSENT` entra al contrato `CampaignItemStatus` de 2B (se usaba sin estar en la unión — gap preexistente); el server de 2B honra `BROADCAST_DB_PATH` (alineado con el worker); env del puerto documentada en ambos satélites (incluye el `WHATSPOWER_ORG_CREDENTIALS` faltante).
- **Evidencia:** CRM suite 157/157 · 1903/1903, arnés B1 28/28, doctor 0✗; 2A 320/320 + tsc; 2B 252/252 + tsc; E2E tri-servicio **24/24 · exit=0 · SENT=0** (`apps/web/scripts/e2e-triservicio.mjs`). Vigías en verde (rutas 157, dominios 15, grafo sin aristas nuevas). Detalle en `08_SESSIONS/SESSION_2026-12-01_FASE_B2.md`. Commits: CRM `4a07f36`+`4334dbb`, 2A `12e2b10`+`9b2c1a0`+TTL, 2B `f8e9798`+TTL.
- **Límites:** nada se borró de 2A/2B; B3 y B4 requieren orden expresa; P-1..P-5 de A-012 §11 — P-1 (E2E tri-servicio) queda DEMOSTRADO, el resto sigue abierto.

## D-042 — Registro posterior a D-041: corrección de la caché del puerto, S7 del E2E y auditorías A-013/A-014
- **Estado:** VERIFIED (vigente). Cierra el hueco de registro entre D-041 y el cierre de integración B2 (commits de este repo `07dcce2`, `85d9a7d`, `7ec544f`, `2543a46`, `e185063`, `e894396`). Sin esta entrada, cambios de comportamiento y de CI quedaban sin registro decisional.
- **Decisión 1 — la caché del puerto solo acota hacia abajo (enmienda E-9 al ADR-001):** A-013 verificó que la primera implementación de la caché de `whatspower-crm` **en ambos satélites** cacheaba TODO estado verificado, incluido `contactable:true`: una baja registrada en el dueño por otra vía tardaba hasta el TTL en verse — la caché también RETARDABA la prohibición, y el «solo acota hacia abajo» del ADR era falso. Se corrigió en 2A (`0645cbe`) y 2B (`14f81d6`): se cachean solo los estados que BLOQUEAN, el error nunca se cachea y la llave se invalida al escribir; quedó congelado por T-PORT-12/13 y T-PORT-U07/U08. El ADR §1 lleva la precisión y el §7 la enmienda E-9: la invariante se conserva como exigencia, no como descripción de lo entregado en B2.
- **Decisión 2 — la evidencia del fail-closed es el ESTADO, no el contador:** S7 del E2E tri-servicio (CRM caído) exige `SKIPPED_SUPPRESSION_UNAVAILABLE` en 2B y `suppression_unavailable` en 2A **además** de `SENT=0`; `SENT=0` por sí solo lo garantiza `ALLOW_REAL_DISPATCH=false` y no prueba la propiedad (commit `07dcce2`). El arnés pasa de 24 a 32 comprobaciones: donde D-041/PENDIENTES digan «24/24», es la corrida de B2 con la versión anterior del arnés; la evidencia vigente es **32/32**.
- **Decisión 3 — correcciones de integración sin cambio de comportamiento:** validación explícita de canal (`parseCanal`) en el consentimiento, timeout de 15 s en la prueba de medios para CPU de 2 núcleos y `AUD-4` de la batería multi-tenant acotado por organización (no depende de base vacía) — commit `2543a46`; CI con `pnpm install --frozen-lockfile` (commit `e185063`).
- **Decisión 4 — auditorías nuevas:** **A-013** revalida A-012/ADR-001 sobre el código fusionado (H-01..H-12; H-06/H-07/H-08/H-11/H-12 cerrados o demostrados según el caso; H-01..H-05 deferidos a B3/B4 con justificación) y **A-014** analiza commit a commit las ramas no integradas (**26 commits: 18 integrados, 5 cubiertos/superados, 3 descartados**), sin borrar ramas ni tocar `main` en ningún repo.
- **Decisión 5 — colisión de identificadores:** A-013 reutiliza `H-10` (caché) y `P-3` (corrección de caché) con significado distinto al de A-012 (`H-10` informativo de neuromarketing; `P-3` throughput). Regla de lectura: **citar siempre la auditoría de origen junto al identificador** (`H-10` de A-012 ≠ `H-10` de A-013). No se renumeran los documentos ya publicados.
- **Evidencia:** CI de GitHub Actions **en verde sobre `e894396`** (run `46749393194`: typecheck, lint, tests y build); `main` intacto en `09f802b`; PR #1 abierto; `git status` limpio. Detalle en `08_SESSIONS/SESSION_2026-12-01_CIERRE_INTEGRACION_B2_CI.md`.
- **Observación abierta (no bloqueante):** el `doctor` informa **12 ✓ en B1 y 10 ✓ en B2** sin explicación registrada; no es gate de CI, pero queda anotado para que la próxima sesión que toque `doctor/checks.ts` lo aclare (o restituya las dos comprobaciones si desaparecieron por accidente).
- **Límites:** no ejecuta B3 ni B4; no borra espejos; no autoriza exposición pública (D-028 sigue vigente); `main` avanza solo por fast-forward con autorización expresa del propietario.
