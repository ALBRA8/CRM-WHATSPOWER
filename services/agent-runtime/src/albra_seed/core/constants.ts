/**
 * ALBRA AGENT SEED NODE V1.0 — Constantes universales (core inmutable).
 *
 * Este módulo es el equivalente Node de `albra_seed/core/constants.py`.
 * NADA en la semilla puede modificar estos valores en tiempo de ejecución.
 */

/** Versión del ADN de la semilla (debe coincidir con parity/dna.ts). */
export const SEED_VERSION = "ALBRA_SEED_NODE_V1.0";

/** Versión del runtime. */
export const RUNTIME_VERSION = "1.0.0";

/**
 * Único componente requerido para readiness. Igual que en la semilla Python:
 * la lista es intencionalmente corta para que las especializaciones no tengan
 * que registrar componentes extra antes de poder reportar readiness.
 */
export const REQUIRED_FOR_READINESS = ["provider_router"] as const;

/**
 * Orden del aislamiento multi-tenant de memoria (T9, S4.4).
 * `org_id` es SIEMPRE el PRIMER componente de la clave de aislamiento.
 */
export const MEMORY_ISOLATION_KEY_ORDER = [
  "org_id",
  "agent_id",
  "domain",
  "user_id",
  "context_id",
] as const;

/** Prefijo D-014 de identidad de agente ligada a una organización. */
export const ORG_IDENTITY_PREFIX = "org:";

/**
 * Regla de evidencia: para promover a FACT se exige confianza >= 0.9 Y
 * source_type en este conjunto. UNKNOWN nunca se promueve a FACT (bloqueo
 * reforzado en código + tests, principio 5 del README).
 */
export const FACT_MIN_CONFIDENCE = 0.9;
export const FACT_SOURCE_TYPES = ["tool", "external", "verified_provider"] as const;

/** Marcadores de nombres de estrategia de recuperación considerados peligrosos. */
export const DANGEROUS_STRATEGY_MARKERS = [
  "rm_rf",
  "delete_database",
  "drop_table",
  "wipe",
  "kill_process",
  "format_disk",
  "shred",
  "purge_all",
  "delete_all",
] as const;

/** Patrones (subcadena, minúsculas) de claves que NUNCA se loguean. */
export const SECRET_KEY_PATTERNS = [
  "secret",
  "token",
  "password",
  "passwd",
  "api_key",
  "apikey",
  "authorization",
  "credential",
  "private_key",
  "session_key",
  "signature",
] as const;

/**
 * Tolerancia HMAC usada por el bridge CRM (fase 2, igual que la semilla
 * Python y el contrato del CRM WhatsPower). Se define aquí para que el
 * contrato quede congelado desde la fase 1.
 */
export const HMAC_TIMESTAMP_TOLERANCE_SECONDS = 300;

/** Límite de dispatch por organización por minuto (bridge CRM, fase 2). */
export const DEFAULT_DISPATCH_RATE_PER_MINUTE = 240;

/** Token de desarrollo (NUNCA válido en producción). */
export const DEFAULT_DEV_TOKEN = "albra-dev-token";

/** Puerto API por defecto de la semilla. */
export const DEFAULT_API_PORT = 8000;

/** Prefijo de génesis para la cadena de auditoría tamper-evident. */
export const AUDIT_GENESIS_HASH = "0".repeat(64);

/** Límite de memoria en RAM para el log de auditoría normal. */
export const AUDIT_MEMORY_CAPACITY = 10000;

/** Fases del loop universal del agente (en orden estricto). */
export const AGENT_LOOP_PHASES = [
  "RECEIVE",
  "UNDERSTAND",
  "REASON",
  "PLAN",
  "CHECK_PERMISSIONS",
  "EXECUTE",
  "OBSERVE",
  "VALIDATE",
  "RECORD",
  "RESPOND",
] as const;

/** Estados del ciclo de vida del runtime, en orden válido. */
export const LIFECYCLE_PHASES = [
  "uninitialized",
  "initializing",
  "ready",
  "running",
  "stopping",
  "stopped",
] as const;

/** Marcadores de dominio prohibidos dentro de src/albra_seed (contaminación). */
export const CONTAMINATION_DOMAIN_MARKERS = [
  "crm",
  "whatspower",
  "vestro",
  "whatsapp",
  "youtube",
  "secop",
  "krea",
  "trading",
  "licitacion",
  "abogado",
  "demandado",
] as const;
