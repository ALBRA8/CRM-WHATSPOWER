/**
 * Adaptador de texto — modalidad por defecto, siempre disponible (sin
 * dependencias externas).
 */

import {
  create_modality_payload,
  decode_utf8_replace,
  ModalityAdapter,
  ModalityValidationError,
  type_name,
} from "./base.ts";
import type { ModalityPayload } from "./base.ts";

/** Codifica/decodifica texto UTF-8 plano. Siempre disponible. */
export class TextAdapter extends ModalityAdapter {
  readonly modality = "text";
  readonly name = "text";

  validate(content: unknown): boolean {
    if (content == null) return false;
    if (typeof content === "string") return true;
    if (content instanceof Uint8Array) {
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(content);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  async encode(content: unknown): Promise<ModalityPayload> {
    if (!this.validate(content)) {
      throw new ModalityValidationError(
        `el adaptador de texto no puede codificar ${type_name(content)}`,
      );
    }
    const text = content instanceof Uint8Array ? decode_utf8_replace(content) : (content as string);
    return create_modality_payload({
      modality: this.modality,
      mime_type: "text/plain",
      encoding: "utf-8",
      data: text,
      metadata: { length: text.length },
    });
  }

  async decode(payload: ModalityPayload): Promise<string> {
    if (payload.modality !== this.modality) {
      throw new ModalityValidationError(
        `discrepancia de modalidad del payload: ${payload.modality} != ${this.modality}`,
      );
    }
    if (typeof payload.data !== "string") {
      throw new ModalityValidationError("los datos del payload de texto deben ser una cadena");
    }
    return payload.data;
  }
}
