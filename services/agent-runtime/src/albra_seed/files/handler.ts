/**
 * File handler — lee/escribe archivos con metadata + seguimiento de provenance.
 *
 * El handler es agnóstico del transporte: opera sobre el filesystem local
 * pero registra cada lectura/escritura en una cadena `FileProvenance` y
 * devuelve registros `FileMetadata` en cada operación. SIN conocimiento de
 * dominio — solo I/O universal de archivos.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { BaseComponent } from "../core/base.ts";
import { content_hash, FileMetadata, sniff_mime } from "./metadata.ts";
import { FileProvenance } from "./provenance.ts";

/** Error tipo FileNotFoundError de Python (OSError con code ENOENT). */
function file_not_found_error(p: string): Error {
  return Object.assign(new Error(`archivo no encontrado: ${p}`), { code: "ENOENT" });
}

/** Error tipo FileExistsError de Python (OSError con code EEXIST). */
function file_exists_error(p: string): Error {
  return Object.assign(new Error(`el archivo ya existe: ${p}`), { code: "EEXIST" });
}

/** Lee/escribe archivos con metadata + provenance. */
export class FileHandler extends BaseComponent {
  readonly name = "file_handler";
  private readonly _base: string;
  private readonly _provenance = new Map<string, FileProvenance>();

  constructor(base_dir?: string | null) {
    super();
    this._base = base_dir ? resolve(base_dir) : process.cwd();
    mkdirSync(this._base, { recursive: true });
  }

  // -- helpers de rutas ----------------------------------------------
  private _resolve(path: string): string {
    if (!isAbsolute(path)) {
      return join(this._base, path);
    }
    return path;
  }

  private _provenance_for(path: string): FileProvenance {
    let prov = this._provenance.get(path);
    if (prov === undefined) {
      prov = new FileProvenance(path);
      this._provenance.set(path, prov);
    }
    return prov;
  }

  // -- lectura / escritura / borrado ----------------------------------
  async read(path: string): Promise<FileMetadata> {
    const p = this._resolve(path);
    let stat: Stats;
    try {
      stat = statSync(p);
    } catch {
      throw file_not_found_error(p);
    }
    if (!stat.isFile()) {
      throw file_not_found_error(p);
    }
    const data = readFileSync(p);
    const meta = FileMetadata.from_bytes({ name: basename(p), path: p, data });
    meta.created_at = stat.birthtime.toISOString();
    meta.modified_at = stat.mtime.toISOString();
    const prov = this._provenance_for(p);
    prov.record({ action: "read", content: data, actor: "file-handler" });
    return meta;
  }

  async write(
    path: string,
    content: Uint8Array | string,
    opts?: { overwrite?: boolean; actor?: string },
  ): Promise<FileMetadata> {
    const p = this._resolve(path);
    mkdirSync(dirname(p), { recursive: true });
    if (existsSync(p) && opts?.overwrite === false) {
      throw file_exists_error(p);
    }
    const bytes =
      typeof content === "string" ? Buffer.from(content, "utf-8") : Buffer.from(content);
    // create|modify se decide ANTES de escribir para etiquetar bien la cadena.
    const action = existsSync(p) ? "modify" : "create";
    writeFileSync(p, bytes);
    const meta = FileMetadata.from_bytes({ name: basename(p), path: p, data: bytes });
    const prov = this._provenance_for(p);
    prov.record({ action, content: bytes, actor: opts?.actor ?? "file-handler" });
    return meta;
  }

  async delete(path: string): Promise<boolean> {
    const p = this._resolve(path);
    if (!existsSync(p)) {
      return false;
    }
    if (statSync(p).isFile()) {
      rmSync(p);
      const prov = this._provenance_for(p);
      prov.record({ action: "delete", content: null, actor: "file-handler" });
      return true;
    }
    // Directorio: borrado recursivo (sin decisión de dominio — decisión del llamante).
    rmSync(p, { recursive: true });
    return true;
  }

  async list(directory?: string | null): Promise<FileMetadata[]> {
    const base = directory ? this._resolve(directory) : this._base;
    if (!existsSync(base) || !statSync(base).isDirectory()) {
      return [];
    }
    const out: FileMetadata[] = [];
    const entries = readdirSync(base, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const full = join(base, entry.name);
      let stat: Stats | null = null;
      try {
        stat = statSync(full);
      } catch {
        stat = null; // enlaces rotos / errores de stat se omiten (como Path.is_file)
      }
      if (stat !== null && stat.isFile()) {
        const data = readFileSync(full);
        out.push(
          new FileMetadata({
            name: entry.name,
            path: full,
            size: stat.size,
            mime_type: sniff_mime(data.subarray(0, 512)),
            hash: content_hash(data),
            created_at: stat.birthtime.toISOString(),
            modified_at: stat.mtime.toISOString(),
          }),
        );
      } else if (stat !== null && stat.isDirectory()) {
        out.push(new FileMetadata({ name: entry.name, path: full, is_directory: true }));
      }
    }
    return out;
  }

  // -- introspección --------------------------------------------------
  /** Cadena de provenance asociada a la ruta, si ya fue operada. */
  provenance(path: string): FileProvenance | null {
    return this._provenance.get(this._resolve(path)) ?? null;
  }

  base_dir(): string {
    return this._base;
  }
}
