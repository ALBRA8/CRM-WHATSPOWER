# SESIÓN 2026-12-01-d — Cierre de integración B2, correcciones de tipos/pruebas y CI en verde en los 3 repos

## 1. Objetivo y alcance autorizado

- Cerrar la integración de la rama `integracion/b2-unificacion` entre los tres repositorios (`CRM-WHATSPOWER`, `WHATSPOWER` 2A y `WHATSPOWER-ULTRA` 2B) sin tocar `main` ni hacer force push hasta aprobación expresa.
- Corregir los fallos detectados durante la verificación integral:
  1. Errores de TypeScript en `CRM-WHATSPOWER` heredados de B1 (`modelo.ts` y `servicio.ts`), timeout de `medios-almacenamiento.test.ts` en CPU de 2 núcleos, `AUD-4` de `bateria-multi-tenant.mjs` sobre base no vacía, y endurecimiento de CI del CRM (`pnpm install --frozen-lockfile`).
  2. Flakiness de `DP-14` en `WHATSPOWER-ULTRA` (`tests/dashboard-parity.test.ts`) por doble lectura de `Date.now()`.
  3. Errores de `TypeScript (fail-fast)` en `WHATSPOWER` (2A) y `WHATSPOWER-ULTRA` (2B) en GitHub Actions (`TS7016` por falta de `allowJs`, `TS2578`, `TS2345`, `TS18047`, `TS7006`), y registro de fixtures sintéticos de `0c4aab3` en `secret-baseline.json` (2B).
- Abrir PRs de `integracion/b2-unificacion` hacia `main` en los tres repositorios y verificar que los tres workflows de GitHub Actions terminen en `success`.

---

## 2. Hechos con evidencia (archivos, commits y PRs)

### CRM-WHATSPOWER (`integracion/b2-unificacion`)
- **Commit `2543a46`:**
  - `apps/web/src/server/crm/consentimiento/modelo.ts`: añadido `parseCanal(raw: string): Canal` contra `CANALES` y comprobación explícita de grupos `conPrefijo?.[1]` y `conPrefijo?.[2]` en `normalizarContacto`.
  - `apps/web/src/server/crm/consentimiento/servicio.ts`: validación de `channel` con `parseCanal(...)` en `consultarEstado`, `fijarConsentimiento`, `suprimirContacto` y `quitarSupresion` (sin `as any` ni `@ts-ignore`).
  - `apps/web/tests/unit/medios-almacenamiento.test.ts`: timeout de `sin la bandera, el doctor no menciona el bucket` aumentado a `15_000` ms.
  - `apps/web/scripts/bateria-multi-tenant.mjs`: consultas de `AUD-4` en `audit_log` acotadas a `WHERE organization_id IN ('${ORG_A}', '${ORG_B}')` para no depender de base vacía.
  - `CONTEXTO CRM/00_MASTER/PROJECT_STATE.md`: regla de entrega por fase (`typecheck`, `lint` y `build` obligatorios en reportes y bloqueo de PR en `.github/workflows/ci.yml`).
- **Commit `e185063`:**
  - `.github/workflows/ci.yml`: cambiado `pnpm install --frozen-lockfile=false` a `pnpm install --frozen-lockfile`.
- **PR abierto:** `ALBRA8/CRM-WHATSPOWER#1` (`https://github.com/ALBRA8/CRM-WHATSPOWER/pull/1`), rama `integracion/b2-unificacion` → `main` (`main` intacto en `09f802b`).

### WHATSPOWER — 2A (`integracion/b2-unificacion`)
- **Commit `5a5559a`:**
  - `tsconfig.json`: habilitado `"allowJs": true` para módulos `.mjs` importados desde `tests/`.
  - `tests/f6-payment-adapter.test.ts`: retirada directiva `// @ts-expect-error` sin uso (`TS2578`).
  - `tests/s7-org-credentials-crypto.test.ts`: `assert.ok(enc)` antes de `assert.match(...)` (`TS2345`).
- **PR abierto:** `ALBRA8/WHATSPOWER#2` (`https://github.com/ALBRA8/WHATSPOWER/pull/2`), rama `integracion/b2-unificacion` → `main` (`main` intacto en `cc3205d`).

### WHATSPOWER-ULTRA — 2B (`integracion/b2-unificacion`)
- **Commit `0c4aab3`:**
  - `tests/dashboard-parity.test.ts` (`DP-14`): una sola lectura `const ts2 = Date.now()` para `X-Timestamp` y `signWebhookPayload(...)`, eliminando el fallo intermitente `401 !== 200`.
