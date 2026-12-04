# SESIÓN 2026-12-04-b — Cableado del ecosistema (401 y TENANT_MISMATCH) y smoke determinista

## 1. Objetivo y alcance autorizado

- Poner al día el repo tras la fusión del `agent-runtime` (PR #5) y el trabajo de cableado en `fix/cableado-ecosistema`.
- **Revisar y fusionar la PR #6** (despacho firmado con los secretos del contrato, organización real en 2A/2B, `--stop` seguro, smoke del ecosistema).
- Repetir en el PC la prueba general (`pnpm ecosistema:smoke`) para confirmar que **desaparecen los 401 y el `TENANT_MISMATCH`**.
- Documentar en `CONTEXTO CRM`. Sin force push; `main` solo avanza por PR fusionada.

## 2. Estado del repo al empezar

`main` había avanzado sin esta sesión: PR #5 fusionó **`@whatspower/agent-runtime`** (`services/agent-runtime`, gemelo Node de AGENTE-GENERAL, commit upstream `e707092`) y el arranque unificado pasó a levantarlo en `:3005` (el único cerebro, D-003). Rama de trabajo: `fix/cableado-ecosistema` en `d609e06`.

## 3. PR #6 — revisión y fusión

Revisado el código sensible: `brains/contract.ts` (`firmarContrato` = HMAC-SHA256(cuerpo crudo + `X-Timestamp`, hex sin prefijo, byte a byte la fórmula del puente), `envolverEvento`), `brains/config.ts` (los DOS secretos dedicados `AGENT_API_KEY` + `ALBRA_CRM_HMAC_SECRET`, fail-closed con longitud mínima 16, URL sin credenciales) y `arrancar-ecosistema.mjs` (`--stop` con pertenencia por línea de comandos/directorio y `--forzar` para ajenos).

**Fusionada** como `7bed8be` (`Merge pull request #6`), con CI `success` en el head `23d53b3`.

Además de lo aportado por la PR, esta sesión corrigió en el propio smoke (commit `23d53b3`):

| Defecto | Corrección |
|---|---|
| `salud()` con 2 s daba «caído» un servicio vivo (el CRM tardaba 1,6-6 s) | 10 s |
| Descubrimiento de organización con 5 s se leía como «sin organización» (en dev la ruta compila 20-45 s) | 60 s |
| Insertaba credencial de WhatsApp y chocaba con `meta_credentials_org_uq`; sobrescribía la credencial de IA y el interruptor del Agente sin devolverlos | Reutiliza la conexión existente; guarda y **restaura** IA e interruptor; solo crea credencial de humo si no hay ninguna y la borra al final; higiene de restos `SMOKE_WABA`/`smoke_pn_` al arrancar |

## 4. Verificación de los dos fallos

### 4.1 El 401 (despacho CRM → cerebro)

| Prueba | Resultado real |
|---|---|
| Arranque unificado: despacho firmado de prueba | **ACK** del cerebro (`evt_cableado_…`), tres arranques distintos |
| `POST /crm/dispatch` con `X-Signature` incorrecta | **401** |
| `POST /crm/dispatch` sin `Authorization` | **401** |
| `/api/v1/health` del cerebro | `status: ok · runtime_ready: true · 30 componentes registrados` |

Conclusión: el CRM firma como exige CONTRATOS_INTEGRACION §2 (Bearer + HMAC cuerpo+timestamp + `X-Org-Id`) y el puente rechaza lo que no casa. El 401 de la prueba general anterior tenía esa causa y está cerrado.

### 4.2 El `TENANT_MISMATCH` (organización «principal» inventada)

El arranque descubre la organización real por el eco de la API bot del CRM (o `ORG_ID`) y la usa en `WHATSPOWER_CRM_BOT_API_KEYS`, `INTERNAL_API_KEYS`/`ADMIN_API_KEYS` y `ORG_SERVICE_CREDENTIALS`/`WHATSPOWER_ORG_CREDENTIALS`:

```
[OK] Organización del CRM descubierta: org_y61536kydlt73sxlus42 (se usa en las credenciales de 2A y 2B)
```

Respuestas del CRM con su eco, consultadas directamente:

```
GET /api/bot/lock?contacto=3215550019            → organizationId: org_y61536kydlt73sxlus42 · locked:false
GET /api/bot/consentimiento?contacto=…&channel=… → organizationId: org_y61536kydlt73sxlus42 · contactable:false
```

Y la prueba que importa — paso 7 del smoke, campaña real en 2B con un contacto sin consentimiento:

```
SENT=0 · SKIPPED=1 · ítems=SKIPPED_NO_CONSENT · SIN TENANT_MISMATCH
```

## 5. Diagnóstico de los dos pasos que fallaban (2 y 4)

En el primer intento con la máquina despejada el smoke daba 8/10; los pasos 2 (respuesta del agente) y 4 (handoff) fallaban **de forma alterna** con el 3. Se instrumentó un LLM falso que registra cada petición del runtime:

| Llamada | Roles recibidos | Qué hizo el runtime |
|---|---|---|
| 1 | `[system, user]` | pidió `guardar_ficha` |
| 2 | `[system, user, assistant, tool]` | recibió `{"ok":true,"data":{"ficha":{…}}}` → respondió texto → mensaje `ai_generated=true` |

Resultado de la conversación: `contact.ficha = { zona: "Chapinero", presupuesto: "3 millones" }`, despacho `entregado` (1 intento, sin error) y respuesta marcada como IA. **El bucle de herramientas del runtime funciona**; el fallo era del instrumento:

1. **`conResultados` miraba si EXISTÍA algún mensaje `tool` en el payload.** En un segundo turno de la misma conversación el historial ya trae el resultado del turno anterior, así que el falso respondía texto y la herramienta no se pedía nunca. Síntoma exacto: el paso 3 fallaba solo cuando reusaba la conversación del paso 2, mientras el 4 (conversación nueva) pasaba. Corrección: hay `tool` **después del último `user`**.
2. **Etapas de humo duplicadas**: cada corrida insertaba `SMOKE_INICIO`/`SMOKE_AVANZAR` otra vez, llegando a dos de cada una con la **misma posición** (900/901) y un `nextStages` ambiguo. Corrección: alta idempotente por nombre; se limpiaron los duplicados.

## 6. Resultado final

```
pnpm ecosistema:smoke  →  SMOKE: OK (10 pasos)
```

| Paso | Resultado |
|---|---|
| 0 · Servicios arriba | ✓ (CRM, agent-runtime, 2A, 2B) |
| 0b · `.env` con lo necesario | ✓ |
| 0c · Eco de organización real | ✓ `org_y61536kydlt73sxlus42` |
| 1 · LLM falso + credencial de IA | ✓ |
| 2 · Entrante → respuesta IA + ficha | ✓ `respuestas IA=1`, `ficha.zona=Chapinero` |
| 3 · `mover_etapa` | ✓ `etapa=SMOKE_AVANZAR` |
| 4 · `escalar_humano` | ✓ `handoff_at=true` |
| 5 · Compuerta humano activo | ✓ `despachos=1→1`, `respuestas IA=0→0` |
| 6 · Compuerta IA pausada | ✓ `despacho=descartado` |
| 7 · Campaña 2B sin consentimiento | ✓ `SENT=0, SKIPPED=1, SKIPPED_NO_CONSENT` |

Ejecutado en un PC de 7,5 GB de RAM con ~3 GB libres. Antes de despejar memoria y calentar rutas el mismo equipo daba 8/10 y 9/10 con fallos alternos.

## 7. Límites del entorno (medidos, no supuestos)

| Hecho | Dato |
|---|---|
| RAM del equipo | 7,5 GB; con el navegador y los agentes abiertos quedaba al 92-96% y **2B fue matado dos veces** por falta de memoria |
| Compilación en `--dev` | cada ruta se compila la primera vez: **10-48 s**; los timeouts del smoke y del cerebro son de 2-30 s |
| Timeout del `CrmPort` de 2B | **2 s** (`TIMEOUT_DEFAULT_MS`), y el CRM responde en 0,5-1,7 s con picos: `CRM_INALCANZABLE` intermitente |
| Efecto | Sin calentar rutas el smoke falla por tiempo, no por lógica. Con las rutas calientes y RAM libre: 10/10 |

La subida del timeout de 2B se **dejó para después** por decisión del propietario (es un cambio en el repo ULTRA, no en este).

## 8. Reparaciones hechas en la base del proyecto

Las corridas fallidas del smoke dejaron estado; se reparó, verificando cada paso:

| Qué | Estado dejado | Acción |
|---|---|---|
| Credencial de IA de la organización | apuntaba al LLM falso `http://127.0.0.1:51843` | **borrada**: el CRM vuelve al respaldo `OPENROUTER_API_TOKEN` del `.env` |
| Credencial de WhatsApp de humo (`SMOKE_WABA`, `5215599990000`) | creada por el smoke | **borrada** (0 conexiones guardadas) |
| Candados de prueba | ninguno | verificado, 0 filas |
| Etapas de pipeline de humo | duplicadas (2 de cada una) | dejadas **una de cada una**, alta idempotente en el smoke |
| Conversaciones de humo | ~20 (`SMOKE-1..4`, «Humo de Prueba») | **no** se borraron por SQL: se limpian por la vía de la app cuando el propietario lo pida |
| Interruptor del Agente | encendido (el smoke lo activa) | el smoke ya lo restaura; el valor previo de la instancia no quedó registrado |

## 9. Decisiones

- **D-048** en `01_DECISIONS/DECISION_LOG.md`: cableado del ecosistema y smoke determinista.
- (D-047 — aviso de supresión en la Bandeja — vive en la PR #4, pendiente de fusión; por eso este registro salta de D-046 a D-048.)

## 10. Pendientes y próximo paso

1. **Fusionar la PR #7** (`fix(smoke): bucle de herramientas y etapas de humo deterministas`, CI en verde) y la **PR #4** (D-047, aviso de supresión), que sigue abierta.
2. **Subir el timeout del `CrmPort` de 2B** en dev (decisión del propietario: después); es lo único que queda entre esta máquina y un smoke sin necesidad de calentar rutas.
3. **Limpiar las conversaciones de humo** de la bandeja cuando se pida.
4. Recordatorio operativo: con 7,5 GB de RAM, el ecosistema completo en `--dev` es frágil; para uso diario, `next start` (D-046).

## 11. No registrar

Ningún secreto, token ni clave de este entorno aparece en este documento.
