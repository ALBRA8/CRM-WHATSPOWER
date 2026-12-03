/**
 * Store seguro de settings de proveedores (espejo de config/settings_store.py).
 *
 * Persiste la configuración del proveedor (base_url, model, temperature,
 * top_p, max_tokens, timeout, stream) y la API key CIFRADA en una base
 * SQLite local.
 *
 * CIFRADO (DESVIACIÓN DOCUMENTADA respecto al Python):
 *   - El Python cifra con Fernet (cryptography). Fernet NO existe en Node y
 *     está PROHIBIDO añadir dependencias npm. El espejo usa AES-256-GCM
 *     (cifrado autenticado, node:crypto) con la MISMA convención de clave:
 *     SETTINGS_ENCRYPTION_KEY debe ser una clave de 32 bytes en base64
 *     URL-safe — el formato exacto que genera `Fernet.generate_key()`, por
 *     lo que una clave generada para el gemelo Python sirve aquí (y
 *     viceversa) como secreto maestro.
 *   - Formato del token: "v1:<iv b64url>:<ciphertext+tag b64url>" con IV de
 *     12 bytes aleatorio por cifrado y tag de autenticación GCM de 16 bytes.
 *
 * SEGURIDAD:
 *   - La API key NUNCA se guarda en claro.
 *   - La API key NUNCA la devuelve ningún endpoint de lectura. get_config()
 *     devuelve `api_key_set: boolean` en su lugar.
 *   - La master key DEBE venir de SETTINGS_ENCRYPTION_KEY. Si falta, el
 *     store falla cerrado: save_config()/save_api_key() lanzan y
 *     get_api_key() devuelve null.
 *   - El store NO genera una clave aleatoria al arrancar — eso haría las
 *     claves persistidas irrecuperables tras un reinicio.
 *   - El archivo de base se crea con modo 0600 en POSIX y el directorio
 *     padre con 0700. Las rutas symlink se rechazan ANTES de abrir SQLite.
 *
 * PERSISTENCIA:
 *   - La base vive en ALBRA_PROVIDER_CONFIG_DB (default:
 *     ./data/provider_config.db). Montar disco persistente si el runtime
 *     efímero debe sobrevivir a redeploys.
 *   - El esquema está versionado (PRAGMA user_version = 1).
 */

import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import path from "node:path";

import { StructuredLogger } from "../observability/logger.ts";

const log = new StructuredLogger({ bindings: { logger: "albra.config.settings" } });

const _SCHEMA_VERSION = 1;
const _DEFAULT_DB_PATH = "./data/provider_config.db";

/** Lanzada cuando el cifrado/descifrado falla (p. ej. clave ausente). */
export class SettingsEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsEncryptionError";
  }
}

/** Lanzada cuando la validación de la config de proveedor falla. */
export class ProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderConfigError";
  }
}

// =====================================================================
// Cifrado (AES-256-GCM; espejo del comportamiento Fernet)
// =====================================================================

const _KEY_NOT_SET_MSG =
  "SETTINGS_ENCRYPTION_KEY is not set. Generate one with: " +
  'python -c "from cryptography.fernet import Fernet; ' +
  'print(Fernet.generate_key().decode())"';
const _KEY_INVALID_MSG =
  "Invalid SETTINGS_ENCRYPTION_KEY. The key must be a " +
  "URL-safe base64-encoded 32-byte string (Fernet format).";

/** Lee la master key del entorno; null si no está (fail-closed claro). */
function _get_master_key(): string | null {
  const raw = process.env.SETTINGS_ENCRYPTION_KEY;
  if (!raw) return null;
  return raw;
}

/**
 * Deriva la clave AES-256 desde la master key del entorno.
 * La clave DEBE ser base64 URL-safe de exactamente 32 bytes (formato
 * Fernet) — se decodifica y se usa directa como clave AES-256.
 */
function _get_aes_key(): Buffer {
  const raw = _get_master_key();
  if (raw === null) {
    throw new SettingsEncryptionError(_KEY_NOT_SET_MSG);
  }
  const cleaned = raw.trim();
  if (!/^[A-Za-z0-9_-]{43}={0,2}$/.test(cleaned)) {
    throw new SettingsEncryptionError(_KEY_INVALID_MSG);
  }
  const key = Buffer.from(cleaned.replace(/=+$/, ""), "base64url");
  if (key.length !== 32) {
    throw new SettingsEncryptionError(_KEY_INVALID_MSG);
  }
  return key;
}

/** Cifra un string en claro. Devuelve un token v1:iv:ct+tag. */
function _encrypt(plaintext: string): string {
  const key = _get_aes_key();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const body = Buffer.concat([ciphertext, tag]).toString("base64url");
  return `v1:${iv.toString("base64url")}:${body}`;
}

