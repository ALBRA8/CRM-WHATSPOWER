# A-014 — Análisis commit a commit de las ramas NO integradas en `integracion/b2-unificacion` (P5)

**Fecha:** 2026-12-01 · **Alcance:** ramas `fix/*` e `impl/*` de WHATSPOWER (2A) y WHATSPOWER-ULTRA (2B) que `git branch -r --merged` no muestra en el ancestro de la rama de integración. Mandato del propietario: analizar COMMIT POR COMMIT (cubierto / integrar / descartar, con evidencia), integrar lo que falte con pruebas que fallen antes y pasen después (un merge por rama, sin rebase), y dejar la tabla P5.

**Método de la cobertura:** para cada commit se inspeccionó su diff real (`git show`) y se buscó el mecanismo equivalente en el árbol integrado (símbolos, rutas, tests). Los veredictos «CUBIERTA» citan el código y los tests que hoy sostienen la propiedad; los «INTEGRADA» citan el merge y la prueba fail-before/pass-after con sus salidas reales.

---

## 1. Tabla P5 — veredicto por commit

### 2A — ALBRA8/whatspower (`fix/fase-correctiva-final`, 4 commits)

| Rama | Commit | Veredicto | Motivo (evidencia) |
|---|---|---|---|
| fix/fase-correctiva-final | `f4977d5` docs matriz fase 3 | DESCARTADA | Solo documentación; la matriz quedó sustituida por las auditorías A-012/A-013 de este CRM (fuente canónica de trazabilidad). |
| fix/fase-correctiva-final | `3bd1bc6` idempotencia cuarta fase (IN_FLIGHT pre-proveedor, resolución por efecto, `wpfx_`) | **CUBIERTA POR B2** | La ventana de duplicación está cerrada en la rama integrada por un modelo SUPERIOR: reserva atómica `reserveIdempotency` con lease (`src/engine/router.ts`: PROCESSING con lease vivo → IN_FLIGHT; crash con lease vencido → takeover y `UNCERTAIN_RECOVERED`, jamás re-ejecución), registro durable ANTES del proveedor (`daemon_send_idempotency` única por `(organization_id, idempotency_key)`) y reconciliación con resolución explícita + autorización de reenvío (`ReconcileReport.requiresManualResolution`). 9 tests: `tests/b2-send-idempotency.test.ts`. La clave externa `wpfx_` (W4-04) quedó SUPERADA por decisión documentada de B2: el daemon de Capa 1 no consume claves y la deduplicación fiable vive en 2A (comentario de cabecera del router). `attempt_at`/`RECONCILE_BLOCKED_UNRESOLVED_EFFECTS` son el mecanismo alterno del mismo defecto; el lease cumple ese rol. |
| fix/fase-correctiva-final | `1954943` supresión con identidad por organización | **CUBIERTA POR B2** (más estricta) | La rama integrada exige `requireOrgServiceAuth` (X-Org-Id + credencial DE ESA organización contra `service_credentials`; «el secreto global NO las sustituye», fallback ELIMINADO — `src/server.ts:150-206`); aplica a GET/POST/DELETE de `/api/internal/suppression/` (server.ts:827-907) y a locks/idempotencia. El commit original admitía «secreto global O clave dedicada»: la versión integrada cierra esa puerta. |
| fix/fase-correctiva-final | `7b69cea` docs evidencia cuarta fase | DESCARTADA | Ídem `f4977d5`. |

**Veredicto de rama 2A fix/fase-correctiva-final: NO se fusiona** (nada que integrar; código cubierto, docs descartadas).

### 2A — ALBRA8/whatspower (`impl/fix-funcionales-20261112`, 2 commits)

| Rama | Commit | Veredicto | Motivo (evidencia) |
|---|---|---|---|
| impl/fix-funcionales-20261112 | `8662c19` .env.example: guía cruzada de credenciales | **INTEGRADA** | La variable existía pero faltaba la guía de emparejamiento con Ultra. Merge `352f746` (NO rebase). Prueba fail-before/pass-after: `tests/docs-credentials-integration.test.ts` (commit `b86d21f`) — P5-DOC-01/02: 0/2 antes, 2/2 después. Conflicto en README resuelto como UNIÓN (sección IA de repair × main + párrafo «Integración con WHATSPOWER-ULTRA»). |
| impl/fix-funcionales-20261112 | `09bfce6` README: credenciales inter-servicio | **INTEGRADA** | Ídem (el README integrado no citaba `ORG_SERVICE_CREDENTIALS`/`WHATSPOWER_ORG_CREDENTIALS`/`CRM_API_KEYS`; ahora sí, README.md:57-58,82). |

### 2B — ALBRA8/whatspower-ultra (`fix/fase-correctiva-final`, 4 commits)

