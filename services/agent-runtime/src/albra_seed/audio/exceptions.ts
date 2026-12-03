/**
 * Jerarquía de excepciones de audio/ASR.
 *
 * Espejo de `audio/exceptions.py`: fail-closed, con mensajes sanitizados que
 * no filtran credenciales y distinción clara entre errores de cliente y
 * fallos del proveedor remoto. Todas heredan SeedError (envelope {code}).
 */

import { SeedError } from "../core/errors.ts";

/** Error base de todo el subsistema de audio. */
export class AudioError extends SeedError {
  constructor(message: string, details?: unknown, code: string = "audio_error") {
    super(code, message, details);
  }
}

/** Archivo de audio inválido, vacío o corrupto. */
export class AudioValidationError extends AudioError {
  constructor(message: string, details?: unknown, code: string = "audio_validation_error") {
    super(message, details, code);
  }
}

/** Formato no soportado o bytes mágicos que no coinciden. */
export class AudioFormatNotSupportedError extends AudioValidationError {
  constructor(message: string, details?: unknown, code: string = "audio_format_not_supported") {
    super(message, details, code);
  }
}

/** El tamaño del audio excede el máximo configurado. */
export class AudioPayloadTooLargeError extends AudioError {
  constructor(message: string, details?: unknown, code: string = "audio_payload_too_large") {
    super(message, details, code);
  }
}

/** Sin proveedor ASR configurado o disponible (fail-closed sin credenciales). */
export class ASRNotConfiguredError extends AudioError {
  constructor(message: string, details?: unknown, code: string = "asr_not_configured") {
    super(message, details, code);
  }
}

/** El proveedor ASR remoto rechaza la autenticación (401/403). */
export class ASRAuthError extends AudioError {
  constructor(message: string, details?: unknown, code: string = "asr_auth_error") {
    super(message, details, code);
  }
}

/** Timeout del proveedor ASR remoto. */
export class ASRTimeoutError extends AudioError {
  constructor(message: string, details?: unknown, code: string = "asr_timeout_error") {
    super(message, details, code);
  }
}

/** El proveedor ASR remoto devolvió un error irrecuperable o una respuesta malformada. */
export class ASRRemoteError extends AudioError {
  constructor(message: string, details?: unknown, code: string = "asr_remote_error") {
    super(message, details, code);
  }
}