/** Descifra un token. Devuelve el string en claro. */
function _decrypt(token: string): string {
  const key = _get_aes_key();
  const parts = token.split(":");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new SettingsEncryptionError("Invalid encrypted token format");
  }
  const iv = Buffer.from(parts[1]!, "base64url");
  const data = Buffer.from(parts[2]!, "base64url");
  if (iv.length !== 12 || data.length <= 16) {
    throw new SettingsEncryptionError("Invalid encrypted token format");
  }
  const ciphertext = data.subarray(0, data.length - 16);
  const tag = data.subarray(data.length - 16);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    // Clave equivocada o token corrupto: falla cerrado, sin detalle sensible.
    throw new SettingsEncryptionError("decryption failed (wrong key or corrupted token)");
  }
}

// =====================================================================
// SQLite (node:sqlite vía process.getBuiltinModule)
// =====================================================================

type DatabaseSyncLike = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
  close(): void;
};

function resolve_sqlite(): { DatabaseSync: new (path: string) => DatabaseSyncLike } | null {
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
    .getBuiltinModule;
  if (typeof get !== "function") return null;
  const mod = get.call(process, "node:sqlite") as
    | { DatabaseSync: new (path: string) => DatabaseSyncLike }
    | undefined;
  return mod ?? null;
}

interface ProviderConfigRow {
  provider: string;
  base_url: string;
  model: string;
  temperature: number;
  top_p: number;
  max_tokens: number;
  timeout: number;
  stream: number;
  api_key_encrypted: string | null;
  updated_at: string;
  last_test_at: string | null;
  last_test_ok: number | null;
}

