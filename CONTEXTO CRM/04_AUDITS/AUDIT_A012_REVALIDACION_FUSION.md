# AUDIT_A012_REVALIDACION_FUSION — Revalidación de A-012 y del ADR-001 sobre el código fusionado

| | |
|---|---|
| **Estado** | **COMPLETADA (2026-12-01).** Revalidación sobre los árboles FUSIONADOS (`integracion/b2-unificacion`): 2A = main `cc3205d` × repair/produccion-real `66f36a3` (merge `8d59b8e` + `dbbe087` + `0645cbe`); 2B = main `e48fd93` × repair/produccion-real `182e254` (merge `cd63839` + `14f81d6`). Suites en verde tras la fusión (2A 376/376 · 2B 339/339 · check:pii OK ×2 · E2E tri-servicio **32/32, exit 0** — con el escenario nuevo S7 de CRM caído). |
| **Encargo** | Punto 2 de la revisión previa a B3/B4: revalidar A-012 y el ADR-001 sobre el código YA fusionado y determinar si cada hallazgo (H-01..H-09) sigue vigente, quedó mitigado o quedó resuelto. |
| **Método** | (1) Verificación de código en los árboles fusionados (grep/lectura de cada punto). (2) Ejecución real de las suites y del E2E tri-servicio (Node v24.22.3, transporte simulado, SENT=0). (3) Cruce hallazgo por hallazgo de A-012 contra lo que B1/B2 y la fusión repair×B2 cambiaron. |

---

## 1. Veredicto por hallazgo de A-012

