import { describe, expect, it } from "vitest";

import { Planner, CANONICAL_PLAN_SKELETON } from "../../src/albra_seed/reasoning/planner.ts";
import { DefaultReasoningEngine, parse_steps } from "../../src/albra_seed/reasoning/default.ts";
import { PromptManager, BUILTIN_TEMPLATES } from "../../src/albra_seed/reasoning/prompts.ts";
import { new_decomposition, new_decomposed_step } from "../../src/albra_seed/reasoning/engine.ts";
import { MockProvider } from "../../src/albra_seed/providers/mock.ts";

describe("Planner", () => {
  it("descompone en el esqueleto canónico de 4 fases", async () => {
    const planner = new Planner();
    const decomp = await planner.decompose("tarea genérica");
    expect(decomp.steps.map((s) => s.title)).toEqual(CANONICAL_PLAN_SKELETON.map((s) => s[0]));
    expect(decomp.steps[1].depends_on).toEqual(["gather_context"]);
  });

  it("pasos extra se añaden con dependencia synthesize por defecto", async () => {
    const planner = new Planner([{ title: "extra" }]);
    const decomp = await planner.decompose("t");
    expect(decomp.steps.length).toBe(5);
    expect(decomp.steps[4].depends_on).toEqual(["synthesize"]);
  });

  it("plan en orden topológico por dependencias", async () => {
    const planner = new Planner();
    const plan = await planner.plan("tarea");
    expect(plan.steps.map((s) => s.title)).toEqual(["gather_context", "analyze", "synthesize", "respond"]);
    expect(plan.steps.every((s, i) => s.order === i)).toBe(true);
    expect(plan.steps.every((s) => s.expected_output.startsWith("completed:"))).toBe(true);
  });

  it("plan acepta una descomposición externa (rompe ciclos sin colgar)", async () => {
    const a = new_decomposed_step({ title: "a" });
    const b = new_decomposed_step({ title: "b", depends_on: [a.step_id] });
    const a2 = { ...a, depends_on: [b.step_id] }; // ciclo a -> b -> a
    const decomp = new_decomposition("t", [a2, b]);
    const plan = await new Planner().plan("t", null, { decomposition: decomp });
    expect(plan.steps.length).toBe(2); // finito, no cuelga
  });
});

describe("DefaultReasoningEngine", () => {
  it("sin provider: descompone por reglas (CORE_ONLY)", async () => {
    const engine = new DefaultReasoningEngine();
    const decomp = await engine.decompose("t");
    expect(decomp.metadata["source"]).toBeUndefined();
    expect(decomp.steps.length).toBe(4);
  });

  it("prioriza por peso descendente con tiebreak por id", async () => {
    const engine = new DefaultReasoningEngine();
    const prio = await engine.prioritize([
      { item_id: "b", title: "B", weight: 1, metadata: {} },
      { item_id: "a", title: "A", weight: 5, metadata: {} },
      { item_id: "c", title: "C", weight: 1, metadata: {} },
    ]);
    expect(prio.ordering).toEqual(["a", "b", "c"]);
    expect(prio.rationale).toContain("descending weight");
  });

  it("valida resultados estructurales genéricos", async () => {
    const engine = new DefaultReasoningEngine();
    expect((await engine.validate("hola")).is_valid).toBe(true);
    expect((await engine.validate("")).is_valid).toBe(false);
    expect((await engine.validate(null)).is_valid).toBe(false);
    expect((await engine.validate({})).is_valid).toBe(false);
    const ok_obj = await engine.validate({ dato: 1 });
    expect(ok_obj.is_valid).toBe(true);
    expect(ok_obj.confidence).toBe(0.9);
    const warn_str = await engine.validate("texto");
    expect(warn_str.confidence).toBe(0.7);
  });

  it("con provider LLM: parsea steps JSON del contenido", async () => {
    const provider = new MockProvider();
    const engine = new DefaultReasoningEngine({ provider });
    const decomp = await engine.decompose("t");
    // El mock repite el prompt: el parseo JSON falla y cae al planner por reglas.
    expect(decomp.steps.length).toBe(4);
    expect(decomp.metadata["source"]).toBeUndefined();
  });

  it("provider que responde JSON válido produce descomposición LLM", async () => {
    const fake = {
      name: "fake",
      is_mock: true,
      is_external: false,
      health: async () => true,
      complete: async () => ({
        content: '```json\n{"steps":[{"title":"uno"},{"title":"dos","depends_on":["uno-x"]}]}\n```',
        provider: "fake",
        model: null,
      }),
    };
    const engine = new DefaultReasoningEngine({ provider: fake });
    const decomp = await engine.decompose("t");
    expect(decomp.metadata["source"]).toBe("llm");
    expect(decomp.steps.map((s) => s.title)).toEqual(["uno", "dos"]);
  });

  it("parse_steps tolera fences y contenido no-JSON", () => {
    expect(parse_steps("no-json")).toEqual([]);
    const steps = parse_steps('{"steps":[{"title":"a"}]}');
    expect(steps.length).toBe(1);
    expect(steps[0].order).toBe(0);
  });
});

describe("PromptManager", () => {
  it("carga las 3 plantillas builtin", () => {
    const pm = new PromptManager();
    expect(pm.list_templates()).toEqual([...BUILTIN_TEMPLATES].sort());
    expect(pm.has("system_base")).toBe(true);
  });

  it("renderiza variables $var y ${var}", () => {
    const pm = new PromptManager();
    const out = pm.render("system_base", {
      agent_name: "albra",
      autonomy_level: "L2",
      session_id: "s1",
    });
    expect(out).toContain("Agent identity: albra");
    expect(out).toContain("Autonomy level: L2");
    expect(out).toContain("Session: s1");
  });

  it("variables ausentes quedan tal cual (safe_substitute)", () => {
    const pm = new PromptManager();
    const out = pm.render("system_base", {});
    expect(out).toContain("$agent_name");
  });

  it("no permite pisar builtin sin override", () => {
    const pm = new PromptManager();
    expect(() => pm.register("system_base", "otro")).toThrow(/override/);
    pm.register("system_base", "otro", { override: true });
    expect(pm.render("system_base", null)).toBe("otro");
  });

  it("registra plantillas de dominio libremente", () => {
    const pm = new PromptManager();
    pm.register("dominio", "hola $quien");
    expect(pm.render("dominio", { quien: "mundo" })).toBe("hola mundo");
  });

  it("template desconocida lanza error claro", () => {
    const pm = new PromptManager();
    expect(() => pm.render("fantasma", null)).toThrow(/not found/);
  });
});
