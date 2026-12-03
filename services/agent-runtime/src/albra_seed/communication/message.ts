/**
 * Modelo de mensaje universal de comunicación.
 *
 * Espejo de `communication/message.py`: extiende el `Message` de core con
 * canal + emisor + destinatario + adjuntos, sin depender de ningún transporte
 * concreto. Los adjuntos son referencias URI — jamás los bytes en sí.
 */

import type { CommunicationChannel, Message } from "../core/types.ts";

/** Identificador por defecto: msg_<timestamp> (espejo del default_factory). */
function default_message_id(): string {
  return `msg_${Date.now() / 1000}`;
}

/** Entrada para construir un Attachment (defaults espejo de pydantic). */
export interface AttachmentInit {
  name: string;
  uri: string;
  mime_type?: string;
  size_bytes?: number | null;
  metadata?: Record<string, unknown>;
}

/** Referencia a un payload externo adjunto a un mensaje. */
export class Attachment {
  name: string;
  uri: string;
  mime_type: string;
  size_bytes: number | null;
  metadata: Record<string, unknown>;

  constructor(init: AttachmentInit) {
    this.name = init.name;
    this.uri = init.uri;
    this.mime_type = init.mime_type ?? "application/octet-stream";
    this.size_bytes = init.size_bytes ?? null;
    this.metadata = init.metadata ?? {};
  }
}

/** Entrada para construir un CommunicationMessage (defaults espejo de pydantic). */
export interface CommunicationMessageInit {
  message_id?: string;
  channel?: CommunicationChannel;
  sender: string;
  recipient: string;
  body: Message;
  attachments?: Attachment[];
  in_reply_to?: string | null;
  correlation_id?: string | null;
  created_at?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Mensaje universal de comunicación.
 *
 * Intencionalmente NO es subclase del `Message` de core para que la capa de
 * comunicación evolucione independiente; lo compone en `body`.
 */
export class CommunicationMessage {
  message_id: string;
  channel: CommunicationChannel;
  sender: string;
  recipient: string;
  body: Message;
  attachments: Attachment[];
  in_reply_to: string | null;
  correlation_id: string | null;
  created_at: string;
  metadata: Record<string, unknown>;

  constructor(init: CommunicationMessageInit) {
    this.message_id = init.message_id ?? default_message_id();
    this.channel = init.channel ?? "text";
    this.sender = init.sender;
    this.recipient = init.recipient;
    this.body = init.body;
    this.attachments = init.attachments ?? [];
    this.in_reply_to = init.in_reply_to ?? null;
    this.correlation_id = init.correlation_id ?? null;
    this.created_at = init.created_at ?? new Date().toISOString();
    this.metadata = init.metadata ?? {};
  }

  /** Constructor de conveniencia para el canal TEXT por defecto. */
  static text(init: {
    sender: string;
    recipient: string;
    content: string;
    name?: string | null;
    correlation_id?: string | null;
  }): CommunicationMessage {
    return new CommunicationMessage({
      channel: "text",
      sender: init.sender,
      recipient: init.recipient,
      body:
        init.name == null
          ? { role: "user", content: init.content }
          : { role: "user", content: init.content, name: init.name },
      correlation_id: init.correlation_id ?? null,
    });
  }

  /** Render en texto plano del cuerpo del mensaje. */
  to_text(): string {
    return this.body.content;
  }
}