| Hallazgo | Veredicto tras la fusión | Evidencia real (esta sesión) |
|---|---|---|
| **H-01** (duplicación consent/supresión + API compliance idéntica) | **VIGENTE — riesgo reducido por B2.** Los stores locales y las 4 rutas `/api/compliance/*` siguen en AMBOS satélites (4 ocurrencias en cada `server.ts` fusionado; se retiran en B3/B4 según las listas del ADR). Lo que cambió: las LECTURAS/ESCRITURAS de las compuertas de envío van por el CrmPort a la dueña (`SupresionPorCrmPort`/`ConsentimientoPorCrmPort`), y el espejo local SOLO ACOTA (unión conservadora `crm.suprimido \|\| local.isSuppressed`, E-8). La duplicación ya no decide envíos: decide solo el bloqueo. | `whatspower/src/crmport/capa-supresion.ts` (unión conservadora); `whatspower-ultra/src/crmport/capas-crm.ts`; E2E S2/S3 (baja y reactivación llegan AL DUEÑO). |
| **H-02** (2B tiene stack Meta Cloud completo propio) | **VIGENTE.** Nada de B1/B2/la fusión tocó el stack de transporte de 2B: `meta-cloud-dispatcher.ts`, `meta-error-classifier.ts`, `transport-selector.ts`, `dispatcher.ts` siguen presentes (su borrado es B4, con paridad demostrada). | `ls whatspower-ultra/src/adapters/` en el árbol fusionado. |
| **H-03** (el CRM no implementa los receptores de la era CRM-ALBRA) | **VIGENTE con matiz — la integración REAL ahora existe por otra superficie.** Verificado: el CRM fusionado sigue SIN `daemon-proxy`, `/api/crm/stage-change`, `/api/crm/actions` ni `/api/internal/whatsapp/credentials` (cero archivos). Pero desde B2 la única integración 3-niveles real ya no es solo `/api/bot/*` cerebral: es `/api/bot/consentimiento|supresión|lock` CONSUMIDA por el CrmPort de 2A/2B (E2E 32/32 contra los tres servicios reales). Los receptores de transporte (proxy daemon, credenciales, escritura de acciones) siguen pendientes de B3 — tal como decidió E-5. | grep sin resultados en `apps/web/src`; `apps/web/src/server/crm/consentimiento/` (B1) presente; E2E S0-S7. |
| **H-04** (interruptor `WHATSPOWER_ENABLED=false` apaga el fail-closed de locks) | **VIGENTE solo para 2B standalone — ESTRUCTURALMENTE MITIGADO en el producto de 3 niveles.** En los árboles fusionados, con `CRM_PORT_MODE=whatspower-crm` el `StandaloneLockChecker` (`{available:true}`) es INALCANZABLE: la rama `crmPort ? CandadosPorCrmPort : …` tiene prioridad en `server.ts` (línea 192) y en `worker-main.ts` (línea 96). El ADR (E-2) ya lo prohíbe para campañas de origen CRM y `crmport/fabrica.ts` documenta la prohibición en el punto de fábrica. El bypass solo queda vivo en modo `albra` para 2B vendido solo. | `whatspower-ultra/src/server.ts:185-192`, `src/worker-main.ts:94-96`, `src/crmport/fabrica.ts:18-22`. |
| **H-05** (cero sincronización; dos fuentes durante la transición) | **VIGENTE como riesgo interino — mitigado como acordó E-8.** Los espejos locales quedan vivos SOLO en modo lectura; la unión conservadora garantiza que una baja en CUALQUIER fuente bloquea el envío (jamás al revés); la reactivación exige la vía del dueño (E2E S3: el espejo local sigue conservador tras la baja del dueño y la vía 2A sincroniza al dueño). La P3 de esta sesión estrecha además la caché (ver §2, hallazgo nuevo). | E2E S3 (5 checks OK); `capa-supresion.ts` regla 1. |
| **H-06** (residuos de esqueletos: lockfile y directorios huérfanos) | **RESUELTA** (higiene E-7 ejecutada en `938c865`, antes de B1). | `pnpm-lock.yaml` sin importers obsoletos; sin directorios huérfanos. |
| **H-07** (el fail-closed «CRM caído → no envían» no existía: propiedad NUEVA) | **RESUELTA — la propiedad NACE, y ahora está DEMOSTRADA por ESTADO.** El ADR exigía demostrarla «antes de declarar paridad». Demuestro real de esta sesión: pruebas de contrato (503 → fail-closed sin cachear el error), wiring (dueño caído → `suppression_unavailable` en 2A; `SKIPPED_SUPPRESSION_UNAVAILABLE` en 2B) y el E2E **S7 NUEVO**: con los tres servicios reales y un puerto muerto, la creación de campaña falla cerrada, un ítem ya en cola queda `SKIPPED_SUPPRESSION_UNAVAILABLE` (compuerta JIT ANTES del guard — no es el SENT=0 de la salvaguarda) y el inbound de 2A responde `suppression_unavailable`. | E2E tri-servicio 32/32 · exit 0 (S7 = 8 checks); `tests/crmport-contrato` y `crmport-wiring` de ambos repos. |
| **H-08** (licencias MIT; premisa legal) | **RESUELTA** (E-6). Las licencias MIT sobrevivieron a la fusión en ambos satélites (el merge conservó `license`/`author` de main). | `package.json` fusionado de 2A/2B. |
| **H-09** (TRES semánticas de «tope») | **VIGENTE — sin cambios por la fusión.** E-4 las nombra por separado y ninguna fase de B las unificó: ventana 24 h (4 sitios, dueña futura el CRM), tope por canal (ya único en el CRM), pacing (política de 2B, queda en 2B). | Sin cambios relevantes en los árboles fusionados. |

---

## 2. Hallazgos NUEVOS de esta revalidación (gestados por la fusión repair × B2)

### H-10 — La caché del CrmPort cacheaba `contactable=true` y el comentario «solo acota hacia abajo» era FALSO — CORREGIDA (P3)

El adaptador `whatspower-crm` cacheaba TODO estado verificado (incluido `contactable:true`) por el TTL (5..60 s): una baja registrada en el dueño por CUALQUIER otra vía (panel del CRM, otra integración, llamada) tardaba hasta el TTL en verse en los satélites — la caché también RETARDABA la PROHIBICIÓN, no solo la autorización. La propiedad del ADR §1 («caché local de corta vida … política de fallo = no enviar») seguía en pie, pero la defensa que la documentación creía («solo acota hacia abajo») no existía.

