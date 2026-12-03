# SESIÓN 2026-12-04 — AGENT-RUNTIME: el gemelo Node de AGENTE-GENERAL vive en el CRM

**Tarea:** fusionar `ALBRA8/AGENTE-GENERAL-NODEJS` (MIT, commit `e707092`) dentro de
`CRM-WHATSPOWER/services/agent-runtime/` (`@whatspower/agent-runtime`), manteniendo al CRM
(`apps/web`) como el único «chaleco» (UI, auth, canales/QR, PostgreSQL + RLS, perfil/conocimiento
y llaves de IA). Rama de trabajo: `integracion/b2-unificacion` (derivada de `origin/main`
`b416d62`; sin tocar `main`, sin force push — la rama remota quedó en `e2d4a48`, ancestro
fast-forward).

## 1. Alcance autorizado

Los 5 pasos del encargo, con sus invariantes no negociables:

1. Incorporar el paquete `services/agent-runtime/` (semilla + especialización + tests + configs).
2. Endurecer autenticación en `serve_main.ts` (Bearer timing-safe con `AGENT_API_KEY` en
   development Y production; fallback `dev_token` SOLO development; fail-closed 503 en
   production sin `AGENT_API_KEY` o `ALBRA_CRM_HMAC_SECRET`).
3. Conectar `TurnExecutor` y el proveedor LLM exclusivamente al CRM (proxy `/api/bot/llm`,
   hidratación por `conversationId`, bucle de herramientas).
4. Cablear `scripts/arrancar-ecosistema.mjs` (`:3005`, secretos compartidos, salud y logs).
5. Pruebas y verificación obligatoria (suite completa, arranque unificado, documentación).

Invariantes verificados a posteriori: cero Python y cero duplicación (no se copió
`dashboard/` ni auth ni canales/QR); pureza de `albra_seed` (`test_contamination` en verde:
los marcadores `crm/whatspower/whatsapp/vestro` siguen prohibidos dentro de la semilla); el
CRM no fue tocado en `apps/web/src/server/*` ni en `tests/unit/fronteras-dominios.test.ts`
(`GRAFO_CONGELADO` y las 157 rutas intactas — la suite del CRM 1926/1926 lo confirma).

## 2. Hechos con evidencia

### Paso 1 — paquete incorporado

| Hecho | Evidencia |
|---|---|
| Copia desde AGENTE-GENERAL-NODEJS `e707092` | `src/albra_seed/` completo, `src/albra_specialization/` (solo `index.ts`, `layer.ts`, `crm/`), `tests/`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `LICENSE`, `THIRD_PARTY_NOTICES.md` — 297 archivos rastreados, sin `node_modules` ni artefactos |
| `package.json` del paquete | `@whatspower/agent-runtime`, `private`, MIT, `type: module`, `engines.node >=22.5.0`; scripts `typecheck/build/test/dev` (`dev` = `node --experimental-strip-types src/albra_specialization/crm/serve.ts`); SIN script `lint` (igual que `services/agent-gateway`) para que `pnpm -r lint` siga en verde; deps `zod ^3.25.0`, devDeps `@types/node ^24`, `typescript ^5.9`, `vitest ^3.2` |
| Baseline del gemelo antes de tocar nada | suite del repo origen en el sandbox: **703/703** (node v24.22.3) |
| Symlink win32/EPERM (`test_small_gaps_b.test.ts` ~línea 917) | `try/catch` alrededor de `symlinkSync` con retorno temprano SOLO cuando `process.platform === "win32" && err.code === "EPERM"`; el guard de symlinks en producción no se debilita |
| Lockfile | `pnpm-lock.yaml` solo AÑADE el importer `services/agent-runtime` (+244 líneas, zod 3.25.76 aislado); higiene E-7/H-06 preservada |

### Paso 2 — autenticación endurecida

