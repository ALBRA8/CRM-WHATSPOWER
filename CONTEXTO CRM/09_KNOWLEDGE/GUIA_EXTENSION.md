# GUÍA DE EXTENSIÓN — cómo añadir un módulo a CRM WhatsPower sin tocar el núcleo

**Estado:** VIGENTE (PARTE A del mandato del propietario, 2026-12-01).
**Alcance:** adaptaciones y módulos por organización sobre la BASE (CRM-WHATSPOWER),
incluyendo lo que los niveles superiores (WHATSPOWER 2A, WHATSPOWER-ULTRA 2B)
traigan de propio. Cada nivel incluye los anteriores; **lo compartido vive en el
nivel más bajo** y no se duplican capacidades ni configuración. CRM-ALBRA queda
congelado: es referencia de capacidades, nunca de código (D-008).

## 0. La promesa (y su límite honesto)

Una adaptación bien hecha:

- **no edita NINGÚN archivo de lógica del núcleo**: ni `src/server/<dominio>/*`
  (los 14 dominios + Platform del vigía), ni `src/lib/db/schema.ts`, ni la
  carpeta `drizzle/` de migraciones del núcleo, ni `packages/contracts`;
- **actualiza el núcleo sin conflictos**: sus archivos viven en rutas propias
  (`src/lib/adaptaciones/`, `src/app/api/adaptaciones/`, `migraciones-adaptaciones/`)
  y sus tablas llevan prefijo propio, así que un `git pull` del núcleo no pisa
  nada y una migración nueva del núcleo no choca con la tuya;
- **hereda el aislamiento del núcleo**: sus tablas llevan
  `organization_id NOT NULL` + índice org-first y la RLS dinámica (D-019) las
  cubre SOLAS al re-ejecutar `infra/sql/003_rls_policies.sql` (idempotente) —
  **sin tocar ninguna política RLS**;
- **hereda el contexto de tenant**: toda consulta pasa por `scoped(...)`
  (`src/lib/db/tenant.ts`) y por la resolución de organización de
  `organizations/resolucion-org.ts` (D-035).

**El límite honesto:** exactamente DOS líneas del núcleo pueden llegar a
tocarse, siempre una a la vez, conscientes y documentadas (precedente D-034):

1. el **contador de rutas** del vigía (`tests/unit/fronteras-dominios.test.ts`,
   «el núcleo conserva exactamente N rutas API») cuando el módulo añade rutas;
2. UNA línea guardada por bandera en `src/lib/nav.ts` si el módulo quiere
   entrada en la barra lateral (opcional; sin ella el módulo es accesible por URL).

Nada más. Si una adaptación siente que necesita tocar otra cosa del núcleo, es
señal de que la capacidad debería vivir en la base (regla del nivel más bajo):
proponerla en `01_DECISIONS/DECISION_LOG.md` antes de mover un archivo.

## 1. Las cuatro piezas de un módulo

### 1.1 Tablas — `src/lib/adaptaciones/<modulo>/tablas.ts`

Define tus tablas Drizzle en TU carpeta, con tu prefijo. NUNCA en
`src/lib/db/schema.ts`.

```ts
import { pgTable, text, timestamp, integer } from "drizzle-orm/pg-core";

export const cotizacion = pgTable(
  "adapt_cotizacion__cotizacion",           // ← prefijo adapt_<modulo>__
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizationRef, { onDelete: "cascade" }),
    // ...columnas del módulo...
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("adapt_cotizacion__org_idx").on(t.organizationId)] // org-first
);
```

Reglas (las mismas del núcleo, `infra/sql/003_rls_policies.sql`):

1. `organization_id NOT NULL` + `references organization(id) on delete cascade`.
2. Índice org-first: todo índice empieza por `organization_id`.
3. Unicidades SIEMPRE compuestas por organización (`uniqueIndex("..._org_uq").on(t.organizationId, ...)`).
4. La referencia a `organization` se toma del esquema del núcleo IMPORTANDO LA
   TABLA en tiempo de tipos, no duplicándola (ver `tablas.ts` de la adaptación
   de ejemplo `cotizaciones`, que es la referencia ejecutable de esta guía).

### 1.2 Migraciones — `migraciones-adaptaciones/<modulo>/NNNN_*.sql` (journal propio)

Las migraciones del núcleo viven en `apps/web/drizzle/` con SU journal
(`drizzle/meta/_journal.json`) y las aplica `pnpm db:migrate`. Las tuyas viven
APARTE, en su propia carpeta y con su propio registro en BD, así que nunca
colisionan al actualizar:

