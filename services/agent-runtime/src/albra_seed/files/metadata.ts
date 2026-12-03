/**
 * Modelo de metadata de archivo — registro universal de archivo con
 * referencia de provenance.
 *
 * La metadata captura lo necesario para identificar un archivo en disco Y
 * verificar su integridad vía hash de contenido. El provenance se lleva
 * por separado (ver `FileProvenance`) y se enlaza con `provenance_id`.
 */

import { createHash } from "node:crypto";

/** Reloj UTC en ISO-8601 (espejo de utc_now() de core/types.py; core/ es inmutable). */
function utc_now(): string {
  return new Date().toISOString();
}

/** Tabla de sniffing por bytes mágicos (pequeña, genérica, sin conocimiento de dominio). */
const SNIFF_TABLE: Array<[Uint8Array, string]> = [
  [Buffer.from("%PDF", "latin1"), "application/pdf"],
  [Buffer.from("PK\x03\x04", "latin1"), "application/zip"],
  [Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), "image/png"],
  [Buffer.from("\xff\xd8\xff", "latin1"), "image/jpeg"],
  [Buffer.from("GIF87a", "latin1"), "image/gif"],
  [Buffer.from("GIF89a", "latin1"), "image/gif"],
  [Buffer.from("\x00\x00\x01\x00", "latin1"), "image/x-icon"],
  [Buffer.from("RIFF", "latin1"), "audio/wav"],
  [Buffer.from("OggS", "latin1"), "audio/ogg"],
  [Buffer.from("ID3", "latin1"), "audio/mpeg"],
  [Buffer.from("\x1f\x8b", "latin1"), "application/gzip"],
];

/** true si `data` comienza exactamente con los bytes de `magic`. */
function starts_with(data: Uint8Array, magic: Uint8Array): boolean {
  if (data.length < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (data[i] !== magic[i]) return false;
  }
  return true;
}

/** Detección de MIME de mejor esfuerzo a partir de los primeros bytes. */
export function sniff_mime(data: Uint8Array): string {
  for (const [magic, mime] of SNIFF_TABLE) {
    if (starts_with(data, magic)) return mime;
  }
  if (data.length === 0) {
    return "inode/x-empty";
  }
  // Heurística: intento de decodificación UTF-8 para texto plano.
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return "text/plain";
  } catch {
    return "application/octet-stream";
  }
}

/** Hash SHA-256 del contenido. Los strings se codifican como UTF-8. */
export function content_hash(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf-8") : data;
  return createHash("sha256").update(bytes).digest("hex");
}

/** Entrada de construcción de FileMetadata (campos opcionales con defaults espejados). */
export interface FileMetadataInput {
  name: string;
  path: string;
  size?: number;
  mime_type?: string;
  hash?: string;
  created_at?: string;
  modified_at?: string;
  provenance_id?: string | null;
  is_directory?: boolean;
  extra?: Record<string, unknown>;
}

/** Metadata universal de archivo + hash de integridad. */
export class FileMetadata {
  name: string;
  path: string;
  size: number;
  mime_type: string;
  hash: string;
  created_at: string;
  modified_at: string;
  provenance_id: string | null;
  is_directory: boolean;
  extra: Record<string, unknown>;

  constructor(input: FileMetadataInput) {
    this.name = input.name;
    this.path = input.path;
    this.size = input.size ?? 0;
    this.mime_type = input.mime_type ?? "application/octet-stream";
    this.hash = input.hash ?? "";
    this.created_at = input.created_at ?? utc_now();
    this.modified_at = input.modified_at ?? utc_now();
    this.provenance_id = input.provenance_id ?? null;
    this.is_directory = input.is_directory ?? false;
    this.extra = input.extra ?? {};
  }

  /** Construye desde bytes: sniff de MIME + hash de contenido. */
  static from_bytes(input: {
    name: string;
    path: string;
    data: Uint8Array;
    mime_type?: string | null;
    provenance_id?: string | null;
  }): FileMetadata {
    return new FileMetadata({
      name: input.name,
      path: input.path,
      size: input.data.length,
      mime_type: input.mime_type || sniff_mime(input.data),
      hash: content_hash(input.data),
      provenance_id: input.provenance_id ?? null,
    });
  }

  /** Confirma que el hash almacenado coincide con el contenido dado. */
  verify(data: Uint8Array | string): boolean {
    if (!this.hash) return false;
    return content_hash(data) === this.hash;
  }
}