| Hecho | Evidencia |
|---|---|
| `SharedSecretAuthenticator` (`crm/auth.ts`) | kind `"external"` (válido en production), comparación timing-safe del token completo con `timing_safe_equal_str` de la semilla; principal `crm-gateway` con `crm:dispatch`, `execution:read:any`, `approval:list`, `approval:decide` |
| `serve_main.ts` | `AGENT_API_KEY` en dev Y prod; fallback a `DevTokenAuthenticator` SOLO en development sin ella; en production sin `AGENT_API_KEY` NO se registra autenticador (fail-closed) y se registra `crm_bridge.auth_fail_closed` en el log; sin HMAC en production → `crm_bridge.hmac_fail_closed` |
| Puente fail-closed antes de mirar el token | `handle_dispatch` paso 2: sin autenticador → **503** (antes devolvía 401 tras pedir el token); `add_firewall_rule: true` siempre en `serve_main` (la especialización instala SU regla; bearer+HMAC+contrato+tenant+rate la preceden) |
| Compatibilidad con `services/agent-gateway/src/client.ts` | prueba con el CLIENTE REAL (`test_dispatch_auth.test.ts`): `POST /crm/dispatch` (ACK 200 + entrega), `GET /api/v1/health` público, `GET /api/v1/approvals/pending` (`[]`), `GET /api/v1/execution/:id` parseado por `EXECUTION_RESULT` (v4) — 6/6 |

### Paso 3 — TurnExecutor y LLM exclusivamente al CRM

| Hecho | Evidencia |
|---|---|
| Extensión agnóstica de tool-calling en la semilla | `providers/base.ts`: `ProviderToolSpec`, `ProviderToolCall`, `ProviderChatMessage` (role `tool` + `tool_call_id`; assistant con `tool_calls`), `ProviderToolChoice`, `ProviderRequest.tools/tool_choice`, `ProviderCompletion.tool_calls`; `providers/openai.ts` serializa el wire (solo cuando existen) y lee `tool_calls` del `choices[0].message` — sin nombres de dominio |
| `CrmLlmProvider` (`crm/llm_provider.ts`) | `LLMProvider` (`name: crm_proxy`, external) que hace `POST {ALBRA_CRM_BOT_API_URL}/api/bot/llm/chat/completions` con `Authorization: Bearer <ALBRA_CRM_BOT_API_KEY>` + `X-Org-Id`; el `model` SIEMPRE viene del turno (`profile.llm.model`); llamadas SIN model (sondas de `Runtime.birth`) caen al Mock de la semilla — jamás una llamada real sin modelo |
| Registro Birth Contract §2 | `register_crm_provider_router(runtime, bot_api)` ANTES de `runtime.startup()`: el router default de la semilla (solo Mock) no llega a crearse; sin bot API (dev dry) no se registra nada |
| Hidratación | `crm/bot_client.ts`: `GET /api/bot/profile` con **caché TTL 30 s por orgId**; `llm: null` → aborta limpio (`llm_not_configured`); `GET /api/bot/context?conversationId=...` (**NUNCA por `identity`** — la ruta del CRM excluye conversaciones `isTest` del Laboratorio por identidad; probado con `conversation.test=true`) |
| Gates ANTES de pensar | `humanActive === true` (defensivo) / `contact.aiPaused === true` (contexto o evento firmado) / `conversation.aiEnabled === false` o `handoffAt` → no-op limpio SIN llamar al LLM ni a typing ni entregar (4 pruebas) |
| Bucle de herramientas (máx. 6) | `turn_executor.ts`: system prompt con perfil (`name/tone/instructions/escalationRules/greeting/role`) + kb + ficha/etapa/nextStages/citas/ventana del contexto; herramientas filtradas por `profile.tools` (`ficha`→`guardar_ficha`, `etapa`→`mover_etapa`, `agendar|reprogramar`→`consultar_disponibilidad`+`agendar_cita`, `escalar`→`escalar_humano` **SIEMPRE activa**); `mover_etapa` se valida localmente contra `context.lead.nextStages` (etapa prohibida NO llega al CRM y el modelo recibe el error y cierra); al agotar 6 iteraciones cierra SIN herramientas |
| Entrega | `POST /api/bot/messages` con `{conversationId, text, dispatchId: event.event_id, dropIfSuperseded: true}`; `409 dispatch_superado` y `409 ai_paused` = no-op limpio (dropped, sin reintento); 5xx reintenta con backoff; 4xx permanente honesto |
| Traza consultable | `ExecutionRunner.run_external` (extensión agnóstica): RECEIVE → HYDRATE → TYPING → REASON → RESPOND sobre la MISMA `ExecutionTrace`/auditoría de la semilla |
| EXECUTION_RESULT en la forma del CRM | `crm/execution_result.ts` + `Router.override` (mecanismo genérico): `GET /api/v1/execution/:id` responde `{executionId, status, startedAt, finishedAt, steps[{seq, tool, status, detail?}]}` (v1-api, zod ^4 del CRM) sobre la misma `get_trace` — el cliente del gateway ya lo parsea (probado) |

