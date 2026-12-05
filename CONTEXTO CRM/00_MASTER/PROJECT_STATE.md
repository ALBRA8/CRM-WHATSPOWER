# PROJECT STATE — CRM WhatsPower

**Estado unificado:** FASE 4 COMPLETADA (S4.1-S4.4) + F5 ENTREGADA + CIERRE OPERATIVO POST-F5 ENTREGADO (sin activación pública: pendiente de aprobación expresa del propietario) + **PARTE B APROBADA (D-039) · FASE B1 EJECUTADA (D-040) · FASE B2 / PARTE C EJECUTADA (D-041): el CrmPort conecta 2A/2B al dueño único con E2E tri-servicio 32/32 SENT=0 (24/24 en la corrida de B2, con la versión del arnés sin S7); B3/B4 a la espera de orden expresa**. + **AGENT-RUNTIME INCORPORADO (2026-12-04): el gemelo Node de AGENTE-GENERAL (`e707092`, MIT) vive como `services/agent-runtime` — el único cerebro con `AGENT_API_KEY` timing-safe, LLM exclusivo por el proxy del CRM y el ecosistema completo arrancando con 5 servicios saludables (CRM/QR/2A/2B/agent-runtime); suite del paquete 723/723 y workspace `-r` en verde**.
**Última actualización:** 2026-12-05 (worker 2B, guards de reentrada y guarda E-10 — T1-T4 del propietario verificadas y documentadas: PRs ULTRA #4-#8, CRM #8/#9 y **2A #3/#4** abiertas con CI verde (9 en total), suite 2B 456/456 en la pila integrada; detalles en `08_SESSIONS/SESSION_2026-12-05_WORKER_2B_GUARDAS_T1_T4.md`; la sesión del cableado 2026-12-04 cerró el 401 y el `TENANT_MISMATCH` — `SESSION_2026-12-04_CABLEADO_Y_SMOKE.md`)
**Fuente:** ejecución real en sandbox de construcción + documentos rectores de F0-F3.

## Estado por fase

| Fase | Estado | Evidencia |
|---|---|---|
| F0 Documentación obligatoria | COMPLETADA | 8 documentos rectores en `CONTEXTO CRM/` |
| F1 Auditoría técnica y legal | COMPLETADA | `04_AUDITS/REPOSITORIOS_AUDITORIA.md` (6/6 repos clonados y auditados) |
| F2 Matriz de paridad | COMPLETADA | `00_MASTER/MATRIZ_PARIDAD_VOCERO.md` (156/156 mapeadas) |
| F3 Arquitectura y modelo | COMPLETADA | `00_MASTER/ARQUITECTURA_MAESTRA_CRM.md`, `00_MASTER/MODELO_MULTI_TENANT.md`, `06_INTEGRATIONS/CONTRATOS_INTEGRACION.md` |
| F4 Base funcional y modularización | **COMPLETADA (S4.1-S4.4)** | sesiones 2026-11-27; `ENTREGA_S4_3.md`, `ENTREGA_S4_4.md` (R-AG-1 + T9 cerrados, PR #77 merged `7f6e908`) |
| F5 Preparación producción | **ENTREGADA 2026-11-28 — sin exposición pública** | `ENTREGA_F5.md`: rol runtime verificado 24/24 (D-025), backplane SSE 6/6 (D-024, A1 cerrado), backups+restauración 5/5 y persistencia/crash PASS (D-026), checklist del puente (D-028), secretos (infra/SECRETOS.md), observabilidad; suite 1.825/1.825, batería 26/26, cerebro 821 |
| Cierre operativo post-F5 | **ENTREGADO 2026-11-28 — informe para aprobación expresa** | `ENTREGA_CIERRE_POSTF5.md` + commit `dc7d153`: R11 primera ejecución real 11/11 (ráfaga 700 sin OOM); controles del puente frescos (runtime 24/24, SSE 6/6, respaldo→restauración 5/5, persistencia/crash PASS, adaptador↔cerebro real `7f6e908` 19/19); contabilidad honesta: 270+11 = 281 checks con evidencia individual, 0 FAIL; estados publicados conservados (`ff691d9`/`7f6e908`) |
| Rebrand CRM WhatsPower | **COMPLETADO 2026-11-28** | D-030: renombrado completo (383 archivos + 4 rutas vía `git mv`); verificación del nombre anterior: 0 coincidencias en el árbol rastreado; sin reescritura de historial; cerebro `7f6e908` intacto; sesión `SESSION_2026-11-28-c_REBRAND_CRM_WHATSPOWER.md` |
| PARTE B — ADR-001 propiedad única (3 niveles) | **APROBADO CON ENMIENDAS (D-039) · B1 EJECUTADA (D-040) · B2/PARTE C EJECUTADA (D-041, 2026-12-01)** | ADR `01_DECISIONS/ADR-001_PROPIEDAD_UNICA.md` + revisión A-012. B1: migración aditiva 0037, superficie `/api/bot/*` + `/api/v1/*` (6 rutas, resolveOrganizacion), fail-closed congelado, doctor — migraciones 38/38, RLS 44 tablas, batería 26/26, arnés B1 28/28, suite 1897/1897 (`SESSION_2026-12-01_FASE_B1.md`). B2: `CrmPort` (adaptadores `albra`/`whatspower-crm`) en 2A y 2B con eco de organización y caché fail-closed ≤ 60 s; suite CRM 1903/1903 · 2A 320/320 · 2B 252/252; **E2E tri-servicio 24/24 · SENT=0** (`SESSION_2026-12-01_FASE_B2.md`) |
| F6-F12 | PENDIENTES | F6 requiere autorización expresa de activación + host de despliegue (≥8 GB para E2E completo) |
| AGENT-RUNTIME (gemelo de AGENTE-GENERAL en el monorepo) | **INCORPORADO 2026-12-04** | `services/agent-runtime` (`@whatspower/agent-runtime`, MIT, `e707092`): auth `AGENT_API_KEY` dev+prod fail-closed, LLM exclusivo del CRM (`crm_proxy`), TurnExecutor hidratado (profile TTL 30 s + context por `conversationId`) con bucle de tools (máx. 6) y entrega `/api/bot/messages` con `dropIfSuperseded`; paquete **723/723**, paridad de contratos zod v3↔v4 **7/7**, cliente real del gateway **6/6**; `pnpm -r` en verde (CRM 1926/1926); ecosistema **5/5** servicios saludables (cerebro en :3005) y `--stop` verificado en POSIX — `SESSION_2026-12-04_AGENT_RUNTIME.md` |
| WORKER 2B + GUARDS + E-10 (T1-T4, 2026-12-05) | **EJECUTADAS Y VERIFICADAS — en PRs a la espera de fusión** | PR #4 ULTRA (bucle sigue tick-eando con cola vacía; pacing fuera del tick; esperas acotadas a 60 s) + PR #8 CRM (smoke ineludible con BD de prueba obligatoria) — revisadas y correctas, congeladas por el propietario; T1 bucle real (TB-01), T2 auditoría del guard de reentrada (worker 2B y audio-player corregidos, backplane justificado por prueba BG-01..03), T3 espaciado por org por el ENGINE (H9-07, tabla H9-05a/05b/06), T4 guarda E-10 (matriz fail-fast, `/api/health` con `crm_port_mode`/`mode_verified`, standalone sin cambios); pila integrada **456/456** + tsc/lint/build en verde; D-049 — `SESSION_2026-12-05_WORKER_2B_GUARDAS_T1_T4.md` |

## Hito Fase 4 — etapa 1 (2026-11-27)

1. **Monorepo pnpm creado** en este repositorio (`apps/*`, `services/*`, `packages/*`, workspace raíz con `allowBuilds` y `overrides` heredados de VOCERO).
2. **VOCERO 2.12.0 migrado íntegro a `apps/web`** desde el commit `aa90a8146f05c836d0e1e242cb7f137e07b06e32` (PR #215 release/2.12.0), sin cambios de LÓGICA del producto (adenda: la frase «sin ningún cambio de código fuente» era inexacta — la migración sí ajustó el empaquetado del monorepo); procedencia en `apps/web/PROVENANCE.md`. Único ajuste: retiro del `pnpm-workspace.yaml` interno (pnpm solo lee el workspace raíz; su `allowBuilds`/`overrides` se trasladó al raíz).
3. **`packages/contracts` creado:** catálogo de errores tipados (18 códigos, compatibilidad VOCERO congelada por prueba de vigía), contexto de tenant (cabeceras estándar), contrato de despacho estándar, API bot v1 (13 rutas), API v1 comercial, contratos de flujos y campañas, conectores de agenda, eventos de dominio — todo en Zod con suite propia.
4. **`packages/tenant` creado:** contexto de tenant con `AsyncLocalStorage`, `requireTenantId` fail-closed, eco de organización (`tenant_mismatch`) y helpers de cabeceras — con suite propia.
5. **`services/agent-gateway` creado:** cliente hacia AGENTE-GENERAL con firma HMAC-SHA256 (`X-Signature` + `X-Timestamp` + `X-Org-Id`), fail-closed sin clave, reintentos con backoff y health check — con suite propia sobre servidor HTTP real de prueba.
6. **`services/flows` y `services/campaigns` creados** como esqueletos de contrato (validador de ventana HMAC ±300 s y máquina de estados declarativa; sin lógica de negocio duplicada — Fase 9).
7. **`infra/` creado:** docker-compose de PostgreSQL 16, SQL de roles (`app_runtime` sin DDL), tabla `audit_log` tamper-evident (hash encadenado + triggers de solo-append) y plantillas de políticas RLS + batería T1-T15 documentada para CI (ejecución real en F5).
8. **Verificación real ejecutada** (typecheck, lint, tests, build): resultados exactos en `05_TESTS/TEST_INDEX.md`.

## Bloqueadores

- **L1/L2 (licencias): ACTUALIZADO 2026-12-01 (H-08, D-039)** — WHATSPOWER y WHATSPOWER-ULTRA son MIT (F-003/L2 superados; portar código con atribución ya es decisión de negocio, no legal). Resta solo CRM-ALBRA sin licencia (congelado, D-008: especificación sí, código no).
- **O1 (operación): RESUELTO EN F5** — backups automáticos programables + ciclo de restauración verificado (5/5) y persistencia/crash PASS; programación por cron/systemd documentada (D-026).
- **A1 (SSE mono-instancia): RESUELTO EN F5** — backplane LISTEN/NOTIFY (`SSE_BACKPLANE=postgres`) probado contra PostgreSQL real 6/6; `off` por defecto conserva el comportamiento de una instancia (D-024).
- **A2 (aislamiento de BD): ABIERTO (2026-12-01, D-043)** — RLS no aplicada (0/38 tablas org-scoped) y, con el rol actual (superusuario), **inerte**; con el rol runtime la app vería 0 filas porque no fija `app.current_org`. La valla efectiva hoy es `scoped()`. `pnpm doctor` → «Aislamiento de BD (RLS)» reporta el estado de cada despliegue; el orden para cerrarlo está en `PENDIENTES.md` §8.

## Próximo paso

**CIERRE POST-F5 ENTREGADO** (2026-11-28, commit `dc7d153`): F5 conservada (`ff691d9` byte-a-byte; cerebro `7f6e908` sin cambios) y validación ampliada con evidencia real: E2E R11 ejecutado por primera vez **11/11 OK, 0 FAIL** (ráfaga de 700 peticiones sin OOM; en S4.3/S4.4/F5 la corrida continua moría por OOM antes de R11); controles del puente re-ejecutados frescos — rol runtime 24/24, backplane SSE 6/6, ciclo respaldo→restauración 5/5, persistencia/crash PASS, adaptador↔cerebro real 19/19; contabilidad honesta del total de checks (total dinámico; **281 checks con evidencia individual, 0 FAIL acumulado**; «302/302» exige corrida continua completa en host ≥8 GB). Dos hallazgos de entorno documentados, sin defectos de producto (`ENTREGA_CIERRE_POSTF5.md`).

**Pendiente antes de activar para clientes** (requiere autorización expresa del propietario): aprobación del informe de cierre; corrida E2E continua completa (302) en el host de despliegue ≥8 GB; checklist del puente (D-028) ejecutado en el despliegue real con secretos gestionados en el entorno; decisión de activación comercial.

**PARTE B (2026-12-01):** ADR-001 APROBADO por el propietario con las enmiendas de la revisión A-012 §10 (D-039). Estado de ejecución del plan §5: **B1 EJECUTADA (D-040)** y **B2/Parte C EJECUTADA (D-041)**; **B3 y B4 NO ejecutadas** — requieren orden expresa del propietario. Higiene E-7/H-06 ejecutada (lockfile sin importers obsoletos); premisa legal H-08 registrada en `MATRIZ_LICENCIAS.md`. Todo lo hecho después de D-041 (corrección de la caché del puerto, S7 del E2E, correcciones de tipos y CI, auditorías A-013/A-014) queda registrado en **D-042**.

## Despliegue por cliente (`ALLOW_SIGNUP=false` y alcance de `resolveInstanceOrg`)

- **Regla operativa:** en instalaciones por cliente, `ALLOW_SIGNUP` **debe mantenerse en `false`** (el primer registro crea la organización `principal` y cierra el alta pública).
- **Qué ocurre con más de una organización no-demo:** aunque la sesión web aisla por `organizationId`, `resolveInstanceOrg()` (`apps/web/src/server/agents/bot/auth.ts`, determinista por `ORDER BY created_at, id`) fija **API v1 (`/api/v1/*`), `/api/bot/*` y OAuth del MCP** exclusivamente a la organización principal (más antigua). Si existe más de una organización no-demo en la BD, se registra un aviso claro en consola y `pnpm doctor` lo reporta (`checkOrganizacionesInstancia`), rechazando con `401` las llaves API de otras organizaciones para no mezclar datos en silencio.
- **Trabajo futuro:** ver [`PENDIENTES.md`](PENDIENTES.md). La multi-organización por llave/sesión para ChatX quedó RESUELTA (D-035): `ORG_RESOLUCION=instancia|llave|sesion` en `apps/web/src/server/organizations/resolucion-org.ts`, con el modo `instancia` congelado por pruebas de regresión.

## Regla de entrega por fase (CI y reportes)

- Todo reporte de fase debe incluir las salidas reales de `corepack pnpm -r typecheck`, `corepack pnpm -r lint` y `corepack pnpm -r build` (además de las pruebas).
- El workflow de CI (`.github/workflows/ci.yml`) ejecuta `typecheck`, `lint`, `test` y `build` en cada `pull_request` y bloquea el PR si cualquiera falla.
