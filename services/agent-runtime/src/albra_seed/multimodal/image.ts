/**
 * Adaptador de imagen — carga perezosamente una librería de imagen opcional
 * (equivalente Node de PIL/Pillow).
 *
 * Sin librería disponible, `is_ready` devuelve false y la decodificación de
 * bytes falla de forma controlada (ModalityNotConfiguredError). Codificar
 * bytes crudos o referencias string no requiere librería.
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

const DEFAULT_PIL_MODULE = "PIL.Image";

export interface ImageAdapterOptions {
  /** Módulo opcional de procesamiento de imágenes (espejo de pil_module). */
  pil_module?: string;
  /** Formato por defecto al serializar instancias tipo PIL. */
  default_format?: string;
}

export class ImageAdapter extends ModalityAdapter {
  readonly modality = "image";
  readonly name = "image";

  private readonly _pil_module: string;
  private readonly _default_format: string;

  constructor(opts?: ImageAdapterOptions) {
    super();
    this._pil_module = opts?.pil_module ?? DEFAULT_PIL_MODULE;
    this._default_format = opts?.default_format ?? "PNG";
  }

  protected _probe_ready(): boolean {
    return load_optional_module(this._pil_module) !== null;
  }

  private _load_pil(): Record<string, unknown> {
    this.require_ready();
    const mod = load_optional_module(this._pil_module);
    if (mod === null) {
      throw new ModalityNotConfiguredError(
        "Pillow no está instalado; instala `pillow` (o un equivalente Node) para usar ImageAdapter",
      );
    }
    return mod;
  }

  validate(content: unknown): boolean {
    if (content == null) return false;
    if (content instanceof Uint8Array) return content.length > 0;
    if (typeof content === "string") return true; // ruta o URL — la carga real es perezosa
    // Instancia tipo PIL.Image — validación por duck-typing.
    const candidate = content as { save?: unknown; tobytes?: unknown };
    return typeof candidate.save === "function" && typeof candidate.tobytes === "function";
  }

  async encode(content: unknown): Promise<ModalityPayload> {
    if (!this.validate(content)) {
      throw new ModalityValidationError(
        `el adaptador de imagen no puede codificar ${type_name(content)}`,
      );
    }
    // Contenido ya en bytes: se tratan como datos de imagen crudos.
    if (content instanceof Uint8Array) {
      return create_modality_payload({
        modality: this.modality,
        mime_type: "application/octet-stream",
        encoding: "binary",
        data: Buffer.from(content),
        metadata: { length_bytes: content.length },
      });
    }
    // Instancia tipo PIL Image (duck-typing): serializar vía save().
    const image = content as {
      save?: (sink: unknown, opts?: unknown) => unknown;
      tobytes?: () => unknown;
    };
    if (typeof image.save === "function" && typeof image.tobytes === "function") {
      const chunks: Uint8Array[] = [];
      const sink = {
        write(chunk: Uint8Array): boolean {
          chunks.push(chunk);
          return true;
        },
        end(chunk?: Uint8Array): void {
          if (chunk) chunks.push(chunk);
        },
      };
      try {
        image.save(sink, { format: this._default_format });
      } catch (exc) {
        throw new ModalityValidationError(
          `fallo al codificar imagen: ${exc instanceof Error ? exc.message : String(exc)}`,
        );
      }
      const data = Buffer.concat(chunks);
      return create_modality_payload({
        modality: this.modality,
        mime_type: `image/${this._default_format.toLowerCase()}`,
        encoding: "binary",
        data,
        metadata: { format: this._default_format, length_bytes: data.length },
      });
    }
    // Resto: referencia string (ruta o URL) — se guarda solo la referencia.
    return create_modality_payload({
      modality: this.modality,
      mime_type: "text/uri-list",
      encoding: "utf-8",
      data: content as string,
      metadata: { ref: true },
    });
  }

  async decode(payload: ModalityPayload): Promise<unknown> {
    if (payload.modality !== this.modality) {
      throw new ModalityValidationError(
        `discrepancia de modalidad del payload: ${payload.modality} != ${this.modality}`,
      );
    }
    if (payload.metadata["ref"] && typeof payload.data === "string") {
      return payload.data; // el llamante resuelve la ruta/URL por fuera
    }
    if (!(payload.data instanceof Uint8Array)) {
      throw new ModalityValidationError("los datos del payload de imagen deben ser bytes");
    }
    // Carga perezosa de la librería solo al decodificar bytes reales.
    const mod = this._load_pil();
    const open = mod["open"];
    if (typeof open !== "function") {
      throw new ModalityNotConfiguredError(
        `el módulo '${this._pil_module}' no expone una API de apertura de imagen`,
      );
    }
    try {
      return await (open as (data: Uint8Array) => unknown)(Buffer.from(payload.data));
    } catch (exc) {
      throw new ModalityValidationError(
        `fallo al decodificar imagen: ${exc instanceof Error ? exc.message : String(exc)}`,
      );
    }
  }
}
