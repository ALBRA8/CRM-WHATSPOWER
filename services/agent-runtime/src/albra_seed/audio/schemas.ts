/**
 * Esquemas para solicitudes y respuestas de transcripción de audio.
 *
 * Espejo de `audio/schemas.py`: el modelo pydantic se espeja como interfaz TS
 * + esquema zod (pydantic valida activamente aquí) con los mismos defaults.
 */

import { z } from "zod";

/** Payload normalizado de una transcripción de audio. */
export interface TranscriptionResponse {
  text: string;
  language: string;
  duration: number | null;
  latency_ms: number;
  format: string | null;
  provider: string | null;
  model: string | null;
  confidence: number | null;
  metadata: Record<string, unknown>;
}

/** Esquema zod espejo del modelo pydantic (mismos valores por defecto). */
export const transcription_response_schema = z.object({
  text: z.string().min(1),
  language: z.string().default("es"),
  duration: z.number().nullable().default(null),
  latency_ms: z.number().default(0),
  format: z.string().nullable().default(null),
  provider: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  confidence: z.number().nullable().default(null),
  metadata: z.record(z.unknown()).default({}),
});

/** Construye la respuesta normalizada aplicando los defaults del modelo. */
export function create_transcription_response(
  input: { text: string } & Partial<Omit<TranscriptionResponse, "text">>,
): TranscriptionResponse {
  return transcription_response_schema.parse(input);
}
