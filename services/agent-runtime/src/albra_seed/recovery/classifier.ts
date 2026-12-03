/**
 * ErrorClassifier — mapea excepciones a ErrorClass
 * (espejo de recovery/classifier.py).
 *
 * ErrorClass determina qué RecoveryStrategy es apropiada:
 *   * TRANSIENT  → retry (parpadeo de red, rate-limit)
 *   * PERSISTENT → fallback o reinicio del componente (error lógico, input malo)
 *   * SECURITY   → escalar, JAMÁS auto-recuperar (permiso denegado, auth fail)
 *   * RESOURCE   → degradar o reiniciar (OOM, disco lleno, cola llena)
 *   * EXTERNAL   → retry con backoff (API de tercero caída)
 *   * UNKNOWN    → escalar, JAMÁS auto-recuperar
 *
 * El clasificador es conservador: ante la duda clasifica UNKNOWN para que el
 * RecoveryManager se niegue a actuar solo.
 */

/** Clase de error (enum Python → union type). */
export type ErrorClass =
  | "transient"
  | "persistent"
  | "security"
  | "resource"
  | "external"
  | "unknown";

/**
 * Matching por subcadena contra el nombre del tipo + mensaje.
 * El matching por subcadena mantiene el clasificador resiliente a clases
 * envoltorio (p. ej. openai.APIConnectionError, anthropic.RateLimitError).
 */
const _TRANSIENT_PATTERNS = [
  "timeout", "timed out", "connection", "temporar", "retry",
  "rate_limit", "ratelimit", "too many requests", "503", "504",
  "connectionreset", "connectionaborted", "connectionrefused",
] as const;

const _PERSISTENT_PATTERNS = [
  "valueerror", "typeerror", "keyerror", "attributeerror",
  "notimplementederror", "invalid", "bad request", "400", "422",
  "schema", "validation",
] as const;

const _SECURITY_PATTERNS = [
  "permissiondenied", "permissiondeniederror", "permissionerror",
  "permission denied", "unauthorized", "forbidden", "401", "403",
  "authentication", "authorization", "access denied", "not allowed", "denied",
] as const;

const _RESOURCE_PATTERNS = [
  "outofmemory", "out of memory", "oom", "disk full", "no space left",
  "queue full", "capacity", "quota exceeded", "resourceexhausted",
] as const;

const _EXTERNAL_PATTERNS = [
  "apierror", "apiconnectionerror", "serviceunavailable",
  "external", "upstream", "provider", "502",
] as const;

function _match_any(text: string, patterns: readonly string[]): boolean {
  const t = text.toLowerCase();
  return patterns.some((p) => t.includes(p));
}

/** Nombre de tipo + mensaje del error (espejo de f"{type_name} {msg}"). */
function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name} ${error.message}`;
  return `${typeof error} ${String(error)}`;
}

/** Clasifica excepciones en valores ErrorClass. */
export class ErrorClassifier {
  /**
   * Orden de prioridad por subcadena (nombre de tipo + mensaje):
   *   1. SECURITY gana — nunca se reintenta en silencio un error de seguridad.
   *   2. RESOURCE, TRANSIENT, EXTERNAL, PERSISTENT.
   *   3. Default: UNKNOWN.
   */
  classify(error: unknown): ErrorClass {
    const text = describe(error);
    if (_match_any(text, _SECURITY_PATTERNS)) return "security";
    if (_match_any(text, _RESOURCE_PATTERNS)) return "resource";
    if (_match_any(text, _TRANSIENT_PATTERNS)) return "transient";
    if (_match_any(text, _EXTERNAL_PATTERNS)) return "external";
    if (_match_any(text, _PERSISTENT_PATTERNS)) return "persistent";
    return "unknown";
  }

  /**
   * Clasifica con contexto adicional (component / action).
   *
   * El clasificador es monótono — el contexto sólo puede ESTRECHAR la
   * clasificación hacia SECURITY (escalar) o RESOURCE (degradar), jamás
   * ensancharla a TRANSIENT (auto-retry).
   */
  classify_with_context(
    error: unknown,
    opts?: { component?: string | null; action?: string | null },
  ): ErrorClass {
    const base = this.classify(error);
    const text =
      `${opts?.component ?? ""} ${opts?.action ?? ""} ${String(error)}`.toLowerCase();
    if (_match_any(text, _SECURITY_PATTERNS)) return "security";
    if (_match_any(text, _RESOURCE_PATTERNS)) return "resource";
    return base;
  }
}
