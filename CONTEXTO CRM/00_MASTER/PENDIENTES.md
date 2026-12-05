# PENDIENTES — CRM WhatsPower

## 1. Multi-organización para ChatX (sin romper el modo de instalación única) — CERRADO (D-035)

**Estado:** RESUELTO en `apps/web/src/server/organizations/resolucion-org.ts` (estrategia intercambiable `ORG_RESOLUCION=instancia|llave|sesion`, decisión D-035 en `01_DECISIONS/DECISION_LOG.md`).

En el modo actual de **instalación única por cliente** (`ALLOW_SIGNUP=false`), la resolución de organización (`resolveInstanceOrg`, ahora en `organizations/resolucion-org.ts` y reexportada por `agents/bot/auth.ts`) selecciona de forma determinista la organización no-demo más antigua (`ORDER BY created_at, id`) y acota a ella **API v1**, **`/api/bot/*`** y **OAuth del MCP**. Ese modo sigue siendo el DEFAULT y su comportamiento está congelado por pruebas de regresión.

Para **múltiples organizaciones en una misma instancia (ChatX)** ya no hay que tocar los 15 archivos: `resolveOrganizacion()` aplica la estrategia activa —

- **por llave de API** (`ORG_RESOLUCION=llave`): en `/api/v1/*` la llave/token ya autenticado porta su organización; en `/api/bot/*` valen `BOT_API_KEY_<ORG>` (y la llave global sigue valiendo para la principal); en `/api/oauth/*` el cliente OAuth del consentimiento;
- **por sesión/consentimiento** (`ORG_RESOLUCION=sesion`): la sesión Better Auth (membresía) o el cliente OAuth del consentimiento;
- **instancia única** (default, `ORG_RESOLUCION=instancia`): exactamente el comportamiento de siempre.

Los 15 archivos que antes usaban `resolveInstanceOrg` a mano hoy llaman a `resolveOrganizacion()`:

1. `apps/web/src/server/agents/bot/auth.ts` (reexporta; autenticación de bot consciente del modo)
2. `apps/web/src/server/integrations/api-v1/handler.ts`
3. `apps/web/src/server/integrations/oauth/puerta.ts`
4. `apps/web/src/app/api/bot/availability/route.ts`
5. `apps/web/src/app/api/bot/bookings/route.ts`
6. `apps/web/src/app/api/bot/context/route.ts`
7. `apps/web/src/app/api/bot/ficha/route.ts`
8. `apps/web/src/app/api/bot/handoff/route.ts`
9. `apps/web/src/app/api/bot/llm/[...ruta]/route.ts`
10. `apps/web/src/app/api/bot/media/[mediaId]/route.ts`
11. `apps/web/src/app/api/bot/messages/route.ts`
12. `apps/web/src/app/api/bot/profile/route.ts`
13. `apps/web/src/app/api/bot/reset/route.ts`
14. `apps/web/src/app/api/bot/stage/route.ts`
15. `apps/web/src/app/api/bot/typing/route.ts`

Pruebas: `tests/unit/resolucion-org.test.ts` (estrategia) + `tests/unit/instance-org.test.ts` (regresión del default). El doctor (`pnpm doctor`) informa el modo activo en «Organizaciones (instancia)».

## 2. Ejecución del ADR-001 (PARTE B aprobada) — ABIERTO (2026-12-01)

**Estado:** el ADR-001 quedó APROBADO con las enmiendas de la revisión A-012 §10 (D-039). B1 y B2 están EJECUTADAS con orden expresa del propietario (D-040, D-041); B3/B4 esperan orden.

