/**
 * Tests unitarios del subpaquete files
 * (espejo de tests/unit/test_files.py del repositorio Python).
 */

import { describe, expect, it } from "vitest";

import { ContentExtractor } from "../../src/albra_seed/files/extractor.ts";
import { FileHandler } from "../../src/albra_seed/files/handler.ts";
import { content_hash, FileMetadata, sniff_mime } from "../../src/albra_seed/files/metadata.ts";
import { FileProvenance } from "../../src/albra_seed/files/provenance.ts";
import { make_temp_dir } from "../helpers.ts";

// -------------------------------------------------------------------
// 1. FileHandler lee + escribe con metadata + provenance
// -------------------------------------------------------------------

describe("FileHandler", () => {
  it("read/write con metadata + provenance, list y delete", async () => {
    const handler = new FileHandler(make_temp_dir());
    const meta = await handler.write("hello.txt", "hello world");
    expect(meta).toBeInstanceOf(FileMetadata);
    expect(meta.name).toBe("hello.txt");
    expect(meta.size).toBe(Buffer.byteLength("hello world"));
    expect(meta.mime_type).toBe("text/plain");
    expect(meta.hash).toBeTruthy();

    const read_meta = await handler.read("hello.txt");
    expect(read_meta.hash).toBe(meta.hash);
    expect(read_meta.verify(Buffer.from("hello world"))).toBe(true);

    // El listado devuelve el archivo nuevo.
    const entries = await handler.list();
    const names = entries.filter((e) => !e.is_directory).map((e) => e.name);
    expect(names).toContain("hello.txt");

    // delete elimina el archivo.
    const deleted = await handler.delete("hello.txt");
    expect(deleted).toBe(true);
    await expect(handler.read("hello.txt")).rejects.toThrow(/no encontrado/);
  });

  it("guarda de overwrite (overwrite=false lanza; true reemplaza)", async () => {
    const handler = new FileHandler(make_temp_dir());
    await handler.write("lock.txt", "v1");
    await expect(handler.write("lock.txt", "v2", { overwrite: false })).rejects.toThrow(/ya existe/);
    // overwrite=True reemplaza.
    const meta = await handler.write("lock.txt", "v2", { overwrite: true });
    expect(meta.verify(Buffer.from("v2"))).toBe(true);
  });
});

// -------------------------------------------------------------------
// 2. El hash de FileMetadata coincide con el contenido
// -------------------------------------------------------------------

describe("FileMetadata + sniff_mime", () => {
  it("hash de FileMetadata coincide con el contenido", () => {
    const data = Buffer.from("hashable content");
    const meta = FileMetadata.from_bytes({ name: "f.txt", path: "/tmp/f.txt", data });
    expect(meta.hash).toBe(content_hash(data));
    expect(meta.size).toBe(data.length);
    expect(meta.verify(data)).toBe(true);
    expect(meta.verify(Buffer.from("tampered"))).toBe(false);
  });

  it("sniff_mime detecta bytes mágicos conocidos", () => {
    expect(sniff_mime(Buffer.from("%PDF-1.4", "latin1"))).toBe("application/pdf");
    expect(sniff_mime(Buffer.from("PK\x03\x04abc", "latin1"))).toBe("application/zip");
    expect(sniff_mime(Buffer.from("\x89PNG\r\n\x1a\n", "latin1"))).toBe("image/png");
    expect(sniff_mime(Buffer.from("plain utf-8 text"))).toBe("text/plain");
    expect(sniff_mime(Buffer.alloc(0))).toBe("inode/x-empty");
  });
});

// -------------------------------------------------------------------
// 3. ContentExtractor maneja texto plano siempre
// -------------------------------------------------------------------

describe("ContentExtractor", () => {
  it("texto plano se extrae siempre", async () => {
    const extractor = new ContentExtractor();
    const result = await extractor.extract_bytes(Buffer.from("hello plain text"));
    expect(result.ok).toBe(true);
    expect(result.text).toBe("hello plain text");
    expect(result.extractor).toBe("plain-text");
    expect(result.mime_type).toBe("text/plain");
  });

  it("mime desconocido cae a fallback-text", async () => {
    const extractor = new ContentExtractor();
    // Bytes binarios arbitrarios -> cae a UTF-8 con caracteres de reemplazo.
    const result = await extractor.extract_bytes(Buffer.from([0xff, 0xfe, 0xfd]));
    expect(result.extractor).toBe("fallback-text");
    expect(result.error).toBeNull();
  });

  it("archivo inexistente -> ok=false con error de no encontrado", async () => {
    const extractor = new ContentExtractor();
    const result = await extractor.extract_file("/definitely/does/not/exist.txt");
    expect(result.ok).toBe(false);
    expect(result.error ?? "").toContain("no encontrado");
  });
});

// -------------------------------------------------------------------
// 4. FileProvenance es tamper-evident
// -------------------------------------------------------------------

describe("FileProvenance", () => {
  it("integridad de la cadena (tamper-evident)", () => {
    const prov = new FileProvenance("/tmp/important.txt");
    prov.record({ action: "create", content: Buffer.from("v1"), actor: "alice" });
    prov.record({ action: "modify", content: Buffer.from("v2"), actor: "bob" });
    prov.record({ action: "read", content: Buffer.from("v2"), actor: "carol" });

    expect(prov.length).toBe(3);
    expect(prov.verify_chain()).toBe(true);
    // El hash de cabeza es el hash de contenido de la última entrada.
    expect(prov.latest_hash()).toBe(content_hash(Buffer.from("v2")));

    // Alterar la entrada intermedia rompe la cadena.
    prov.entries()[1].actor = "mallory";
    expect(prov.verify_chain()).toBe(false);
  });

  it("delete usa el hash del contenido vacío", () => {
    const prov = new FileProvenance("/tmp/gone.txt");
    prov.record({ action: "create", content: Buffer.from("data"), actor: "alice" });
    prov.record({ action: "delete", content: null, actor: "alice" });
    expect(prov.length).toBe(2);
    expect(prov.verify_chain()).toBe(true);
    // El hash de la entrada delete es el hash del contenido vacío.
    expect(prov.entries()[1].hash).toBe(content_hash(Buffer.alloc(0)));
  });
});
