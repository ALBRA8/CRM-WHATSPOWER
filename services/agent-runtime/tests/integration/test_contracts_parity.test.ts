/**
 * Paridad de contratos: `albra_specialization/crm/contracts.ts` (zod ^3.25.0,
 * aislado dentro de agent-runtime) ↔ `packages/contracts/src/dispatch.ts`
 * (zod ^4.6.7 del CRM).
 *
 * El espejo campo por campo es el contrato vivo con el CRM (CONTRATOS_
 * INTEGRACION §4): si un lado cambia y el otro no, esta prueba ROMPE —
 * mismo payload aceptado/rechazado, misma forma parseada, mismas claves.
 *
 * Nota de aislamiento: contracts.ts NO importa `@whatspower/contracts`
 * (así el runtime no arrastra zod v4); esta prueba es el ÚNICO lugar donde
 * los dos mundos se comparan, cada esquema con su propia instancia de zod.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod"; // zod ^3.25.0 (agent-runtime)

import { ConversationTurnReceivedSchema, DispatchAckSchema } from "../../src/albra_specialization/crm/contracts.ts";
// Esquema del CRM (zod ^4.6.7 — resuelto desde packages/contracts).
import { CONVERSATION_TURN_RECEIVED, DISPATCH_ACK } from "../../../../packages/contracts/src/dispatch.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTRACTS_TS = path.resolve(HERE, "../../src/albra_specialization/crm/contracts.ts");

function valid_event(): Record<string, unknown> {
  return {
    event: "conversation.turn.received",
    event_id: "evt-parity-1",
    conversation: { id: "conv-1", channel: "whatsapp", test: false },
    contact: { id: "c-1", identity: "573001112233", name: "Camila", stage: "nuevo", aiPaused: false },
    organization: {
      id: "org_1",
      agentId: "org:org_1",
      timezone: "America/Bogota",
      locale: "es-CO",
    },
    messageIds: ["msg-1"],
    turn: { text: "Hola", media: [], sinceLastReplyMs: 1000 },
    capabilities: { booking: true, stageMoves: ["agendado"], windowOpenUntil: "2026-01-01T00:00:00.000Z" },
  };
}

const BROKEN_CASES: { name: string; patch: (e: Record<string, unknown>) => Record<string, unknown> }[] = [
  { name: "evento desconocido", patch: (e) => ({ ...e, event: "evento.inventado" }) },
  { name: "event_id vacío", patch: (e) => ({ ...e, event_id: "" }) },
  { name: "canal fuera del catálogo", patch: (e) => ({ ...e, conversation: { ...(e.conversation as object), channel: "sms" } }) },
  { name: "conversation.test no booleano", patch: (e) => ({ ...e, conversation: { ...(e.conversation as object), test: "no" } }) },
  { name: "organization.id ausente", patch: (e) => ({ ...e, organization: { ...(e.organization as object), id: undefined } as unknown }) },
  { name: "agentId sin formato org:", patch: (e) => ({ ...e, organization: { ...(e.organization as object), agentId: "agente-sin-formato" } }) },
  { name: "messageIds vacío", patch: (e) => ({ ...e, messageIds: [] }) },
  { name: "sinceLastReplyMs negativo", patch: (e) => ({ ...e, turn: { ...(e.turn as object), sinceLastReplyMs: -5 } }) },
  { name: "windowOpenUntil no datetime", patch: (e) => ({ ...e, capabilities: { ...(e.capabilities as object), windowOpenUntil: "mañana" } }) },
];

describe("Paridad de contratos: crm/contracts.ts ↔ packages/contracts dispatch.ts", () => {
  it("contracts.ts NO importa @whatspower/contracts (aislamiento zod v3 vs v4)", () => {
    const source = readFileSync(CONTRACTS_TS, "utf8");
    expect(source).not.toMatch(/@whatspower\/contracts/);
    // y sí su zod local v3
    expect(source).toMatch(/from "zod"/);
    const runtime_zod = z.string().safeParse("ok");
    expect(runtime_zod.success).toBe(true);
  });

  it("claves de primer nivel idénticas en ambos esquemas ( ConversationTurnReceived)", () => {
    const v3_keys = Object.keys(ConversationTurnReceivedSchema.shape).sort();
    const v4_keys = Object.keys(CONVERSATION_TURN_RECEIVED.shape).sort();
    expect(v3_keys).toEqual(v4_keys);
    expect(v3_keys).toEqual(
      ["capabilities", "contact", "conversation", "event", "event_id", "messageIds", "organization", "signature", "turn"],
    );
  });

  it("payload válido: aceptado por AMBOS y forma parseada idéntica", () => {
    const event = valid_event();
    const a = ConversationTurnReceivedSchema.parse(event);
    const b = CONVERSATION_TURN_RECEIVED.parse(event);
    // Los defaults de `turn.text/media` aplican igual en ambos lados.
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.turn.text).toBe("Hola");
    expect(a.turn.media).toEqual([]);
  });

  it("payload válido SIN campos con default: ambos aplican los mismos defaults", () => {
    const event = valid_event();
    delete (event.turn as Record<string, unknown>).text;
    delete (event.turn as Record<string, unknown>).media;
    const a = ConversationTurnReceivedSchema.parse(event);
    const b = CONVERSATION_TURN_RECEIVED.parse(event);
    expect(a.turn.text).toBe("");
    expect(b.turn.text).toBe("");
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("payloads rotos: rechazados por AMBOS esquemas (9 casos congelados)", () => {
    for (const broken of BROKEN_CASES) {
      const event = broken.patch(valid_event());
      const a = ConversationTurnReceivedSchema.safeParse(event);
      const b = CONVERSATION_TURN_RECEIVED.safeParse(event);
      expect(a.success, `${broken.name}: v3 aceptó lo que debía rechazar`).toBe(false);
      expect(b.success, `${broken.name}: v4 aceptó lo que debía rechazar`).toBe(false);
    }
  });

  it("campos extra del CRM se IGNORAN en ambos (postura pydantic extra=ignore)", () => {
    const event = { ...valid_event(), campoFuturoDelCrm: { anidado: true } };
    const a = ConversationTurnReceivedSchema.safeParse(event);
    const b = CONVERSATION_TURN_RECEIVED.safeParse(event);
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
    expect((a.data as Record<string, unknown>)["campoFuturoDelCrm"]).toBeUndefined();
  });

  it("DISPATCH_ACK: mismo ACK aceptado por ambos (accepted + event_id + approvalRequired)", () => {
    const ack = { accepted: true, event_id: "evt-1", approvalRequired: false };
    const a = DispatchAckSchema.safeParse(ack);
    const b = DISPATCH_ACK.safeParse(ack);
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
    // ACK del puente real (con execution_id opcional) también pasa en ambos.
    const rich = { ...ack, execution_id: "exec-1", replay: false };
    expect(DispatchAckSchema.safeParse(rich).success).toBe(true);
    expect(DISPATCH_ACK.safeParse(rich).success).toBe(true);
    // accepted NO puede ser false en el contrato del CRM (z.literal(true)).
    expect(DispatchAckSchema.safeParse({ ...ack, accepted: false }).success).toBe(false);
    expect(DISPATCH_ACK.safeParse({ ...ack, accepted: false }).success).toBe(false);
  });
});
