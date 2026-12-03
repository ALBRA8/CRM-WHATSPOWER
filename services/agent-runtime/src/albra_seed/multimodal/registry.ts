/**
 * Registro multimodal — registra + recupera adaptadores de modalidad.
 *
 * El registro también expone `is_ready(modality)` para sondear si una
 * modalidad es utilizable sin instanciar nada por fuera.
 */

import { BaseComponent } from "../core/base.ts";
import { NotFoundError } from "../core/errors.ts";
import type { ModalityType } from "../core/types.ts";
import { ModalityAdapter } from "./base.ts";
import { DocumentAdapter } from "./document.ts";
import { ImageAdapter } from "./image.ts";
import { TextAdapter } from "./text.ts";
import { VoiceAdapter } from "./voice.ts";

export interface MultimodalRegistryOptions {
  text?: TextAdapter;
  voice?: VoiceAdapter;
  image?: ImageAdapter;
  document?: DocumentAdapter;
}

/**
 * Registro de adaptadores de modalidad.
 *
 * El adaptador TEXT siempre está registrado. VOICE / IMAGE / DOCUMENT
 * también se registran, pero su `is_ready` refleja si su dependencia
 * opcional es cargable.
 */
export class MultimodalRegistry extends BaseComponent {
  readonly name = "multimodal_registry";
  private readonly _adapters = new Map<ModalityType, ModalityAdapter>();

  constructor(opts?: MultimodalRegistryOptions) {
    super();
    this.register(opts?.text ?? new TextAdapter());
    this.register(opts?.voice ?? new VoiceAdapter());
    this.register(opts?.image ?? new ImageAdapter());
    this.register(opts?.document ?? new DocumentAdapter());
  }

  /** Registra (o reemplaza) el adaptador de su modalidad. */
  register(adapter: ModalityAdapter): void {
    if (!(adapter instanceof ModalityAdapter)) {
      throw new TypeError("adapter debe ser un ModalityAdapter");
    }
    this._adapters.set(adapter.modality, adapter);
  }

  unregister(modality: ModalityType): boolean {
    if (modality === "text") {
      // El adaptador TEXT debe estar siempre presente.
      return false;
    }
    return this._adapters.delete(modality);
  }

  get(modality: ModalityType): ModalityAdapter | null {
    return this._adapters.get(modality) ?? null;
  }

  require(modality: ModalityType): ModalityAdapter {
    const adapter = this._adapters.get(modality);
    if (adapter === undefined) {
      throw new NotFoundError(`no hay adaptador registrado para la modalidad: ${modality}`);
    }
    return adapter;
  }

  list_modalities(): ModalityType[] {
    return [...this._adapters.keys()];
  }

  is_ready(modality: ModalityType): boolean {
    const adapter = this._adapters.get(modality);
    if (adapter === undefined) return false;
    return adapter.is_ready;
  }

  ready_modalities(): ModalityType[] {
    const out: ModalityType[] = [];
    for (const [modality, adapter] of this._adapters) {
      if (adapter.is_ready) out.push(modality);
    }
    return out;
  }

  /** Espejo de __len__ de Python. */
  get length(): number {
    return this._adapters.size;
  }
}
