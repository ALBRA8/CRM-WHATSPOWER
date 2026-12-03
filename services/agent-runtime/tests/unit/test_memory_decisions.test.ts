import { describe, expect, it } from "vitest";

import { InMemoryMemoryStore } from "../../src/albra_seed/memory/inmemory_store.ts";
import { DecisionMemory } from "../../src/albra_seed/memory/decision_store.ts";
import {
  decision_from_memory_record,
  decision_to_memory_record,
  new_decision_record,
  MEMORY_TYPE_DECISION,
} from "../../src/albra_seed/memory/decisions.ts";
import { ConsolidationPolicy } from "../../src/albra_seed/memory/consolidation.ts";
import { ProvenanceTracker } from "../../src/albra_seed/provenance/chain.ts";
import type { MemoryRecord } from "../../src/albra_seed/core/types.ts";

function sample_decision(overrides: Record<string, unknown> = {}) {
  return new_decision_record({
    org_id: "org_a",
    agent_id: "agent_1",
    objective: "elegir canal de entrega",
    options_considered: [{ canal: "a" }, { canal: "b" }],
    decision_taken: "canal_a",
    reasoning: "menor latencia observada",
    confidence: 0.8,
    ...overrides,
  });
}

describe("DecisionRecord", () => {
  it("round-trip memoria ⇄ decisión conservando id", () => {
    const d = sample_decision();
    const rec = decision_to_memory_record(d, "dominio");
    expect(rec.id).toBe(d.decision_id);
    expect(rec.org_id).toBe("org_a");
    expect(rec.metadata["memory_type"]).toBe(MEMORY_TYPE_DECISION);
    const back = decision_from_memory_record(rec);
    expect(back.decision_id).toBe(d.decision_id);
    expect(back.decision_taken).toBe("canal_a");
    expect(back.options_considered.length).toBe(2);
    expect(back.confidence).toBeCloseTo(0.8);
  });

  it("una decisión jamás nace como FACT", () => {
    const rec = decision_to_memory_record(sample_decision({ confidence: 0.99 }));
    expect(rec.is_fact).toBe(false);
  });

  it("from_memory_record rechaza registros que no son DECISION", () => {
    const rec: MemoryRecord = {
      id: "x",
      org_id: "o",
      agent_id: "a",
      domain: "d",
      user_id: "",
      context_id: "",
      content: "texto",
      metadata: {},
      is_fact: false,
      confidence: 0.5,
      provenance: [],
      created_at: new Date().toISOString(),
    };
    expect(() => decision_from_memory_record(rec)).toThrow(TypeError);
  });
});

describe("DecisionMemory (T9)", () => {
  it("graba, lee y lista decisiones acotadas por org", async () => {
    const store = new InMemoryMemoryStore();
    const dm = new DecisionMemory(store);
    const id = await dm.record_decision(sample_decision(), { domain: "default" });
    expect(id).toBe((await dm.get_decision(id, "org_a"))?.decision_id);

    // otra org: jamás ve la decisión (aislamiento T9)
    expect(await dm.get_decision(id, "org_b")).toBeNull();
    expect(await dm.get_decision("fantasma", "org_a")).toBeNull();

    await dm.record_decision(sample_decision(), { domain: "default" });
    const list = await dm.list_decisions({ org_id: "org_a", agent_id: "agent_1" });
    expect(list.length).toBe(2);
  });

  it("link_outcome adjunta outcome + feedback_ids sin duplicados y sube revisión", async () => {
    const store = new InMemoryMemoryStore();
    const dm = new DecisionMemory(store);
    const id = await dm.record_decision(sample_decision());
    expect(await dm.link_outcome(id, "org_a", "failed", ["fb_1", "fb_1", "fb_2"])).toBe(true);
    const d = (await dm.get_decision(id, "org_a"))!;
    expect(d.outcome).toBe("failed");
    expect(d.feedback_ids).toEqual(["fb_1", "fb_2"]);

    // outcome en org equivocada: no aplica
    expect(await dm.link_outcome(id, "org_b", "ok")).toBe(false);
    expect(await dm.link_outcome("fantasma", "org_a", "ok")).toBe(false);
  });

  it("provenance tracker best-effort registra la decisión", async () => {
    const tracker = new ProvenanceTracker();
    const dm = new DecisionMemory(new InMemoryMemoryStore(), { tracker });
    await dm.record_decision(sample_decision());
    expect(tracker.list().length).toBe(1);
  });
});

describe("ConsolidationPolicy", () => {
  function episodic(confidence: number, meta: Record<string, unknown> = {}): MemoryRecord {
    return {
      id: "r1",
      org_id: "o",
      agent_id: "a",
      domain: "d",
      user_id: "",
      context_id: "",
      content: "contenido",
      metadata: { ...meta },
      is_fact: false,
      confidence,
      provenance: [],
      created_at: new Date().toISOString(),
    };
  }

  it("promueve episodic→semantic cuando la confianza alcanza el umbral", () => {
    const policy = new ConsolidationPolicy({ confidence_threshold: 0.7 });
    const rec = episodic(0.8);
    const res = policy.consolidate(rec);
    expect(res.promoted).toBe(true);
    expect(res.new_type).toBe("semantic");
    expect(rec.metadata["memory_type"]).toBe("semantic");
    expect(rec.is_fact).toBe(false); // jamás auto-promueve a FACT
    expect((rec.metadata["revision"] as number)).toBe(2);
  });

  it("no promueve bajo umbral o si no es episodic", () => {
    const policy = new ConsolidationPolicy({ confidence_threshold: 0.7 });
    expect(policy.consolidate(episodic(0.5)).promoted).toBe(false);
    const semantic = episodic(0.9, { memory_type: "semantic" });
    expect(policy.consolidate(semantic).promoted).toBe(false);
  });

  it("require_evidence exige evidence_ids en metadata", () => {
    const policy = new ConsolidationPolicy({ require_evidence: true });
    expect(policy.consolidate(episodic(0.9)).promoted).toBe(false);
    expect(policy.consolidate(episodic(0.9, { evidence_ids: ["ev_1"] })).promoted).toBe(true);
  });

  it("can_promote_to_fact es una compuerta dura siempre falsa", () => {
    const policy = new ConsolidationPolicy();
    expect(policy.can_promote_to_fact(episodic(0.99))).toBe(false);
  });

  it("umbral fuera de rango rechazado en construcción", () => {
    expect(() => new ConsolidationPolicy({ confidence_threshold: 1.5 })).toThrow();
    expect(() => new ConsolidationPolicy({ min_access_count: -1 })).toThrow();
  });

  it("min_access_count respeta access_count en metadata", () => {
    const policy = new ConsolidationPolicy({ min_access_count: 3 });
    expect(policy.consolidate(episodic(0.9)).promoted).toBe(false);
    expect(policy.consolidate(episodic(0.9, { access_count: 2 })).promoted).toBe(false);
    expect(policy.consolidate(episodic(0.9, { access_count: 3 })).promoted).toBe(true);
  });
});
