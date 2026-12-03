/**
 * Utilidades de validación de audio (firmas mágicas y límites de tamaño).
 *
 * Espejo de `audio/validators.py`: inspecciona las cabeceras de bytes y las
 * restricciones de tamaño para garantizar fail-closed y rechazar archivos
 * malformados/no soportados ANTES de reenviarlos a cualquier proveedor ASR.
 */

import {
  AudioFormatNotSupportedError,
  AudioPayloadTooLargeError,
  AudioValidationError,
} from "./exceptions.ts";

/** Identificadores de los formatos de audio soportados. */
export const SUPPORTED_FORMATS: ReadonlySet<string> = new Set([
  "ogg",
  "opus",
  "mp3",
  "wav",
  "m4a",
  "flac",
  "webm",
]);

/** Límite de tamaño por defecto: 25 MB. */
export const DEFAULT_MAX_AUDIO_BYTES = 25 * 1024 * 1024;

/** Mapa formato → MIME. */
const MIME_MAP: Record<string, string> = {
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  flac: "audio/flac",
  webm: "audio/webm",
};

/** Comprueba si `data` contiene la firma ASCII dada en `offset`. */
function has_magic(data: Uint8Array, offset: number, ascii: string): boolean {
  for (let i = 0; i < ascii.length; i++) {
    if (data[offset + i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Detecta el formato de audio por bytes mágicos (firma del archivo).
 * Devuelve el formato detectado (p. ej. 'ogg', 'wav', 'mp3') o null si la
 * firma no se reconoce.
 */
export function detect_audio_format(data: Uint8Array): string | null {
  if (data.length < 4) return null;

  // Contenedor Ogg (notas de voz Opus).
  if (has_magic(data, 0, "OggS")) return "ogg";

  // Contenedor WAV: RIFF....WAVE
  if (data.length >= 12 && has_magic(data, 0, "RIFF") && has_magic(data, 8, "WAVE")) {
    return "wav";
  }

  // MP3 con contenedor ID3v2.
  if (has_magic(data, 0, "ID3")) return "mp3";

  // MP3 frame sync crudo: 11 bits en 1 (máscara 0xFFE0).
  if (data[0] === 0xff && (data[1] & 0xe0) === 0xe0) return "mp3";

  // M4A / AAC (ISO BMFF con 'ftyp' en el offset 4).
  if (data.length >= 8 && has_magic(data, 4, "ftyp")) return "m4a";

  // FLAC.
  if (has_magic(data, 0, "fLaC")) return "flac";

  // WebM / Matroska (cabecera EBML).
  if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) {
    return "webm";
  }

  return null;
}

/**
 * Valida bytes de audio contra límites de tamaño y firmas de cabecera.
 *
 * Devuelve `[formato_detectado, mime_type]`.
 * Lanza AudioValidationError si el archivo está vacío, AudioPayloadTooLargeError
 * si excede `max_bytes`, y AudioFormatNotSupportedError si la firma es
 * desconocida o no soportada.
 *
 * `filename` se conserva por fidelidad con la firma original (detección MIME
 * de respaldo); la lógica espejada no lo consume.
 */
export function validate_audio_bytes(
  data: Uint8Array,
  filename?: string | null,
  max_bytes: number = DEFAULT_MAX_AUDIO_BYTES,
): [string, string] {
  if (data.length === 0) {
    throw new AudioValidationError("Audio file is empty (0 bytes).");
  }

  if (data.length > max_bytes) {
    throw new AudioPayloadTooLargeError(
      `Audio file size (${data.length} bytes) exceeds the maximum allowed limit of ${max_bytes} bytes.`,
    );
  }

  const detected_format = detect_audio_format(data);
  if (detected_format === null) {
    throw new AudioFormatNotSupportedError(
      "Unsupported or unrecognized audio format. Magic bytes do not match supported " +
        `formats: ${[...SUPPORTED_FORMATS].sort().join(", ")}.`,
    );
  }

  const mime_type = MIME_MAP[detected_format] ?? "application/octet-stream";
  return [detected_format, mime_type];
}
