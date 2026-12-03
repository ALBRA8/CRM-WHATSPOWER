/**
 * Router de comunicación — enruta mensajes por canal vía adaptadores registrados.
 *
 * Espejo de `communication/router.py`: jamás hardcodea un transporte concreto.
 * Resuelve el adaptador del canal del mensaje a través del `ChannelRegistry`
 * y le delega el envío/recepción. El adaptador TEXT se registra por defecto.
 */

import { BaseComponent } from "../core/base.ts";
import type { CommunicationChannel } from "../core/types.ts";
import { ChannelAdapter, TextChannelAdapter } from "./adapter.ts";
import type { CommunicationMessage } from "./message.ts";
import { ChannelRegistry } from "./registry.ts";

/** Sink de auditoría para decisiones de enrutado. */
export type RouteAuditSink = (entry: Record<string, unknown>) => Promise<void> | void;

/** Resultado de una operación de enrutado. */
export interface RouteResult {
  channel: CommunicationChannel;
  adapter_name: string;
  sent: boolean;
  error: string | null;
  metadata: Record<string, unknown>;
}

/** Opciones del router. */
export interface CommunicationRouterOptions {
  text_adapter?: TextChannelAdapter;
  audit_sink?: RouteAuditSink;
}

/**
 * Enruta mensajes hacia el adaptador del canal correspondiente.
 *
 * El adaptador TEXT se registra siempre (canal universal por defecto); los
 * demás canales (voz/imagen/documento/api) se registran tras la construcción
 * en capas de especialización.
 */
export class CommunicationRouter extends BaseComponent {
  readonly name = "communication_router";
  readonly registry: ChannelRegistry;
  private readonly _audit_sink: RouteAuditSink | null;
  private readonly _text: TextChannelAdapter;

  constructor(registry?: ChannelRegistry, opts?: CommunicationRouterOptions) {
    super();
    this.registry = registry ?? new ChannelRegistry();
    this._audit_sink = opts?.audit_sink ?? null;
    // Siempre se registra un adaptador TEXT — es el canal universal por defecto.
    this._text = opts?.text_adapter ?? new TextChannelAdapter();
    this.registry.register(this._text);
  }

  get text_adapter(): TextChannelAdapter {
    return this._text;
  }

  // -- registro ------------------------------------------------------
  register_adapter(adapter: ChannelAdapter): void {
    this.registry.register(adapter);
  }

  /** Jamás permite desregistrar el adaptador TEXT por defecto. */
  unregister_adapter(name_or_channel: string | CommunicationChannel): boolean {
    const adapter = this.registry.get(name_or_channel);
    if (adapter === null || adapter === this._text) return false;
    return this.registry.unregister(name_or_channel);
  }

  // -- enrutado ------------------------------------------------------
  /** Enruta `message` al adaptador de su canal y lo despacha. */
  async route(message: CommunicationMessage): Promise<RouteResult> {
    const adapter = this.registry.get(message.channel);
    if (adapter === null) {
      const result: RouteResult = {
        channel: message.channel,
        adapter_name: "",
        sent: false,
        error: `no adapter registered for channel: ${message.channel}`,
        metadata: {},
      };
      await this._audit(message, result);
      return result;
    }
    if (!adapter.available) {
      const result: RouteResult = {
        channel: message.channel,
        adapter_name: adapter.name,
        sent: false,
        error: `adapter not available: ${adapter.name}`,
        metadata: {},
      };
      await this._audit(message, result);
      return result;
    }
    let sent: boolean;
    try {
      sent = await adapter.send(message);
    } catch (error) {
      const result: RouteResult = {
        channel: message.channel,
        adapter_name: adapter.name,
        sent: false,
        error: `adapter raised: ${error instanceof Error ? error.message : String(error)}`,
        metadata: {},
      };
      await this._audit(message, result);
      return result;
    }
    const result: RouteResult = {
      channel: message.channel,
      adapter_name: adapter.name,
      sent,
      error: null,
      metadata: {},
    };
    await this._audit(message, result);
    return result;
  }

  /** Tira los mensajes entrantes de todos los adaptadores registrados. */
  async receive_all(): Promise<CommunicationMessage[]> {
    const out: CommunicationMessage[] = [];
    for (const adapter of this.registry.list_adapters()) {
      if (!adapter.available) continue;
      try {
        out.push(...(await adapter.receive()));
      } catch {
        // Un adaptador que falla no bloquea a los demás.
        continue;
      }
    }
    return out;
  }

  // -- auditoría -------------------------------------------------------
  private async _audit(message: CommunicationMessage, result: RouteResult): Promise<void> {
    if (this._audit_sink === null) return;
    const entry = {
      message_id: message.message_id,
      channel: message.channel,
      sender: message.sender,
      recipient: message.recipient,
      adapter: result.adapter_name,
      sent: result.sent,
      error: result.error,
    };
    try {
      await this._audit_sink(entry);
    } catch {
      // El fallo de auditoría no bloquea el enrutado.
    }
  }
}
