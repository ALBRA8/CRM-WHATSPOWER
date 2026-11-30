-- 0001_cotizacion.sql — Adaptación de EJEMPLO «cotizaciones» (A.4, D-037).
-- La migración de una adaptación NO va en drizzle/ del núcleo: vive en su
-- propia carpeta con journal propio (_adaptacion_cotizaciones_migraciones) y
-- se aplica con `node scripts/adaptacion-migrate.mjs --adaptacion cotizaciones`
-- (GUIA_EXTENSION.md §1.2). Aditiva y re-ejecutable. Tras aplicarla, re-ejecutar
-- infra/sql/003_rls_policies.sql (idempotente): la tabla lleva organization_id
-- NOT NULL y la RLS dinámica (D-019) la cubre SIN tocar ninguna política.

CREATE TABLE IF NOT EXISTS adapt_cotizacion__cotizacion (
  id              text PRIMARY KEY,
  organization_id text        NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  numero          text        NOT NULL,               -- único POR organización
  contact_id      text        NOT NULL REFERENCES contact(id) ON DELETE CASCADE,
  titulo          text        NOT NULL,
  monto_cents     integer,                            -- centavos enteros, como lead.amount_cents
  moneda          text,                                -- ISO-4217 si se capturó
  estado          text        NOT NULL DEFAULT 'borrador',
  notas           text,
  created_at      timestamp   NOT NULL DEFAULT now(),
  updated_at      timestamp   NOT NULL DEFAULT now(),
  CONSTRAINT adapt_cotizacion__estado_chk CHECK (estado IN ('borrador','enviada','aceptada','rechazada'))
);--> statement-breakpoint

-- Índices org-first + unicidad compuesta por organización (guía §1.1).
CREATE UNIQUE INDEX IF NOT EXISTS adapt_cotizacion__org_numero_uq ON adapt_cotizacion__cotizacion (organization_id, numero);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS adapt_cotizacion__org_idx ON adapt_cotizacion__cotizacion (organization_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS adapt_cotizacion__org_contacto_idx ON adapt_cotizacion__cotizacion (organization_id, contact_id);
