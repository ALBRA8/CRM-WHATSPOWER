import { describe, expect, it } from "vitest";

import { EvidenceManager, is_fact_eligible } from "../../src/albra_seed/evidence/manager.ts";
import { ProvenanceChain, ProvenanceTracker } from "../../src/albra_seed/provenance/chain.ts";
import { InMemoryProvenanceStore } from "../../src/albra_seed/provenance/store.ts";
import { MemoryProvenance } from "../../src/albra_seed/memory/provenance.ts";
import { MemoryManager } from "../../src/albra_seed/memory/manager.ts";
import { InMemoryMemoryStore } from "../../src/albra_seed/memory/inmemory_store.ts";
import { ContractViolationError } from "../../src/albra_seed/core/errors.ts";

describe("EvidenceManager — disciplina FACT/UNKNOWN", () => {
  it("FACT exige confidence >= 0.9 y source_type verificable", () => {
    expect(is_fact_eligible({ source_type: "tool", confidence: 0.95 })).toBe(true);
    expect(is_fact_eligible({ source_type: "tool", confidence: 0.5 })).toBe(false);
    expect(is_fact_eligible({ source_type: "reasoning", confidence: 0.99 })).toBe(false);
    expect(is_fact_eligible({ source_type: "external", confidence: 1 })).toBe(true);
    expect(is_fact_eligible({ source_type: "verified_provider", confidence: 0.9 })).toBe(true);
  });

  it("promote_to_fact acepta evidencia elegible", () => {
    const manager = new EvidenceManager();
    const evidence = manager.record({ source_type: "tool", confidence: 0.95, content: "x=1" });
    const promoted = manager.promote_to_fact(evidence.id);
    expect(promoted.type).toBe("FACT");
  });

  it("UNKNOWN NUNCA se promueve a FACT (invariante)", () => {
    const manager = new EvidenceManager();
    const evidence = manager.record({ type: "UNKNOWN", source_type: "unknown", confidence: 1, content: "?" });
    expect(() => manager.promote_to_fact(evidence.id)).toThrow(ContractViolationError);
  });

  it("promoción con confianza baja o fuente razonable se rechaza", () => {
    const manager = new EvidenceManager();
    const low = manager.record({ source_type: "tool", confidence: 0.8, content: "x" });
    expect(() => manager.promote_to_fact(low.id)).toThrow(ContractViolationError);
    const bad_source = manager.record({ source_type: "user", confidence: 1, content: "y" });
    expect(() => manager.promote_to_fact(bad_source.id)).toThrow(ContractViolationError);
  });
});

describe("ProvenanceChain", () => {
  it("append secuencial y verificación de continuidad", () => {
    const chain = new ProvenanceChain();
    chain.append({ actor: "a", action: "x" });
    chain.append({ actor: "b", action: "y" });
    expect(chain.verify()).toEqual({ valid: true, broken_at: null });
    expect(chain.steps.map((s) => s.seq)).toEqual([1, 2]);
  });

  it("ProvenanceTracker guarda y recupera cadenas", () => {
    const tracker = new ProvenanceTracker();
    const id = tracker.start();
    tracker.track(id, { actor: "agent", action: "memory.write", resource: "rec1" });
    const chain = tracker.get(id);
    expect(chain?.steps.length).toBe(1);
  });

  it("InMemoryProvenanceStore guarda y lista", async () => {
    const store = new InMemoryProvenanceStore();
    const chain = new ProvenanceChain();
    chain.append({ actor: "a", action: "x" });
    await store.save(chain);
    const loaded = await store.load(chain.id);
    expect(loaded?.steps.length).toBe(1);
  });
});

describe("MemoryProvenance — regla FACT unificada (BLOQ-MEM)", () => {
  it("solo evidencia elegible produce is_fact=true", async () => {
    const memory = new MemoryManager(new InMemoryMemoryStore());
    const fact = await memory.write(
      {
        org_id: "org_a",
        agent_id: "agent",
        domain: "dominio",
        user_id: "u",
        context_id: "c",
        content: "dato verificable",
      },
      { evidence: { source_type: "tool", confidence: 0.95 } },
    );
    expect(fact.is_fact).toBe(true);

    const not_fact = await memory.write({
      org_id: "org_a",
      agent_id: "agent",
      domain: "dominio",
      user_id: "u",
      context_id: "c",
      content: "inferencia",
    });
    expect(not_fact.is_fact).toBe(false);

    const unknown_evidence = await memory.write(
      {
        org_id: "org_a",
        agent_id: "agent",
        domain: "dominio",
        user_id: "u",
        context_id: "c",
        content: "desconocido",
      },
      { evidence: { source_type: "unknown", confidence: 1 } },
    );
    expect(unknown_evidence.is_fact).toBe(false);
  });

  it("assert_fact verifica is_fact + confidence + source_type", () => {
    const memory = new MemoryManager(new InMemoryMemoryStore());
    void memory;
    const ok = {
      id: "1", org_id: "", agent_id: "a", domain: "d", user_id: "u", context_id: "c",
      content: "x", metadata: { source_type: "tool" }, is_fact: true, confidence: 0.95,
      provenance: [], created_at: new Date().toISOString(),
    };
    MemoryProvenance.assert_fact(ok);
    const bad = { ...ok, confidence: 0.5 };
    expect(() => MemoryProvenance.assert_fact(bad)).toThrow(ContractViolationError);
  });
});