| Rama | Commit | Veredicto | Motivo (evidencia) |
|---|---|---|---|
| fix/fase-correctiva-final | `662c8da` campaign_items.organization_id a nivel de fila + revisión ADMIN_API_KEYS | **CUBIERTA POR B2/B4 (fusión integral)** | Re-aterrizada por `fix/b3-org-identity-b4-null-org` (ancestro de la rama): columna aditiva + backfill con cuarentena de huérfanos (`src/db.ts:136-149`), claim que JAMÁS toma filas NULL o de otra organización («VERIFICACIÓN 1/2 (CLAIM)» en `claimNextItem`, `src/queue/broadcast-worker.ts:637-680`) y «VERIFICACIÓN 2/2» al despachar, ingest que nace con la org de su campaña (`src/audiences/webhook-ingest.ts:64-83`), login del Studio en tiempo constante (`safeEqual` sobre todas las claves, server.ts:317-322). Tests N-B4-01/02/03 (`tests/null-org-quarantine.test.ts`) replican los U4 del commit. |
| fix/fase-correctiva-final | `221059d` identidad por organización en clientes de locks/supresión (`AGENTIC_2A_KEYS`) | **CUBIERTA / SUPERADA (más estricta)** | La rama integrada usa `resolveOrgServiceCredential` (B3, `WHATSPOWER_ORG_CREDENTIALS`): credencial por organización OBLIGATORIA, sin fallback al secreto global — `TENANT_CREDENTIAL_MISSING` fail-closed sin red (`src/safety/lock-checker.ts:44-58`, `src/safety/suppression.ts:117-131`). El `bearerForOrg` del commit CAÍA al secreto compartido y usaría una puerta de 2A (INTERNAL_API_KEYS) que hoy rechaza ese secreto: integrarlo rompería la alineación. Tests U-B3-01..04 (`tests/org-identity-ultra.test.ts`) y `tests/crmport-contrato.test.ts`. |
| fix/fase-correctiva-final | `82d6cb0` tests de contrato v3 del mock 2A | **SUPERADA** | La intención (el mock exige Bearer e identidad por organización; secreto global → 403) vive en la suite integrada (`org-identity-ultra.test.ts` U-B3-02/03: Bearer de LA organización y eco verificado; acceso cruzado → 403 fail-closed). El código que el commit testeaba (`bearerForOrg`) ya no existe; el test tal cual fallaría contra el árbol integrado. |
| fix/fase-correctiva-final | `08ece30` docs evidencia | DESCARTADA | Ídem A-013 (docs canónicos en este CRM). |

**Veredicto de rama 2B fix/fase-correctiva-final: NO se fusiona** (código cubierto/superado por B2/B3/B4, docs descartadas).

### 2B — ALBRA8/whatspower-ultra (`fix/fase2-seguridad-ultra`, 12 commits)

| Rama | Commits | Veredicto | Motivo (evidencia) |
|---|---|---|---|
| fix/fase2-seguridad-ultra | `d9cbd8e`, `cfd4c00`, `9b4f527`, `69aec72`, `64a1b24`, `6a08ec8`, `f36afc4`, `ff4119f`, `d03800b`, `6e0ee82`, `5097ad3`, `f0469df` (escáner de secretos: fail-closed estricto, SHA-40 exacto, coincidencia exacta commit+ruta, auditoría directa e inversa del baseline, fixtures dinámicos, oxlint, suite CI) | **INTEGRADA** (merge `98fc942` + seguimiento `aa1f8ca`) | La integración solo tenía el escáner básico (faltaban `audit-baseline.mjs`, `tests/scan-secrets.test.ts` 45 tests, `tests/http-auth-real.test.ts` 45 tests, `.oxlintrc.json`, `tsconfig.build.json`, CI endurecido y los checks estrictos de `filterAllowlist`/`filterBaseline`). Fail-before real: la suite de la rama contra el árbol integrado no ARRANCABA (`ERR_MODULE_NOT_FOUND: scripts/audit-baseline.mjs`). Conflictos resueltos como UNIÓN: `package.json` (build-site integrado + `build:tsc`/`lint`/`test:security` ampliado + `check:pii` conservado), `.gitignore`, `ci.yml` (pipeline de la rama + paso `check:pii` con `PII_PEPPER` de HEAD), allowlist/baseline de la rama (7/59 entradas). Seguimiento `aa1f8ca`: el clasificador de sintéticos reconoce los fixtures del lado principal post-fork (dashboard-parity, pacing-guard, ecosystem-login) y las listas se ampliaron SOLO con hallazgos reales verificados (allowlist 7→13, baseline 59→95, audit directa+inversa 100% APROBADO); `AUDIT-01` verifica el total dinámicamente. Suite completa 2B: **436/436** (antes 339). |

### 2B — ALBRA8/whatspower-ultra (`impl/fix-funcionales-20261112`, 4 commits)

