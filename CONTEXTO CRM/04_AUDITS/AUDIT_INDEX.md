# AUDIT INDEX — auditorías realizadas

| # | Auditoría | Alcance | Estado | Documento |
|---|---|---|---|---|
| A-001 | vocero-crm v2.12.0 | Stack, 28 páginas, 142 rutas API, 43 tablas, 65 specs, licencia MIT (Kevin Belier), commit `aa90a81` | COMPLETADA (2026-11-26) | `04_AUDITS/REPOSITORIOS_AUDITORIA.md` |
| A-002 | CRM-WHATSAPP (AILINK) | Instalador + 4 presets sectoriales + dependencias Baileys GPL (no se usa su canal) | COMPLETADA (2026-11-26) | ídem |
| A-003 | CRM-ALBRA v0.2.1 | Multi-tenant (RLS/switch-organization) como especificación; sin LICENSE | COMPLETADA (2026-11-26) | ídem |
| A-004 | WHATSPOWER | Motor de flujos: 12 nodos, locks, idempotencia, puentes HMAC, MIT | COMPLETADA (2026-11-26) | ídem |
| A-005 | WHATSPOWER-ULTRA | Motor de campañas: locks JIT, supresión, pacing, anti-replay; sin LICENSE | COMPLETADA (2026-11-26) | ídem |
| A-006 | AGENTE-GENERAL (albra-seed) | Cerebro: FastAPI, memoria, skills, MCP, HITL, firewall; sin org_id nativo | COMPLETADA (2026-11-26) | ídem |
| A-007 | Monorepo WhatsPower — etapa 1 | Estructura, contratos, tenant, servicios, infra, verificación typecheck/lint/test/build | COMPLETADA (2026-11-27) | `08_SESSIONS/SESSION_2026-11-27_FASE4_ETAPA1.md` + `05_TESTS/TEST_INDEX.md` |
| A-012 | Revisión técnica del ADR-001 (2A/2B clonados y código real verificado) | Motores reales de WHATSPOWER/ULTRA, propiedad única, esqueletos, contratos, riesgos; suites 2A 304/304, 2B 239/239, contracts 49/49, agent-gateway 11+8sk, fronteras 9/9 | COMPLETADA (2026-12-01) — resultado: **ADR-001 APROBADO con sus enmiendas §10 (D-039)** | `04_AUDITS/AUDIT_ADR001_REVISION_TECNICA.md` |
| A-013 | Revalidación de A-012/ADR-001 sobre el código fusionado (repair × B2, previa a B3/B4) | Veredicto por hallazgo H-01..H-09 sobre los árboles `integracion/b2-unificacion`; hallazgos nuevos H-10 (caché solo bloqueos, corregida), H-11 (consentimiento obligatorio en albra), H-12 (registro de resolución de conflictos); suites 2A 376/376, 2B 339/339, check:pii OK ×2, E2E tri-servicio 32/32 con S7 CRM caído | COMPLETADA (2026-12-01) — resultado: **ADR sigue válido; nada frena B3/B4** | `04_AUDITS/AUDIT_A012_REVALIDACION_FUSION.md` |
| A-014 | Integración P5: análisis commit a commit de las ramas no integradas (2A ×2, 2B ×3) | **26 commits** analizados (4+2+4+12+4): **18 integrados**, 5 cubiertos/superados, 3 descartados, con evidencia; integrados 2A impl (merge `352f746`), 2B fase2-seguridad-ultra (merge `98fc942` + `aa1f8ca`, escáner endurecido, baseline 59→95) y 2B impl (merge `7e0c76e`); pruebas fail-before/pass-after; suites 2A 378/378, 2B 436/436 al cierre de A-014 (438/438 tras las pruebas de B2), check:pii OK ×2, escáneres 0/0/100% | COMPLETADA (2026-12-01) — resultado: **sin código huérfano pendiente; ramas no borradas** | `04_AUDITS/AUDIT_A014_INTEGRACION_P5_RAMAS.md` |

## Auditorías pendientes

| # | Auditoría | Cuándo |
|---|---|---|
| A-008 | Verificación de licencias desde lockfile + generación de THIRD_PARTY_NOTICES | S4.1 (siguiente sprint) |
| A-009 | Regresión E2E completa de VOCERO en el monorepo (guiones portados) | S4.3 |
| A-010 | Batería T1-T15 sobre PostgreSQL real | F5 |
| A-011 | Auditoría de seguridad de la integración AGENTE-GENERAL (previa a producción) | F7 |
