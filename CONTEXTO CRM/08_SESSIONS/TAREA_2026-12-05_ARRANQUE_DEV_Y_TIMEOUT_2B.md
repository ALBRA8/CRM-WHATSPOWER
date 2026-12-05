# TAREA 2026-12-05 — Arranque en dev con la memoria y el calentamiento resueltos, y timeout del CrmPort de 2B

**Origen:** sesión de verificación en el PC del propietario (2026-12-05). Dos
fallos medidos con salida real, que no son del producto sino de su entorno de
desarrollo y de un valor fijo que ya estaba señalado.

**Alcance:** dos tareas independientes, **una rama nueva y una PR por cada una**.
Sin force push. Sin tocar `main` (solo se avanza por PR fusionada). Sin tokens ni
datos personales en el repo. **No tocar**: las PR congeladas por el propietario
(ULTRA #4 y CRM #8), ni el acceso de prueba `PRUEBA_MODE`.

---

## Contexto medido (no supuesto)

| Hecho | Dato real | Dónde |
|---|---|---|
| `next dev` se auto-reinicia por memoria | `⚠ Server is approaching the used memory threshold, restarting...` · `✓ Ready in 47.1s` | `.logs-ecosistema/crm.log` |
| Cada ruta se compila en la primera llamada | `/api/bot/handoff` **43,8 s** · `/api/health` **31,9 s** · `/api/bot/ficha` 2,7-3,4 s | mismo log |
| El arranque falla la comprobación de campaña | `[ERROR] Crear la campaña de prueba en 2B falló: HTTP 400 {"error":"… CRM_INALCANZABLE: The operation was aborted due to timeout"}` | salida de `scripts/arrancar-ecosistema.mjs --dev` |
| El `CrmPort` de 2B corta en 2 s | `TIMEOUT_DEFAULT_MS = 2000` en `WHATSPOWER-ULTRA/src/crmport/adaptador-crm-whatspower.ts`, contra un CRM que responde 0,5-1,7 s con picos | código del repo ULTRA |
| Con `NODE_OPTIONS=--max-old-space-size=4096` | el CRM deja de reiniciarse y está listo en **15-20 s** | corrida real en el PC |

El smoke del ecosistema ya **calienta** las rutas por su cuenta (paso 1b, PR #11
del CRM), pero el **arranque** no: 2A y 2B se levantan contra un CRM frío y su
comprobación de campaña falla antes de que la ruta del consentimiento exista.

---

## TAREA A — `scripts/arrancar-ecosistema.mjs`: memoria y calentamiento en `--dev`

Repo: **CRM-WHATSPOWER**. Archivo: `scripts/arrancar-ecosistema.mjs` (y, si hace
falta, un helper en `scripts/`).

1. **Memoria en `--dev`.** Al lanzar el CRM en modo desarrollo, el hijo debe
   heredar `NODE_OPTIONS=--max-old-space-size=<N>` (por defecto 4096) **solo si el
   entorno no lo define ya**, para no pisar una configuración del usuario. En
   `--prod` no se toca nada. Debe quedar escrito en el arranque qué valor usa
   (una línea, sin volcar el entorno entero).
2. **Calentamiento antes de 2A/2B.** Después de que el CRM esté saludable y
   **antes** de arrancar 2A y 2B, calentar las rutas bot que el ecosistema usa:
   `GET /api/bot/profile`, `GET /api/bot/lock`, `GET /api/bot/consentimiento`,
   `GET /api/bot/context?waIdentity=…`, con `x-api-key: BOT_API_KEY` y un margen
   generoso (120 s por ruta, se ignoran los códigos de respuesta; solo se busca
   que la ruta quede compilada). Reportar el total como una línea: `[OK] Rutas del
   turno calientes en N ms`.
3. **No romper el comportamiento actual:** el arranque sigue fallando (exit ≠ 0)
   si un servicio no responde salud, si el despacho firmado no recibe ACK o si la
   campaña de prueba no da `SENT=0`; lo que cambia es que **deja de fallar por la
   compilación en frío** y reporta el motivo exacto cuando falla de verdad.

**Criterios de aceptación**

- `pnpm ecosistema:start --dev` sobre una máquina con el CRM **sin compilar**
  termina con exit 0 y sin `CRM_INALCANZABLE` en la comprobación de campaña.
- `pnpm ecosistema:start` (producción) no cambia: ni `NODE_OPTIONS` ni
  calentamiento.
- El `--stop` y la verificación del despacho firmado siguen funcionando igual.
- Prueba automatizada del helper de calentamiento (URLs y cabeceras correctas,
  tolerante a respuestas de error) en `apps/web/tests/unit/` o el arnés que ya
  exista para `scripts/`.
- `pnpm -r typecheck`, `lint`, `test`, `build` en verde con conteos reales.

---

## TAREA B — WHATSPOWER-ULTRA: el timeout del `CrmPort` deja de ser un número fijo

Repo: **WHATSPOWER-ULTRA**. Archivo:
`src/crmport/adaptador-crm-whatspower.ts` (`TIMEOUT_DEFAULT_MS = 2000`).

1. El timeout debe poder configurarse por entorno (por ejemplo
   `CRM_PORT_TIMEOUT_MS`), con un **default igual o mayor que el actual** para no
   cambiar el comportamiento de producción sin querer. Valor inválido (0,
   negativo, no numérico) → se ignora y se usa el default, con aviso de una línea.
2. Debe aplicarse a **todas** las llamadas del adaptador que hoy usan la
   constante (consentimiento, candados, despacho), no solo a una.
3. Documentar en el `.env.example` (o el archivo de ejemplo que use el repo) la
   variable y su default.

**Criterios de aceptación**

- Prueba nueva: timeout configurado → la llamada corta en ese valor; timeout
  inválido → cae al default y avisa; sin variable → default histórico.
- Reloj controlado o `AbortSignal` inyectable para que la prueba no tarde.
- `tsc`, `lint`, `test` y `build` en verde con conteos reales.
- **No** tocar la PR congelada #4 del mismo repo (la reparación del worker): esta
  tarea sale de `main`.

---

## Verificación que SÍ necesita el PC (no la puede hacer el sandbox)

El sandbox de construcción puede validar tipos, pruebas y builds, pero **no
levanta el ecosistema completo** (CRM 3000 + QR 3002 + 2A 3003 + 2B 3004 +
cerebro 3005 en `--dev`, que es el único modo con mocks). La aceptación final de
la Tarea A es una corrida real:

1. `pnpm ecosistema:stop --forzar` y `pnpm ecosistema:start --dev` con el CRM sin
   compilar.
2. `pnpm ecosistema:smoke --instancia-de-prueba` (la bandera es obligatoria si la
   BD no termina en `_test`/`_dev`).
3. Esperado: el arranque no falla por `CRM_INALCANZABLE` y el paso 7 del smoke
   (campaña 2B) pasa.

Queda para el propietario decidir cuándo se corre. El informe de cada PR debe
decir con claridad qué se verificó en el sandbox y qué queda pendiente de esa
corrida.

---

## Estado de las PR abiertas al abrir esta tarea (para no colisionar)

| Repo | PR | Rama | Nota |
|---|---|---|---|
| CRM | #8 | `fix/smoke-robusto` | **congelada** (no tocar) |
| CRM | #9 | `fix/guard-reentrada-auditoria-t2` | T2, independiente |
| CRM | #10 | `docs/sesion-worker-guardas-t1-t4` | documentación, base `main` |
| CRM | #11 | `fix/smoke-limpieza-t5` | **apilada sobre #8**: limpieza real, probe 60 s, calentamiento 1b e higiene de credencial; no tocar |
| ULTRA | #4 | `fix/worker-ticks-esperas` | **congelada** (no tocar) |
| ULTRA | #5-#8 | T1-T4 | apiladas sobre #4 |
| 2A | #3, #4 | T2, T4 | base `main` |

Las dos tareas de este documento **no dependen de ninguna de ellas** salvo para
elegir el punto de partida: la Tarea A sale de `main` en el CRM (la #11 toca el
smoke, no el lanzador) y la Tarea B sale de `main` en ULTRA.