/** Timestamp UTC compacto, espejo de time.strftime("%Y-%m-%dT%H:%M:%SZ"). */
function _utc_timestamp(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function _db_path(): string {
  return process.env.ALBRA_PROVIDER_CONFIG_DB ?? _DEFAULT_DB_PATH;
}

function _posix_chmod(target: string, mode: number): void {
  if (process.platform === "win32") return;
  try {
    chmodSync(target, mode);
  } catch {
    /* best-effort */
  }
}

/** Abre (o crea) la base de settings con los permisos correctos. */
function _ensure_db(): DatabaseSyncLike {
  const db_path = _db_path();
  mkdirSync(path.dirname(path.resolve(db_path)), { recursive: true });
  // Directorio padre a 0700 en POSIX (best-effort).
  _posix_chmod(path.dirname(path.resolve(db_path)), 0o700);

  // Rechazar symlinks ANTES de abrir la ruta. Comprobar después de open()
  // sería tarde: SQLite ya habría seguido el enlace y abierto/creado la
  // base objetivo.
  const st = lstatSync(db_path, { throwIfNoEntry: false });
  if (st !== undefined && st.isSymbolicLink()) {
    throw new ProviderConfigError(
      `Provider config DB path must not be a symlink: ${db_path}`,
    );
  }

  const sqlite = resolve_sqlite();
  if (!sqlite) {
    throw new ProviderConfigError(
      "node:sqlite no disponible en esta build de Node (<22.5)",
    );
  }
  const conn = new sqlite.DatabaseSync(db_path);

  // Crear esquema si no existe.
  conn.exec(`PRAGMA journal_mode = WAL`);
  conn.exec(`PRAGMA user_version = ${_SCHEMA_VERSION}`);
  conn.exec(`
    CREATE TABLE IF NOT EXISTS provider_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      provider TEXT NOT NULL,
      base_url TEXT NOT NULL,
      model TEXT NOT NULL,
      temperature REAL NOT NULL DEFAULT 0.5,
      top_p REAL NOT NULL DEFAULT 1.0,
      max_tokens INTEGER NOT NULL DEFAULT 1024,
      timeout REAL NOT NULL DEFAULT 60.0,
      stream INTEGER NOT NULL DEFAULT 0,
      api_key_encrypted TEXT,
      updated_at TEXT NOT NULL,
      last_test_at TEXT,
      last_test_ok INTEGER
    )
  `);
  conn.exec(`
    CREATE TABLE IF NOT EXISTS schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);

  // Archivo a 0600 en POSIX (best-effort).
  _posix_chmod(db_path, 0o600);
  return conn;
}

// =====================================================================
// Validación de base_url del proveedor
// =====================================================================

/**
 * Restringe las peticiones del proveedor externo al endpoint HTTPS oficial.
 * Un allowlist exacto de host evita que una URL guardada convierta el
 * backend en un proxy SSRF hacia loopback, metadata de nube o servicios
 * privados.
 */
export function _validate_provider_base_url(base_url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(base_url);
  } catch {
    throw new ProviderConfigError("Invalid NVIDIA base_url");
  }
  const port = parsed.port === "" ? null : Number(parsed.port);
  const path_ok = parsed.pathname.replace(/\/+$/, "") === "/v1";
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "integrate.api.nvidia.com" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    !(port === null || port === 443) ||
    !path_ok ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new ProviderConfigError(
      "NVIDIA base_url must be https://integrate.api.nvidia.com/v1",
    );
  }
}

// =====================================================================
// API pública
// =====================================================================

export const DEFAULT_CONFIG: Record<string, unknown> = {
  provider: "mock",
  base_url: "",
  model: "",
  temperature: 0.5,
  top_p: 1.0,
  max_tokens: 1024,
  timeout: 60.0,
  stream: false,
};

export const NVIDIA_DEFAULTS: Record<string, unknown> = {
  provider: "nvidia",
  base_url: "https://integrate.api.nvidia.com/v1",
  model: "z-ai/glm-5.3",
  temperature: 0.5,
  top_p: 1.0,
  max_tokens: 1024,
  timeout: 60.0,
  stream: false,
};

/** Defaults + flags vacíos (config no guardada o base ilegible). */
function _default_config_with_flags(): Record<string, unknown> {
  return {
    ...DEFAULT_CONFIG,
    api_key_set: false,
    last_test_at: null,
    last_test_ok: null,
  };
}

/** Devuelve la config NO sensible del proveedor (jamás la API key). */
export function get_config(): Record<string, unknown> {
  try {
    const conn = _ensure_db();
    const row = conn
      .prepare("SELECT * FROM provider_config WHERE id = 1")
      .get() as ProviderConfigRow | undefined;
    conn.close();
    if (row === undefined) return _default_config_with_flags();
    return {
      provider: row.provider,
      base_url: row.base_url,
      model: row.model,
      temperature: row.temperature,
      top_p: row.top_p,
      max_tokens: row.max_tokens,
      timeout: row.timeout,
      stream: Boolean(row.stream),
      api_key_set: Boolean(row.api_key_encrypted),
      last_test_at: row.last_test_at,
      last_test_ok:
        row.last_test_ok === null ? null : Boolean(row.last_test_ok),
    };
  } catch (error) {
    log.error("settings.db_error", {
      error_type: error instanceof Error ? error.name : typeof error,
    });
    return _default_config_with_flags();
  }
}

/** Guarda la config NO sensible (NO la API key). La clave existente se preserva. */
export function save_config(init: {
  provider: string;
  base_url: string;
  model: string;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  timeout?: number;
  stream?: boolean;
}): void {
  const {
    provider,
    base_url,
    model,
    temperature = 0.5,
    top_p = 1.0,
    max_tokens = 1024,
    timeout = 60.0,
    stream = false,
  } = init;
  if (provider !== "mock" && provider !== "nvidia") {
    throw new ProviderConfigError(
      `Unknown provider: '${provider}'. Supported: mock, nvidia.`,
    );
  }
  if (provider === "nvidia" && !base_url) {
    throw new ProviderConfigError("base_url is required for nvidia provider");
  }
  if (provider === "nvidia" && !model) {
    throw new ProviderConfigError("model is required for nvidia provider");
  }
  if (!(temperature >= 0.0 && temperature <= 2.0)) {
    throw new ProviderConfigError("temperature must be between 0 and 2");
  }
  if (!(top_p >= 0.0 && top_p <= 1.0)) {
    throw new ProviderConfigError("top_p must be between 0 and 1");
  }
  if (max_tokens < 1 || max_tokens > 32768) {
    throw new ProviderConfigError("max_tokens must be between 1 and 32768");
  }
  if (timeout < 1 || timeout > 600) {
    throw new ProviderConfigError("timeout must be between 1 and 600 seconds");
  }
  if (provider === "nvidia") {
    _validate_provider_base_url(base_url);
  }

  const conn = _ensure_db();
  const now = _utc_timestamp();

  // Preservar la API key existente si hay una.
  const existing = conn
    .prepare("SELECT api_key_encrypted FROM provider_config WHERE id = 1")
    .get() as { api_key_encrypted: string | null } | undefined;
  const api_key_encrypted = existing ? existing.api_key_encrypted : null;

  conn
    .prepare(
      `INSERT INTO provider_config (
        id, provider, base_url, model, temperature, top_p,
        max_tokens, timeout, stream, api_key_encrypted, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        provider = excluded.provider,
        base_url = excluded.base_url,
        model = excluded.model,
        temperature = excluded.temperature,
        top_p = excluded.top_p,
        max_tokens = excluded.max_tokens,
        timeout = excluded.timeout,
        stream = excluded.stream,
        api_key_encrypted = COALESCE(excluded.api_key_encrypted, provider_config.api_key_encrypted),
        updated_at = excluded.updated_at`,
    )
    .run(
      provider,
      base_url,
      model,
      temperature,
      top_p,
      max_tokens,
      timeout,
      stream ? 1 : 0,
      api_key_encrypted,
      now,
    );
  conn.close();
  log.info("settings.config_saved", { provider, model });
}

/** Cifra y guarda la API key. Falla cerrado sin SETTINGS_ENCRYPTION_KEY. */
export function save_api_key(api_key: string): void {
  if (!api_key) {
    throw new ProviderConfigError("api_key must not be empty");
  }
  const encrypted = _encrypt(api_key);
  const conn = _ensure_db();
  const now = _utc_timestamp();

  // Upsert: insertar si no existe; actualizar sólo la columna de la key.
  const existing = conn
    .prepare("SELECT id FROM provider_config WHERE id = 1")
    .get() as { id: number } | undefined;
  if (existing === undefined) {
    // Insertar una fila de config por defecto para que la key tenga dónde vivir.
    conn
      .prepare(
        `INSERT INTO provider_config (
          id, provider, base_url, model, temperature, top_p,
          max_tokens, timeout, stream, api_key_encrypted, updated_at
        ) VALUES (1, 'mock', '', '', 0.5, 1.0, 1024, 60.0, 0, ?, ?)`,
      )
      .run(encrypted, now);
  } else {
    conn
      .prepare(
        "UPDATE provider_config SET api_key_encrypted = ?, updated_at = ? WHERE id = 1",
      )
      .run(encrypted, now);
  }
  conn.close();
  log.info("settings.api_key_saved");
}

/**
 * Descifra y devuelve la API key. Null si no está o el descifrado falla.
 *
 * SEGURIDAD: uso INTERNO únicamente — jamás exponer vía endpoint HTTP.
 */
export function get_api_key(): string | null {
  let row: { api_key_encrypted: string | null } | undefined;
  try {
    const conn = _ensure_db();
    row = conn
      .prepare("SELECT api_key_encrypted FROM provider_config WHERE id = 1")
      .get() as { api_key_encrypted: string | null } | undefined;
    conn.close();
  } catch {
    return null;
  }

  if (row === undefined || !row.api_key_encrypted) return null;

  try {
    return _decrypt(row.api_key_encrypted);
  } catch (error) {
    log.error("settings.decrypt_failed", {
      error_type: error instanceof Error ? error.name : typeof error,
    });
    return null;
  }
}

/** Elimina la API key del store. La config no sensible se preserva. */
export function clear_api_key(): void {
  const conn = _ensure_db();
  conn
    .prepare("UPDATE provider_config SET api_key_encrypted = NULL WHERE id = 1")
    .run();
  conn.close();
  log.info("settings.api_key_cleared");
}

/** Registra el resultado del último test de conexión. */
export function record_test_result(ok: boolean): void {
  const conn = _ensure_db();
  const now = _utc_timestamp();

  // Si no hay fila de config, insertar primero una por defecto.
  const existing = conn
    .prepare("SELECT id FROM provider_config WHERE id = 1")
    .get() as { id: number } | undefined;
  if (existing === undefined) {
    conn
      .prepare(
        `INSERT INTO provider_config (
          id, provider, base_url, model, temperature, top_p,
          max_tokens, timeout, stream, api_key_encrypted, updated_at,
          last_test_at, last_test_ok
        ) VALUES (1, 'mock', '', '', 0.5, 1.0, 1024, 60.0, 0, NULL, ?, ?, ?)`,
      )
      .run(now, now, ok ? 1 : 0);
  } else {
    conn
      .prepare("UPDATE provider_config SET last_test_at = ?, last_test_ok = ? WHERE id = 1")
      .run(now, ok ? 1 : 0);
  }
  conn.close();
}

/** Reset a los defaults del provider mock. La API key también se limpia. */
export function reset_to_defaults(): void {
  const conn = _ensure_db();
  conn.prepare("DELETE FROM provider_config WHERE id = 1").run();
  conn
    .prepare(
      `INSERT INTO provider_config (
        id, provider, base_url, model, temperature, top_p,
        max_tokens, timeout, stream, api_key_encrypted, updated_at
      ) VALUES (1, 'mock', '', '', 0.5, 1.0, 1024, 60.0, 0, NULL, ?)`,
    )
    .run(_utc_timestamp());
  conn.close();
  log.info("settings.reset_to_defaults");
}
