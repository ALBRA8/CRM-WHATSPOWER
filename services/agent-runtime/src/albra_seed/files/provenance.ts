/**
 * File provenance — registro tamper-evident del origen y modificaciones de
 * un archivo.
 *
 * Cada modificación crea una nueva `ProvenanceEntry` encadenada por hash
 * sobre el JSON canónico de (ruta de archivo, hash, action, actor,
 * timestamp, prev_hash). Alterar cualquier entrada invalida la cadena desde
 * ese punto en adelante.
 */

import { createHash } from "node:crypto";

import { new_id } from "../core/types.ts";
import { content_hash } from "./metadata.ts";

/** Reloj UTC en ISO-8601 (espejo de utc_now() de core/types.py; core/ es inmutable). */
function utc_now(): string {
  return new Date().toISOString();
}

/** JSON canónico: claves ordenadas, sin espacios (espejo de _canonical_json). */
function _canonical_json(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map(_canonical_json).join(",")}]`;
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${_canonical_json(obj[k])}`).join(",")}}`;
  }
  return JSON.stringify(String(value)); // espejo del default=str de json.dumps
}

/** SHA-256 hex de un string UTF-8 (espejo de _hash_str). */
function _hash_str(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/** Entrada para construir una ProvenanceEntry (defaults espejados). */
export interface ProvenanceEntryInput {
  entry_id?: string;
  file_path: string;
  /** Hash de contenido del archivo en esta entrada. */
  hash: string;
  /** create | modify | delete | read */
  action: string;
  actor?: string;
  timestamp?: string;
  prev_hash?: string;
  entry_hash?: string;
  metadata?: Record<string, unknown>;
}

/** Una entrada de provenance tamper-evident. */
export class ProvenanceEntry {
  entry_id: string;
  file_path: string;
  hash: string;
  action: string;
  actor: string;
  timestamp: string;
  prev_hash: string;
  entry_hash: string;
  metadata: Record<string, unknown>;

  constructor(input: ProvenanceEntryInput) {
    this.entry_id = input.entry_id ?? new_id("prov-entry");
    this.file_path = input.file_path;
    this.hash = input.hash;
    this.action = input.action;
    this.actor = input.actor ?? "system";
    this.timestamp = input.timestamp ?? utc_now();
    this.prev_hash = input.prev_hash ?? "";
    this.entry_hash = input.entry_hash ?? "";
    this.metadata = input.metadata ?? {};
  }

  /** Hash de la entrada sobre el JSON canónico del payload. */
  compute_hash(): string {
    const payload = _canonical_json({
      entry_id: this.entry_id,
      file_path: this.file_path,
      hash: this.hash,
      action: this.action,
      actor: this.actor,
      timestamp: this.timestamp,
      prev_hash: this.prev_hash,
    });
    return _hash_str(payload);
  }

  /** Sella la entrada con el hash previo y devuelve su entry_hash. */
  seal(prev_hash = ""): string {
    this.prev_hash = prev_hash;
    this.entry_hash = this.compute_hash();
    return this.entry_hash;
  }

  /** true si el entry_hash coincide con el recálculo actual. */
  verify(): boolean {
    if (!this.entry_hash) return false;
    return this.compute_hash() === this.entry_hash;
  }
}

/** Cadena de provenance append-only para un archivo (o ruta). */
export class FileProvenance {
  readonly file_path: string;
  private _entries: ProvenanceEntry[] = [];

  constructor(file_path: string) {
    this.file_path = file_path;
  }

  record(opts: {
    action: string;
    content?: Uint8Array | string | null;
    actor?: string;
    metadata?: Record<string, unknown> | null;
  }): ProvenanceEntry {
    // `content: null` es válido para acciones `delete` sin contenido que
    // hashear; se registra el hash del contenido vacío en ese caso.
    const h =
      opts.content != null ? content_hash(opts.content) : content_hash(Buffer.alloc(0));
    const prev =
      this._entries.length > 0 ? this._entries[this._entries.length - 1].entry_hash : "";
    const entry = new ProvenanceEntry({
      file_path: this.file_path,
      hash: h,
      action: opts.action,
      actor: opts.actor ?? "system",
      metadata: opts.metadata ?? {},
    });
    entry.seal(prev);
    this._entries.push(entry);
    return entry;
  }

  /** Copia superficial de las entradas (los objetos son compartidos). */
  entries(): ProvenanceEntry[] {
    return [...this._entries];
  }

  /** Hash de contenido de la última entrada, o null si la cadena está vacía. */
  latest_hash(): string | null {
    return this._entries.length > 0 ? this._entries[this._entries.length - 1].hash : null;
  }

  verify_chain(): boolean {
    let prev = "";
    for (const entry of this._entries) {
      if (entry.prev_hash !== prev) return false;
      if (!entry.verify()) return false;
      prev = entry.entry_hash;
    }
    return true;
  }

  /** Espejo de __len__ de Python. */
  get length(): number {
    return this._entries.length;
  }
}
