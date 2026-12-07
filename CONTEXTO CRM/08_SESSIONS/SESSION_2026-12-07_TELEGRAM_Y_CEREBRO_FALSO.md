# SESIÓN 2026-12-07 — Canal Telegram (#23) y cerebro falso del arnés (#24)

## 1. Objetivo

Verificar en el PC del propietario las dos PR abiertas del constructor y dejar
constancia:

- **#24** — el cerebro falso del arnés E2E habla el contrato vigente del despacho.
- **#23** — canal **Telegram** como canal oficial (C13/F6).
- Y ejecutar el protocolo de pruebas pedido (parcial; lo no ejecutado se marca).

## 2. #24 — cerebro falso (solo arnés; fusionada)

10 archivos, todos en `apps/web/scripts/` y `apps/web/tests/`. **No toca
producto.** Lo que la hace sólida:

- `scripts/lib/contrato-despacho.mjs` replica las constantes del contrato:
  evento `conversation.turn.received`, cabeceras `x-signature`/`x-timestamp`/
  `x-org-id`, ventana **±300 s**, llave mínima **16**, fórmula sin prefijo (y con
  `sha256=` para el aviso del esquema anterior).
- `tests/unit/cerebro-falso-contrato.test.ts` (**más de 500 líneas**) compara el
  espejo contra `contract.ts` y `config.ts` reales y hace el ciclo completo con
  `entregar()`: cuerpo alterado, Bearer ajeno, timestamp fuera de ventana, org
  falsa. **Si el contrato y el espejo divergen, rompe el CI.**

Fusionada en `main` (`01b5f31`), CI en verde. Cierra el agujero por el que
`d609e06` pasó sin aviso.

## 3. #23 — Telegram: verificación en el PC

**Estado: fusionada** (`39a3d89`). Verificación ejecutada:

| Comprobación | Resultado | Evidencia |
|---|---|---|
| Migración 0038 desde cero (base `_test` nueva) | **OK** | `[migrate] migraciones aplicadas` sobre `whatspower_telegram_test` |
| Pruebas de las 7 suites tocadas | **OK** | **105/105** (telegram 19, channels 12, consentimiento 17, fronteras, health 13, tiktok, webhook-eventos 14) |
| `tsc --noEmit` de la rama | **OK** | exit 0 |
| Canal **apagado** = 404 (doctrina del repo) | **OK** | con sesión: `/settings/telegram` **404**, `GET /api/settings/telegram` **404**, `POST /api/webhooks/telegram/x` **404** |
| Canal **encendido** (`CHANNELS=…,telegram`) | **OK** | `/settings/telegram` **200** (69.245 bytes) · `GET /api/settings/telegram` **200** `{"connection":null}` · `/inbox` menciona Telegram |
| El ecosistema no se rompe | **OK** | `SMOKE: OK (13 pasos)` con la rama de Telegram |
| Migración aplicada a la base real | **OK** | `telegram_credentials` existe con **0 filas** (inerte) |

**Hallazgo del entorno:** el `.env` del propietario **ya traía**
`CHANNELS=whatsapp,instagram,messenger,tiktok`. Eso explica la bandeja con las
tres insignias y confirma que el canal nuevo queda apagado por defecto: sin
`telegram` en la bandera, sus tres superficies dan 404.

## 4. Protocolo de pruebas pedido — ejecutado y no ejecutado

