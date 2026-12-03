/**
 * Extractor de contenido — extrae texto plano / datos estructurados de archivos.
 *
 * Siempre soporta texto plano. PDF y DOCX se extraen perezosamente delegando
 * a `DocumentAdapter` (que carga su parser opcional si existe). Los mime
 * desconocidos caen a un decodificado UTF-8 de mejor esfuerzo. NUNCA toma
 * decisiones específicas de dominio sobre el significado del contenido.
 */

import { readFile } from "node:fs/promises";

import { BaseComponent } from "../core/base.ts";
import { create_modality_payload, decode_utf8_replace } from "../multimodal/base.ts";
import { DocumentAdapter } from "../multimodal/document.ts";
import { FileMetadata, sniff_mime } from "./metadata.ts";

/** Resultado de una extracción de contenido (espejo del dataclass). */
export class ExtractionResult {
  text: string;
  mime_type: string;
  structured: Record<string, unknown> | null;
  error: string | null;
  extractor: string;

  constructor(
    text: string,
    mime_type: string,
    opts?: {
      structured?: Record<string, unknown> | null;
      error?: string | null;
      extractor?: string;
    },
  ) {
    this.text = text;
    this.mime_type = mime_type;
    this.structured = opts?.structured ?? null;
    this.error = opts?.error ?? null;
    this.extractor = opts?.extractor ?? "plain-text";
  }

  /** Espejo de la property `ok` de Python. */
  get ok(): boolean {
    return this.error === null;
  }
}

/**
 * Extractor universal de contenido.
 *
 * Estrategia:
 *   1. texto plano — siempre funciona (decodificado UTF-8).
 *   2. PDF — delega a DocumentAdapter (parser opcional).
 *   3. DOCX — delega a DocumentAdapter (parser opcional).
 *   4. cualquier otra cosa — UTF-8 de mejor esfuerzo con reemplazo.
 */
export class ContentExtractor extends BaseComponent {
  readonly name = "content_extractor";
  private readonly _doc: DocumentAdapter;

  constructor(document_adapter?: DocumentAdapter) {
    super();
    this._doc = document_adapter ?? new DocumentAdapter();
  }

  async extract_bytes(
    data: Uint8Array,
    opts?: { mime_type?: string | null },
  ): Promise<ExtractionResult> {
    const mime = opts?.mime_type || sniff_mime(data);
    if (mime === "text/plain") {
      return new ExtractionResult(decode_utf8_replace(data), mime, { extractor: "plain-text" });
    }
    if (mime.includes("pdf")) {
      return this._extract_via_document(data, mime);
    }
    if (mime.includes("word") || mime.includes("docx")) {
      return this._extract_via_document(data, mime);
    }
    // Fallback: texto de mejor esfuerzo.
    try {
      const text = decode_utf8_replace(data);
      return new ExtractionResult(text, mime, { extractor: "fallback-text" });
    } catch (exc) {
      return new ExtractionResult("", mime, {
        error: `fallo de extracción: ${exc instanceof Error ? exc.message : String(exc)}`,
        extractor: "fallback-text",
      });
    }
  }

  /** Lee `path` del disco y extrae su contenido. */
  async extract_file(path: string): Promise<ExtractionResult> {
    let data: Buffer;
    try {
      data = await readFile(path);
    } catch (exc) {
      const err = exc as NodeJS.ErrnoException;
      if (err.code === "ENOENT") {
        return new ExtractionResult("", "application/octet-stream", {
          error: `archivo no encontrado: ${path}`,
          extractor: "plain-text",
        });
      }
      return new ExtractionResult("", "application/octet-stream", {
        error: `error de lectura: ${err.message ?? String(err)}`,
        extractor: "plain-text",
      });
    }
    return this.extract_bytes(data);
  }

  async extract_metadata(meta: FileMetadata): Promise<ExtractionResult> {
    if (!meta.hash) {
      return new ExtractionResult("", meta.mime_type, {
        error: "la metadata no tiene hash",
        extractor: "plain-text",
      });
    }
    return this.extract_file(meta.path);
  }

  // -- helpers -------------------------------------------------------
  private async _extract_via_document(data: Uint8Array, mime: string): Promise<ExtractionResult> {
    try {
      // Payload mínimo para reutilizar DocumentAdapter.decode.
      const payload = create_modality_payload({
        modality: this._doc.modality,
        mime_type: mime,
        encoding: "binary",
        data: Buffer.from(data),
      });
      const text = await this._doc.decode(payload);
      return new ExtractionResult(text, mime, { extractor: "document-adapter" });
    } catch (exc) {
      return new ExtractionResult("", mime, {
        error: exc instanceof Error ? exc.message : String(exc),
        extractor: "document-adapter",
      });
    }
  }
}
