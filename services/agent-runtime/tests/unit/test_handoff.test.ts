/**
 * Tests unitarios del subpaquete handoff.
 *
 * Espejo Node de `tests/unit/test_handoff.py` (gemelo de AGENTE-GENERAL).
 */

import { describe, expect, it } from "vitest";

import {
  create_handoff_request,
  handoff_deadline_in_seconds,
  handoff_is_expired,
  handoff_is_terminal,
  handoff_response_failure,
  handoff_response_success,
  handoff_with_timeout,
  utc_now,
  type HandoffRequest,
  type HandoffResponse,
} from "../../src/albra_seed/handoff/contract.ts";
import {
  build_evidence,
  HandoffEvidenceChain,
  verify_evidence,
} from "../../src/albra_seed/handoff/evidence.ts";
import { HandoffManager } from "../../src/albra_seed/handoff/manager.ts";
import { AgentRegistry, create_agent_record } from "../../src/albra_seed/handoff/registry.ts";
import { HandoffTimeout } from "../../src/albra_seed/handoff/timeout.ts";

/** Deadline en el pasado (espejo de `utc_now() - timedelta(seconds=1)`). */
function deadline_pasado(): string {
  return new Date(Date.parse(utc_now()) - 1000).toISOString();
}

// -------------------------------------------------------------------
// 1. Forma de HandoffRequest + HandoffResponse
// -------------------------------------------------------------------

describe("Contrato de handoff (request + response)", () => {
  it("HandoffRequest y HandoffResponse con sus invariantes", () => {
    const req = create_handoff_request({
      execution_id: "exec-1",
      requester: "agent-A",
      target: "agent-B",
      objective: "summarise input",
      input: { text: "hello" },
      risk: "low",
    });
    expect(req.execution_id).toBe("exec-1");
    expect(req.requester).toBe("agent-A");
    expect(req.target).toBe("agent-B");
    expect(req.deadline).toBeNull();
    expect(handoff_is_expired(req)).toBe(false);

    handoff_with_timeout(req, 10.0);
    expect(req.deadline).not.toBeNull();
    const seconds = handoff_deadline_in_seconds(req);
    expect(seconds).not.toBeNull();
    expect(seconds!).toBeGreaterThan(0);
    expect(seconds!).toBeLessThanOrEqual(10.0);

    const resp = handoff_response_success("exec-1", {
      result: { summary: "hi" },
      confidence: 0.8,
      responder: "agent-B",
    });
    expect(resp.status).toBe("succeeded");
    expect(handoff_is_terminal(resp)).toBe(true);
    expect(resp.confidence).toBe(0.8);

    const fail = handoff_response_failure("exec-1", { errors: ["bad input"] });
    expect(fail.status).toBe("failed");
    expect(handoff_is_terminal(fail)).toBe(true);
  });
});

// -------------------------------------------------------------------
// 2. HandoffManager inicia y enruta vía AgentRegistry
// -------------------------------------------------------------------

describe("HandoffManager (initiate vía AgentRegistry)", () => {
  it("initiate enruta al handler registrado y registra evidencia", async () => {
    const registry = new AgentRegistry();

    const handler = async (req: HandoffRequest): Promise<HandoffResponse> =>
      handoff_response_success(req.execution_id, {
        result: { doubled: ((req.input["value"] as number | undefined) ?? 0) * 2 },
        confidence: 0.9,
        responder: req.target,
      });

    registry.register(
      create_agent_record({ agent_id: "agent-B", name: "agent-b", handler }),
    );

    const mgr = new HandoffManager(registry);
    const req = create_handoff_request({
      execution_id: "exec-2",
      requester: "agent-A",
      target: "agent-B",
      objective: "double the value",
      input: { value: 21 },
      risk: "low",
    });
    const resp = await mgr.initiate(req);
    expect(resp.status).toBe("succeeded");
    expect(resp.result).toEqual({ doubled: 42 });
    expect(resp.confidence).toBe(0.9);
    // La evidencia quedó anexada a la cadena.
    expect(mgr.evidence_chain.len()).toBe(1);
    expect(mgr.evidence_chain.verify_chain()).toBe(true);
  });

  it("initiate rechaza un target desconocido", async () => {
    const mgr = new HandoffManager();
    const req = create_handoff_request({
      execution_id: "exec-3",
      requester: "agent-A",
      target: "agent-unknown",
      objective: "do thing",
      input: {},
    });
    const resp = await mgr.initiate(req);
    expect(resp.status).toBe("rejected");
    expect(resp.errors.length > 0).toBe(true);
    expect(resp.errors[0]).toContain("not available");
  });
});

