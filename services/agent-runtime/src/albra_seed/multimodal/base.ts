/**
 * Adaptador base de modalidad — interfaz abstracta encode/decode/validate.
 *
 * Un `ModalityAdapter` convierte entre contenido nativo (string, bytes,
 * objetos de librería) y un payload canónico de transporte. La semilla
 * trae un `TextAdapter` funcional; los adaptadores de voz/imagen/documento
 * cargan su librería opcional de forma perezosa y fallan de forma
 * controlada cuando no está disponible (`is_ready` => false; jamás se
 * simula éxito).
 */

import { createRequire } from "node:module";

import { BaseComponent, component_health } from "../core/base.ts";
import { SeedError } from "../core/errors.ts";
import type { ComponentHealth, ModalityType } from "../core/types.ts";

/** Envoltorio canónico de un payload de modalidad (espejo de ModalityPayload). */
export interface ModalityPayload {
  modality: ModalityType;
  mime_type: string;
  /** Para texto; ignorado en binario. */
  encoding: string;
  /** string (texto) o bytes (binario). */
  data: unknown;
  metadata: Record<string, unknown>;
  /** Instante de codificación en ISO-8601 (espejo de encoded_at). */
  encoded_at: string;
}

/** Entrada para fabricar un ModalityPayload con los valores por defecto. */
export interface ModalityPayloadInput {
  modality: ModalityType;
  mime_type?: string;
  encoding?: string;
  data?: unknown;
  metadata?: Record<string, unknown>;
  encoded_at?: string;
}

/** Reloj UTC en ISO-8601 (espejo de utc_now() de core/types.py; core/ es inmutable). */
function utc_now(): string {
  return new Date().toISOString();
}

/** Fabrica un payload canónico aplicando los valores por defecto del modelo Python. */
export function create_modality_payload(input: ModalityPayloadInput): ModalityPayload {
  return {
    modality: input.modality,
    mime_type: input.mime_type ?? "application/octet-stream",
    encoding: input.encoding ?? "utf-8",
    data: input.data ?? null,
    metadata: input.metadata ?? {},
    encoded_at: input.encoded_at ?? utc_now(),
  };
}

/** Lanzado cuando se usa un adaptador sin su dependencia de respaldo. */
export class ModalityNotConfiguredError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("modality_not_configured", message, details);
  }
}

/** Lanzado cuando el contenido de entrada falla la validación antes de encode/decode. */
export class ModalityValidationError extends SeedError {
  constructor(message: string, details?: unknown) {
    super("modality_validation_error", message, details);
  }
}

/**
 * Carga perezosa de un módulo opcional (espejo de importlib.import_module).
 * Devuelve el namespace del módulo o null si no es cargable. Helper interno
 * compartido por los adaptadores con dependencias opcionales.
 */
export function load_optional_module(module_name: string): Record<string, unknown> | null {
  try {
    const node_require = createRequire(import.meta.url);
    return node_require(module_name) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Nombre de tipo en runtime (espejo de type(x).__name__ de Python). */
export function type_name(content: unknown): string {
  if (content === null || content === undefined) return "None";
  if (content instanceof Uint8Array) return "bytes";
  const t = typeof content;
  if (t === "object") return (content as object).constructor?.name ?? "object";
  return t;
}

/** Decodifica bytes como UTF-8 con reemplazo (equivalente a errors="replace" de Python). */
export function decode_utf8_replace(data: Uint8Array): string {
  return new TextDecoder("utf-8").decode(data);
}

/**
 * Adaptador abstracto de modalidad.
 *
 * Los adaptadores concretos DEBEN poder importarse aunque su librería de
 * respaldo no esté instalada: la librería se carga perezosamente (en el
 * constructor o en la primera llamada) y `is_ready` devuelve false cuando
 * falta.
 */
export abstract class ModalityAdapter extends BaseComponent {
  /** Modalidad que atiende este adaptador (espejo del atributo de clase). */
  abstract readonly modality: ModalityType;

  private _ready: boolean | null = null; // disponibilidad cacheada

  abstract encode(content: unknown): Promise<ModalityPayload>;
  abstract decode(payload: ModalityPayload): Promise<unknown>;
  abstract validate(content: unknown): boolean;

  /** Sonda de disponibilidad con cache perezosa; las subclases sobreescriben _probe_ready. */
  get is_ready(): boolean {
    if (this._ready === null) {
      this._ready = this._probe_ready();
    }
    return this._ready;
  }

  /**
   * Sobreescribir en subclases: true solo cuando la dependencia opcional es
   * cargable. Por defecto true (sin dependencias requeridas).
   */
  protected _probe_ready(): boolean {
    return true;
  }

  /** Lanza ModalityNotConfiguredError si el adaptador no está listo. */
  require_ready(): void {
    if (!this.is_ready) {
      throw new ModalityNotConfiguredError(
        `el adaptador de modalidad '${this.name}' no está configurado (dependencia opcional ausente o sin definir)`,
      );
    }
  }

  /** Salud honesta: NOT_CONFIGURED cuando falta la dependencia opcional. */
  override async health(): Promise<ComponentHealth> {
    if (!this.is_ready) {
      return component_health(
        false,
        "NOT_CONFIGURED",
        `dependencia opcional del adaptador '${this.name}' no disponible`,
      );
    }
    return component_health(true, "IMPLEMENTED");
  }
}
