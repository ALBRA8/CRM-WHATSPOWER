/**
 * Adaptador de documento — maneja contenido PDF y DOCX. Carga perezosamente
 * el parser apropiado (`pypdf` para PDF, `python-docx` para DOCX; con solo
 * builtins de Node no existen tales parsers, y su ausencia se reporta de
 * forma controlada). El texto plano siempre está disponible.
 */

import {
  create_modality_payload,
  decode_utf8_replace,
  load_optional_module,
  ModalityAdapter,
  ModalityNotConfiguredError,
  ModalityValidationError,
  type_name,
} from "./base.ts";
import type { ModalityPayload } from "./base.ts";

const PDF_MODULE = "pypdf";
const DOCX_MODULE = "docx";

/** true si `data` comienza exactamente con los bytes de `magic`. */
function starts_with(data: Uint8Array, magic: Uint8Array): boolean {
  if (data.length < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (data[i] !== magic[i]) return false;
  }
  return true;
}

/** Mini sniffer de bytes mágicos para PDF / DOCX (espejo de _sniff_mime). */
function _sniff_mime(data: Uint8Array): string {
  if (starts_with(data, Buffer.from("%PDF", "latin1"))) {
    return "application/pdf";
  }
  // DOCX es un ZIP; PK\x03\x04 es la cabecera de archivo local ZIP.
  if (starts_with(data, Buffer.from("PK\x03\x04", "latin1"))) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  return "application/octet-stream";
}

export class DocumentAdapter extends ModalityAdapter {
  readonly modality = "document";
  readonly name = "document";

  // -- sondas de disponibilidad (por parser) ------------------------
  is_pdf_ready(): boolean {
    return load_optional_module(PDF_MODULE) !== null;
  }

  is_docx_ready(): boolean {
    return load_optional_module(DOCX_MODULE) !== null;
  }

  protected _probe_ready(): boolean {
    // Los documentos de texto plano siempre funcionan; los parsers binarios son opcionales.
    return true;
  }

  private _parser_ready_for(mime_type: string): boolean {
    if (mime_type.includes("pdf")) return this.is_pdf_ready();
    if (mime_type.includes("word") || mime_type.includes("docx")) return this.is_docx_ready();
    return true;
  }

  // -- validación ---------------------------------------------------
  validate(content: unknown): boolean {
    if (content == null) return false;
    if (typeof content === "string") return true;
    if (content instanceof Uint8Array) return content.length > 0;
    return false;
  }

  // -- encode -------------------------------------------------------
  async encode(content: unknown): Promise<ModalityPayload> {
    if (!this.validate(content)) {
      throw new ModalityValidationError(
        `el adaptador de documento no puede codificar ${type_name(content)}`,
      );
    }
    if (typeof content === "string") {
      return create_modality_payload({
        modality: this.modality,
        mime_type: "text/plain",
        encoding: "utf-8",
        data: content,
        metadata: { length: content.length },
      });
    }
    const data = Buffer.from(content as Uint8Array);
    const mime = _sniff_mime(data);
    return create_modality_payload({
      modality: this.modality,
      mime_type: mime,
      encoding: "binary",
      data,
      metadata: { length_bytes: data.length },
    });
  }

  // -- decode -------------------------------------------------------
  async decode(payload: ModalityPayload): Promise<string> {
    if (payload.modality !== this.modality) {
      throw new ModalityValidationError(
        `discrepancia de modalidad del payload: ${payload.modality} != ${this.modality}`,
      );
    }
    if (typeof payload.data === "string" && payload.encoding === "utf-8") {
      return payload.data;
    }
    if (!(payload.data instanceof Uint8Array)) {
      throw new ModalityValidationError("los datos del payload de documento deben ser bytes o texto");
    }
    const mime = payload.mime_type;
    const data = Buffer.from(payload.data);
    if (mime === "text/plain") {
      return decode_utf8_replace(data);
    }
    if (mime.includes("pdf")) {
      return this._decode_pdf(data);
    }
    if (mime.includes("word") || mime.includes("docx")) {
      return this._decode_docx(data);
    }
    // Fallback: decodificación de texto de mejor esfuerzo.
    return decode_utf8_replace(data);
  }

  // -- decodificadores por formato -----------------------------------
  private _decode_pdf(data: Uint8Array): string {
    return this._extract_with_parser(
      data,
      PDF_MODULE,
      this.is_pdf_ready(),
      "PDF",
      "pypdf no está instalado; instala `pypdf` para decodificar documentos PDF",
    );
  }

  private _decode_docx(data: Uint8Array): string {
    return this._extract_with_parser(
      data,
      DOCX_MODULE,
      this.is_docx_ready(),
      "DOCX",
      "python-docx no está instalado; instala `python-docx` para decodificar DOCX",
    );
  }

  /**
   * Extracción de texto vía parser opcional. Si la librería no está
   * disponible falla de forma controlada (error tipado) — jamás simula éxito.
   */
  private _extract_with_parser(
    data: Uint8Array,
    module_name: string,
    ready: boolean,
    format: "PDF" | "DOCX",
    not_configured_message: string,
  ): string {
    if (!ready) {
      throw new ModalityNotConfiguredError(not_configured_message);
    }
    const mod = load_optional_module(module_name);
    if (mod === null) {
      throw new ModalityNotConfiguredError(not_configured_message);
    }
    const extract = this._first_function(mod, ["extract_text", "extract", "parse", "decode"]);
    if (extract === null) {
      throw new ModalityValidationError(
        `el módulo '${module_name}' no expone una API de extracción de texto`,
      );
    }
    try {
      const out = (extract as (d: Uint8Array) => unknown)(data);
      return typeof out === "string" ? out : String(out ?? "");
    } catch (exc) {
      throw new ModalityValidationError(
        `fallo al decodificar ${format}: ${exc instanceof Error ? exc.message : String(exc)}`,
      );
    }
  }

  /** Primera función convencional de extracción que exponga el módulo, si existe. */
  private _first_function(
    mod: Record<string, unknown>,
    names: string[],
  ): ((d: Uint8Array) => unknown) | null {
    for (const n of names) {
      const candidate = mod[n];
      if (typeof candidate === "function") return candidate as (d: Uint8Array) => unknown;
    }
    return null;
  }
}
