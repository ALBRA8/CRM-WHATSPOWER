/**
 * Tests unitarios del subpaquete multimodal
 * (espejo de tests/unit/test_multimodal.py del repositorio Python).
 */

import { describe, expect, it } from "vitest";

import type { ModalityType } from "../../src/albra_seed/core/types.ts";
import {
  create_modality_payload,
  ModalityNotConfiguredError,
  ModalityValidationError,
} from "../../src/albra_seed/multimodal/base.ts";
import { DocumentAdapter } from "../../src/albra_seed/multimodal/document.ts";
import { ImageAdapter } from "../../src/albra_seed/multimodal/image.ts";
import { MultimodalRegistry } from "../../src/albra_seed/multimodal/registry.ts";
import { TextAdapter } from "../../src/albra_seed/multimodal/text.ts";
import { VoiceAdapter } from "../../src/albra_seed/multimodal/voice.ts";

// -------------------------------------------------------------------
// 1. El adaptador de texto es el de defecto + siempre listo
// -------------------------------------------------------------------

describe("TextAdapter", () => {
  it("por defecto: encode/decode ida y vuelta + rechazo de inválidos", async () => {
    const adapter = new TextAdapter();
    expect(adapter.modality).toBe("text");
    expect(adapter.is_ready).toBe(true);

    const payload = await adapter.encode("hello world");
    expect(payload.modality).toBe("text");
    expect(payload.mime_type).toBe("text/plain");
    expect(payload.data).toBe("hello world");
    expect(typeof payload.encoded_at).toBe("string");

    const decoded = await adapter.decode(payload);
    expect(decoded).toBe("hello world");

    // Bytes codificados en UTF-8 también se aceptan.
    const payload_bytes = await adapter.encode(Buffer.from("raw bytes"));
    expect(payload_bytes.data).toBe("raw bytes");

    // Contenido inválido lanza.
    await expect(adapter.encode(123)).rejects.toThrow(ModalityValidationError);
  });
});

// -------------------------------------------------------------------
// 2. El adaptador de voz lanza si no está configurado
// -------------------------------------------------------------------

describe("VoiceAdapter", () => {
  it("is_ready=false y decode de audio lanza ModalityNotConfiguredError", async () => {
    const adapter = new VoiceAdapter({
      asr_module: "definitely_not_installed_asr_module_xyz",
    });
    expect(adapter.is_ready).toBe(false);

    // Codificar un transcript en texto sigue funcionando (sin ASR).
    const payload = await adapter.encode("hello transcript");
    expect(payload.metadata["transcript"]).toBe(true);

    // Decodificar bytes de audio requiere el módulo ASR -> lanza.
    const audio_payload = create_modality_payload({
      modality: "voice",
      mime_type: "audio/wav",
      encoding: "binary",
      data: Buffer.from([0x00, 0x01, 0x02, 0x03]),
    });
    await expect(adapter.decode(audio_payload)).rejects.toThrow(ModalityNotConfiguredError);
  });
});

// -------------------------------------------------------------------
// 3. El registro multimodal refleja dependencias opcionales en is_ready
// -------------------------------------------------------------------

describe("MultimodalRegistry", () => {
  it("is_ready refleja dependencias opcionales; semántica get/require/unregister", () => {
    const registry = new MultimodalRegistry();
    // TEXT siempre listo.
    expect(registry.is_ready("text")).toBe(true);
    // La disponibilidad de VOICE / IMAGE / DOCUMENT depende de si la
    // dependencia opcional es cargable en este entorno. No asumimos un
    // estado concreto, solo que el método corre sin lanzar.
    const optional: ModalityType[] = ["voice", "image", "document"];
    for (const mod of optional) {
      const ready = registry.is_ready(mod);
      expect(typeof ready).toBe("boolean");
    }

    // Las modalidades listas siempre incluyen TEXT.
    const ready_set = new Set(registry.ready_modalities());
    expect(ready_set.has("text")).toBe(true);

    // Semántica de get / require / unregister.
    expect(registry.get("text")).not.toBeNull();
    expect(registry.require("text")).not.toBeNull();
    // No se puede desregistrar el adaptador TEXT.
    expect(registry.unregister("text")).toBe(false);
    // Las modalidades registradas incluyen las cuatro.
    const modalities = new Set(registry.list_modalities());
    for (const mod of ["text", "voice", "image", "document"] as ModalityType[]) {
      expect(modalities.has(mod)).toBe(true);
    }
  });
});

// -------------------------------------------------------------------
// 4. El adaptador de imagen lanza si la librería no está instalada
// -------------------------------------------------------------------

describe("ImageAdapter", () => {
  it("is_ready=false; bytes/referencias se codifican; decode binario lanza", async () => {
    const adapter = new ImageAdapter({
      pil_module: "definitely_not_installed_pil_module_xyz",
    });
    expect(adapter.is_ready).toBe(false);

    // Codificar un payload de bytes funciona (solo envuelve bytes crudos).
    const payload = await adapter.encode(Buffer.from("\x89PNG\r\n\x1a\n", "latin1"));
    expect(payload.modality).toBe("image");

    // Codificar una referencia string también funciona (sin librería).
    const ref_payload = await adapter.encode("/tmp/image.png");
    expect(ref_payload.metadata["ref"]).toBe(true);
    const decoded = await adapter.decode(ref_payload);
    expect(decoded).toBe("/tmp/image.png");

    // Decodificar bytes de imagen requiere la librería.
    const binary_payload = create_modality_payload({
      modality: "image",
      mime_type: "image/png",
      encoding: "binary",
      data: Buffer.from("\x89PNG\r\n\x1a\nfake", "latin1"),
    });
    await expect(adapter.decode(binary_payload)).rejects.toThrow(ModalityNotConfiguredError);
  });
});

// -------------------------------------------------------------------
// Extra: DocumentAdapter codifica texto plano siempre
// -------------------------------------------------------------------

describe("DocumentAdapter", () => {
  it("texto plano siempre funciona", async () => {
    const adapter = new DocumentAdapter();
    const payload = await adapter.encode("hello document");
    expect(payload.mime_type).toBe("text/plain");
    const text = await adapter.decode(payload);
    expect(text).toBe("hello document");
  });

  it("decode de PDF sin parser lanza ModalityNotConfiguredError", async () => {
    // Fuerza un mime-type PDF para que decode intente invocar pypdf.
    const adapter = new DocumentAdapter();
    const payload = create_modality_payload({
      modality: "document",
      mime_type: "application/pdf",
      encoding: "binary",
      data: Buffer.from("%PDF-1.4 fake", "latin1"),
    });
    if (!adapter.is_pdf_ready()) {
      await expect(adapter.decode(payload)).rejects.toThrow(ModalityNotConfiguredError);
    }
  });
});