| Punto | Estado | Evidencia |
|---|---|---|
| 1. CRM `install` / `-r lint` completo / `-r build` | **NO EJECUTADO** | el build son ~17 min aquí y lo cubre CI; lint sí se corrió sobre los archivos tocados |
| 2. 2A `tsc` + `check:pii` | **OK** | tsc exit 0 (16,4 s) · check:pii `árbol limpio` |
| 2. 2B `tsc` + `check:pii` + scans | **OK** | tsc 0 · check:pii OK · `scan-secrets` **0 no autorizados** · `scan-secrets-history` exit 0 · `audit-baseline` **«AUDITORÍA DE SEGURIDAD 100% SATISFACTORIA (APROBADO)»** |
| 3. Caídas (CRM apagado / runtime apagado) | **OK** | ver §7: con el CRM caído, 2B responde `CRM_INALCANZABLE: fetch failed` y no envía; con el runtime caído, el CRM sigue en **200**; al reiniciar, ACK firmado y campaña resuelta |
| 4. Batería multi-tenant, rol runtime, restauración | **OK** | ver §7: **26/26**, rol de runtime intacto (R8) y restauración **V1-V5** con `pg_dump`/`pg_restore` reales |
| 5. Worker real con cola vacía | **OK (cubierto)** | lo prueba el paso 7 del smoke (13/13) y `TB-01` de ULTRA |

**Pendiente declarado por el constructor:** `e2e-selftest` muere por OOM del
cgroup de 3 GB en la ráfaga final (700 peticiones); su sección equivalente,
`e2e-r11-postf5`, corre **11/11**. Es una prueba de la máquina del dueño.

## 5. Estado de `main`

- CRM: `39a3d89` (Telegram) — CI en verde.
- 2A: `e5665b0` · 2B: `38ffd5d` — CI en verde.
- PRs abiertas: **#22** (el encargo de Telegram, ya implementado: se puede
  cerrar sin fusionar y dejar la implementación como fuente de verdad).

## 6. Pendientes

1. **Punto 1 del protocolo**: build del CRM y `-r lint` completo (CI los cubre;
   en este PC el build son ~17 min).
2. **`e2e-selftest` completo** en una máquina con memoria suficiente (el
   constructor lo vio morir por OOM del cgroup de 3 GB en la ráfaga final).
3. **B3/B4**, en pausa por decisión del propietario.

La #22 quedó **cerrada** con su comentario: el encargo se ejecutó y la
implementación vive en `main` (PR #23).

## 7. Punto 3 — caídas (ejecutado 2026-12-07, ~10:20)

| Escenario | Resultado |
|---|---|
| CRM **vivo**: campaña en 2B con un contacto sin consentimiento | `COMPLETED`, `SENT=0`, ítem `LOCK_EXCLUDED` — 2B resolvió **con la respuesta del CRM** |
| CRM **caído**: crear la misma campaña | HTTP **400** `{"error":"el dueño del consentimiento no respondió: CRM_INALCANZABLE: fetch failed"}` — **no envía** |
| CRM caído: 2A / 2B / runtime | siguen con **HTTP 200** (no se caen con el CRM) |
| **Agent-runtime caído**: CRM | **HTTP 200** — el CRM sigue vivo |
| Recuperación (runtime reiniciado) | `[OK] Cableado CRM → agent-runtime verificado con un despacho firmado (ACK evt_cableado_…)` |
| Recuperación (2B) | campaña nueva → `SKIPPED_NO_CONSENT`, `SENT=0` |

## 8. Punto 4 — bases nuevas (ejecutado 2026-12-07, ~10:25)

| Guion | Resultado |
|---|---|
| `bateria-multi-tenant.mjs` sobre base `_test` migrada | **26/26**, 0 fallos, 2,7 s (aislamiento, credenciales y llaves por organización) |
| `verificar-rol-runtime.mjs` (base quieta) | exit 0; **R8**: «el clúster queda EXACTAMENTE como al empezar (ni contraseñas ni roles nuevos)» |
| `verificar-restauracion.mjs` con `pg_dump`/`pg_restore` (PostgreSQL 16) sobre `whatspower_restore_test` | exit 0; **V1** filas iguales por tabla · **V2** RLS íntegra · **V3** cadena de hash de `audit_log` · **V4** **39 migraciones** · **V5** operable |

Las bases y el volcado de prueba se borraron al terminar; el clúster queda como
estaba.