**Corrección aplicada en los dos repos** (`0645cbe` 2A, `14f81d6` 2B): la caché SOLO retiene estados que BLOQUEAN (`contactable:false`, `locked:true`); los estados que AUTORIZAN (`contactable:true`, `locked:false`) JAMÁS se cachean — la lectura que autoriza siempre es fresca al dueño, así que una baja registrada por otra vía bloquea el SIGUIENTE envío SIN esperar el TTL. La caché solo puede RETARDAR un envío (hasta TTL), jamás autorizar uno prohibido. Contrato congelado por pruebas nuevas: T-PORT-12 (2A) y T-PORT-U07 (2B) — baja por otra vía visible en la siguiente lectura SIN avanzar el reloj y SIN invalidación manual; T-PORT-13 / T-PORT-U08 para candados.

**Incidencia en el ADR:** su §1 debería precisar que la caché de corta vida solo retiene ESTADOS QUE BLOQUEAN (la enmienda es compatible con el texto vigente y lo estrecha).

### H-11 — En modo `albra`, el wiring B2 de 2B dejaba el check JIT de consentimiento SIN tienda — la fusión lo cierra

El `worker-main.ts` de la rama B2 de 2B construía el engine con `consentStore: undefined` en modo `albra` (el check D1.5 se saltaba: `consentStore ? … : true`). La rama repair exigía el `ConsentStore` obligatorio (el constructor LANZA `CONSENT_STORE_REQUIRED`). La fusión como UNIÓN: el campo es OBLIGATORIO y tipado `ConsentimientoJit` (acepta tienda local O shim del dueño); en `whatspower-crm` el check va al dueño (async fail-closed, `SKIPPED_NO_CONSENT`/`SKIPPED_CONSENT_UNAVAILABLE`) y en `albra` usa la tienda local OBLIGATORIA de la reparación. El espejo local de supresión recibe la tienda real en TODOS los modos (las bajas revocan consentimiento local). Adaptación de pruebas incluida (`helpers/consent.ts` estrecha con check de ejecución, sin cast silencioso; T-WIRE-U01 pasa la tienda).

### H-12 — Conflictos de la fusión resueltos como UNIÓN verificable (registro de resolución)

- **2A** (1 conflicto): `.env.example` — bloques B2 (CrmPort) e IA de repair, COMPLEMENTARIOS, se conservan ambos; auto-merges verificados a mano (`package.json`: scripts `e2e:3`/`check:pii` + MIT; `server.ts`: wiring CrmPort + DEMO_MODE/SSO de repair). Incidencia menor del escáner PII de repair sobre un número sintético B2 (`3100000004`) resuelta por la vía documentada del propio escáner (`dbbe087`).
- **2B** (3 conflictos): `broadcast-worker.ts` (consentStore obligatorio repair × tipo `ConsentimientoJit` de B2 + check INCONDICIONAL con try/catch fail-closed), `server.ts` (`BROADCAST_DB_PATH` canónico + `ULTRA_DB_PATH`/`ULTRA_REPLAY_DB_PATH` de laboratorio), `worker-main.ts` (unión de cableado descrita en H-11). tsc del árbol fusionado: los únicos errores (10, TS7016/TS7006 en importes `.mjs`) ya existían en la rama repair pura (verificado en worktree limpio) — la fusión NO añade ninguno.

---

## 3. Conclusión

El ADR-001 con sus enmiendas sigue SIENDO VÁLIDO sobre el código fusionado: ninguna enmienda E-1..E-8 quedó contradicha por la fusión repair × B2; la propiedad E-2/H-07 (fail-closed) pasó de «por construir» a «construida y demostrada por estado» (S7); H-04 quedó mitigado estructuralmente en el producto de 3 niveles; H-01/H-02/H-03/H-05/H-09 siguen vigentes EXACTAMENTE en el alcance que el ADR ya les asigna a B3/B4. Los hallazgos nuevos (H-10 corregida, H-11 cerrada por la unión) refuerzan el ADR sin contradecirlo. **Nada detectado que aconseje frenar B3/B4** una vez aprobada la revisión de integración.