| Rama | Commit | Veredicto | Motivo (evidencia) |
|---|---|---|---|
| impl/fix-funcionales-20261112 | `96aab59` cleanup de smoke acotado a SU campaña | **INTEGRADA** | El árbol integrado borraba TODAS las campañas `LIKE 'SMOKE-%'` (riesgo real entre pruebas/organizaciones). Merge `7e0c76e`: borrado por id (`DELETE … WHERE campaign_id = ?`). Prueba fail-before/pass-after: `tests/smoke-live-coping.test.ts` (commit `9337816`) — P5-SMOKE-01/02: 0/2 antes, 2/2 después. |
| impl/fix-funcionales-20261112 | `0b33539` README: honestidad de `test:e2e` + receta de smoke real | **INTEGRADA** | El README integrado prometía «salvaguardas pre-piloto + circuito de bajas» para un script que solo corre el ejecutor de pruebas. Merge `7e0c76e` (P5-SMOKE-02 lo cubre). |
| impl/fix-funcionales-20261112 | `205eb16` README: emparejamiento `WHATSPOWER_ORG_CREDENTIALS` ↔ `ORG_SERVICE_CREDENTIALS` | **INTEGRADA** | Ídem (la guía cruzada faltaba en el README integrado). |
| impl/fix-funcionales-20261112 | `df25830` .env.example: credenciales de servicio hacia 2A | **INTEGRADA** | Ídem (variable presente, guía ausente). |

---

## 2. Commits de la integración P5 (todos merge commit, sin rebase, sin tocar main)

| Repo | Commit | Contenido |
|---|---|---|
| 2A | `b86d21f` | test(p5) documentación de credenciales — fail-before/pass-after (0/2 → 2/2) |
| 2A | `352f746` | **merge(P5)** impl/fix-funcionales-20261112 × integracion/b2-unificacion (conflicto README resuelto como UNIÓN) |
| 2B | `98fc942` | **merge(P5)** fix/fase2-seguridad-ultra × integracion/b2-unificacion (union en package.json/.gitignore/ci.yml; JSON de la rama) |
| 2B | `aa1f8ca` | seguridad(P5) clasificador de fixtures del lado principal + allowlist 7→13 / baseline 59→95 (solo hallazgos reales) + AUDIT-01 dinámico |
| 2B | `9337816` | test(p5) cleanup de smoke-live y honestidad del README — fail-before/pass-after (0/2 → 2/2) |
| 2B | `7e0c76e` | **merge(P5)** impl/fix-funcionales-20261112 × integracion/b2-unificacion (auto-merged) |

## 3. Evidencia fail-before / pass-after (salidas reales de sesión)

| Prueba | ANTES del merge | DESPUÉS del merge |
|---|---|---|
| 2A `tests/docs-credentials-integration.test.ts` | 0/2 (P5-DOC-02 falla: `.env.example` sin `WHATSPOWER_ORG_CREDENTIALS`) | 2/2 ✔ |
| 2B `tests/scan-secrets.test.ts` (rama) contra árbol integrado | no arranca: `ERR_MODULE_NOT_FOUND …/scripts/audit-baseline.mjs` (1 fail) | 45/45 ✔ (y `http-auth-real.test.ts` 45/45) |
| 2B escáneres endurecidos | `security:scan` 6 hallazgos de árbol, `scan:history` 40, `baseline:audit` **RECHAZADA (fail-closed)** | **0 / 0 / «100% SATISFACTORIA (APROBADO)»** |
| 2B `tests/smoke-live-coping.test.ts` | 0/2 (borrado `LIKE 'SMOKE-%'` presente; README con promesa E2E falsa) | 2/2 ✔ |
| Suites completas | 2A 376 · 2B 339 | 2A **378** (+2 de docs) · 2B **436** (+97: scan-secrets 45 + http-auth-real 45 + ajustes) |

## 4. Conclusión

- De los **26 commits** analizados de las 5 ramas no integradas: **18 INTEGRADOS** (2A impl ×2, 2B fase2 ×12 —cuentan como integrados en un merge, más 1 commit de seguimiento `aa1f8ca` que documenta los fixtures del lado principal—, 2B impl ×4), **5 CUBIERTOS/SUPERADOS** por B2/B3/B4 con propiedad demostrada en código y tests existentes, **3 DESCARTADOS** (docs sustituidos por las auditorías de este CRM). Recuento por rama: 2A fix 4 (2 cubiertos + 2 descartados), 2A impl 2 (2 integrados), 2B fix 4 (2 cubiertos + 1 superado + 1 descartado), 2B fase2 12 (integrados), 2B impl 4 (integrados).
- Ninguna rama remota fue borrada; ningún merge usó rebase; `main` no fue tocado en ningún repo.
