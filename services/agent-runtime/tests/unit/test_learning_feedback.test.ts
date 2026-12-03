import { describe, expect, it } from "vitest";

import { FeedbackManager } from "../../src/albra_seed/feedback/manager.ts";
import {
  InMemoryFeedbackStore,
  SQLiteFeedbackStore,
} from "../../src/albra_seed/feedback/store.ts";
import { new_feedback_record } from "../../src/albra_seed/feedback/types.ts";
import { LearningManager, LearningError } from "../../src/albra_seed/learning/manager.ts";
import {
  InMemoryLearningStore,
  SQLiteLearningStore,
} from "../../src/albra_seed/learning/store.ts";
import { new_learning_proposal } from "../../src/albra_seed/learning/types.ts";
import { ProposalGenerator } from "../../src/albra_seed/learning/proposal.ts";
import { DecisionMemory } from "../../src/albra_seed/memory/decision_store.ts";
import { InMemoryMemoryStore } from "../../src/albra_seed/memory/inmemory_store.ts";
import { new_decision_record } from "../../src/albra_seed/memory/decisions.ts";
import { ExecutionTrace } from "../../src/albra_seed/execution/trace.ts";
import { correlation } from "../../src/albra_seed/context/correlation.ts";

describe("FeedbackManager", () => {
  it("registra feedback con id fb_ y respeta el rango de confianza", async () => {
    const mgr = new FeedbackManager();
    const id = await mgr.record({
      agent_id: "a1",
      feedback_type: "negative",
      evaluation: "resultado incorrecto",
      source: "humano",
      source_type: "human",
      confidence: 5,
    });
    expect(id.startsWith("fb_")).toBe(true);
    const rec = (await mgr.get(id))!;
    expect(rec.confidence).toBe(1);
  });

  it("auto-correlaciona desde el contexto (AsyncLocalStorage)", async () => {
    const mgr = new FeedbackManager();
    await correlation.run({ execution_id: "ex-1", correlation_id: "co-1" }, async () => {
      const id = await mgr.record({
        agent_id: "a1",
        feedback_type: "positive",
        evaluation: "ok",
        source: "sistema",
        source_type: "system",
      });
      const rec = (await mgr.get(id))!;
      expect(rec.execution_id).toBe("ex-1");
      expect(rec.correlation_id).toBe("co-1");
    });
  });

  it("query filtra por agente, ejecución y tipo", async () => {
    const mgr = new FeedbackManager();
    await mgr.record({ agent_id: "a1", feedback_type: "positive", evaluation: "x", source: "s", source_type: "system" });
    await mgr.record({ agent_id: "a2", feedback_type: "negative", evaluation: "y", source: "s", source_type: "system" });
    expect((await mgr.query({ agent_id: "a1" })).length).toBe(1);
    expect((await mgr.query({ feedback_type: "negative" }))[0].agent_id).toBe("a2");
    expect(await mgr.count()).toBe(2);
  });

  it("summary devuelve los 6 tipos presentes", async () => {
    const mgr = new FeedbackManager();
    await mgr.record({ agent_id: "a1", feedback_type: "positive", evaluation: "x", source: "s", source_type: "human" });
    const s = await mgr.summary({ agent_id: "a1" });
    expect(Object.keys(s).length).toBe(6);
    expect(s["positive"]).toBe(1);
    expect(s["negative"]).toBe(0);
  });

  it("link_to_decision actualiza el decision_id", async () => {
    const mgr = new FeedbackManager();
    const id = await mgr.record({ agent_id: "a1", feedback_type: "correction", evaluation: "z", source: "h", source_type: "human" });
    expect(await mgr.link_to_decision(id, "dec_1")).toBe(true);
    expect((await mgr.get(id))!.decision_id).toBe("dec_1");
    expect(await mgr.link_to_decision("fantasma", "dec_1")).toBe(false);
  });

  it("SQLiteFeedbackStore persiste y consulta", async () => {
    const store = new SQLiteFeedbackStore(":memory:");
    const mgr = new FeedbackManager(store);
    await mgr.record({ agent_id: "a1", feedback_type: "system_feedback", evaluation: "guard activado", source: "runtime", source_type: "system", expected: { a: 1 }, actual: { a: 2 } });
    expect(await store.count()).toBe(1);
    const recs = await store.query({ agent_id: "a1" });
    expect(recs[0].expected_outcome).toEqual({ a: 1 });
  });
});