1. **Fase B1 (este repo) — CERRADO (2026-12-01, D-040):** ejecutada con orden expresa («Fase B1 ya»): migración aditiva `0037` (tablas `contact_consent`, `contact_suppression`, `conversation_lock`, RLS dinámica D-019 sin tocar políticas), superficie `/api/bot/{consentimiento,supresion,lock}` + `/api/v1/*` con `resolveOrganizacion` (D-035), fail-closed congelado por pruebas (503 = no enviar; candado por lease atómico), doctor informando la superficie. Nada de 2A/2B cambió. Evidencia: migraciones 38/38, batería 26/26, arnés B1 28/28, suite 1897/1897, doctor 12✓/0✗ — `08_SESSIONS/SESSION_2026-12-01_FASE_B1.md`.
2. **Fase B2 = Parte C (`CrmPort`) — CERRADO (2026-12-01, D-041):** ejecutada con orden expresa («Continua», ritmo continuo). Puerto `CrmPort` con adaptadores `albra` (default, sin cambios de comportamiento) y `whatspower-crm` (HTTP al dueño con eco de organización, un reintento solo por red, caché fail-closed ≤ 60 s) en 2A y 2B; wiring env-seleccionado (`CRM_PORT_MODE`); propiedad nueva E-2/H-07 demostrada: **E2E tri-servicio 24/24 · SENT=0** (`apps/web/scripts/e2e-triservicio.mjs`). Cortes diferidos con justificación: candado de 2A y consentimiento JIT de 2A → B3; export/erasure de compliance sobre el espejo hasta la superficie CRM (ver 6).
3. **Fases B3 (2A) y B4 (2B):** transporte/IA/triggers y el corte completo de las fuentes únicas; los borrados «al final» solo con paridad demostrada (criterio §5 del ADR, intacto). Requieren orden expresa.
4. **Verificaciones abiertas de A-012 §11 (P-1..P-5):** P-1 (E2E tri-servicio) DEMOSTRADO en B2; quedan el lado AGENTE-GENERAL de `/api/bot/*` y `/api/bot/llm`, throughput de `/api/bot/messages` para ritmo de campañas, escala SQLite de 2A/2B en producción, historia completa de los repos externos.
5. **Riesgo de transición vigente hasta B4 (H-05):** los espejos locales conviven con el dueño; la lectura es CRM con unión conservadora (el espejo SOLO acota — demostrado en el E2E S3); cortes solo por fase con paridad demostrada.
6. **Superficie CRM para export/erasure de datos de contacto (compliance Ley 1581):** pendiente de construir antes de los borrados de espejos de B3/B4 (hoy esa vista sigue en los satélites, sobre el espejo local).
7. **Higiene pendiente menor:** al regenerar dependencias en un entorno con pnpm, verificar que el lockfile sigue sin los importers de `services/flows`/`services/campaigns` (E-7 ya ejecutada).

## 8. Aislamiento REAL de la base de datos (RLS efectiva) — ABIERTO (2026-12-01, D-043)

**Estado verificado:** la BD del proyecto tiene **0 de 38** tablas org-scoped con RLS; el rol de la app es **SUPERUSER** y PostgreSQL **ignora la RLS** (incluso con `FORCE`); con el rol de runtime la RLS sí muerde pero la app **no fija `app.current_org`** → 0 filas. Hoy el aislamiento efectivo es **una sola valla**: `scoped()` + AsyncLocalStorage. `pnpm doctor` (sección «Aislamiento de BD (RLS)») reporta el estado exacto de cualquier despliegue.

**Orden obligatorio para cerrarlo** (saltear un paso deja la app ciega, no es un parche aceptable):

1. **Contexto por transacción (código).** Fijar `app.current_org` en cada operación sobre el pool: helper `conTenant(orgId, fn)` que abre `sql.begin`, ejecuta `select set_config('app.current_org', $1, true)` y entrega una instancia de drizzle ligada a esa transacción. Migrar los accesos de cada dominio a ese helper y **prohibir `getDb()` directo en el camino de dominio** con un vigía que escanee `src/` (el patrón ya usado para `lead.stage_id` y el cliente de Meta). Sin este paso, ni el rol runtime ni la RLS son activables.
2. **Rol runtime en el despliegue.** Definir `DATABASE_URL_RUNTIME` → `whatspower_runtime` (005) y comprobar `dbRoleInUse()`.
3. **Aplicar `infra/sql/003_rls_policies.sql`** (idempotente, descubre tablas) y verificar con `pnpm doctor` → debe quedar `✓` con el sondeo «0 filas sin contexto / N con contexto» y **nunca** en aviso «INERTE».

**Criterios de aceptación:** doctor `✓` en ese estado · batería T1-T15 26/26 con la app real (no solo con el arnés) · suite completa en verde sin `set_config` manual en las pruebas · ningún `getDb()` directo en dominios · rollback documentado (volver a `DATABASE_URL` dueño y quitar `003` no es trivial: la política no se borra sola).

