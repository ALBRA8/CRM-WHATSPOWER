-- 0035_audit_log.sql — Bitácora de auditoría tamper-evident (pendiente 2)
-- Contenido idéntico a infra/sql/002_audit_log.sql (fuente de verdad del
-- modelo: MODELO_MULTI_TENANT.md §2 y CONTRATOS_INTEGRACION.md §1), aplicado
-- por la vía estándar de migraciones para que CUALQUIER despliegue (docker
-- compose, Coolify) tenga audit_log sin depender del initdb.d de infra.
-- Idempotente: si ya la creó infra/sql/002, esto no cambia nada.
-- Requiere pgcrypto para el hash encadenado.

CREATE EXTENSION IF NOT EXISTS pgcrypto;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS audit_log (
  id              bigserial PRIMARY KEY,
  organization_id text        NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  actor_type      text        NOT NULL,  -- user | api_key | agent | webhook | system
  actor_id        text        NOT NULL,
  action          text        NOT NULL,  -- p. ej. 'auth.signup', 'api_key.created', 'team.role_changed', 'contact.deleted'
  entity          text        NOT NULL,
  entity_id       text,
  request_id      text,
  meta            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  prev_hash       text,                   -- hash de la fila anterior de la misma organización
  hash            text        NOT NULL    -- sha256(prev_hash || fila), cadena por organización
);--> statement-breakpoint

-- Índice org-first (regla §4.4 del modelo multi-tenant).
CREATE INDEX IF NOT EXISTS audit_log_org_time_idx ON audit_log (organization_id, occurred_at DESC);--> statement-breakpoint

-- Hash encadenado: cada fila encadena con la anterior de SU organización.
CREATE OR REPLACE FUNCTION audit_log_compute_hash() RETURNS trigger AS $$
DECLARE
  v_prev text;
  v_row  text;
BEGIN
  -- Serializa inserciones concurrentes de la misma organización para que la
  -- cadena prev_hash -> hash nunca se bifurque (sin contención entre tenants).
  -- Re-asigna NEW.id tras el lock para que el orden de id coincida con el de commit.
  PERFORM pg_advisory_xact_lock(hashtext('audit_log:' || NEW.organization_id));
  NEW.id := nextval('audit_log_id_seq');

  SELECT hash INTO v_prev
    FROM audit_log
   WHERE organization_id = NEW.organization_id
   ORDER BY id DESC
   LIMIT 1;

  v_row := concat_ws('|',
    COALESCE(v_prev, ''),
    NEW.organization_id,
    NEW.actor_type,
    NEW.actor_id,
    NEW.action,
    NEW.entity,
    COALESCE(NEW.entity_id, ''),
    COALESCE(NEW.request_id, ''),
    to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    NEW.meta::text
  );

  NEW.prev_hash := v_prev;
  NEW.hash := encode(digest(v_row, 'sha256'), 'hex');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_audit_log_hash ON audit_log;--> statement-breakpoint
CREATE TRIGGER trg_audit_log_hash
  BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_compute_hash();--> statement-breakpoint

-- Append-only: rechaza UPDATE y DELETE sobre la bitácora.
CREATE OR REPLACE FUNCTION audit_log_deny_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log es append-only: % prohibido', TG_OP;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_audit_log_no_update ON audit_log;--> statement-breakpoint
CREATE TRIGGER trg_audit_log_no_update
  BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_deny_mutation();--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_audit_log_no_delete ON audit_log;--> statement-breakpoint
CREATE TRIGGER trg_audit_log_no_delete
  BEFORE DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_deny_mutation();--> statement-breakpoint

-- Aislamiento por organización (RLS) — la valla de la BD.
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;--> statement-breakpoint

DROP POLICY IF EXISTS tenant_isolation ON audit_log;--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_log
  USING      (organization_id = current_setting('app.current_org', true))
  WITH CHECK (organization_id = current_setting('app.current_org', true));--> statement-breakpoint

-- Super-admin con contexto explícito y auditado (§4.3): su acceso siempre lleva
-- una fila en audit_log con action='switch-organization' y motivo en meta.
DROP POLICY IF EXISTS super_admin_access ON audit_log;--> statement-breakpoint
CREATE POLICY super_admin_access ON audit_log
  USING (current_setting('app.super_admin', true) = 'on'
         AND current_setting('app.super_admin_org', true) = 'platform');--> statement-breakpoint

-- Roles de grupo de infra/sql/001_roles.sql, creados SOLO si no existen para
-- que la migración valga en despliegues donde no se aplicó infra/sql (los
-- grants de abajo los necesitan). Idempotente: si 001 ya los creó con sus
-- atributos completos, esto no cambia nada.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_super') THEN
    CREATE ROLE app_super NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint

GRANT SELECT, INSERT ON audit_log TO app_runtime;--> statement-breakpoint
-- La tabla es bigserial: insertar por el rol runtime también necesita la
-- secuencia (infra/sql/004_grants.sql la concede para TODAS; aquí, la de
-- audit_log para despliegues que solo aplican migraciones drizzle).
GRANT USAGE ON SEQUENCE audit_log_id_seq TO app_runtime;--> statement-breakpoint
GRANT SELECT ON audit_log TO app_super;
