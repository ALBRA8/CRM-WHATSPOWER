-- 081 — Canal de Telegram: credenciales del bot. Migración aditiva, igual que
-- las de los canales anteriores: una tabla nueva y vacía es inerte para quien
-- no enciende el canal (CHANNELS sin telegram), y a cambio TODAS las
-- instancias comparten la misma cadena de migraciones.
--
-- El enum de canal NO se amplía aquí porque las columnas `channel` son TEXT
-- por diseño (igual que en 0014/0017/0022): la validación vive en el modelo
-- (src/server/crm/consentimiento/modelo.ts y lib/channels.ts), y así una baja
-- de Telegram es una fila distinta de la de WhatsApp — consentimiento POR
-- CANAL — sin ALTER TYPE ni bloqueos.

CREATE TABLE "telegram_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"username" text,
	"bot_token_cipher" text NOT NULL,
	"bot_token_iv" text NOT NULL,
	"bot_token_tag" text NOT NULL,
	"webhook_token_cipher" text NOT NULL,
	"webhook_token_iv" text NOT NULL,
	"webhook_token_tag" text NOT NULL,
	"webhook_token_hash" text NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "telegram_credentials" ADD CONSTRAINT "telegram_credentials_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "telegram_credentials_org_uq" ON "telegram_credentials" USING btree ("organization_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "telegram_credentials_bot_uq" ON "telegram_credentials" USING btree ("bot_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "telegram_credentials_webhook_token_uq" ON "telegram_credentials" USING btree ("webhook_token_hash");
