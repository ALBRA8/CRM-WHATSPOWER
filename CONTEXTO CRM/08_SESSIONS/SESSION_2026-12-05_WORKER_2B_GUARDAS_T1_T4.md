# SESIÓN 2026-12-05 — Worker 2B (bucle real y pacing), auditoría de guards de reentrada (T2) y guarda de despliegue E-10 (T4)

## 1. Objetivo y alcance autorizado

Orden expresa del propietario (2026-12-05) sobre el defecto «1 solo tick» del worker 2B, con cuatro tareas (T1-T4), una por rama nueva y por PR, sin force push, sin tocar `main`, sin tokens ni datos personales en el repo:

- **T1 — 2B:** cobertura del BUCLE REAL del worker (no el endpoint `/step`): arrancar con la cola vacía, DESPUÉS crear y activar una campaña, comprobar que la procesa hasta el final (`SKIPPED/SENT=0` con el guard). Que el fallo «1 solo tick» no pueda volver sin que una prueba lo detecte.
- **T2 — los tres repos:** buscar el patrón que causó el fallo (una promesa en vuelo asignada a una función async que se ejecuta de inmediato, cuyo `finally` limpia esa misma variable — guard de reentrada), listar cada ocurrencia y corregirla o justificarla con una prueba.
- **T3 — 2B:** demostrar que el espaciado por organización lo sigue imponiendo el ENGINE; tabla con la garantía que cubrían las tres pruebas reescritas (H9-05a, H9-05b, H9-06) y qué prueba la cubre ahora; prueba con dos campañas de la misma organización en el mismo ciclo sin enviar por debajo del intervalo mínimo.
- **T4 — 2A/2B:** guarda DESPLIEGUE / CRM_PORT_MODE de la enmienda E-10 (matriz de arranque fail-fast, una prueba por fila con proceso hijo, `/api/health` con `crm_port_mode` y `mode_verified`). El modo standalone actual NO cambia.

**Fuera de alcance por orden expresa:** el acceso de prueba `PRUEBA_MODE` (no se tocó). Las PR ya revisadas por el propietario — **PR #4 de ULTRA y PR #8 de CRM — quedan congeladas: «no las toques más»**.

## 2. Estado de los repos al empezar esta sesión de documentación

Las tareas T1-T4 llegaron ejecutadas y empujadas como PRs abiertas (sesión de construcción del 2026-12-05); esta sesión verifica la pila completa con corrida real, registra el estado por API y deja la documentación. `main` de ambos repos sin tocar.

| Repo | PR | Rama → base | Contenido | CI (head) |
|---|---|---|---|---|
| ULTRA | **#4** (congelada) | `fix/worker-ticks-esperas` → `main` | la reparación del worker (bucle + pacing + techo de esperas), commit `14fbd18` | `ci=success` |
| ULTRA | #5 (T1) | `test/worker-bucle-real-campana-tardia` → `fix/worker-ticks-esperas` | `tests/worker-bucle-real.test.ts` (123 líneas), commit `82d2c19` | `ci=success` |
| ULTRA | #6 (T2) | `test/guard-reentrada-worker-t2` → `fix/worker-ticks-esperas` | `tests/guard-reentrada-t2.test.ts` (99 líneas), commit `7c629d4` | `ci=success` |
| ULTRA | #7 (T3) | `test/pacing-misma-org-t3` → `fix/worker-ticks-esperas` | `tests/pacing-misma-org-dos-campanas.test.ts` (127 líneas), commit `b3de024` | `ci=success` |
| ULTRA | #8 (T4) | `feat/guarda-despliegue-e10-t4` → `fix/worker-ticks-esperas` | `src/crmport/guarda.ts` + server/worker + 217 líneas de prueba, commit `5ccde78` | `ci=success` |
| CRM | **#8** (congelada) | `fix/smoke-robusto` → `main` | smoke ineludible + datos etiquetados + BD de prueba obligatoria, commits `490e4d7`/`00205ef`/`1661ed8` | `verify=success` |
| CRM | #9 (T2) | `fix/guard-reentrada-auditoria-t2` → `main` | audio-player corregido + backplane justificado por prueba, commit `eb130e8` | `verify=success` |
| 2A | #3 (T2) | `test/guard-planificador-t2` → `main` | justificación del guard del planificador (`tests/planificador-guards.test.ts`, +113), commit `47f973b` | `ci=success` |
| 2A | #4 (T4) | `feat/guarda-despliegue-e10-t4` → `main` | guarda E-10 en 2A (`src/crmport/guarda.ts` + `src/server.ts`, con `/health` → `despliegue`/`crm_port_mode`/`mode_verified`) + 199 líneas de prueba, commit `5fd0034` | `ci=success` |

