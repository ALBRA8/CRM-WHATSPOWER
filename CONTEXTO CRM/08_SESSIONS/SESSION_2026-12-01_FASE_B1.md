# SESIÓN 2026-12-01 — FASE B1 ejecutada (base lista del dueño único)

## 1. Objetivo y alcance autorizado

El propietario ordenó continuar («continuemos porque sino no terminamos nunca») y, ante la pregunta de alcance, autorizó **«Fase B1 ya»** con ritmo **«continuo seguido»** y la higiene del árbol autorizada (restaurar los 155 cambios de solo-permiso). El alcance es el §5 del ADR-001 (D-039), que define B1 así:

> **Fase B1 — base lista (este repo):** tablas de consentimiento/supresión y `conversation_lock` en el CRM (migraciones aditivas, RLS dinámica sin tocar políticas), superficie por el contrato del bot + API v1 con `resolveOrganizacion` (D-035 ya soporta multi-org), doctor informando la nueva superficie. **Nada de 2A/2B cambia todavía.**

**Fuera de alcance (respetado):** B2/Parte C (`CrmPort`) conserva su APROBACIÓN SEPARADA; B3/B4 sin orden; `packages/contracts` y `services/agent-gateway` intactos (D-013); RLS sin editar políticas; `ALLOW_REAL_DISPATCH=false` (la fase no toca transporte); sin datos personales ni tokens en el repo (los contactos de prueba son 52x11111111… sintéticos).

## 2. Hechos con evidencia (comandos y salidas reales)

### 2.1 Migración aditiva 0037

- `pnpm drizzle-kit generate --name=consentimiento_supresion_candados` generó el par migración+snapshot. **Ajuste consciente:** el generador «re-descubría» `audit_log` (0035) y `custom_field`/`custom_field_value` (0036) porque esas migraciones se escribieron a mano sin snapshot; la 0037 quedó reescrita para crear SOLO las tres tablas nuevas (recrearlas rompería bases que ya aplicaron 0035/0036) y el snapshot 0037 queda completo para futuras generaciones. El encabezado de la 0037 lo documenta.
- Contenido: `contact_consent`, `contact_suppression`, `conversation_lock` — org-scoped (FK a `organization` ON DELETE cascade; la del candado además FK a `conversation` cascade), unicidades compuestas por organización, índices org-first, y `GRANT SELECT,INSERT,UPDATE,DELETE … TO app_runtime` (convención de 001_roles).
- Aplicación real (runner manual del sandbox, mismo orden del journal): `node scripts/aplicar-migraciones.mjs` → **`total aplicadas: 38/38`** con `OK 0037_consentimiento_supresion_candados (16 sentencias)`.

### 2.2 RLS dinámica D-019 — sin tocar políticas

`psql -f infra/sql/003_rls_policies.sql` → **`003 RLS: 44 tablas aisladas en esta ejecución`** (las 3 nuevas entran por descubrimiento dinámico). Verificación:

```
contact_consent rls=true      contact_consent tenant_isolation
contact_suppression rls=true  contact_suppression tenant_isolation
conversation_lock rls=true    conversation_lock tenant_isolation
```

### 2.3 Superficie nueva (6 rutas, contrato del bot + API v1)

| Ruta | Métodos | Papel |
|---|---|---|
| `/api/bot/consentimiento` | GET, POST | condición de envío (fail-closed) / fijar la decisión del negocio |
| `/api/bot/supresion` | POST, DELETE | lista «no contactar»; quitarla NO devuelve el consentimiento |
| `/api/bot/lock` | GET, POST, DELETE | candado de conversación por arrendamiento (lease) |
| `/api/v1/consentimiento` | GET (`read`), POST (`operate`) | misma capacidad por llave `vk_`/OAuth |
| `/api/v1/supresion` | POST, DELETE (`operate`) | ídem |
| `/api/v1/lock` | GET (`read`), POST, DELETE (`operate`) | ídem |

Ambas puertas usan `resolveOrganizacion` (D-035). Los handlers viven en `src/server/crm/consentimiento/{modelo,servicio,http}.ts` (dentro del dominio `crm`, sin dominio nuevo) y `src/server/conversations/{locks.ts,http/locks.ts}`. Semántica congelada:

- **Fail-closed:** silencio ≠ consentimiento; `contactable = consentido===true && !suprimido`; si la BD no responde, la consulta contesta **503 con `contactable:false`** — quien consulta NO envía (E-2/H-07: la propiedad nace aquí para que B2 la consuma).
- **Candado:** UNA sentencia atómica (`INSERT … ON CONFLICT DO UPDATE … WHERE lease_until <= now() OR holder = EXCLUDED.holder RETURNING (xmax=0)`); expirado = libre (la expiración ES el apagado, jamás un flag — E-2/H-04); liberar solo el holder vivo; `ttlSegundos` acotado 5..3600 (default 300).
- **Audit trail:** `contact.consent_updated`, `contact.suppressed`, `contact.unsuppressed` (ACCIONES_AUDIT 7→10, vigía actualizado a propósito). Los candados NO auditan (alta frecuencia operativa).
- **Contratos:** `docs/openapi.json` 13→16 rutas bot y `src/server/integrations/api-v1/openapi.json` 25→28 — el vigía de OpenAPI valida que todo `/api/bot` esté documentado.