### Paso 4 — ecosistema

| Hecho | Evidencia |
|---|---|
| `PUERTO_AGENT_RUNTIME = AGENT_RUNTIME_PORT ?? 3005` | incluido en `PUERTOS_ECOSISTEMA()` → el `--stop` libera `:3005` |
| Secretos compartidos | `secretosDelCerebro()`: reusa `AGENT_API_KEY`/`ALBRA_CRM_HMAC_SECRET` de `apps/web/.env` o los genera UNA vez y persiste en `.logs-ecosistema/agent-runtime.secrets.json` (mode 0600); mismo par para CRM y runtime |
| Servicio en :3005 | `node --experimental-strip-types src/albra_specialization/crm/serve.ts` con `APP_ENV=production` (por defecto), `ALBRA_DEV_TOKEN` efímero (inerte: hay `AGENT_API_KEY`), `ALBRA_CRM_BOT_API_URL=http://127.0.0.1:3000`, `ALBRA_CRM_BOT_API_KEY=BOT_API_KEY`, `ALBRA_MEMORY_DB` en `.logs-ecosistema`, log `agent-runtime.log` |
| CRM con cerebro | env del CRM: `BRAIN_DISPATCH_URL=http://127.0.0.1:3005/crm/dispatch`, `BRAIN_HEALTH_URL=http://127.0.0.1:3005/api/v1/health`, `AGENT_API_KEY`, `ALBRA_CRM_HMAC_SECRET` (respetando lo que ya esté en `.env`) |
| Salud | espera de `http://127.0.0.1:3005/api/v1/health` junto a CRM/2A/2B/QR; log `.logs-ecosistema/agent-runtime.log` |
| Corrección honesta del `--stop` en POSIX | `pidsEscuchando()` usaba `netstat -ano` (solo Windows) y en Linux devolvía vacío: daba `[OK]` falso con un servidor vivo. Ahora usa `ss -ltnp` en POSIX y escala a SIGKILL tras 4 s; verificado con el 2A que ignora SIGTERM |

## 3. Resultados de verificación (comandos y salidas reales)

