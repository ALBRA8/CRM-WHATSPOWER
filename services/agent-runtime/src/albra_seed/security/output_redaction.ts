/**
 * Detección y redacción de secretos "last-mile" para salida visible al
 * usuario (espejo de security/output_redaction.py).
 *
 * Detección y sospecha comparten UN registro: cada patrón reconocido es
 * redactado por el mismo patrón que lo clasifica. Los formatos de tokens de
 * proveedores viven aquí para que un adaptador nuevo no puentea en silencio
 * la frontera de salida.
 */

/** Patrón de secreto (dataclass congelada en el Python). */
export interface SecretPattern {
  name: string;
  regex: RegExp;
}

/** Única fuente de verdad para evaluación y redacción. */
const _SECRET_PATTERNS: readonly SecretPattern[] = [
  {
    name: "private_key",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/i,
  },
  { name: "anthropic_key", regex: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/ },
  { name: "openai_key", regex: /\bsk-(?!ant-)[A-Za-z0-9_-]{20,}\b/ },
  { name: "groq_key", regex: /\bgsk_[A-Za-z0-9]{20,}\b/ },
  { name: "xai_key", regex: /\bxai-[A-Za-z0-9_-]{20,}\b/ },
  { name: "perplexity_key", regex: /\bpplx-[A-Za-z0-9_-]{20,}\b/ },
  { name: "huggingface_token", regex: /\bhf_[A-Za-z0-9]{20,}\b/ },
  {
    name: "github_token",
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  { name: "aws_access_key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "google_api_key", regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: "slack_token", regex: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
  {
    name: "jwt",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
  // En Python el flag va inline (?i); en JS se expresa como flag "i".
  { name: "bearer_token", regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i },
  // Cubre asignaciones planas y campos tipo JSON/YAML entrecomillados, p. ej.
  // api_key=abc, "api_key":"abc" o Authorization: Bearer ...
  // Los valores con etiqueta de credencial se redactan aunque sean cortos:
  // la longitud no es un indicador fiable de secreto y existen credenciales
  // cortas de test/dev.
  {
    name: "credential_assignment",
    regex: /(["']?(?:api[_-]?(?:key|token|secret)|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|token|password|passwd|secret|client[_-]?secret|secret[_-]?key|private[_-]?key|authorization|credential|bearer)["']?\s*[:=]\s*)(["']?)(?!\[REDACTED_SECRET\])([^\s,;'"<>}]+)(["']?)/i,
  },
];

/** Lanzada cuando la redacción no puede completarse de forma segura. */
export class RedactionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RedactionError";
  }
}

/** Devuelve las categorías de secretos únicas presentes en el texto. */
export function assess_suspicion(text: string): string[] {
  if (typeof text !== "string") {
    throw new TypeError("secret assessment requires text");
  }
  const found: string[] = [];
  for (const pattern of _SECRET_PATTERNS) {
    if (pattern.regex.test(text)) found.push(pattern.name);
  }
  return found;
}

/**
 * Redacta todos los patrones registrados; fail-closed con entrada inválida.
 * Invariante: ningún patrón registrado puede sobrevivir a la redacción.
 */
export function redact_secrets(text: string): string {
  if (typeof text !== "string") {
    throw new RedactionError("output was not text");
  }
  try {
    let result = text;
    for (const pattern of _SECRET_PATTERNS) {
      if (pattern.name === "credential_assignment") {
        result = result.replace(
          pattern.regex,
          (match: string, g1: string, g2: string, _g3: string, g4: string) =>
            // Preserva etiqueta y comillas; elimina sólo el valor.
            g1 + g2 + "[REDACTED_SECRET]" + g4,
        );
      } else if (pattern.name === "bearer_token") {
        result = result.replace(pattern.regex, "Bearer [REDACTED_SECRET]");
      } else {
        result = result.replace(pattern.regex, "[REDACTED_SECRET]");
      }
    }
    if (assess_suspicion(result).length > 0) {
      throw new RedactionError("secret pattern remained after redaction");
    }
    return result;
  } catch (error) {
    if (error instanceof RedactionError) throw error;
    throw new RedactionError("secret redaction failed");
  }
}
