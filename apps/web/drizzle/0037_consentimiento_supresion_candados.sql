-- 0037_consentimiento_supresion_candados.sql — Fase B1 del ADR-001 (D-039/D-040):
-- consentimiento, supresión y candados de conversación. Migración ADITIVA:
-- crea únicamente las tres tablas nuevas; no edita ni borra nada existente.
--
-- Nota sobre el snapshot: `drizzle-kit generate` también «re-descubrió»
-- audit_log (0035) y custom_field/custom_field_value (0036) porque 0035 y
-- 0036 se escribieron a mano sin snapshot. Esas tablas YA existen por sus
-- migraciones (idempotentes), así que aquí NO se recrean — recrearlas
-- rompería cualquier base que ya aplicó 0035/0036. El snapshot 0037 queda
-- completo (con esas tablas) para que las futuras generaciones salgan limpias.
--
-- Regla org-scoped del esquema (003_rls_policies.sql): organization_id NOT NULL
-- + índice org-first + unicidad compuesta por organización. La RLS dinámica
-- D-019 cubre las tres al re-ejecutarse: ninguna política se edita.

CREATE TABLE "contact_consent" (
        "id" text PRIMARY KEY NOT NULL,
        "organization_id" text NOT NULL,
        "channel" text DEFAULT 'whatsapp' NOT NULL,
        "contacto" text NOT NULL,
        "consentido" boolean NOT NULL,
        "fuente" text,
        "nota" text,
        "registrado_por" text NOT NULL,
        "created_at" timestamp DEFAULT now() NOT NULL,
        "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_suppression" (
        "id" text PRIMARY KEY NOT NULL,
        "organization_id" text NOT NULL,
        "channel" text DEFAULT 'whatsapp' NOT NULL,
        "contacto" text NOT NULL,
        "motivo" text DEFAULT 'baja' NOT NULL,
        "fuente" text,
        "nota" text,
        "registrado_por" text NOT NULL,
        "created_at" timestamp DEFAULT now() NOT NULL,
        "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversation_lock" (
        "id" text PRIMARY KEY NOT NULL,
        "organization_id" text NOT NULL,
        "conversation_id" text NOT NULL,
        "holder" text NOT NULL,
        "lease_until" timestamp NOT NULL,
        "acquired_at" timestamp DEFAULT now() NOT NULL,
        "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_consent" ADD CONSTRAINT "contact_consent_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_suppression" ADD CONSTRAINT "contact_suppression_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_lock" ADD CONSTRAINT "conversation_lock_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_lock" ADD CONSTRAINT "conversation_lock_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_consent_org_canal_contacto_uq" ON "contact_consent" USING btree ("organization_id","channel","contacto");--> statement-breakpoint
CREATE INDEX "contact_consent_org_contacto_idx" ON "contact_consent" USING btree ("organization_id","contacto");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_suppression_org_canal_contacto_uq" ON "contact_suppression" USING btree ("organization_id","channel","contacto");--> statement-breakpoint
CREATE INDEX "contact_suppression_org_contacto_idx" ON "contact_suppression" USING btree ("organization_id","contacto");--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_lock_org_conversacion_uq" ON "conversation_lock" USING btree ("organization_id","conversation_id");--> statement-breakpoint
CREATE INDEX "conversation_lock_lease_idx" ON "conversation_lock" USING btree ("lease_until");--> statement-breakpoint
-- DML de runtime (001_roles.sql: los privilegios se conceden por migración).
GRANT SELECT, INSERT, UPDATE, DELETE ON contact_consent TO app_runtime;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON contact_suppression TO app_runtime;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON conversation_lock TO app_runtime;
