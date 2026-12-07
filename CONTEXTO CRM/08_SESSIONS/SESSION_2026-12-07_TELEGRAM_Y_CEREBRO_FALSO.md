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
| 3. Caídas (CRM apagado / runtime apagado) | **NO EJECUTADO** | no se tumbó el ecosistema del propietario en esta pasada |
| 4. Batería multi-tenant, rol runtime, restauración | **NO EJECUTADO** | la base `whatspower_mt_test` se creó pero los guiones no se corrieron |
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

1. **Puntos 1, 3 y 4 del protocolo** (build del CRM, caídas, batería
   multi-tenant + rol runtime + restauración).
2. **`e2e-selftest` completo** en una máquina con memoria suficiente.
3. **Cerrar la #22** o fusionarla como registro del encargo.
4. **B3/B4**, en pausa por decisión del propietario.