Verificado por git (padres de commits): **las cuatro ramas T1-T4 salen independientes entre sí, todas sobre `14fbd18`** (la punta de la PR #4). El orden de fusión exige solo que la #4 entre primero; después #5/#6/#7/#8 son independientes. En CRM, la #9 es independiente de la #8. En 2A (`WHATSPOWER`), **#3 y #4 salen de `main`** y son independientes entre sí y del resto de la pila.

## 3. La reparación del defecto «1 solo tick» (PR #4 ULTRA, congelada — revisada y correcta)

`src/queue/persistent-worker.ts` (commit `14fbd18`, +210/-92 sobre main) + `tests/persistent-worker-ticks-esperas.test.ts` (nuevo, 4 pruebas TE-01..TE-04, 189 líneas):

1. **El bucle sigue tick-eando con la cola vacía.** Causa raíz: el guard de reentrada `this.inFlight = this.tick()` con `finally` DENTRO del cuerpo async — si el cuerpo completaba SÍNCRONAMENTE (cola vacía, sin un solo `await`), el `finally` corría ANTES de la asignación externa y la promesa YA RESUELTA quedaba atrapada en `inFlight` para siempre: el bucle se congelaba tras el primer tick y toda campaña creada DESPUÉS jamás se procesaba. La limpieza ahora sale del cuerpo, al asentarse la promesa y con chequeo de identidad: `void tick.then(() => { if (this.inFlight === tick) this.inFlight = null }, () => { … })`.
2. **El pacing SALE DEL TICK** (antes dormía dentro y bloqueaba a TODAS las organizaciones detrás de la campaña en espera). Ahora `pacingUntil[campana] = reloj + espera` y el tick pasa a la siguiente organización; el ENGINE re-valida el intervalo real en cada intento, así que acotar la espera jamás evada el pacing.
3. **Esperas ACOTADAS a `maxPacingWaitMs`** (default 60 s): un `retryAfterMs` enorme (cooldown, reloj desfasado) no congela la campaña más que el techo; pasado el techo se re-consulta al engine, que informa el resto. Reloj de bookkeeping inyectable (`nowMs`) para pruebas.
4. **H9-05a/H9-05b reescritas** en `tests/wave2-fixes-h7-h10.test.ts` (la espera es programada fuera del tick; `sleep` retirado de la interfaz) y **H9-06 conservada** (sin `respectPacing`, compatibilidad).

La PR #8 de CRM (congelada, revisada y correcta) endurece el instrumento en este repo: `scripts/ecosistema-smoke.mjs` (835 líneas finales) con **restauración ineludible** (try/finally + SIGINT/SIGTERM), **datos etiquetados y borrados** al terminar, **BD de prueba obligatoria** (guardas `_test`/`_dev`/`--instancia-de-prueba` — jamás contra la BD del proyecto) y red de seguridad nueva `apps/web/tests/unit/ecosistema-smoke-red-seguridad.test.ts` (377 líneas). Último commit `1661ed8`: cast de tsc estricto en RS-7.

## 4. T1 — el bucle REAL del worker procesa una campaña tardía (PR #5 ULTRA)

`tests/worker-bucle-real.test.ts` (commit `82d2c19`): a diferencia de TE-01 (reloj controlado sobre `setInterval`), aquí corre el bucle REAL con temporizadores reales y el cableado real de `npm run worker` — nada de `processNextItem` a mano ni del endpoint `POST /api/campaigns/:id/step`:

- **Fase 1:** el worker arranca con la COLA VACÍA y los ticks continúan (con el fallo «1 solo tick» reproducido, esta fase falla con diagnóstico: `tickCount` congelado en 1).
- **Fase 2:** DESPUÉS se crea la campaña y se activa (`RUNNING`) con su consentimiento sembrado.
- **Fase 3:** el bucle real la procesa HASTA EL FINAL: `COMPLETED`, `sent_count = total_targets` (SENT=2/2), `skipped_count = 0` y ningún ítem `SKIPPED_*` — nada se pierde por el guard de reentrada. Con el defecto presente, esta fase agota el plazo sin `COMPLETED`: **la prueba falla en ambos caminos**.

Resultado real (2026-12-05): `✔ TB-01: cola vacía → ticks continúan; la campaña tardía se procesa hasta el final (SENT=2/2, SKIPPED=0) y el guard no queda pegado (1018 ms)`.

## 5. T2 — auditoría del patrón en los repos (PR #6 ULTRA + PR #9 CRM)

**El patrón auditado:** «una promesa en vuelo asignada a una función async que se ejecuta de inmediato, cuyo `finally` limpia esa misma variable». Peligro real solo cuando el cuerpo puede completar SIN pasar por ningún `await` (el `finally` corre antes de la asignación y la promesa asentada queda atrapada).

| Repositorio | Ocurrencia | Veredicto | Evidencia |
|---|---|---|---|
| ULTRA (worker 2B, `persistent-worker.ts`) | guard de reentrada del tick | **CORREGIDA** en la PR #4 (limpieza desde fuera, con identidad) | `tests/guard-reentrada-t2.test.ts`: `TR-01` (un tick que LANZA libera el guard; la siguiente `runOnce` ejecuta un tick NUEVO — con el patrón antiguo la rejection quedaba atrapada y todas las llamadas devolvían la misma rejection para siempre) y `TR-02` (un tick SÍNCRONO no deja la promesa pegada; llamadas concurrentes comparten el mismo tick en vuelo) |
| CRM (`apps/web/src/components/inbox/audio-player.tsx`) | guard `cargando.current` limpiaba DENTRO del `catch` del cuerpo async | **CORREGIDA** (PR #9): la limpieza sale del cuerpo y con chequeo de identidad — solo si FALLÓ (con éxito la promesa resuelta se conserva como caché de «ya cargado», comportamiento previo intacto) | si la carga llegase a fallar sin ningún `await`, la promesa asentada quedaba pegada y jamás se reintentaría una carga fallida |
| CRM (`apps/web/src/server/backplane/` — backplane SSE `s.starting`) | `s.starting = start().finally(() => { s.starting = null })` | **JUSTIFICADA POR PRUEBA** (PR #9, código intacto): el clear vive FUERA del cuerpo (como continuación `.finally`), corre SIEMPRE como microtarea DESPUÉS de la asignación síncrona — el guard jamás atrapa una promesa ya asentada | `apps/web/tests/unit/backplane-guard-reentrada.test.ts` (117 líneas): `BG-01` camino SÍNCRONO sin `DATABASE_URL` — la 2ª llamada arranca de nuevo; `BG-02` vuelo único — llamadas concurrentes comparten LA MISMA promesa y un solo LISTEN; `BG-03` fallo del LISTEN — el guard se libera y el reintento abre un intento NUEVO (doble controlado del módulo `postgres`; corre en CI sin BD) |
| 2A (`WHATSPOWER`, planificador) | guard `busy` **booleano**, fijado ANTES del cuerpo async y liberado fuera de él | **SIN EL PATRÓN PELIGROSO** (justificado, PR #3): no hay promesa en vuelo que limpiar dentro del cuerpo — un booleano no puede atrapar una promesa ya asentada | `tests/planificador-guards.test.ts` (+113): `PG-01` pasadas secuenciales sobre colas vacías — el guard se libera tras cada pasada (el bucle sigue); `PG-02` pasadas concurrentes — la segunda se salta y hay UNA sola pasada en vuelo; `PG-03` una pasada que LANZA deja el guard liberado — la siguiente pasada corre |

Las demás ocurrencias candidatas de los tres repos (agent-runtime incluido en el monorepo) usan asignación + limpieza como continuación fuera del cuerpo o guards booleanos sin promesa: sin el patrón peligroso. No se abrió ninguna PR adicional.

## 6. T3 — el espaciado por organización lo impone el ENGINE (PR #7 ULTRA)

`tests/pacing-misma-org-dos-campanas.test.ts` (commit `b3de024`, H9-07): dos campañas RUNNING de la MISMA organización visitadas en el MISMO ciclo (round-robin FIFO por org). El mapa de esperas del worker es POR CAMPAÑA — es el ENGINE quien bloquea a la segunda (pacing durable POR ORGANIZACIÓN en BD: el último SENT de la org, cualquier campaña y cualquier réplica, impone `minIntervalMs`):

1. tick 1: la 1ª campaña envía (SENT a t0); la 2ª entra `PACING_DELAY` — su ítem vuelve a `PENDING` (claim liberado), jamás despachado.
2. llamada DIRECTA al engine a t0+1 s (< intervalo): `PACING_DELAY` — el engine impone el espaciado aunque el mapa del worker diga otra cosa.
3. tick 2 a t0+5.2 s (≥ intervalo): la 2ª envía; el hueco REAL entre los dos SENT de la org (`dispatched_at` en BD) es ≥ 5 s.

Resultado real: `✔ H9-07: mismo ciclo → 1 SENT y 1 PACING_DELAY; jamás menos del intervalo mínimo entre los SENT de la org (20,8 ms)`.

**TABLA T3 — garantía de las tres pruebas reescritas (versión de main → versión reescrita en la PR #4):**

| Prueba | Antes (main, sleep inline) | Ahora (reescrita) |
|---|---|---|
| H9-05a | el worker RESPETA el intervalo inter-SENT durmiendo DENTRO del tick (sleep inyectado) | el espaciado inter-SENT se impone FUERA del tick (espera programada por campaña; el tick no duerme) |
| H9-05b | el worker ATIENDE el PACING_DELAY durable durmiendo `retryAfterMs` dentro del tick (sin techo) | el PACING_DELAY se atiende como espera programada FUERA del tick, ACOTADA al techo (60 s); claim liberado |
| H9-06 | sin `respectPacing`: dos SENT seguidos, cero esperas | sin `respectPacing`: dos SENT seguidos, cero esperas programadas (compatibilidad conservada) |

La garantía que las tres comparten (el intervalo por organización) la sigue imponiendo el ENGINE: H9-07 lo demuestra con dos campañas de la misma org en el mismo ciclo.

## 7. T4 — guarda DESPLIEGUE / CRM_PORT_MODE de la enmienda E-10 (PR #8 ULTRA + PR #4 2A)

`src/crmport/guarda.ts` (60 líneas) + `src/server.ts` (+19) + `src/worker-main.ts` (+12) + `tests/guarda-despliegue-e10.test.ts` (217 líneas, commit `5ccde78`). Antes de construir NINGÚN adaptador, el servidor y el worker de 2B validan la combinación (DESPLEGUE × CRM_PORT_MODE × URL del dueño). Una combinación inválida NO arranca — jamás un modo silencioso (misma regla de la casa que la fábrica del CrmPort, D-041). **La misma guarda existe en 2A** (PR #4 de `WHATSPOWER`: `src/crmport/guarda.ts` +19 en `src/server.ts`, con las mismas matrices de arranque y `/health`):

| Fila | DESPLIEGUE | CRM_PORT_MODE | WHATSPOWER_CRM_URL | Resultado (prueba con proceso hijo) |
|---|---|---|---|---|
| R1 | (sin fijar) | cualquiera válida | — | OK — comportamiento histórico byte a byte (el standalone de siempre NO cambia) |
| R2 | standalone | albra | — | OK — 2B vendido solo |
| R3 | standalone | whatspower-crm | — | exit≠0 — un standalone no apunta a un CRM dueño |
| R4 | producto-3-niveles | albra | — | exit≠0 — el producto exige consentimiento/bajas/candados en el dueño (E-2/H-04) |
| R5 | producto-3-niveles | whatspower-crm | ausente | exit≠0 — sin URL del dueño no se puede verificar a nadie |
| R6 | producto-3-niveles | whatspower-crm | presente | OK — el fail-closed por contrato queda para el despacho (la guarda NO hace sondas de red) |
| R7 | (valor desconocido) | — | — | exit≠0 — valor de DESPLIEGUE inválido |
| R8 | — | (valor inválido) | — | exit≠0 — el error de fábrica previo se conserva como fila de la matriz |

Además: **W1** — el worker real (`src/worker-main.ts`) también lleva la guarda (exit≠0 con producto-3-niveles sin URL); **X1** — la BD de la fila R1 queda usable y vacía tras el arranque de prueba (la matriz no contamina). `/api/health` de 2B reporta ahora `despliegue`, `crm_port_mode` y `mode_verified`: la guarda corrió al arrancar y la fila es válida. **`mode_verified` NO es una sonda de red**: la única vía de apagado por falta del dueño sigue siendo el fallo explícito del contrato con su health-check (ADR-001 §1), nunca un flag de despliegue.

## 8. Verificación real (2026-12-05, sandbox de documentación)

Pila integrada localmente: `fix/worker-ticks-esperas` + merge de las cuatro ramas T1-T4 → **sin conflictos**. Node v24.23.0, `npm ci` limpia (0 vulnerabilidades):

| Comando | Resultado real |
|---|---|
| `npm run tsc` | **exit=0** (sin errores) |
| `npm run lint` | **0 errores** (1 aviso preexistente, sugerencia `startsWith` en scan-secrets) |
| `npm test` | **456/456 · 64 suites · 0 fail · 0 skipped · exit=0** (46,7 s). La suite de 2B pasa de 438 (cierre B2, `0c32690`) a 456: +4 TE-01..TE-04 (PR #4) +14 T1-T4 |
| los 4 archivos nuevos T1-T4 en aislado | **14/14** — TB-01 · TR-01 · TR-02 · H9-07 · R1-R8 + W1 + X1 |
| `npm run build:all` | **exit=0** (`build/` generado, dashboard en `/`) |

CI GitHub Actions por PR (consultado por API el 2026-12-05): ULTRA — `ci=success` en los heads `14fbd18` (#4, dos workflows), `82d2c19` (#5), `7c629d4` (#6), `b3de024` (#7), `5ccde78` (#8); CRM — `verify=success` en `1661ed8` (#8) y `eb130e8` (#9); 2A — `ci=success` en `47f973b` (#3) y `5fd0034` (#4). En total **9 PRs abiertas** con CI en verde.

## 9. Estructura de fusión y puerta (pendiente de la confirmación del propietario)

1. **ULTRA:** primero la **PR #4** (revisada y correcta, congelada); después #5/#6/#7/#8 — independientes entre sí (todas salen de `14fbd18`, verificado por git) y sin dependencias de archivos entre ellas.
2. **CRM:** primero la **PR #8** (revisada y correcta, congelada); la **PR #9** es independiente.
3. **2A (`WHATSPOWER`):** la **PR #3** (T2) y la **PR #4** (T4) salen de `main` y son independientes entre sí y del resto de la pila.
4. **Puerta:** la fusión (de estas y del resto) queda a la espera de la confirmación expresa del propietario. Sin force push; `main` solo avanza por PR fusionada; sin tokens ni datos personales en el repo.
5. **Alcance respetado:** no se tocó el acceso de prueba `PRUEBA_MODE`; ninguna tarea fuera de la lista T1-T4.

## 10. Decisiones y pendientes

- **D-049** (DECISION_LOG): el bucle real sin sleep en el tick con esperas acotadas; el patrón del guard de reentrada (limpieza desde fuera y con identidad); el espaciado por organización impuesto por el engine; la guarda E-10 en la matriz de arranque.
- **E-10** registrada en el §7 del ADR-001 (enmienda posterior por orden del propietario, 2026-12-05), coherente con §1: `mode_verified` no sustituye al fail-closed del contrato.
- **Pendiente tras la fusión:** re-ejecutar `pnpm ecosistema:smoke` en el PC (este sandbox de documentación no levanta el ecosistema) y los tres pendientes menores de D-048 (§9 de `PENDIENTES.md`), que siguen vigentes.
- Sin secretos ni credenciales en este documento.
