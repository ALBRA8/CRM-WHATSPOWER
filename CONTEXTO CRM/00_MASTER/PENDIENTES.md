# PENDIENTES — CRM WhatsPower

## 1. Multi-organización para ChatX (sin romper el modo de instalación única)

En el modo actual de **instalación única por cliente** (`ALLOW_SIGNUP=false`), `resolveInstanceOrg()` (`apps/web/src/server/agents/bot/auth.ts`) selecciona de forma determinista la organización no-demo más antigua (`ORDER BY created_at, id`) y acota a ella **API v1**, **`/api/bot/*`** y **OAuth del MCP**.

Para soportar **múltiples organizaciones en una misma instancia (ChatX)** sin alterar el comportamiento de instalación única:

- **Objetivo:** resolver la organización dinámicamente por **llave de API** (en `/api/v1/*` y `/api/bot/*`, incluyendo `BOT_API_KEY` por organización o credenciales vinculadas) o por **sesión/consentimiento OAuth** (en `/api/oauth/*`), conservando `resolveInstanceOrg()` como fallback cuando opere en modo de instalación única.
- **Los 15 archivos que usan `resolveInstanceOrg` y deben adaptarse:**
  1. `apps/web/src/server/agents/bot/auth.ts`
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