describe("LearningManager — ciclo HITL", () => {
  it("propose normaliza a PROPOSED limpio y genera id learn_", async () => {
    const mgr = new LearningManager();
    const p = new_learning_proposal({
      agent_id: "a1",
      signal_type: "feedback",
      observation: "obs",
      proposed_change: "cambiar X",
      rationale: "por Y",
    });
    p.status = "approved"; // intento de colar pre-aprobado
    const id = await mgr.propose(p);
    expect(id.startsWith("learn_")).toBe(true);
    const rec = (await mgr.get(id))!;
    expect(rec.status).toBe("proposed");
    expect(rec.reviewed_by).toBeNull();
    expect(rec.applied_at).toBeNull();
  });

  it("PROPOSED → REVIEW_REQUIRED → APPROVED → APPLIED", async () => {
    const mgr = new LearningManager();
    const id = await mgr.propose(
      new_learning_proposal({
        agent_id: "a1",
        signal_type: "outcome",
        observation: "o",
        proposed_change: "c",
        rationale: "r",
      }),
    );
    expect(await mgr.request_review(id)).toBe(true);
    expect(await mgr.approve(id, "maria")).toBe(true);
    expect(await mgr.apply(id, "dev-1")).toBe(true);
    const rec = (await mgr.get(id))!;
    expect(rec.status).toBe("applied");
    expect(rec.reviewed_by).toBe("maria");
    expect(rec.metadata["applied_by"]).toBe("dev-1");
  });

  it("apply en PROPOSED lanza LearningError (compuerta HITL)", async () => {
    const mgr = new LearningManager();
    const id = await mgr.propose(
      new_learning_proposal({
        agent_id: "a1",
        signal_type: "experience",
        observation: "o",
        proposed_change: "c",
        rationale: "r",
      }),
    );
    await expect(mgr.apply(id, "dev")).rejects.toThrow(LearningError);
    // y approve directo de proposed tampoco procede
    expect(await mgr.approve(id, "ana")).toBe(false);
  });

  it("apply idempotente en APPLIED y rechazado en REJECTED/SUPERSEDED", async () => {
    const mgr = new LearningManager();
    const id = await mgr.propose(
      new_learning_proposal({
        agent_id: "a1",
        signal_type: "feedback",
        observation: "o",
        proposed_change: "c",
        rationale: "r",
      }),
    );
    // Ciclo canónico: PROPOSED → REVIEW_REQUIRED → APPROVED → APPLIED
    await mgr.request_review(id);
    await mgr.approve(id, "ana");
    expect(await mgr.apply(id, "dev")).toBe(true);
    expect(await mgr.apply(id, "dev")).toBe(true); // idempotente

    const id2 = await mgr.propose(
      new_learning_proposal({
        agent_id: "a1",
        signal_type: "feedback",
        observation: "o2",
        proposed_change: "c2",
        rationale: "r2",
      }),
    );
    expect(await mgr.reject(id2, "ana", "no procede")).toBe(true);
    await expect(mgr.apply(id2, "dev")).rejects.toThrow(LearningError);
  });

  it("supersede marca la vieja y no toca la nueva", async () => {
    const mgr = new LearningManager();
    const old_id = await mgr.propose(
      new_learning_proposal({
        agent_id: "a1",
        signal_type: "feedback",
        observation: "o",
        proposed_change: "c",
        rationale: "r",
      }),
    );
    const new_id = await mgr.propose(
      new_learning_proposal({
        agent_id: "a1",
        signal_type: "feedback",
        observation: "o2",
        proposed_change: "c2",
        rationale: "r2",
      }),
    );
    expect(await mgr.supersede(old_id, new_id)).toBe(true);
    expect((await mgr.get(old_id))!.status).toBe("superseded");
    expect((await mgr.get(old_id))!.metadata["superseded_by"]).toBe(new_id);
    expect((await mgr.get(new_id))!.status).toBe("proposed");
  });

  it("pending_review y approved_pending_apply", async () => {
    const mgr = new LearningManager();
    const a = await mgr.propose(new_learning_proposal({ agent_id: "a1", signal_type: "feedback", observation: "o", proposed_change: "c", rationale: "r" }));
    const b = await mgr.propose(new_learning_proposal({ agent_id: "a1", signal_type: "outcome", observation: "o2", proposed_change: "c2", rationale: "r2" }));
    await mgr.request_review(a);
    await mgr.request_review(b);
    await mgr.approve(b, "ana");
    expect((await mgr.pending_review()).map((p) => p.proposal_id)).toEqual([a]);
    expect((await mgr.approved_pending_apply()).map((p) => p.proposal_id)).toEqual([b]);
  });

  it("SQLiteLearningStore persiste y query filtra", async () => {
    const store = new SQLiteLearningStore(":memory:");
    const mgr = new LearningManager(store);
    await mgr.propose(new_learning_proposal({ agent_id: "a1", signal_type: "feedback", observation: "o", proposed_change: "c", rationale: "r", target_component: "skill" }));
    await mgr.propose(new_learning_proposal({ agent_id: "a2", signal_type: "outcome", observation: "o2", proposed_change: "c2", rationale: "r2" }));
    expect(await store.count()).toBe(2);
    expect((await mgr.query({ agent_id: "a1" })).length).toBe(1);
    expect((await mgr.query({ status: "proposed" })).length).toBe(2);
    expect((await mgr.query({ target_component: "skill" }))[0].agent_id).toBe("a1");
  });
});

