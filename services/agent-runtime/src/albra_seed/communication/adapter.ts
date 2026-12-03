/**
 * Adaptadores de canal — interfaz abstracta + adaptador TEXT por defecto.
 *
 * Espejo de `communication/adapter.py`: los adaptadores convierten entre
 * `CommunicationMessage` y el sobre específico de un transporte (llamada
 * REST, payload SMTP, frame de voz, etc.). La semilla sólo trae
 * `TextChannelAdapter`; los demás canales se registran en capas de
 * especialización. Todo adaptador debe poder instanciarse aunque su
 * transporte no esté disponible — simplemente reporta `available=false`.
 */

import type { CommunicationChannel } from "../core/types.ts";
import type { CommunicationMessage } from "./message.ts";

/** Sink de entrada: callable async que recibe mensajes externos y los reenvía al agente. */
export type InboundSink = (message: CommunicationMessage) => Promise<void> | void;

/** Opciones base de un adaptador de canal. */
export interface ChannelAdapterOptions {
  available?: boolean;
}

/**
 * Adaptador de canal abstracto.
 *
 * NOTA: no extiende BaseComponent porque su contrato de salud es `boolean`
 * (espejo de Python); el componente registrado ante el runtime es el router.
 */
export abstract class ChannelAdapter {
  abstract readonly channel: CommunicationChannel;
  abstract readonly name: string;

  private _available: boolean;
  private readonly _inbound_sinks: InboundSink[] = [];

  constructor(opts?: ChannelAdapterOptions) {
    this._available = opts?.available ?? true;
  }

  get available(): boolean {
    return this._available;
  }

  set_available(available: boolean): void {
    this._available = available;
  }

  abstract send(message: CommunicationMessage): Promise<boolean>;
  abstract receive(): Promise<CommunicationMessage[]>;
  abstract health(): Promise<boolean>;

  // -- sinks de entrada --------------------------------------------
  subscribe(sink: InboundSink): void {
    this._inbound_sinks.push(sink);
  }

  /** Elimina un sink; false si no estaba suscrito. */
  unsubscribe(sink: InboundSink): boolean {
    const index = this._inbound_sinks.indexOf(sink);
    if (index === -1) return false;
    this._inbound_sinks.splice(index, 1);
    return true;
  }

  /** Reparte el mensaje entrante a los sinks; un sink que falla no bloquea a los demás. */
  protected async _dispatch_inbound(message: CommunicationMessage): Promise<void> {
    for (const sink of [...this._inbound_sinks]) {
      try {
        await sink(message);
      } catch {
        continue;
      }
    }
  }
}

/** Opciones del adaptador TEXT. */
export interface TextChannelAdapterOptions extends ChannelAdapterOptions {
  buffer_size?: number;
}

/**
 * Adaptador TEXT por defecto — siempre disponible.
 *
 * Los mensajes salientes se guardan en un ring buffer en memoria; los
 * entrantes pueden inyectarse con `inject_inbound` (útil para pruebas).
 */
export class TextChannelAdapter extends ChannelAdapter {
  readonly channel: CommunicationChannel = "text";
  readonly name = "text";

  private readonly _buffer_size: number;
  private _sent: CommunicationMessage[] = [];
  private _inbound: CommunicationMessage[] = [];

  constructor(opts?: TextChannelAdapterOptions) {
    super({ available: opts?.available });
    this._buffer_size = opts?.buffer_size ?? 256;
  }

  async send(message: CommunicationMessage): Promise<boolean> {
    if (!this.available) return false;
    if (message.channel !== this.channel) return false;
    this._sent.push(message);
    if (this._sent.length > this._buffer_size) {
      this._sent = this._sent.slice(-this._buffer_size);
    }
    return true;
  }

  /** Semántica de drenaje: devuelve los entrantes y vacía la cola. */
  async receive(): Promise<CommunicationMessage[]> {
    const messages = [...this._inbound];
    this._inbound = [];
    return messages;
  }

  async health(): Promise<boolean> {
    return this.available;
  }

  // -- helper de pruebas --------------------------------------------
  /** Simula la llegada de un mensaje entrante desde el canal. */
  async inject_inbound(message: CommunicationMessage): Promise<void> {
    this._inbound.push(message);
    await this._dispatch_inbound(message);
  }

  sent_messages(): CommunicationMessage[] {
    return [...this._sent];
  }
}
