/**
 * Adaptador de voz — carga perezosamente un motor ASR externo (equivalente
 * Node de `whisper`). Si no hay motor ASR disponible, el adaptador reporta
 * `is_ready=false` y lanza ModalityNotConfiguredError al transcribir.
 */

import {
  create_modality_payload,
  load_optional_module,
  ModalityAdapter,
  ModalityNotConfiguredError,
  ModalityValidationError,
  type_name,
} from "./base.ts";
import type { ModalityPayload } from "./base.ts";

// Ruta del módulo ASR opcional. Sobreescribible vía constructor.
const DEFAULT_ASR_MODULE = "whisper";

export interface VoiceAdapterOptions {
  /** Módulo ASR opcional (espejo de asr_module). */
  asr_module?: string;
  /** Frecuencia de muestreo anotada en los payloads. */
  sample_rate?: number;
}

export class VoiceAdapter extends ModalityAdapter {
  readonly modality = "voice";
  readonly name = "voice";

  private readonly _asr_module: string;
  private readonly _sample_rate: number;
  private _asr: Record<string, unknown> | null = null;

  constructor(opts?: VoiceAdapterOptions) {
    super();
    this._asr_module = opts?.asr_module ?? DEFAULT_ASR_MODULE;
    this._sample_rate = opts?.sample_rate ?? 16000;
  }

  protected _probe_ready(): boolean {
    const mod = load_optional_module(this._asr_module);
    if (mod === null) return false;
    // Algunos motores ASR exponen `load_model` / `transcribe`. Cualquiera
    // de ellos es evidencia suficiente de disponibilidad.
    return (
      typeof mod["transcribe"] === "function" ||
      typeof mod["load_model"] === "function" ||
      typeof mod["load"] === "function"
    );
  }

  private _load_asr(): Record<string, unknown> {
    if (this._asr !== null) return this._asr;
    this.require_ready();
    const mod = load_optional_module(this._asr_module);
    if (mod === null) {
      throw new ModalityNotConfiguredError(
        `el módulo ASR '${this._asr_module}' no está instalado`,
      );
    }
    this._asr = mod;
    return this._asr;
  }

  validate(content: unknown): boolean {
    if (content == null) return false;
    if (content instanceof Uint8Array) return content.length > 0;
    if (typeof content === "string") return true; // texto plano — fuente de transcript
    return false;
  }

  async encode(content: unknown): Promise<ModalityPayload> {
    // encode normaliza la entrada a un payload binario. Si el contenido es
    // texto, se trata como transcript (mime_type=text/plain) para que el
    // consumidor sepa que no hay bytes de audio adjuntos.
    if (!this.validate(content)) {
      throw new ModalityValidationError(
        `el adaptador de voz no puede codificar ${type_name(content)}`,
      );
    }
    if (typeof content === "string") {
      return create_modality_payload({
        modality: this.modality,
        mime_type: "text/plain",
        encoding: "utf-8",
        data: content,
        metadata: { transcript: true, sample_rate: this._sample_rate },
      });
    }
    const bytes = content as Uint8Array;
    return create_modality_payload({
      modality: this.modality,
      mime_type: "audio/wav",
      encoding: "binary",
      data: Buffer.from(bytes),
      metadata: { sample_rate: this._sample_rate, length_bytes: bytes.length },
    });
  }

  async decode(payload: ModalityPayload): Promise<string> {
    if (payload.modality !== this.modality) {
      throw new ModalityValidationError(
        `discrepancia de modalidad del payload: ${payload.modality} != ${this.modality}`,
      );
    }
    // Si el payload ya es un transcript, devolverlo directamente.
    if (payload.metadata["transcript"] && typeof payload.data === "string") {
      return payload.data;
    }
    // Si no, se necesita el motor ASR para transcribir los bytes de audio.
    this.require_ready();
    const asr = this._load_asr();
    if (!(payload.data instanceof Uint8Array)) {
      throw new ModalityValidationError(
        "los datos del payload de voz deben ser bytes para transcribir",
      );
    }
    // Llamada mínima genérica — los motores ASR tienen APIs distintas;
    // se apoya en la convención `transcribe(audio_bytes) -> str`.
    const transcribe = asr["transcribe"];
    if (typeof transcribe !== "function") {
      throw new ModalityNotConfiguredError(
        `el módulo ASR '${this._asr_module}' no expone función \`transcribe\``,
      );
    }
    const out = (transcribe as (audio: Uint8Array) => unknown)(Buffer.from(payload.data));
    return String(await out);
  }
}