- **Commit `79531e1`:**
  - `tsconfig.json`: habilitado `"allowJs": true`.
  - `tests/m2-bulk-consent.test.ts` y `tests/s7-org-credentials-crypto.test.ts`: `assert.ok(tomb)` y `assert.ok(enc)` (`TS18047` / `TS2345`).
  - `tests/m6-destructive-guard.test.ts`: tipado explícito `s: { reason: string }` (`TS7006`).
- **Commit `0c32690`:**
  - `scripts/security/secret-baseline.json`: registrados los 3 fixtures sintéticos (`synthetic-test-fixture`) de `tests/dashboard-parity.test.ts` en el commit `0c4aab3`.
- **PR abierto:** `ALBRA8/WHATSPOWER-ULTRA#3` (`https://github.com/ALBRA8/WHATSPOWER-ULTRA/pull/3`), rama `integracion/b2-unificacion` → `main` (`main` intacto en `e48fd93`).

---

## 3. Resultados de verificación (locales y GitHub Actions)

### Verificación local (PostgreSQL 16.16 local, `ALLOW_REAL_DISPATCH=false`, `SENT=0`)
- **CRM-WHATSPOWER (`2543a46`):**
  - `corepack pnpm install`: exit `0`
  - `corepack pnpm -r typecheck`: exit `0`
  - `corepack pnpm -r lint`: exit `0`
  - `corepack pnpm -r test`: exit `0` (`apps/web`: `157 passed`, `1899 passed | 4 skipped (1903)`; `packages/contracts`: `49/49`; `packages/tenant`: `15/15`; `services/agent-gateway`: `11 passed | 8 skipped`)
  - `corepack pnpm -r build` (`next build`): exit `0`
  - `e2e-triservicio.mjs` (S0–S7 con los 3 servicios reales): **32/32 OK, exit `0`, `SENT=0`** (S7 confirmado: `SKIPPED_SUPPRESSION_UNAVAILABLE` en 2B y `suppression_unavailable` en 2A).
  - Scripts sobre base nueva (`whatspower_b2_scripts_new`):
    - `bateria-multi-tenant.mjs`: **26/26, exit `0`**
    - `verificar-rol-runtime.mjs`: **27/27, exit `0`**, `PASSWORD_UNCHANGED=True` en `pg_authid` para `whatspower_runtime`
    - `verificar-restauracion.mjs` (`pg_dump`/`pg_restore` → `whatspower_b2_restore_new` con 2 eventos en `audit_log`): **5/5, exit `0`**
- **WHATSPOWER 2A (`5a5559a`):**
  - `npm run tsc`: exit `0`
  - `npm run check:pii`: exit `0`
  - `npm test`: exit `0` (`44 suites`, `378/378`)
- **WHATSPOWER-ULTRA 2B (`0c4aab3` / `79531e1` / `0c32690`):**
  - `node --test tests/dashboard-parity.test.ts` (20 corridas aisladas): `pass=20 fail=0`
  - `npm test` (3 corridas completas): `3/3` en `438/438`, `fail=0`, exit `0`
  - `npm run tsc`: exit `0` · `npm run lint`: exit `0` (0 errores, 1 warning) · `npm run build`: exit `0` · `npm run check:pii`: exit `0`
  - `scan-secrets.mjs`: exit `0` · `scan-secrets-history.mjs`: exit `0` · `audit-baseline.mjs`: exit `0` (`98` baseline, `125` hallazgos históricos autorizados, `0` no autorizados)

### GitHub Actions (PRs hacia `main`)
- **`CRM-WHATSPOWER` PR #1** (`e185063`, run [46743929374](https://github.com/ALBRA8/CRM-WHATSPOWER/actions/runs/46743929374)): **SUCCESS** (`Instalar dependencias --frozen-lockfile`, `Typecheck`, `Lint`, `Pruebas unitarias`, `Build` todos en `success`).
- **`WHATSPOWER` PR #2** (`5a5559a`, run [46746714675](https://github.com/ALBRA8/WHATSPOWER/actions/runs/46746714675)): **SUCCESS** (`TypeScript (fail-fast)`, `Escáner de PII y teléfonos reales`, `Suite completa` todos en `success`).
- **`WHATSPOWER-ULTRA` PR #3** (`0c32690`, run [46748042986](https://github.com/ALBRA8/WHATSPOWER-ULTRA/actions/runs/46748042986)): **SUCCESS** (`TypeScript & Static Check`, `Lint`, `Build`, `npm audit`, `Escáner de secretos` árbol e historial, `Auditoría de baseline`, `Escáner de PII`, `Suite completa de pruebas` todos en `success`).

---

## 4. Pendientes y próximo paso

- **Pendiente de aprobación expresa del propietario:** avanzar `main` por fast-forward en `CRM-WHATSPOWER`, `WHATSPOWER` y `WHATSPOWER-ULTRA` (sin force push) y continuar con Fase B3/B4 cuando se ordene.
