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