// -------------------------------------------------------------------
// 3. HandoffTimeout dispara cuando se excede el deadline
// -------------------------------------------------------------------

describe("HandoffTimeout (deadline)", () => {
  it("dispara timeout cuando el deadline ya venció", () => {
    const req = create_handoff_request({
      execution_id: "exec-4",
      requester: "agent-A",
      target: "agent-B",
      objective: "too slow",
      input: {},
    });
    // Deadline en el pasado.
    req.deadline = deadline_pasado();
    const timeout = new HandoffTimeout(req);

    expect(timeout.is_expired()).toBe(true);
    expect(timeout.remaining_seconds()).toBe(0.0);

    const resp = timeout.fire("deadline exceeded");
    expect(resp.status).toBe("timeout");
    expect(timeout.fired).toBe(true);
    expect(timeout.audit_record).not.toBeNull();
    expect(timeout.audit_record!.message).toBe("deadline exceeded");
  });

  it("initiate rechaza con timeout un request ya vencido", async () => {
    const registry = new AgentRegistry();

    const slow_handler = async (req: HandoffRequest): Promise<HandoffResponse> => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return handoff_response_success(req.execution_id, { result: {} });
    };

    registry.register(
      create_agent_record({ agent_id: "agent-B", name: "b", handler: slow_handler }),
    );
    const mgr = new HandoffManager(registry);
    const req = create_handoff_request({
      execution_id: "exec-5",
      requester: "agent-A",
      target: "agent-B",
      objective: "expired",
      input: {},
    });
    req.deadline = deadline_pasado();
    const resp = await mgr.initiate(req);
    expect(resp.status).toBe("timeout");
    // La cadena de evidencia igualmente registra el outcome del timeout.
    expect(mgr.evidence_chain.len()).toBe(1);
  });
});

// -------------------------------------------------------------------
// 4. HandoffEvidence es tamper-evident
// -------------------------------------------------------------------

describe("HandoffEvidence (tamper-evident)", () => {
  it("detecta la alteración de un registro sellado", () => {
    const req = create_handoff_request({
      execution_id: "exec-6",
      requester: "agent-A",
      target: "agent-B",
      objective: "verify",
      input: { x: 1 },
    });
    const resp = handoff_response_success(req.execution_id, {
      result: { y: 2 },
      confidence: 0.7,
      responder: "agent-B",
    });

    const entry = build_evidence(req, resp);
    expect(verify_evidence(entry)).toBe(true);

    // Alteración: mutar un campo DESPUÉS de sellar -> el hash ya no cuadra.
    entry.response_snapshot = { tampered: true };
    expect(verify_evidence(entry)).toBe(false);
  });

  it("la cadena detecta la alteración de una entrada previa", () => {
    const chain = new HandoffEvidenceChain();

    const req1 = create_handoff_request({
      execution_id: "exec-7",
      requester: "A",
      target: "B",
      objective: "o1",
      input: { i: 1 },
    });
    const resp1 = handoff_response_success(req1.execution_id, { result: { o: 1 } });
    chain.append({ evidence_id: "ev-1", request: req1, response: resp1 });

    const req2 = create_handoff_request({
      execution_id: "exec-8",
      requester: "A",
      target: "B",
      objective: "o2",
      input: { i: 2 },
    });
    const resp2 = handoff_response_success(req2.execution_id, { result: { o: 2 } });
    chain.append({ evidence_id: "ev-2", request: req2, response: resp2 });

    expect(chain.len()).toBe(2);
    expect(chain.verify_chain()).toBe(true);

    // Alterar el snapshot de respuesta de la primera entrada.
    chain.entries()[0].response_snapshot = { hacked: true };
    expect(chain.verify_chain()).toBe(false);
  });
});

// -------------------------------------------------------------------
// 5. HandoffManager.receive despacha al handler receptor
// -------------------------------------------------------------------

describe("HandoffManager (receive)", () => {
  it("receive despacha al handler receptor", async () => {
    const mgr = new HandoffManager();

    const receive_handler = async (req: HandoffRequest): Promise<HandoffResponse> =>
      handoff_response_success(req.execution_id, {
        result: { echo: (req.input["payload"] as string | undefined) ?? null },
      });

    const req = create_handoff_request({
      execution_id: "exec-9",
      requester: "agent-A",
      target: "agent-B",
      objective: "receive",
      input: { payload: "hello" },
    });
    const resp = await mgr.receive(req, receive_handler);
    expect(resp.status).toBe("succeeded");
    expect(resp.result).toEqual({ echo: "hello" });
  });
});
