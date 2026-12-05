# TEST INDEX — inventario de pruebas

**Última ejecución real:** 2026-11-27, sandbox de construcción, pnpm v9.15.9, Node v24.22.3 (monorepo CRM). La última ejecución real del repo ULTRA (2B) es del **2026-12-05** (ver sección siguiente).
**Regla:** los conteos se copian como «reportados» hasta reejecutarlos; los de
esta tabla con fecha son resultados REALES de esta sesión (comando + salida).

## Verificación de la pila T1-T4 del worker 2B (REAL, 2026-12-05, repo ULTRA)

Sandbox de documentación, Node v24.23.0, `npm ci` limpia (0 vulnerabilidades). Pila integrada localmente: `fix/worker-ticks-esperas` (PR #4) + las cuatro ramas T1-T4 (`test/worker-bucle-real-campana-tardia`, `test/guard-reentrada-worker-t2`, `test/pacing-misma-org-t3`, `feat/guarda-despliegue-e10-t4`) → merge sin conflictos. La suite de 2B pasa de **438** (cierre B2, `0c32690`) a **456**: +4 TE-01..TE-04 (PR #4) y +14 de T1-T4.

| Comando | Resultado real |
|---|---|
| `npm run tsc` | **exit=0** |
| `npm run lint` | **0 errores** (1 aviso preexistente en scan-secrets) |
| `npm test` | **456/456 · 64 suites · 0 fail · 0 skipped · exit=0** (46,7 s) |
| los 4 archivos nuevos T1-T4 en aislado (`node --test …`) | **14/14** — TB-01 (bucle REAL, campaña tardía, SENT=2/2 SKIPPED=0) · TR-01/TR-02 (guard de reentrada: rechazo y síncrono) · H9-07 (dos campañas misma org, mismo ciclo) · R1-R8 + W1 + X1 (matriz E-10 con proceso hijo) |
| `npm run build:all` | **exit=0** |

Pruebas nuevas de este ciclo (inventario):

| Archivo (repo ULTRA salvo indicación) | Pruebas | Garantía |
|---|---|---|
| `tests/persistent-worker-ticks-esperas.test.ts` (PR #4) | TE-01..TE-04 | el bucle sigue tick-eando con la cola vacía (el fallo «1 solo tick» queda congelado); el pacing se programa fuera del tick; esperas acotadas a 60 s |
| `tests/wave2-fixes-h7-h10.test.ts` (PR #4, reescritas) | H9-05a/H9-05b (reescritas) + H9-06 | espaciado inter-SENT y PACING_DELAY como espera programada fuera del tick; compatibilidad sin `respectPacing` |
| `tests/worker-bucle-real.test.ts` (T1, PR #5) | TB-01 | el bucle REAL (el de `npm run worker`, sin `/step`) procesa una campaña creada tras arrancar con la cola vacía; con el fallo reproducido la prueba falla en ambos caminos |
| `tests/guard-reentrada-t2.test.ts` (T2, PR #6) | TR-01, TR-02 | el guard de reentrada se libera por identidad en los caminos de RECHAZO y SÍNCRONO; single-flight conservado |
| `tests/pacing-misma-org-dos-campanas.test.ts` (T3, PR #7) | H9-07 | dos campañas de la misma org en el mismo ciclo: el ENGINE impone el intervalo mínimo (durable por BD); hueco real entre SENT de la org ≥ intervalo |
| `tests/guarda-despliegue-e10.test.ts` (T4, PR #8) | R1-R8, W1, X1 | matriz de arranque E-10 fila a fila con proceso hijo; `/api/health` con `crm_port_mode`/`mode_verified`; el worker real también lleva la guarda; la BD no se contamina |
| `apps/web/tests/unit/backplane-guard-reentrada.test.ts` (T2, CRM PR #9) | BG-01..BG-03 | el guard `s.starting` del backplane SSE libera siempre (clear fuera del cuerpo): camino síncrono, vuelo único y fallo del LISTEN, sin BD real |

CI GitHub Actions (por API, 2026-12-05): ULTRA `ci=success` en `14fbd18` (#4), `82d2c19` (#5), `7c629d4` (#6), `b3de024` (#7), `5ccde78` (#8); CRM `verify=success` en `1661ed8` (#8 smoke) y `eb130e8` (#9). La fusión espera confirmación del propietario (D-049).

## Verificación Fase 4 — etapa 1 (REAL, 2026-11-27)

Comandos ejecutados en la raíz del monorepo: `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`, `pnpm -r build` (después de `pnpm install` limpio, 440 paquetes).

| Paquete | Typecheck | Lint | Tests | Build |
|---|---|---|---|---|
| `packages/contracts` | PASS | n/d (sin script propio) | **49/49 PASS** (4 archivos) | PASS |
| `packages/tenant` | PASS | n/d | **15/15 PASS** (1 archivo) | PASS |
| `services/agent-gateway` | PASS | n/d | **10/10 PASS** (1 archivo) | PASS |
| `services/flows` | PASS | n/d | **8/8 PASS** (1 archivo) | PASS |
| `services/campaigns` | PASS | n/d | **5/5 PASS** (1 archivo) | PASS |
| `apps/web` (VOCERO 2.12.0) | PASS | **PASS** (eslint .) | **1714/1714 PASS** (141 archivos) | **PASS** (next build completo) |
| Total | 7/7 | PASS | **1801/1801** | 7/7 |

### Evidencia de la regresión de VOCERO (conservación de comportamiento)

- **142 rutas API** (`route.ts`) y **28 páginas** (`page.tsx`) compiladas por `next build` — coincide con la auditoría (142/28).
- **43 tablas** Drizzle en `apps/web/src/lib/db/schema.ts` — coincide con la auditoría.
- Suite unitaria completa en verde: 141 archivos, 1714 tests (77 s).
- Cero cambios de código fuente en la migración (ver `apps/web/PROVENANCE.md`).

### Correcciones durante la verificación (transparencia)

1. `ExecutionResult` no estaba exportado como tipo en contracts → añadido.
2. Regex de `ACTOR` no aceptaba la identidad lógica del agente con `#` (`agent:org_x#ventas`) → corregida.
3. `callerAction: "Ídem"` (4 caracteres) violaba la propia regla de documento ejecutable → texto explícito.
4. Audiencia de campaña aceptaba `{kind:"contactIds"}` sin ids → `refine` fail-closed añadido.
5. Test de bookings esperaba que `…Z` fuera inválido; en Zod 4 `offset:true` acepta UTC explícito → expectativa corregida (naive datetime sí se rechaza).
6. Cliente del agente componía mal la URL de despacho (duplicaba `/crm/dispatch`) → `dispatchUrl` es endpoint completo, como `BRAIN_DISPATCH_URL` en VOCERO.

## Inventario por paquete (alcance real de cada suite)

| Suite | Alcance | Vigías clave |
|---|---|---|
| `contracts/tests/errors.test.ts` | Catálogo congelado de 18 códigos (D-013), HTTP por código, envelope tipado | Renombrar/retirar un código del contrato ROMPE la prueba |
| `contracts/tests/context.test.ts` | Identidad triple (org/agent/actor), scopes, cabeceras §2 | agentId sin mapeo org:* se rechaza |
| `contracts/tests/dispatch-bot.test.ts` | Despacho canónico §4 + 13 rutas bot congeladas + esquemas | Las 13 rutas VOCERO se conservan exactas |
| `contracts/tests/v1-flows-campaigns.test.ts` | 9 rutas v1 (toda escritura exige Idempotency-Key), flujos §8, campañas §9, agenda §10 | Transiciones ilegales de campaña se rechazan |
| `tenant/tests/tenant.test.ts` | Fail-closed sin contexto, propagación async, no-cruce de orgs, eco de org, cabeceras | Sin contexto → error; eco distinto → tenant_mismatch |
| `agent-gateway/tests/client.test.ts` | Firma HMAC real sobre servidor HTTP, reintentos 5xx, códigos tipados (ai_paused, firewall_denied, rate_limited sin reintento), HITL 202, health sin_cerebro | Fail-closed sin apiKey/secreto |
| `flows/tests/hmac.test.ts` | Ventana ±300 s anti-replay, timing-safe, fail-closed sin secreto | Firma alterada y timestamps fuera de ventana se rechazan |
| `campaigns/tests/states.test.ts` | Máquina de estados 7 estados, estados terminales, checks JIT 50 ms, webhook leads | Transiciones ilegales y webhook sin org se rechazan |
| `apps/web` tests/unit | Suite heredada completa de VOCERO (141 archivos) | Regresión de comportamiento |

## Pendientes de ejecución (definidos, no ejecutados aún)

| Prueba | Cuándo | Estado |
|---|---|---|
| Batería T1-T15 de fuga multi-tenant sobre PostgreSQL real (MODELO_MULTI_TENANT §9) | F5 (S5.3), en CI | DEFINIDA — scripts RLS en `infra/sql/`; sin Docker en el sandbox de esta etapa |
| Guiones E2E de VOCERO (test:e2e:* con servidor y BD) | S4.3 | Reportados; requieren entorno con PostgreSQL |
| Prueba de vigilancia de fronteras entre los 14 dominios | S4.3 | PENDIENTE |
| Verificación de licencias desde lockfile + THIRD_PARTY_NOTICES | S4.1 (siguiente sprint) | PENDIENTE |

## Resultados S4.2 (2026-11-27) — reorganización en los 14 dominios

| Verificación | Resultado real |
|---|---|
| Typecheck monorepo | 6/6 Done, 0 errores |
| Lint monorepo | Done, 0 errores |
| Suite completa | **1.801** (apps/web 1.714/1.714 · contracts 49 · tenant 15 · flows 8 · campaigns 5 · agent-gateway 10) |
| Build (`next build`) | OK (28 páginas) |
| Rutas API | 142 bajo `src/app/api` (+2 `.well-known/` OAuth); `git diff` de rutas baseline↔HEAD vacío |
| Contratos | api-v1/openapi/bot-twin/despacho 70 verdes; contracts 49 verdes (catálogo congelado intacto) |
| Guardarraíles de dominio | notas-internas, stage-history-guard, ficha-guard, api-v1, conversions con rutas nuevas; invariantes intactas |
| Canarios regenerados con doble verificación | scrypt (better-auth) y SigV4 (spec AWS en Python vs implementación del código, coinciden) |

---

## Resultados S4.3 (2026-11-27) — fronteras entre dominios, PostgreSQL real y E2E

Comandos: `pnpm -r typecheck` · `pnpm -r lint` · `pnpm -r test` · `pnpm -r build`
· `pnpm --filter @whatspower/web test:multi-tenant` · self-test E2E documentado (036).

| Verificación | Resultado real |
|---|---|
| Typecheck monorepo | 6/6 Done, 0 errores |
| Lint monorepo | Done, 0 errores |
| Suite completa | **1.816** — apps/web **1.723/1.723 (142 archivos)** · contracts 49 · tenant 15 · flows 8 · campaigns 5 · agent-gateway **16** (2 archivos, uno contra el cerebro real) |
| Baseline VOCERO 1.801 | **Intacta**: 0 pruebas eliminadas o debilitadas; +15 nuevas (9 fronteras + 1 sobre HITL + 5 integración cerebro) |
| Build (`next build`) | OK — compilación completa |
| Rutas API | 142 bajo `src/app/api` (vigía permanente en `fronteras-dominios.test.ts`) |
| Batería multi-tenant (T1-T15 subset BD + audit + txns) | **26/26 PASS** sobre PostgreSQL 16.16 REAL (`whatspower_s43_bateria`, rol `app_runtime` con FORCE RLS) |
| Cobertura RLS | **39/39 tablas org-scoped** con `ENABLE + FORCE RLS` (defecto D-S43-1 corregido: antes 15/39) |
| Contratos versionados | contracts 49 verdes; vigía de 13 rutas bot del contrato contra los `route.ts` reales; 142 rutas congeladas |
| Fronteras de dominios | **9/9** (`fronteras-dominios.test.ts`): 14 dominios + Platform, 4 stubs honestos, grafo congelado de 38 aristas, 12 pares bidireccionales documentados, 2 ciclos conocidos congelados |
| AGENTE-GENERAL (integración real) | **5/5 contra el servidor FastAPI real** (health 200 healthy/ready; despacho → 404 tipado: endpoint `/crm/dispatch` PENDIENTE en el cerebro (R-AG-1); HITL approvals 200 con sobre real normalizado; `memory_store: not_configured` → T9 pendiente) |
| E2E real (self-test 036, servidor dev + PostgreSQL + wa-mock/ai-mock/cerebro-falso) | **269/302 checks verdes (0 FAIL)** en una sola corrida; la corrida se detiene por memoria del sandbox (4 GB) al inicio de la ráfaga R11 (700 peticiones); secciones R11+, ~33 checks, quedaron sin ejecutar en corrida continua |

### Defectos registrados y corregidos en S4.3 (§6 del mandato)

| ID | Defecto | Causa raíz | Corrección | Prueba anti-regresión |
|---|---|---|---|---|
| D-S43-1 | 24 de 39 tablas org-scoped sin RLS (credenciales Meta/IG/Messenger/TikTok/Google/Zoom, OAuth ×3, `member`, `invitation`, `media_asset`, …) | `003_rls_policies.sql` con lista fija de 22 nombres que no coincidía con las tablas reales | RLS dinámica por descubrimiento + valla estática que aborta si falta una; `004_grants.sql` para el rol `app_runtime` | Batería 26/26 (`test:multi-tenant`) — la batería es el vigía permanente |
| D-S43-2 | `approvalsPending()` del adaptador esperaba array plano; el cerebro real responde `{storage_scope, approvals}` | El adaptador se escribió contra el contrato §6 sin verificación contra el cerebro real | Normalización compatible (array o sobre) en `services/agent-gateway/src/client.ts` | Test de sobre real en `client.test.ts` + integración real en `cerebro-real.test.ts` |
| D-S43-3 | `POST /api/auth/sign-up/email` → 500 `SCHEMA_MISMATCH` (falta `invitation.createdAt`) | better-auth exige la columna; schema y migraciones de VOCERO no la tenían (invisible sin BD real) | Columna añadida a schema + migración aditiva `0033` (D-021) | Self-test E2E completo de registro; 269 checks verdes tras la corrección |

### Deuda y pendientes documentados (no ocultados)

1. **Ciclo de valores heredado** `conversations/inbox` (`ingest→reacciones→send→ingest`) — preexistente en VOCERO (verificado en `c370cc4`); congelado por vigía; refactor futuro fuera de S4.3 (D-020).
2. **T9 (memoria por tenant del cerebro)**: el `memory_store` de AGENTE-GENERAL está `not_configured` en core_only y su esquema aísla por `(agent_id, domain, user_id, context_id)` SIN dimensión de organización — pendiente lado cerebro (bloquea activación en producción, D-014).
3. **Endpoint `/crm/dispatch` en el cerebro**: 404 real; el despacho del CRM falla tipado hasta publicar el adaptador en AGENTE-GENERAL (R-AG-1).
4. **Runtime sobre el rol dueño**: el `DATABASE_URL` documentado conecta como `whatspower` (dueño/superusuario, ignora RLS). La valla de BD muerde al operar como `app_runtime` (probado); el cambio de rol de runtime queda como trabajo operativo de F5 (los grants ya están en 004).
5. **E2E corrida completa**: R11+ (~33 checks) sin verificar en corrida continua por memoria del sandbox (4 GB); en un host con ≥8 GB el mismo guion corre completo (`node --env-file=.env.e2e-036 scripts/e2e-selftest.mjs`).

---

## Resultados S4.4 (2026-11-27) — cierre de bloqueos del cerebro (R-AG-1 + T9)

Comandos: `pytest tests` (cerebro) · `pnpm -r test` · `pnpm -r typecheck` ·
`pnpm -r lint` · `pnpm -r build` · `pnpm --filter @whatspower/web test:multi-tenant`
· self-test E2E documentado (036).

| Verificación | Resultado real |
|---|---|
| Suite del cerebro AGENTE-GENERAL | **821/821** — baseline 781 intacta + 40 nuevas (15 memoria-org T9 + 25 integración `/crm/dispatch`) |
| Integración real CRM ↔ cerebro | **9/9** contra el uvicorn real (`cerebro-real.test.ts`): health con memoria configurada (T9), despacho real **200** `{accepted, event_id, approvalRequired:false}` (R-AG-1 cerrado), idempotencia real, firma HMAC manipulada → 401 tipado, organización cruzada → **403 `tenant_mismatch`** (envelope del catálogo), HITL 200, identidad de organización |
| Suite completa CRM | **1.819/1.819** — apps/web 1.723 (142 archivos) · contracts 49 · tenant 15 · flows 8 · campaigns 5 · agent-gateway **19**; baseline 1.816 íntegra, 0 pruebas eliminadas o debilitadas |
| Typecheck / lint / build | 6/6 Done · Done · OK |
| Rutas API / contratos / fronteras | 142 · 49/49 · 9/9 (vigías intactos) |
| Batería multi-tenant (PostgreSQL 16.16 real, clúster limpio `pgdata-s44`, 34 migraciones) | **26/26 PASS** — cobertura RLS **39/39 tablas org-scoped**; T1–T15, audit hash-chained, transacciones, credenciales e ISO |
| Memoria del cerebro por organización (T9) | 15/15 unitarias (`test_memory_org_isolation.py`: clave `(org_id, agent_id, domain, user_id, context_id)`, identidad↔org fail-closed, consultas cruzadas = 0 filas / `PermissionError`, migración legacy real sin pérdida) + negativas por HTTP |
| Vigía de contaminación del seed del cerebro | 0 hallazgos críticos (el puente vive en `albra_specialization/crm`, hook genérico `extra_extensions`; D-022) |
| E2E real (self-test 036, corrida continua, turbo dev + heap 2 GB) | **269/302 checks verdes (0 FAIL)** — parada reproducible al inicio de R11 por memoria del sandbox (3,9 GB; el guion completo exige ≥8 GB, condición del propio mandato); 4 configuraciones probadas (webpack/turbo × heap 1,6–2,5 GB); R11+ (~33 checks) sin verificar, nada simulado |

### Defectos registrados y corregidos en S4.4 (§6)

| ID | Defecto | Causa raíz | Corrección | Prueba anti-regresión |
|---|---|---|---|---|
| D-S44-1 | `SQLiteMemoryStore` con BD migrada leía `full_json` de la columna equivocada | acceso posicional `row[-1]` asumía `full_json` última; `ALTER TABLE ADD COLUMN org_id` la añade al final | acceso por NOMBRE de columna (`sqlite3.Row`) | `test_legacy_sqlite_database_migrates_without_data_loss` (BD legacy real → migración → lectura intacta) |
| D-S44-2 | health del cerebro sin `memory_manager` — T9 no verificable por HTTP | lista fija de componentes en `Runtime.health()` | componente añadido (genérico) | `cerebro-real.test.ts`: `memory_store` + `memory_manager` = `configured` |
| D-S44-3 | vigía de contaminación del seed en rojo (55 hallazgos `crm`) | primera ubicación del puente dentro de `src/albra_seed/` | puente en `albra_specialization/crm/bridge.py` + hook `extra_extensions`; el seed no importa dominio | `tests/contamination` 0 críticos; suite cerebro 821/821 |

### Pendientes documentados (no ocultados)

1. **E2E R11+ (~33 checks)** requiere host ≥8 GB (mandato); sandbox 3,9 GB —
   corrida continua detenida en la frontera física, misma de S4.3.
2. Rol runtime de BD y backplane SSE — trabajo operativo de F5 (heredado).
3. Activación en producción del puente: secretos fuertes, memoria persistente,
   autenticador real y firewall default-deny (riesgo S2 vigente para el demo).

---

## Resultados F5 (2026-11-28) — preparación y validación de producción

Comandos: `pnpm -r test` · `pnpm -r typecheck` · `pnpm -r lint` · `pnpm -r build` ·
`pnpm --filter @whatspower/web test:multi-tenant` · `node scripts/verificar-rol-runtime.mjs` ·
`node scripts/verificar-restauracion.mjs` · `infra/backup/prueba-persistencia-recuperacion.sh` ·
`pytest tests` (cerebro) · self-test E2E (036) · `vitest tests/unit/sse-backplane.test.ts`.

| Verificación | Resultado real |
|---|---|
| Suite completa CRM (`pnpm -r test`, con DATABASE_URL real y AGENTE_GENERAL_DIR al cerebro) | **1.825/1.825 PASS** — apps/web **1.729** (143 archivos: 142 + sse-backplane) · contracts 49 · tenant 15 · flows 8 · campaigns 5 · agent-gateway 19 (integración real cerebro 9/9 incluida) |
| Typecheck / lint / build | 0 errores · Done (tras corregir 2 variables muertas) · OK (7 paquetes) |
| Rutas API / contratos / fronteras | **142** (vigía) · 49/49 · **9/9** (grafo congelado con la arista F5 documentada D-027; ciclos sin nuevos) |
| Batería multi-tenant (PostgreSQL 16.16 real) | **26/26 PASS** — RLS **39/39 tablas org-scoped** (clon TEMPLATE de base migrada limpia) |
| **F5.1 rol runtime** (`verificar-rol-runtime.mjs`) | **24/24 PASS** — `whatspower_runtime` LOGIN miembro de `app_runtime`: solo DML+secuencias (44/44 tablas), DDL rechazado (CREATE/DROP TABLE, CREATE ROLE → 42501), fail-closed sin contexto, cruzado 0 filas/42501, DML en su org, audit append-only, app operativa (R1-R7) |
| **F5.2 backplane SSE** (LISTEN/NOTIFY, PostgreSQL real) | **6/6 PASS** — pg_notify de OTRA instancia llega al suscriptor local; exactly-once por instancia; payload >7900 viaja comprimido e íntegro; filtro por org; modo off conserva el contrato previo |
| **F5.3 ciclo respaldo→restauración→verificación** | **5/5 PASS** — 44/44 tablas con conteos idénticos, RLS 39/39 restaurada con FORCE, cadena de hash de audit_log íntegra, 34 migraciones, base operable (`pg_dump -Fc` + `pg_restore` 16.9 sobre servidor 16.16) |
| **F5.3 persistencia y recuperación** | **PASS** — marcador con nonce único sobrevive reinicio controlado (P3) y crash real SIGKILL al postmaster con replay de WAL (F3); cadena de hash íntegra tras ambos |
| Cerebro AGENTE-GENERAL (`pytest tests`) | **821 passed, 1 skipped** (el skip es `test_nvidia_glm_flash`: requiere `NVIDIA_API_KEY`, prueba en vivo condicionada al entorno) |
| E2E self-test 036 (turbo dev + heap 2 GB, :3260, corrida B corregida) | **270/302 checks OK, 0 FAIL** — parada reproducible al inicio de R11 por OOM del kernel (dmesg «Killed process next-server»; sandbox 3,9 GB; el guion completo exige ≥8 GB); corrida A abortada por defecto de configuración del arnés (D-F5-3, log conservado) |
| `/api/health` con campos F5 | verificado en el servidor real: `dbRole:"owner"`, `sse:{mode:"off", connected:null, ...}` — aditivo, sin romper el contrato previo |
| Escaneo de secretos del repo | sin hallazgos reales (0 tokens/claves en 1.272 archivos; solo fixtures E2E `password-e2e-*`) |

### Corrida E2E F5 (036)

Entorno reconstruido desde cero: BD `whatspower_036_e2e` limpia (34 migraciones +
audit_log), `.env.e2e-036` recreado (wa-mock/ai-mock/zoom-mock en la app,
BOT_API_KEY ≥16, AGENT_COALESCE_MS=1500, AGENT_COALESCE_LARGO_MS=1500,
AGENDA=on, BRAIN_DISPATCH_URL → cerebro falso 3261, WA_MOCK_ENABLED=true),
servidor dev turbo + heap 2 GB en :3260. Resultado al cierre: ver
`ENTREGA_F5.md` §pruebas. El host sigue en 3,9 GB RAM — el límite R11+
documentado en S4.4 sigue siendo condición física del sandbox, no del producto.

---

## Resultados CIERRE POST-F5 (2026-11-28) — checks restantes y controles del puente

Mandato: conservar `ff691d9` (CRM) / `7f6e908` (cerebro sin cambios); ejecutar
los checks restantes (R11 y posteriores); validar controles del puente; informe
en `ENTREGA_CIERRE_POSTF5.md`. Sin despliegue público.

| Verificación | Resultado real |
|---|---|
| **E2E R11 — PRIMERA EJECUCIÓN REAL** (sección FINAL del self-test 036; en S4.3/S4.4/F5 la corrida murió siempre antes de R11) | **11/11 checks OK, 0 FAIL** (`scripts/e2e-r11-postf5.mjs`, copia verbatim de `r11BotChecks` @ `ff691d9`; servidor dev estándar 036 :3260): ráfaga 700 peticiones → 30×401 + 670×429 por IP, cerebro 200 durante/después (freno por IP, no global), reconciliación BSUID↔teléfono, `/api/bot/context?waIdentity=bsuid:` 200, BSUID desconocido 404 — sin OOM (solo compila las rutas de R11) |
| Contabilidad «302» | guion = 301 puntos `ok()` (+1 definición); total EN EJECUCIÓN dinámico (bucles ×iteración; ramas por banderas). **Estado: 270 (F5 corrida B) + 11 (R11) = 281 checks con evidencia individual, 0 FAIL acumulado. «302/302» NO declarado** — exige corrida continua completa en host ≥8 GB (checklist D6) |
| Verificador rol runtime (re-ejecutado) | **24/24 PASS** — clon TEMPLATE; DDL → 42501; fail-closed; cruzado 0 filas/42501; audit append-only; hash encadenado |
| Backplane SSE (re-ejecutado, PG real) | **6/6 PASS** — exactly-once por instancia; filtro por org; >7900 gzip+base64 |
| Ciclo respaldo→restauración→verificación (re-ejecutado) | **5/5 PASS** — V1 conteos 44/44 idénticos; V2 RLS 39/39+FORCE; V3 hash íntegro; V4 34 migraciones; V5 operable |
| Persistencia y recuperación (re-ejecutado) | **PASS** — P3 reinicio controlado (nonce sobrevive) + F3 crash SIGKILL con replay de WAL; cadena íntegra. **ADEMÁS recuperación real no planificada**: el clúster sobrevivió al reciclado del sandbox con replay de WAL y BD F5 intactas |
| Adaptador ↔ cerebro REAL `7f6e908` | **19/19 PASS** (`services/agent-gateway`): 11 unitarias fail-closed + 8 integración (health, T9 configured, `/crm/dispatch` 200 R-AG-1, idempotencia, HMAC manipulada → 401 tipado, org cruzada → 403 `tenant_mismatch`, HITL 200, X-Org-Id+firma) |
| `/api/health` | vivo: `ok:true`, 2.12.0, `dbRole:"owner"`, bloque `sse` (contrato F5) |
| Gate FR-080 verificado en vivo | con `next start` (NODE_ENV=production) los mocks → **404** (comportamiento de seguridad del producto, correcto; el arnés E2E exige dev) |
| Preservación | `git status` = solo adiciones (runner + docs); **142 rutas** intactas; vigía de stubs intacto (4 stubs «solo README»); cerebro sin tocar |

### Hallazgos de entorno (NO defectos de producto)

| ID | Hallazgo | Causa raíz | Tratamiento |
|---|---|---|---|
| D-CP-1 | app arrancaba contra `DATABASE_URL=file:…/custom.db` (ECONNREFUSED) | el sandbox inyecta `DATABASE_URL` global; `node --env-file` no sobreescribe variables existentes | operativo: `env -u DATABASE_URL`; sin cambio de producto |
| D-CP-2 | mocks 404 con servidor de producción | FR-080 `isMockEnabled()` exige `NODE_ENV !== "production"` (por diseño) | documentado como seguridad del producto; arnés E2E en dev (igual que F5) |

## B1 — Fase B1 del ADR-001 (D-040, 2026-12-01)

| Verificación | Resultado | Nota |
|---|---|---|
| Suite unitaria apps/web | **156/156 archivos · 1897/1897** | 25 pruebas B1 nuevas (`consentimiento` 12, `candados` 6, `superficie-b1` 7); con PostgreSQL real también pasan las 4 ambientales de sse-backplane |
| Migraciones | 38/38 aplicadas | runner manual del sandbox; `OK 0037_consentimiento_supresion_candados (16 sentencias)` |
| Batería multi-tenant T1-T15 | **26/26 · exit=0** | PostgreSQL 16.4 real; la valla estática de 003 cubre las 3 tablas nuevas |
| Arnés B1 (`b1-contra-postgres.ts`) | **28/28 · exit=0** | camino de la APP: fail-closed, org-scoped, audit trail, lease (carrera 8→1), RLS runtime |
| Doctor | 12 ✓ · 0 ✗ · 1 aviso | nueva sección «Consentimiento y candados (B1)»; el aviso es por las orgs de prueba del arnés |
| Vigías conscientes | en verde | rutas 151→157; dominios 15; grafo sin aristas nuevas; OpenAPI bot 16 / v1 28; ACCIONES_AUDIT 10 |

## B2 — Fase B2 / Parte C del ADR-001 (D-041, 2026-12-01)

| Verificación | Resultado | Nota |
|---|---|---|
| Suite unitaria apps/web | **157/157 archivos · 1903/1903** | 6 pruebas B2 nuevas (`superficie-b2`: eco de organización, lock por contacto, 422 con dos llaves) |
| Arnés B1 re-ejecutado | **28/28 · exit=0** | tras ampliar el contrato (eco + contacto) — sin regresión |
| Doctor | 0 ✗ | 10 ✓ · 1 aviso (orgs de prueba del arnés). **Observación abierta:** la cifra baja de 12 ✓ (B1) a 10 ✓ sin explicación registrada; el doctor no es gate de CI — ver D-042 |
| Suite 2A (WHATSPOWER) | **320/320** + tsc limpio | +11 contrato del puerto (`crmport-contrato`) +5 wiring (`crmport-wiring`); default `albra` byte a byte el histórico (T-WIRE-01: 0 llamadas) |
| Suite 2B (WHATSPOWER-ULTRA) | **252/252** + tsc limpio | +6 contrato +7 wiring; checks JIT al dueño; dueño caído → SKIPPED_*_UNAVAILABLE |
| **E2E tri-servicio** | **24/24 · exit=0 · SENT=0** (versión del arnés en B2, sin S7; la versión actual —con S7— da **32/32**, ver la tabla de cierre al final) | `apps/web/scripts/e2e-triservicio.mjs`: CRM (next dev, ORG_RESOLUCION=llave) + 2A (:3003) + 2B (:3004) reales por HTTP; `dispatched_at` null en TODOS los ítems de 2B (verificado en BD); guard `DISPATCH_BLOCKED_BY_SAFETY_GUARD` como evidencia de la salvaguarda |
| Vigías CRM | en verde | rutas 157 (sin rutas nuevas); dominios 15; grafo SIN aristas nuevas (el read-path del candado reusa la resolución de identidad del dominio conversations); OpenAPI bot 16 / v1 28; ACCIONES_AUDIT 10 |

---

## Verificación de integración B2 y CI en los 3 repos (2026-12-01)

| Verificación | Resultado | Evidencia |
|---|---|---|
| CRM (`2543a46`) `pnpm -r typecheck` / `lint` / `test` / `build` | **exit `0`** | `apps/web`: `157 passed`, `1899 passed \| 4 skipped (1903)`; `contracts`: `49/49`; `tenant`: `15/15`; `agent-gateway`: `11 passed \| 8 skipped`; `next build` OK |
| E2E tri-servicio (`e2e-triservicio.mjs`, S0–S7) | **32/32 · exit `0` · SENT=0** | CRM + 2A + 2B reales por HTTP (`ALLOW_REAL_DISPATCH=false`); **S7 (CRM caído)**: `SKIPPED_SUPPRESSION_UNAVAILABLE` en 2B y `suppression_unavailable` en 2A |
| CRM scripts en BD nueva (`whatspower_b2_scripts_new`) | **exit `0`** | `bateria-multi-tenant.mjs` **26/26** · `verificar-rol-runtime.mjs` **27/27** (`PASSWORD_UNCHANGED=True` en `pg_authid`) · `verificar-restauracion.mjs` (`pg_dump`/`pg_restore`) **5/5** |
| 2A (`5a5559a`) `tsc` + `check:pii` + `npm test` | **exit `0`** | `44 suites`, `378/378` |
| 2B (`0c4aab3` / `79531e1` / `0c32690`) | **exit `0`** | `DP-14` aislada `20/20`, suite completa `3/3` (`438/438`), `tsc`, `lint`, `build`, `check:pii`, `scan-secrets`, `scan-secrets-history`, `audit-baseline` (`98/98`, `0` no autorizados) |
| **CI GitHub Actions (PRs `#1`, `#2`, `#3` → `main`)** | **3/3 SUCCESS** | CRM run `46743929374` (`e185063`, `--frozen-lockfile` + `typecheck` + `lint` + `test` + `build`) · 2A run `46746714675` (`5a5559a`) · 2B run `46748042986` (`0c32690`) |

---

## Verificación del aislamiento de BD y su interlock (2026-12-01, D-043)

| Verificación | Resultado | Evidencia |
|---|---|---|
| Estado de la BD del proyecto | **0/38 tablas org-scoped con RLS** · rol `whatspower` **SUPERUSER** · `app.current_org` = `null` | consultas a `pg_class`/`pg_roles` sobre PostgreSQL 16 local |
| `pnpm doctor` (sección nueva «Aislamiento de BD (RLS)») | **✓ «RLS no aplicada (0/38): el aislamiento efectivo es scoped()»** | salida real del CLI compilado (`esbuild` + `node`) |
| BD desechable con `infra/sql/003_rls_policies.sql` aplicado · rol dueño superusuario | **aviso «INERTE»** — «2 filas sin contexto · 2 con contexto» | la política existe y no filtra: PostgreSQL la ignora para SUPERUSER |
| Misma BD · rol `NOSUPERUSER NOBYPASSRLS` | **✗** — «0 filas sin contexto · 2 con contexto: la app NO fija app.current_org» | fail-closed real: activarlo sin contexto deja la app ciega |
| Pruebas unitarias del evaluador (todas las ramas) | **10 nuevas · `doctor.test.ts` 36/36** | `node node_modules/vitest/vitest.mjs run tests/unit/doctor.test.ts` |

La BD desechable y el rol de prueba se eliminaron al terminar; ninguna base ni rol del proyecto se modificó.

---

## Paquete agent-runtime (`@whatspower/agent-runtime`) — fusión AGENTE-GENERAL-NODEJS (2026-12-04)

| Verificación | Resultado | Evidencia |
|---|---|---|
| Baseline del gemelo (`e707092`) antes de integrar | **703/703 · exit=0** | suite original en sandbox (node v24.22.3) |
| `agent-runtime` tras la especialización CRM | **723/723 · 52 archivos · exit=0** | 703 del gemelo + 20 pruebas nuevas: paridad de contratos (7), auth con cliente real del gateway (6), turno hidratado (7) |
| Paridad de contratos `crm/contracts.ts` ↔ `packages/contracts/src/dispatch.ts` | **7/7** | mismas claves de primer nivel; payload válido → parse idéntico (JSON igual) con defaults equivalentes; 9 payloads rotos rechazados por AMBOS zod (v3.25.76 vs v4.6.7 en el mismo proceso); campos extra ignorados; `DISPATCH_ACK` con `z.literal(true)` ambos; `contracts.ts` sin importar `@whatspower/contracts` (aislamiento zod) |
| Autenticación `AGENT_API_KEY` (cliente REAL `services/agent-gateway/src/client.ts`) | **6/6** | production: dispatch firmado → ACK 200 + entrega por bot API; bearer equivocado → 401; sin autenticador → 503 fail-closed; sin bot API → 503; dev con clave (dev_token rechazado) y fallback dev_token sin clave; health público + approvals `[]` + EXECUTION_RESULT parseado por el contrato v1-api del CRM |
| Turno hidratado completo | **7/7** | profile (Bearer + X-Org-Id) → context **por `conversationId`** (nunca identity; `conversation.test=true` incluido) → typing → `POST /api/bot/llm/chat/completions` con `model` del perfil y tools → tool-calls ejecutados (`PUT /api/bot/ficha`, `POST /api/bot/stage` validado contra `nextStages`, `handoff`) → `POST /api/bot/messages` con `dispatchId`+`dropIfSuperseded`; `409 dispatch_superado` no-op limpio; gates (human_active/aiPaused/evento) sin LLM ni entrega; `llm: null` aborta sin contexto/LLM/entrega; límite de 6 iteraciones → cierre sin herramientas (7 llamadas LLM) |
| Workspace completo (Postgres real :5433, migraciones 38/38) | **exit=0** | `pnpm -r typecheck` 0 · `pnpm -r lint` 0 · `pnpm -r test`: contracts 49/49, **agent-runtime 723/723**, apps/web 157 archivos **1926/1926**, tenant 15/15, agent-gateway 11 passed \| 8 skipped · `pnpm -r build` 0 |
| Arranque unificado (ecosistema completo) | **5/5 saludables · exit=0** | CRM :3000, QR :3002, 2A :3003, 2B :3004, **agent-runtime :3005** (`/api/v1/health` 200); boot real: `HMAC=configurado`, `bot API configurada`, `LLM crm_proxy`, `auth AGENT_API_KEY (dev+prod)`; dispatch firmado en vivo 200 ACK, firma adulterada 401, bearer malo 401; `--stop` libera los 5 puertos (verificación POSIX nueva) |
| Vigías y fronteras | en verde | `test_contamination` 3/3 (albra_seed SIN marcadores de dominio); CRM sin cambios en `apps/web/src/server/*` ni en el grafo congelado (suite del CRM 1926/1926 lo confirma) |

---

## Cableado del ecosistema y smoke determinista (2026-12-04, D-048)

| Verificación | Resultado | Evidencia |
|---|---|---|
| **Smoke del ecosistema** (`pnpm ecosistema:smoke`) | **OK (10 pasos)** | CRM + agent-runtime + 2A + 2B reales; respuesta IA con `ficha.zona=Chapinero`, `mover_etapa` → `SMOKE_AVANZAR`, `handoff_at=true`, compuertas de humano y de IA pausada, campaña 2B `SENT=0 · SKIPPED=1 · SKIPPED_NO_CONSENT` |
| **`TENANT_MISMATCH`** | **desaparecido** | eco `organizationId: org_y61536kydlt73sxlus42` en `/api/bot/lock` y `/api/bot/consentimiento`; el arranque descubre la organización real y la usa en las credenciales de 2A/2B |
| **401 del despacho** | **desaparecido** | despacho firmado de prueba → **ACK** del cerebro (3 arranques); `X-Signature` incorrecta → **401**; sin `Authorization` → **401** |
| `/api/v1/health` del cerebro | `ok · runtime_ready` | 30 componentes registrados, `uptime` creciente |
| CI de las PR del cableado | **success** | #6 `7bed8be` (run `47362073441`), #7 `21fea99` (run `47416814035`) |
| Diagnóstico del bucle de herramientas | **el runtime correcto; el instrumento mal** | LLM falso instrumentado: llamada 1 `[system,user]` pide `guardar_ficha`; llamada 2 `[system,user,assistant,tool]` recibe `{"ok":true,…}` y produce el texto; `contact.ficha` escrito y mensaje `ai_generated=true` |

**Entorno de la corrida:** PC de 7,5 GB de RAM con ~3 GB libres. Con la máquina cargada (0,4-0,6 GB libres) el mismo smoke daba 8-9/10 y 2B fue matado dos veces por falta de memoria: los fallos eran de tiempo (compilación de dev 10-48 s y `TIMEOUT_DEFAULT_MS = 2000` en el `CrmPort` de 2B), no de lógica.