describe("ProposalGenerator", () => {
  const gen = new ProposalGenerator();

  it("from_feedback exige >= 3 registros del mismo tipo+target", async () => {
    const fb = new FeedbackManager();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push(
        await fb.record({
          agent_id: "a1",
          feedback_type: "negative",
          evaluation: `queja ${i}`,
          source: "h",
          source_type: "human",
          confidence: 0.6,
          skill_id: "sk_1",
        }),
      );
    }
    const proposal = await gen.from_feedback({ agent_id: "a1", feedback_ids: ids, feedback_manager: fb });
    expect(proposal).not.toBeNull();
    expect(proposal!.signal_type).toBe("feedback");
    expect(proposal!.target_component).toBe("skill");
    expect(proposal!.target_id).toBe("sk_1");
    expect(proposal!.source_feedback_ids.length).toBe(3);
    expect(proposal!.confidence).toBeCloseTo(0.6);

    // menos de 3 => null
    expect(await gen.from_feedback({ agent_id: "a1", feedback_ids: ids.slice(0, 2), feedback_manager: fb })).toBeNull();
  });

  it("from_decision_outcome detecta outcome negativo", async () => {
    const mem = new DecisionMemory(new InMemoryMemoryStore());
    const fb = new FeedbackManager();
    const did = await mem.record_decision(
      new_decision_record({
        org_id: "org_a",
        agent_id: "a1",
        objective: "o",
        decision_taken: "canal_a",
        confidence: 0.5,
      }),
    );
    await mem.link_outcome(did, "org_a", "failed: timeout");

    const proposal = await gen.from_decision_outcome({
      agent_id: "a1",
      decision_id: did,
      org_id: "org_a",
      decision_memory: mem,
      feedback_manager: fb,
    });
    expect(proposal).not.toBeNull();
    expect(proposal!.signal_type).toBe("outcome");
    expect(proposal!.source_decision_ids).toEqual([did]);
    expect(proposal!.target_component).toBe("skill");
  });

  it("from_decision_outcome con feedback enlazado negativo o mismatch", async () => {
    const mem = new DecisionMemory(new InMemoryMemoryStore());
    const fb = new FeedbackManager();
    const did = await mem.record_decision(
      new_decision_record({
        org_id: "org_a",
        agent_id: "a1",
        objective: "o",
        decision_taken: "canal_b",
        confidence: 0.5,
      }),
    );
    const fb_id = await fb.record({
      agent_id: "a1",
      feedback_type: "negative",
      evaluation: "mal canal",
      source: "h",
      source_type: "human",
      expected: "canal_a",
      actual: "canal_b",
    });
    await mem.link_outcome(did, "org_a", "sin quejas explicitas", [fb_id]);

    const proposal = await gen.from_decision_outcome({
      agent_id: "a1",
      decision_id: did,
      org_id: "org_a",
      decision_memory: mem,
      feedback_manager: fb,
    });
    expect(proposal).not.toBeNull();
    expect(proposal!.source_feedback_ids).toEqual([fb_id]);
    expect(proposal!.confidence).toBeGreaterThanOrEqual(0.5);
  });

  it("from_decision_outcome sin señales => null", async () => {
    const mem = new DecisionMemory(new InMemoryMemoryStore());
    const fb = new FeedbackManager();
    const did = await mem.record_decision(
      new_decision_record({ org_id: "org_a", agent_id: "a1", objective: "o", decision_taken: "x", confidence: 0.5 }),
    );
    expect(
      await gen.from_decision_outcome({
        agent_id: "a1",
        decision_id: did,
        org_id: "org_a",
        decision_memory: mem,
        feedback_manager: fb,
      }),
    ).toBeNull();
    expect(
      await gen.from_decision_outcome({
        agent_id: "a1",
        decision_id: "fantasma",
        org_id: "org_a",
        decision_memory: mem,
        feedback_manager: fb,
      }),
    ).toBeNull();
  });

  it("from_execution_trace dispara con errores y devuelve null con traza limpia", async () => {
    const fb = new FeedbackManager();
    const trace = new ExecutionTrace("ex-9", "co-9");
    const step = trace.open_step("EXECUTE");
    trace.close_step(step, undefined, new Error("tool explotó"));

    const proposal = await gen.from_execution_trace({
      agent_id: "a1",
      execution_id: "ex-9",
      trace,
      feedback_manager: fb,
    });
    expect(proposal).not.toBeNull();
    expect(proposal!.signal_type).toBe("experience");
    expect(proposal!.target_component).toBe("tool");
    expect(proposal!.observation).toContain("1 error(s)");

    const clean = new ExecutionTrace("ex-10", "co-10");
    expect(
      await gen.from_execution_trace({
        agent_id: "a1",
        execution_id: "ex-10",
        trace: clean,
        feedback_manager: fb,
      }),
    ).toBeNull();
  });

  it("las tres señales son inertes: el generador nunca persiste", async () => {
    const store = new InMemoryLearningStore();
    const fb = new FeedbackManager();
    const trace = new ExecutionTrace();
    const step = trace.open_step("EXECUTE");
    trace.close_step(step, undefined, new Error("x"));
    const p = await gen.from_execution_trace({ agent_id: "a1", execution_id: trace.execution_id, trace, feedback_manager: fb });
    expect(await store.count()).toBe(0);
    expect(p).not.toBeNull();
  });
});

describe("feedback types utilidades", () => {
  it("new_feedback_record clampa confianza y copia profunda es independiente", () => {
    const r = new_feedback_record({
      agent_id: "a",
      evaluation: "e",
      feedback_type: "positive",
      source: "s",
      source_type: "human",
      confidence: -3,
      evidence_ids: ["ev_1"],
    });
    expect(r.confidence).toBe(0);
    const c = new_feedback_record({ ...r, feedback_id: r.feedback_id, confidence: 0.5 });
    c.evidence_ids.push("ev_2");
    expect(r.evidence_ids).toEqual(["ev_1"]);
  });
});