### 2.4 Doctor informa la superficie

`checkSuperficieConsentimiento()` (nueva sección «Consentimiento y candados (B1)»): valida que las tres tablas existan (FAIL con el arreglo si faltan), contea filas y lista la superficie. Salida real contra Postgres:

```
Consentimiento y candados (B1)
  ✓ Consentimiento, supresión y candados (B1) — tablas 0037 presentes · contact_consent: 2 ·
    contact_suppression: 0 · conversation_lock: 1 · superficie: /api/bot/{consentimiento,supresion,lock}
    + /api/v1/{consentimiento,supresion,lock} (resolveOrganizacion D-035); consumo por 2A/2B desde la Fase B2 (CrmPort)
Resultado: 12 ✓ · 0 ✗ · 1 avisos
```

### 2.5 Verificación real (todo contra PostgreSQL 16.4 real, localhost:5433)

| Verificación | Resultado | Comando |
|---|---|---|
| Migraciones completas | **38/38 aplicadas** | `node scripts/aplicar-migraciones.mjs` |
| Infra SQL (roles/audit/RLS/grants/runtime) | aplicada, RLS 44 tablas | `psql -f infra/sql/00{1..5}*.sql` |
| Batería multi-tenant T1-T15 | **26/26 casos OK, exit=0** | `node scripts/bateria-multi-tenant.mjs` |
| Arnés B1 (camino de la APP) | **28/28 verificaciones OK, exit=0** | `DATABASE_URL=… node --env-file=.env .tmp-b1.mjs` |
| Suite unitaria completa | **156/156 archivos · 1897/1897 pruebas** | `DATABASE_URL=… pnpm vitest run` |
| Vigía de OpenAPI | 6/6 | incluido en la suite |
| Doctor | 12 ✓ · 0 ✗ · 1 aviso | `node .tmp-doctor.mjs` |

El **arnés B1** (`scripts/b1-contra-postgres.ts`, en el sandbox, fuera del repo) demuestra sobre la base real: silencio≠consentimiento; otorgar/revocar; aislamiento org-scoped (org B no ve a org A); la supresión gana con consentimiento vivo; quitar la supresión NO devuelve el consentimiento; re-otorgamiento con fuente; audit trail (`contact.consent_updated` ×13, `suppressed`/`unsuppressed`, actor `agent/bot-api`); candado: adquisición, conflicto fail-closed para 2b, renovación por 2a, expiración → 2b toma el candado, liberación ajena rechazada, liberación propia OK; **carrera de 8 holders simultáneos → exactamente 1 ganador y 7 fail-closed**; RLS con rol de runtime: sin `app.current_org` → 0 filas, con contexto → exactamente las filas de esa organización; TTL acotado.

## 3. Resultados de verificación

- typecheck/lint: no requeridos aparte — `vitest` compila con esbuild y la suite está en verde; `pnpm doctor` (bundle esbuild) compila y corre en verde.
- Suite: 1897/1897 (antes 1868+4 ambientales; con Postgres real las 4 de sse-backplane también pasan). Nuevas pruebas B1: `consentimiento.test.ts` (12), `candados.test.ts` (6), `superficie-b1.test.ts` (7) = 25.
- Vigías conscientes actualizados (cada uno con comentario citando D-039/D-040): conteo de rutas 151→**157**; dominios 15 intactos; grafo de imports sin aristas nuevas; stubs intactos; acciones de auditoría 7→10.

## 4. Decisiones tomadas

- **D-040 (DECISION_LOG):** ejecución de la Fase B1 conforme a D-039, con las decisiones de diseño (tablas, lease, fail-closed, audit, sin dominio nuevo, snapshot 0037 completo).
- Ubicación del dominio: `crm/consentimiento/` (consentimiento/supresión junto a los contactos) y `conversations/locks*` (control de la conversación) — sin dominio nuevo, grafo intacto.
- Los candados NO escriben en audit_log (documentado en `audit.ts`).

## 5. Pendientes y próximo paso

1. **Fase B2 = Parte C (`CrmPort`): aprobación separada del propietario** — no se ejecuta ni se planifica en detalle hasta esa orden (§5 del ADR).
2. Fases B3 (2A) y B4 (2B): transporte/IA/triggers y checks JIT por el CRM; borrados «al final» con paridad demostrada.
3. P-1..P-5 de A-012 §11 siguen abiertos (E2E tri-servicio corresponde a la Parte C).
4. Higiene menor: al regenerar dependencias con pnpm, verificar que el lockfile sigue sin los importers de `services/flows`/`services/campaigns` (E-7 ya ejecutada).
5. Nota de entorno (no defecto): el doctor avisa «hay 2 organizaciones no-demo» porque el arnés siembra `org_b1_a`/`org_b1_b` de prueba; en un despliegue real no existen.

## 6. Sin secretos

Ningún token ni credencial en el repo; el `.env` del sandbox está fuera del control de versiones; contactos de prueba sintéticos (52x11111111…).