| Verificación | Resultado | Evidencia |
|---|---|---|
| Baseline del gemelo `e707092` en sandbox | **703/703 · exit=0** | `npx vitest run` en AGENTE-GENERAL-NODEJS antes de copiar |
| `corepack pnpm --filter @whatspower/agent-runtime typecheck` | **exit=0** | `tsc --noEmit` limpio tras todos los cambios |
| `corepack pnpm --filter @whatspower/agent-runtime test` | **723/723 · exit=0** (52 archivos) | 703 del gemelo + 20 nuevos: paridad 7, auth 6, turno hidratado 7 |
| `corepack pnpm -r typecheck` | **exit=0** | 6 de 7 proyectos (agent-runtime incluido) |
| `corepack pnpm -r lint` | **exit=0** | `apps/web lint: Done` (agent-runtime sin script lint, como agent-gateway) |
| `corepack pnpm -r test` (Postgres real :5433, migraciones 38/38) | **exit=0** | `contracts` **49/49** · `agent-runtime` **723/723** · `apps/web` **157 archivos, 1926/1926** · `tenant` **15/15** · `agent-gateway` **11 passed \| 8 skipped** |
| `corepack pnpm -r build` | **exit=0** | `next build` OK + `tsc -p tsconfig.build.json` del paquete |
| Arranque unificado `node scripts/arrancar-ecosistema.mjs --no-browser` | **exit=0 · 5 servicios saludables** | CRM :3000, QR :3002, 2A :3003, 2B :3004, **agent-runtime :3005** — `/api/v1/health` 200 en los cinco |
| Boot del puente (log real) | production, `HMAC=configurado`, `bot API configurada`, `LLM: crm_proxy (via /api/bot/llm del CRM)`, `auth: AGENT_API_KEY (dev+prod)` | `.logs-ecosistema/agent-runtime.log` |
| Dispatch firmado EN VIVO con los secretos del arnés | **200 ACK** `{accepted:true, execution_id}` · firma adulterada → **401** · bearer malo → **401 invalid_token** | `EXECUTION_RESULT` posterior: `{executionId, status:"succeeded", steps:[RECEIVE, HYDRATE]}` — la instancia sin organización hace abortar el turno LIMPIAMENTE en HYDRATE (sin LLM, sin entrega: fail-closed honesto, el CRM sin org no da perfil) |
| `--stop` | **exit=0** · `3000/3002/3003/3004/3005 libres` verificado con `ss -ltn` | ciclo completo start→stop repetido 2 veces |
| Pureza y fronteras | `test_contamination` **3/3** · vigías del CRM en verde (rutas 157, sin dominio nuevo, grafo congelado intacto) | dentro de las suites arriba |

## 4. Decisiones tomadas (para DECISION_LOG en la próxima revisión rectora)

1. **El LLM del runtime es SIEMPRE el proxy del CRM** (`crm_proxy`); sin perfil con `llm.model`
   no hay turno (aborto limpio, sin fallbacks locales). El Mock de la semilla queda para las
   sondas internas (birth) — resuelve el arranque sin acoplarse a la red.
2. **`agentId`/`organizationId` se congelaron con los regex D-014 del CRM** en el espejo
   `contracts.ts` (la paridad los detectó como divergencia real del sketch) y `DISPATCH_ACK`
   usa `z.literal(true)` como el contrato del CRM; el no-op limpio del puente quedó tipado
   aparte (`DispatchDroppedAckSchema`, `accepted: false` + `dropped: true`), que es la
   respuesta terminal documentada del sketch, no parte del ACK del CRM.
3. **EXECUTION_RESULT sirve la forma v1-api del CRM** vía `Router.override` (mecanismo
   genérico nuevo en la semilla): el resumen genérico de la semilla sigue disponible para
   quien no pise la ruta; el gateway del CRM parsea la forma congelada sin adaptadores.
4. **El `--stop` del ecosistema ahora verifica puertos también en POSIX** (`ss -ltnp`) y
   escala a SIGKILL tras 4 s: el comportamiento anterior daba éxito falso en Linux.

## 5. Pendientes y próximo paso

- **B3/B4 del ADR-001** siguen a la espera de orden expresa (sin cambios en esta sesión).
- El dispatch en vivo contra instancia SIN organización aborta limpio en HYDRATE
  (`profile_unavailable`): es el comportamiento diseñado; una instancia real (con org,
  perfil, kb y llave de IA) ejecuta el turno completo, cubierto por las pruebas de
  integración con el fake CRM.
- Rotar el PAT usado para el push (expuesto en el chat por el canal de trabajo) y, en
  general, mover los secretos del arnés a un gestor (los de `.logs-ecosistema/` son locales
  del sandbox con mode 0600 y `gitignored`).
- Sin registro de secretos ni credenciales en este documento (regla de sesión §6).