**Mientras tanto:** `DATABASE_URL_RUNTIME` debe seguir **SIN definir** (dejarlo la rompe). No aplicar `003` «para probar» en una base con datos: no mejora el aislamiento con el rol actual y complica la vuelta atrás.

## 9. Cableado del ecosistema — cerrado, con tres pendientes menores (2026-12-04, D-048)

**Estado:** el `TENANT_MISMATCH` y el **401** del despacho están cerrados y verificados (`pnpm ecosistema:smoke` **OK, 10 pasos**). Quedan tres cosas pequeñas:

1. **Timeout del `CrmPort` de 2B en dev** (`TIMEOUT_DEFAULT_MS = 2000` en el repo ULTRA): en equipos modestos el CRM responde en 0,5-1,7 s con picos y aparece `CRM_INALCANZABLE` intermitente. **Aplazado por decisión del propietario**; es un cambio en el repo ULTRA (variable de entorno o default más alto en dev), no en este.
2. **Residuo del smoke en la base del proyecto:** ~20 conversaciones de humo (`SMOKE-1..4`, «Humo de Prueba») y un par de etapas `SMOKE_INICIO`/`SMOKE_AVANZAR`. Las credenciales (IA y WhatsApp) y los candados ya se restauran solos. La limpieza de conversaciones se hace por la vía de la app cuando se pida.
3. **PRs del cableado, worker y guards: FUSIONADAS.** `main` integra ya el cableado (PR #6, #7, D-047), el smoke robusto y su limpieza (PR #8, #11), el worker/guards y la guarda E-10 del CRM (PR #9), el arranque en dev con memoria y rutas calientes (PR #13, con el aviso de horario de la #14), la página anti-ban (PR #15) y la documentación del ciclo (PR #10, #12, #17, #18). Lo que sigue abierto es de otros repos: ULTRA #4-#8, #9, #10 y 2A #3, #4 (estado vivo: `gh pr list`).

**Paridad VOCERO (2026-12-05): al día hasta 2.12.2** — 2.12.1 evaluada y descartada (sin defecto local reproducible; PR #16 cerrada sin merge, `47b7238`), 2.12.2 portada (PR #17, §6b 10/10 verificado en la máquina del propietario). Registro completo: `MATRIZ_PARIDAD_VOCERO.md` (línea «Fuente» y sección final «Sincronización con el upstream VOCERO»).

## 10. Worker 2B y guards de reentrada (T1-T4, 2026-12-05, D-049) — CERRADO: todo fusionado

**Estado:** cerrado. Las nueve PR del ciclo están en `main`, con CI en verde en los tres repos:

| Repo | PRs fusionadas | `main` al cierre |
|---|---|---|
| ULTRA | #4 (bucle del worker), #5-#8 (T1-T4), #9 (`CRM_PORT_TIMEOUT_MS`), #10 (docs de la guarda) | `38ffd5d` |
| 2A (`WHATSPOWER`) | #3 (planificador), #4 (guarda E-10 con `/health`) | `e5665b0` |
| CRM | #8, #9, #11, #13 (con #14), #15, #17, #18, #19 | `4736195` |

**Guarda E-10 (para no volver a adivinarlo):** `DESPLIEGUE` acepta exactamente **`standalone`** y **`producto-3-niveles`**; sin fijar, el comportamiento es el histórico byte a byte. `/api/health` de 2A y 2B reporta `despliegue`, `crm_port_mode` y `mode_verified` (la guarda corrió; **no** es una sonda de red).

**Suites medidas en el PC al cierre:** ULTRA **460/460** (0 omitidas, 0 canceladas, 0 `todo`), 2A **389/389** (ídem), CRM **1951 pasan · 4 omitidas · 1 fallo de entorno**. Las 4 omitidas son `sse-backplane.test.ts`, gated por `skipIf(!process.env.DATABASE_URL)`: se omiten cuando el proceso de pruebas no trae `DATABASE_URL`, no porque estén rotas. El único fallo (`instance-org.test.ts`, hook de 10 s) pasa solo al repetirlo: es lentitud de la BD bajo carga, no un defecto.

**Lo único pendiente:** el verde del smoke **dentro de la ventana de envío** (8-18 America/Bogota; fuera de ella la campaña queda `PAUSED_OFF_HOURS` y el paso 7 no es verificable) y los tres pendientes menores de §9. **No se tocó** el acceso de prueba `PRUEBA_MODE`.

