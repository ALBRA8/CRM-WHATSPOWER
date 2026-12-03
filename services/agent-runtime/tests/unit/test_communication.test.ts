/**
 * Espejo de tests/unit/test_communication.py — subpaquete communication.
 */

import { describe, expect, it } from "vitest";

import { Attachment, CommunicationMessage } from "../../src/albra_seed/communication/message.ts";
import { ChannelAdapter, TextChannelAdapter } from "../../src/albra_seed/communication/adapter.ts";
import { ChannelRegistry } from "../../src/albra_seed/communication/registry.ts";
import { CommunicationRouter } from "../../src/albra_seed/communication/router.ts";
import type { RouteResult } from "../../src/albra_seed/communication/router.ts";
import type { CommunicationChannel } from "../../src/albra_seed/core/types.ts";

function msg(channel: CommunicationChannel = "text", content = "hello"): CommunicationMessage {
  return new CommunicationMessage({
    channel,
    sender: "A",
    recipient: "B",
    body: { role: "assistant", content },
  });
}

describe("communication (espejo de test_communication.py)", () => {
  // -------------------------------------------------------------------
  // 1. El router enruta mensajes de texto vía el adaptador TEXT por defecto
  // -------------------------------------------------------------------

  it("el router enruta texto por el adaptador TEXT por defecto", async () => {
    const router = new CommunicationRouter();
    const message = CommunicationMessage.text({
      sender: "agent-A",
      recipient: "agent-B",
      content: "ping",
    });
    const result: RouteResult = await router.route(message);
    expect(result.channel).toBe("text");
    expect(result.adapter_name).toBe("text");
    expect(result.sent).toBe(true);
    expect(router.text_adapter.sent_messages()[0]?.body.content).toBe("ping");
  });

  // -------------------------------------------------------------------
  // 2. TextChannelAdapter está siempre disponible por defecto
  // -------------------------------------------------------------------

  it("TextChannelAdapter por defecto: send/receive/drain/health", async () => {
    const adapter = new TextChannelAdapter();
    expect(adapter.channel).toBe("text");
    expect(adapter.name).toBe("text");
    expect(adapter.available).toBe(true);

    const message = CommunicationMessage.text({ sender: "alice", recipient: "bob", content: "hello" });
    expect(await adapter.send(message)).toBe(true);

    const inbound = CommunicationMessage.text({ sender: "bob", recipient: "alice", content: "hi" });
    await adapter.inject_inbound(inbound);

    // El mensaje inyectado queda disponible para que receive() lo drene.
    const received = await adapter.receive();
    expect(received).toHaveLength(1);
    expect(received[0]?.body.content).toBe("hi");
    // Semántica de drenaje: el segundo receive() vuelve vacío.
    expect(await adapter.receive()).toEqual([]);

    // Un adaptador no disponible se niega a enviar.
    adapter.set_available(false);
    expect(await adapter.send(message)).toBe(false);
    expect(await adapter.health()).toBe(false);
  });

  // -------------------------------------------------------------------
  // 3. ChannelRegistry registra + resuelve adaptadores
  // -------------------------------------------------------------------

  it("ChannelRegistry registra y resuelve adaptadores", () => {
    const registry = new ChannelRegistry();
    const text = new TextChannelAdapter();
    registry.register(text);
    expect(registry.size).toBe(1);

    // Resolución por canal.
    expect(registry.get("text" as CommunicationChannel)).toBe(text);
    // Resolución por nombre.
    expect(registry.get("text")).toBe(text);

    expect(registry.is_available("text")).toBe(true);
    expect(registry.list_channels()).toEqual(["text"]);
    expect(registry.unregister("text")).toBe(true);
    expect(registry.get("text")).toBeNull();
  });

  // -------------------------------------------------------------------
  // Extra: el router rechaza un canal desconocido
  // -------------------------------------------------------------------

  it("el router rechaza un canal sin adaptador registrado", async () => {
    const router = new CommunicationRouter();
    const result = await router.route(msg("voice", "audio"));
    expect(result.sent).toBe(false);
    expect(result.adapter_name).toBe("");
    expect(result.error ?? "").toContain("no adapter registered");
  });

  // -------------------------------------------------------------------
  // Extra: el router jamás permite desregistrar el adaptador TEXT
  // -------------------------------------------------------------------

  it("el adaptador TEXT del router está protegido", async () => {
    const router = new CommunicationRouter();
    expect(router.unregister_adapter("text")).toBe(false);
    expect(router.registry.get("text")).not.toBeNull();
  });

  // -------------------------------------------------------------------
  // Extra: el router enruta hacia un adaptador personalizado
  // -------------------------------------------------------------------

  class StubDocumentAdapter extends ChannelAdapter {
    readonly channel: CommunicationChannel = "document";
    readonly name = "document";
    readonly sent: CommunicationMessage[] = [];

    constructor() {
      super({ available: true });
    }

    async send(message: CommunicationMessage): Promise<boolean> {
      this.sent.push(message);
      return true;
    }

    async receive(): Promise<CommunicationMessage[]> {
      return [];
    }

    async health(): Promise<boolean> {
      return this.available;
    }
  }

  it("el router enruta hacia un adaptador personalizado", async () => {
    const router = new CommunicationRouter();
    const stub = new StubDocumentAdapter();
    router.register_adapter(stub);
    const message = msg("document", "doc");
    const result = await router.route(message);
    expect(result.sent).toBe(true);
    expect(result.adapter_name).toBe("document");
    expect(stub.sent[0]).toBe(message);
  });

  it("roundtrip de Attachment en un mensaje", () => {
    const attachment = new Attachment({
      name: "file.txt",
      uri: "file:///tmp/file.txt",
      mime_type: "text/plain",
    });
    expect(attachment.name).toBe("file.txt");
    const message = new CommunicationMessage({
      sender: "A",
      recipient: "B",
      body: { role: "user", content: "see attached" },
      attachments: [attachment],
    });
    expect(message.attachments[0]?.uri).toBe("file:///tmp/file.txt");
  });
});