```
apps/web/migraciones-adaptaciones/
  cotizaciones/
    0001_cotizacion.sql
    0002_…sql
```

- Cada módulo numera desde 0001 y añade las que quiera SIN renumerar jamás:
  el nombre del archivo es la clave de idempotencia.
- Se aplican con el runner genérico:
  `node scripts/adaptacion-migrate.mjs --adaptacion cotizaciones`
  (usa `DATABASE_URL` del `.env`, registra cada archivo aplicado en la tabla
  `_adaptacion_cotizaciones_migraciones` y es re-ejecutable: salta lo aplicado).
- El SQL debe ser **aditivo** (CREATE TABLE / ADD COLUMN con default / CREATE
  INDEX) y **re-ejecutable** (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT
  EXISTS` cuando exista duda). Nada de DROP de tablas del núcleo, jamás.
- Tras aplicar, re-ejecuta `infra/sql/003_rls_policies.sql` con el mismo
  `DATABASE_URL` (idempotente, dinámica D-019): tus tablas con
  `organization_id` heredan `FORCE ROW LEVEL SECURITY` + política
  `tenant_isolation` sin escribir ninguna política nueva. Las migraciones se
  aplican con el rol de migraciones (`app_migrations`), no con el runtime
  (`whatspower_runtime` NO tiene DDL, F5/D-025).

**Por qué no `drizzle-kit generate` para las adaptaciones:** el generador
escribiría en el journal del NÚCLEO (`drizzle/meta/_journal.json`), que es
exactamente lo que un `git pull` del núcleo puede actualizar. El SQL se escribe
a mano (es corto: CREATE TABLE) y el vigía del núcleo no se entera.

### 1.3 Rutas API — `src/app/api/adaptaciones/<modulo>/...`

Rutas propias bajo un espacio de nombres reservado:

```
src/app/api/adaptaciones/cotizaciones/route.ts          → GET/POST
src/app/api/adaptaciones/cotizaciones/[id]/route.ts     → GET/PATCH/DELETE
```

- **Sesión (persona):** `conSesion(...)` (`src/server/platform/http/compartido`)
  o `withAuth(...)` (`src/lib/api`) — la organización sale de la sesión.
- **Máquina (llave):** el mismo camino de `/api/v1` (`withApiKey`) o, si el
  módulo se consume por bot, `requireBotKey` + `resolveOrganizacion` (D-035).
- **Fail-closed por bandera (patrón 066):** si el módulo es opcional, sin su
  variable de despliegue toda ruta responde **404 mudo** — la instancia sin el
  módulo no delata que existe:

  ```ts
  export const dynamic = "force-dynamic";
  const enabled = () => parseBandera(process.env.MODULO_COTIZACIONES);
  export async function GET() {
    if (!enabled()) return new Response(null, { status: 404 });
    // ...
  }
  ```
- **Al añadir rutas se toca la ÚNICA línea del núcleo admisible** (§0.1): el
  contador del vigía (con comentario y decisión documentada). El runner del
  conteo cuenta TODOS los `route.ts` bajo `src/app/api` — la carpeta
  `adaptaciones/` no es excepción, a propósito: el vigía ve todo lo que se
  despliega.
- **Errores:** usa el catálogo tipado de `@whatspower/contracts` (`apiError` de
  `src/lib/api`); no inventes códigos nuevos (K-007).

### 1.4 Pantallas — `src/app/(app)/adaptaciones/<modulo>/page.tsx`

Pantalla propia bajo el layout de la app (sesión ya resuelta por el layout):

```
src/app/(app)/adaptaciones/cotizaciones/page.tsx
src/components/adaptaciones/cotizaciones/*.tsx   ← componentes del módulo
```

- Los componentes viven en `src/components/adaptaciones/<modulo>/` (carpeta
  propia; nada dentro de las carpetas de componentes del núcleo).
- Datos por fetch a tus rutas `/api/adaptaciones/...` (o server components
  leyendo de `src/lib/adaptaciones/<modulo>/` directamente — la sesión llega
  del layout).
- Entrada en la barra lateral (OPCIONAL): la única línea del núcleo admisible
  (§0.2) — un ítem guardado por bandera en `src/lib/nav.ts`, siguiendo el
  patrón de `agenda` («Citas» solo existe si AGENDA=on). Sin ella, la pantalla
  es accesible por URL y por la guía de inicio del módulo.

### 1.5 Eventos y auditoría

- **Auditoría (obligatorio en toda escritura, regla K-005.5):**
  `registrarAuditoria({ organizationId, actorType: "user"|"api_key"|"agent"|"system",
  actorId, action: "adaptacion.<modulo>.<accion>", entity, entityId, meta }, tx)`
  (`src/lib/audit.ts`). Las acciones nuevas se añaden a `ACCIONES_AUDIT`… NO:
  `ACCIONES_AUDIT` es del núcleo — usa el literal `"adaptacion.<modulo>.<accion>"`
  y documenta el catálogo de acciones en TU carpeta (`acciones.ts`).
- **Eventos de dominio (opcional, para cruzar servicios):** el envelope
  `EVENT_ENVELOPE` de `@whatspower/contracts`. Añadir un nombre a
  `DOMAIN_EVENTS` es una extensión ADITIVA de contratos, versionada, que exige
  decisión documentada — prefiera primero audit_log y, solo si un satélite
  (2A/2B) necesita reaccionar, proponga el evento nuevo en DECISION_LOG.

## 2. Estructura completa de una adaptación

```
apps/web/
  migraciones-adaptaciones/<modulo>/0001_….sql       ← SQL propio, journal propio
  scripts/adaptacion-migrate.mjs                     ← runner genérico (del núcleo)
  src/lib/adaptaciones/<modulo>/
    tablas.ts        ← pgTable con prefijo adapt_<modulo>__
    acciones.ts      ← catálogo de acciones de auditoría del módulo
    servicio.ts      ← lógica del módulo (scoped() en toda query)
  src/app/api/adaptaciones/<modulo>/…/route.ts       ← rutas (404 mudo sin bandera)
  src/app/(app)/adaptaciones/<modulo>/page.tsx       ← pantalla
  src/components/adaptaciones/<modulo>/*.tsx
  tests/unit/adaptacion-<modulo>.test.ts             ← pruebas del módulo
```

## 3. Actualizar el núcleo sin romper tus adaptaciones

1. `git pull` del núcleo → conflictos imposibles: tus rutas, lib, componentes,
   migraciones y pruebas viven en carpetas que el núcleo no crea.
2. `pnpm install && pnpm db:migrate` (núcleo) y luego
   `node scripts/adaptacion-migrate.mjs --adaptacion <modulo>` (tuyas) +
   `infra/sql/003_rls_policies.sql` (idempotente).
3. Si el núcleo cambió el contador de rutas del vigía (añadió rutas SUYAS), tu
   línea del contador se re-concilia en una sola línea (lee el conflicto: es el
   número total). Nada más puede chocar.
4. Ejecuta la suite: `pnpm test` en `apps/web`. Tu módulo debe seguir en verde
   sin tocar nada suyo; si no, es un contrato del núcleo que cambió — se
   documenta en `07_FAILURES/FAILURE_INDEX.md` y se adapta TU módulo, nunca al
   revés.

## 4. Checklist de aceptación de un módulo nuevo

- [ ] Tablas con prefijo `adapt_<modulo>__`, `organization_id NOT NULL`, índice org-first.
- [ ] Migración SQL aditiva y re-ejecutable en `migraciones-adaptaciones/<modulo>/`; aplicada con el runner; `003_rls_policies.sql` re-ejecutado.
- [ ] Rutas bajo `/api/adaptaciones/<modulo>` con sesión o llave; 404 mudo sin bandera si el módulo es opcional.
- [ ] Toda query con `scoped(...)`; toda escritura con `registrarAuditoria` (`adaptacion.<modulo>.<accion>`).
- [ ] Pantalla (si aplica) en `(app)/adaptaciones/<modulo>`; nav opcional con bandera.
- [ ] Pruebas unitarias del módulo en verde; vigía de fronteras en verde (contador de rutas actualizado conscientemente, si añadió rutas).
- [ ] `DECISION_LOG.md` con la entrada de la adaptación (qué añade, qué bandera, qué consume del núcleo).
- [ ] **Regla de niveles:** lo que use 2A y 2B también vive aquí (nivel más bajo), no copiado en los niveles.

## 5. La demostración ejecutable

La adaptación **cotizaciones** (PARTE A.4) sigue esta guía AL PIE DE LA LETRA y
es la referencia ejecutable: `src/lib/adaptaciones/cotizaciones/`,
`src/app/api/adaptaciones/cotizaciones/`,
`migraciones-adaptaciones/cotizaciones/0001_cotizacion.sql`,
`tests/unit/adaptacion-cotizaciones.test.ts`. Cópiala como plantilla.
