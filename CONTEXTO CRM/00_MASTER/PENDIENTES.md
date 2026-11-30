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

**Estado:** el ADR-001 quedó APROBADO con las enmiendas de la revisión A-012 §10 (D-039). La DECISIÓN está aprobada; la EJECUCIÓN de ninguna fase ha comenzado — cada fase se ordena de forma expresa.

1. **Fase B1 (este repo) — CERRADO (2026-12-01, D-040):** ejecutada con orden expresa («Fase B1 ya»): migración aditiva `0037` (tablas `contact_consent`, `contact_suppression`, `conversation_lock`, RLS dinámica D-019 sin tocar políticas), superficie `/api/bot/{consentimiento,supresion,lock}` + `/api/v1/*` con `resolveOrganizacion` (D-035), fail-closed congelado por pruebas (503 = no enviar; candado por lease atómico), doctor informando la superficie. Nada de 2A/2B cambió. Evidencia: migraciones 38/38, batería 26/26, arnés B1 28/28, suite 1897/1897, doctor 12✓/0✗ — `08_SESSIONS/SESSION_2026-12-01_FASE_B1.md`.
2. **Fase B2 = Parte C (`CrmPort`):** conserva SU APROBACIÓN SEPARADA según §5 del ADR — no se ejecuta ni se detallan planes hasta que el propietario la apruebe expresamente.
3. **Fases B3 (2A) y B4 (2B):** transporte/IA/triggers y checks JIT por el CRM; los borrados «al final» solo con paridad demostrada (criterio §5 del ADR, intacto).
4. **Verificaciones abiertas de A-012 §11 (P-1..P-5):** E2E tri-servicio (corresponde a la Parte C), lado AGENTE-GENERAL de `/api/bot/*` y `/api/bot/llm`, throughput de `/api/bot/messages` para ritmo de campañas, escala SQLite de 2A/2B en producción, historia completa de los repos externos.
5. **Riesgo de transición vigente hasta B4 (H-05):** dos fuentes de consentimiento/supresión conviven sin sincronización entre 2A y 2B; cortes solo por fase con paridad demostrada.
6. **Higiene pendiente menor:** al regenerar dependencias en un entorno con pnpm, verificar que el lockfile sigue sin los importers de `services/flows`/`services/campaigns` (E-7 ya ejecutada).
