/**
 * Registro de canales — registra adaptadores y los resuelve por nombre o canal.
 *
 * Espejo de `communication/registry.py`: API mínima (register/get/list).
 * Los adaptadores declaran `name` (string) y `channel` (canal) para poder
 * resolverse por cualquiera de las dos vías.
 */

import type { CommunicationChannel } from "../core/types.ts";
import { ChannelAdapter } from "./adapter.ts";

/** Registro de adaptadores de canal indexado por `name` y por `channel`. */
export class ChannelRegistry {
  private readonly _by_name = new Map<string, ChannelAdapter>();
  private readonly _by_channel = new Map<CommunicationChannel, ChannelAdapter>();

  register(adapter: ChannelAdapter): void {
    if (!(adapter instanceof ChannelAdapter)) {
      throw new TypeError("adapter must be a ChannelAdapter");
    }
    this._by_name.set(adapter.name, adapter);
    this._by_channel.set(adapter.channel, adapter);
  }

  unregister(name_or_channel: string | CommunicationChannel): boolean {
    const adapter = this.get(name_or_channel);
    if (adapter === null) return false;
    this._by_name.delete(adapter.name);
    this._by_channel.delete(adapter.channel);
    return true;
  }

  /**
   * Resuelve por nombre O por valor de canal (espejo: enum o str en Python).
   * Busca primero por nombre y luego por valor de canal.
   */
  get(name_or_channel: string | CommunicationChannel): ChannelAdapter | null {
    const by_name = this._by_name.get(name_or_channel);
    if (by_name !== undefined) return by_name;
    return this._by_channel.get(name_or_channel as CommunicationChannel) ?? null;
  }

  list_channels(): CommunicationChannel[] {
    return [...this._by_channel.keys()];
  }

  list_adapters(): ChannelAdapter[] {
    return [...this._by_name.values()];
  }

  /** Espejo de `__iter__`: itera los adaptadores registrados. */
  *[Symbol.iterator](): IterableIterator<ChannelAdapter> {
    yield* this._by_name.values();
  }

  /** Espejo de `__len__`. */
  get size(): number {
    return this._by_name.size;
  }

  is_available(name_or_channel: string | CommunicationChannel): boolean {
    const adapter = this.get(name_or_channel);
    return adapter !== null && adapter.available;
  }
}
