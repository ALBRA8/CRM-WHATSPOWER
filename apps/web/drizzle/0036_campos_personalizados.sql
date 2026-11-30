-- 0036_campos_personalizados.sql — Campos personalizados por organización
-- (PARTE A.3, D-036). El equivalente multi-tenant de los custom fields de
-- CRM-ALBRA (D-008: especificaciones sí, código no): cada organización define
-- SUS campos sobre contactos o leads y sus valores viven aparte.
-- Aditivo e idempotente. La RLS dinámica (infra/sql/003_rls_policies.sql, D-019)
-- cubre ambas tablas al re-ejecutarse: ambas llevan organization_id NOT NULL.

CREATE TABLE IF NOT EXISTS "custom_field" (
  "id" text PRIMARY KEY,
  "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
  "entity" text NOT NULL,            -- contact | lead
  "clave" text NOT NULL,             -- /^[a-z][a-z0-9_]{0,39}$/
  "etiqueta" text NOT NULL,
  "tipo" text NOT NULL DEFAULT 'texto',  -- texto | numero | fecha | booleano | seleccion
  "opciones" text[],                 -- solo para `seleccion`
  "requerido" boolean NOT NULL DEFAULT false,
  "posicion" integer NOT NULL DEFAULT 0,
  "created_at" timestamp NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "custom_field_value" (
  "id" text PRIMARY KEY,
  "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
  "field_id" text NOT NULL REFERENCES "custom_field"("id") ON DELETE CASCADE,
  "entity_id" text NOT NULL,         -- id del contacto o del lead
  "valor" text,                      -- canónico; NULL = vacío (no "")
  "updated_at" timestamp NOT NULL DEFAULT now()
);--> statement-breakpoint

-- Índices org-first + unicidad compuesta por organización (regla del modelo).
CREATE UNIQUE INDEX IF NOT EXISTS "custom_field_org_entity_clave_uq" ON "custom_field" ("organization_id","entity","clave");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "custom_field_org_idx" ON "custom_field" ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "custom_field_value_uq" ON "custom_field_value" ("organization_id","field_id","entity_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "custom_field_value_org_idx" ON "custom_field_value" ("organization_id");--> statement-breakpoint

-- Chequeos del dominio (el enum lo fija Zod en la frontera; esto defiende la BD).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'custom_field_entity_chk') THEN
    ALTER TABLE "custom_field" ADD CONSTRAINT "custom_field_entity_chk" CHECK ("entity" IN ('contact','lead'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'custom_field_tipo_chk') THEN
    ALTER TABLE "custom_field" ADD CONSTRAINT "custom_field_tipo_chk" CHECK ("tipo" IN ('texto','numero','fecha','booleano','seleccion'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'custom_field_valor_len_chk') THEN
    ALTER TABLE "custom_field_value" ADD CONSTRAINT "custom_field_valor_len_chk" CHECK (char_length("valor") <= 2000);
  END IF;
END $$;
