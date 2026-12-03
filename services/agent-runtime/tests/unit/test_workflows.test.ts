import { describe, expect, it } from "vitest";

import {
  WorkflowGraph,
  WorkflowCycleError,
  WorkflowValidationError,
  type WorkflowDefinition,
} from "../../src/albra_seed/workflows/graph.ts";
import { normalize_step, step_is_decision } from "../../src/albra_seed/workflows/step.ts";
import { WorkflowState } from "../../src/albra_seed/workflows/state.ts";
import { WorkflowExecutor, WorkflowExecutionFailed } from "../../src/albra_seed/workflows/executor.ts";
import { WorkflowEngine } from "../../src/albra_seed/workflows/engine.ts";
import {
  WorkflowRegistry,
  WorkflowNotFoundError,
  WorkflowAlreadyRegisteredError,
} from "../../src/albra_seed/workflows/registry.ts";

function linear_definition(): WorkflowDefinition {
  return {
    name: "lineal",
    version: "1.0.0",
    steps: [
      { id: "a", type: "action" },
      { id: "b", type: "action" },
      { id: "c", type: "action" },
    ],
    edges: [{ src: "a", dst: "b" }, { src: "b", dst: "c" }],
  };
}

describe("WorkflowGraph (DAG + Kahn)", () => {
  it("topological_order y entry_steps", () => {
    const graph = WorkflowGraph.from_workflow(linear_definition());
    expect(graph.topological_order()).toEqual(["a", "b", "c"]);
    expect(graph.entry_steps()).toEqual(["a"]);
    expect(graph.successors("a")).toEqual(["b"]);
    expect(graph.name).toBe("lineal");
  });

  it("dependencies generan aristas implícitas", () => {
    const graph = WorkflowGraph.from_workflow({
      name: "deps",
      steps: [
        { id: "x" },
        { id: "y", dependencies: ["x"] },
      ],
    });
    expect(graph.topological_order()).toEqual(["x", "y"]);
    expect(graph.successors("x")).toContain("y");
  });

  it("id duplicado lanza WorkflowValidationError", () => {
    const graph = new WorkflowGraph();
    graph.add_step({ id: "a", name: "a", type: "action", description: "", inputs: {}, outputs: {}, dependencies: [], retry_policy: { max_retries: 0, base_delay_seconds: 0.1, max_delay_seconds: 5, retry_on: [] }, timeout_seconds: 30, hitl_required: false, evidence_required: false, risk_level: "low", permissions: [], branches: [] });
    expect(() =>
      graph.add_step({ id: "a", name: "a", type: "action", description: "", inputs: {}, outputs: {}, dependencies: [], retry_policy: { max_retries: 0, base_delay_seconds: 0.1, max_delay_seconds: 5, retry_on: [] }, timeout_seconds: 30, hitl_required: false, evidence_required: false, risk_level: "low", permissions: [], branches: [] }),
    ).toThrow(WorkflowValidationError);
  });

  it("dependencia y destino de rama desconocidos -> WorkflowValidationError", () => {
    expect(() =>
      WorkflowGraph.from_workflow({
        name: "roto",
        steps: [{ id: "a", dependencies: ["fantasma"] }],
      }),
    ).toThrow(WorkflowValidationError);
    expect(() =>
      WorkflowGraph.from_workflow({
        name: "roto2",
        steps: [{ id: "a", branches: [{ condition: null, target: "fantasma" }] }],
      }),
    ).toThrow(WorkflowValidationError);
    expect(() =>
      WorkflowGraph.from_workflow({ name: "roto3", steps: [{ id: "a" }], edges: [{ src: "a", dst: "nadie" }] }),
    ).toThrow(WorkflowValidationError);
  });

  it("ciclo detectado por Kahn -> WorkflowCycleError + has_cycle", () => {
    const graph = new WorkflowGraph();
    graph.add_step(normalize_step({ id: "a" }));
    graph.add_step(normalize_step({ id: "b" }));
    graph.add_edge("a", "b");
    graph.add_edge("b", "a");
    expect(graph.has_cycle()).toBe(true);
    expect(() => graph.topological_order()).toThrow(WorkflowCycleError);
    expect(() => graph.validate()).toThrow(WorkflowCycleError);
  });

  it("step desconocido y to_dict", () => {
    const graph = WorkflowGraph.from_workflow(linear_definition());
    expect(() => graph.step("fantasma")).toThrow(WorkflowValidationError);
    const dict = graph.to_dict() as { steps: unknown[]; edges: unknown[] };
    expect(dict.steps.length).toBe(3);
    expect(dict.edges.length).toBe(2);
  });
});

describe("normalize_step / step_is_decision", () => {
  it("aplica defaults (el rol de pydantic en Python)", () => {
    const step = normalize_step({ id: "s1" });
    expect(step.name).toBe("s1");
    expect(step.type).toBe("action");
    expect(step.timeout_seconds).toBe(30);
    expect(step.retry_policy.max_retries).toBe(0);
    expect(step.risk_level).toBe("low");
    expect(step_is_decision(step)).toBe(false);
  });

  it("step sin id ni name lanza; type inválido cae a action; branches hacen decision", () => {
    expect(() => normalize_step({})).toThrow(TypeError);
    expect(normalize_step({ id: "s", type: "tipo_inventado" as never }).type).toBe("action");
    const decision = normalize_step({ id: "s", branches: [{ target: "x" }] });
    expect(step_is_decision(decision)).toBe(true);
  });
});

describe("WorkflowExecutor", () => {
  it("camino feliz lineal: orden, outputs y estado succeeded", async () => {
    const graph = WorkflowGraph.from_workflow(linear_definition());
    const executor = new WorkflowExecutor();
    const order: string[] = [];
    executor.register("a", async () => { order.push("a"); return { paso: 1 }; });
    executor.register("b", async () => { order.push("b"); return { paso: 2 }; });
    executor.register("c", async () => { order.push("c"); return { paso: 3 }; });
    const state = await executor.execute(graph);
    expect(state.status).toBe("succeeded");
    expect(order).toEqual(["a", "b", "c"]);
    expect(state.visited).toEqual(["a", "b", "c"]);
    expect(state.step_outputs["b"]).toEqual({ paso: 2 });
    expect(state.finished_at).not.toBeNull();
  });

  it("sin handler para un step -> WorkflowExecutionFailed", async () => {
    const graph = WorkflowGraph.from_workflow(linear_definition());
    const executor = new WorkflowExecutor();
    executor.register("a", async () => ({}));
    const state = await executor.execute(graph);
    expect(state.status).toBe("failed");
    expect(state.errors[0]).toContain("no handler registrado para el step 'b'");
  });

  it("branches: el target de la primera condición que matchea queda visitado", async () => {
    // Paridad observada con el original Python (test_workflow_branching_condition):
    // el re-slice de `remaining` dentro del loop es un no-op (el iterador
    // quedó bound al objeto original en Python y en Node for-of), así que los
    // pasos hermanos TAMBIÉN se visitan en orden topológico. El contrato
    // afirmado por ambos tests: el target de la rama ganadora se visita.
    const graph = WorkflowGraph.from_workflow({
      name: "router",
      steps: [
        { id: "start" },
        { id: "router", branches: [
          { condition: { output_eq: { via: "izquierda" } }, target: "izquierda" },
          { condition: { output_eq: { via: "derecha" } }, target: "derecha" },
        ] },
        { id: "izquierda" },
        { id: "derecha" },
        { id: "fin" },
      ],
      edges: [
        { src: "start", dst: "router" },
        { src: "router", dst: "izquierda" },
        { src: "router", dst: "derecha" },
        { src: "izquierda", dst: "fin" },
        { src: "derecha", dst: "fin" },
      ],
    });
    const executor = new WorkflowExecutor();
    executor.register("start", async () => ({ via: "izquierda" }));
    executor.register("router", async () => ({ via: "izquierda" }));
    executor.register("izquierda", async () => ({ camino: "izq" }));
    executor.register("derecha", async () => ({ camino: "der" }));
    executor.register("fin", async () => ({ listo: true }));
    const state = await executor.execute(graph);
    expect(state.status).toBe("succeeded");
    expect(state.visited).toContain("router");
    expect(state.visited).toContain("izquierda"); // el target de la rama ganadora
    expect(state.visited).toContain("fin");
  });

  it("fallback: el step con sucesor 'fallback:' no mata el run", async () => {
    const graph = WorkflowGraph.from_workflow({
      name: "con_fallback",
      steps: [
        { id: "fragil", retry_policy: { max_retries: 1, base_delay_seconds: 0.01, max_delay_seconds: 0.02, retry_on: [] } },
        { id: "fallback_salva", name: "fallback:salva" },
      ],
      edges: [{ src: "fragil", dst: "fallback_salva" }],
    });
    const executor = new WorkflowExecutor();
    executor.register("fragil", async () => {
      throw new Error("servicio caído");
    });
    executor.register("fallback_salva", async () => ({ salvado: true }));
    const state = await executor.execute(graph);
    expect(state.status).toBe("succeeded");
    expect(state.warnings.length).toBe(1);
    expect(state.warnings[0]).toContain("fallback");
    expect(state.visited).toContain("fallback_salva");
    expect(state.step_outputs["fragil"]?._fallback_from).toBe("fragil");
  });

  it("retry: reintenta y ya sin fallback lanza tras agotar", async () => {
    const graph = WorkflowGraph.from_workflow({
      name: "sin_salida",
      steps: [
        { id: "roto", retry_policy: { max_retries: 1, base_delay_seconds: 0.01, max_delay_seconds: 0.02, retry_on: [] } },
      ],
    });
    const executor = new WorkflowExecutor();
    let attempts = 0;
    executor.register("roto", async () => {
      attempts++;
      throw new Error("no hay remedio");
    });
    const state = await executor.execute(graph);
    expect(attempts).toBe(2);
    expect(state.status).toBe("failed");
    expect(state.errors[0]).toContain("falló tras 2 intento(s)");
    expect(state.finished_at).not.toBeNull();
  });

  it("timeout de step marca el error y reintenta si hay cupo", async () => {
    const graph = WorkflowGraph.from_workflow({
      name: "timeout_wf",
      steps: [
        { id: "lento", timeout_seconds: 0.05, retry_policy: { max_retries: 1, base_delay_seconds: 0.01, max_delay_seconds: 0.02, retry_on: [] } },
      ],
    });
    const executor = new WorkflowExecutor();
    let attempts = 0;
    executor.register("lento", async () => {
      attempts++;
      if (attempts === 1) await new Promise((r) => setTimeout(r, 250));
      return { rapido: true };
    });
    const state = await executor.execute(graph);
    expect(attempts).toBe(2);
    expect(state.status).toBe("succeeded");
  });

  it("HITL: pausa, resume con input humano y continúa", async () => {
    const graph = WorkflowGraph.from_workflow({
      name: "con_hitl",
      steps: [
        { id: "antes" },
        { id: "decision_humana", type: "hitl" },
        { id: "despues" },
      ],
      edges: [{ src: "antes", dst: "decision_humana" }, { src: "decision_humana", dst: "despues" }],
    });
    const executor = new WorkflowExecutor();
    executor.register("antes", async () => ({ listo: true }));
    executor.register("despues", async () => ({ cerrado: true }));
    const paused = await executor.execute(graph);
    expect(paused.status).toBe("paused");
    expect(paused.hitl_pending).toBe("decision_humana");
    expect(paused.paused).toBe(true);
    expect(paused.visited).toEqual(["antes"]);

    const resumed = await executor.resume(graph, paused, { human_input: { aprobar: "si" } });
    expect(resumed.status).toBe("succeeded");
    expect(resumed.visited).toEqual(["antes", "decision_humana", "despues"]);
    expect(resumed.hitl_inputs["decision_humana"]).toEqual({ aprobar: "si" });
    expect(resumed.step_outputs["decision_humana"]).toEqual({
      human_input: { aprobar: "si" },
    });
  });

  it("run_id nuevo por estado y terminal no se re-ejecuta", async () => {
    const graph = WorkflowGraph.from_workflow(linear_definition());
    const executor = new WorkflowExecutor();
    executor.register("a", async () => ({}));
    executor.register("b", async () => ({}));
    executor.register("c", async () => ({}));
    const state = new WorkflowState({ workflow_name: "lineal" });
    state.succeed();
    const again = await executor.execute(graph, { state });
    expect(again.status).toBe("succeeded");
    expect(again.visited).toEqual([]); // no ejecutó nada
    expect(again.run_id).toBe(state.run_id);
  });
});

describe("WorkflowEngine (fachada + traza)", () => {
  it("run devuelve {state, trace} con pasos cerrados", async () => {
    const engine = new WorkflowEngine();
    engine.register_workflow(linear_definition());
    engine.register_handler("a", async () => ({ paso: "a" }));
    engine.register_handler("b", async () => ({ paso: "b" }));
    engine.register_handler("c", async () => ({ paso: "c" }));
    const { state, trace } = await engine.run("lineal");
    expect(state.status).toBe("succeeded");
    expect(trace.steps.length).toBe(3);
    expect(trace.steps.every((s) => s.error === null)).toBe(true);
    expect(trace.steps[0].output).toEqual({ paso: "a" });
    expect(state.run_id.startsWith("wfrun_") || state.run_id.length > 10).toBe(true);
  });

  it("run de workflow no registrado lanza", async () => {
    const engine = new WorkflowEngine();
    await expect(engine.run("fantasma")).rejects.toThrow(WorkflowExecutionFailed);
  });

  it("resume HITL roundtrip por la fachada", async () => {
    const engine = new WorkflowEngine();
    engine.register_workflow({
      name: "hitl_wf",
      steps: [
        { id: "pre" },
        { id: "humano", type: "hitl" },
        { id: "post" },
      ],
      edges: [{ src: "pre", dst: "humano" }, { src: "humano", dst: "post" }],
    });
    engine.register_handler("pre", async () => ({}));
    engine.register_handler("post", async () => ({}));
    const first = await engine.run("hitl_wf");
    expect(first.state.status).toBe("paused");
    const second = await engine.resume("hitl_wf", first.state, {
      human_input: { visto_bueno: true },
    });
    expect(second.state.status).toBe("succeeded");
    expect(second.state.visited).toEqual(["pre", "humano", "post"]);
    expect(second.state.step_outputs["humano"]).toEqual({
      human_input: { visto_bueno: true },
    });
  });
});

describe("WorkflowRegistry", () => {
  it("register/get_graph/list/unregister", () => {
    const registry = new WorkflowRegistry();
    registry.register(linear_definition());
    expect(registry.size).toBe(1);
    expect(registry.has("lineal")).toBe(true);
    expect(registry.list()).toEqual(["lineal"]);
    const graph = registry.get_graph("lineal");
    expect(graph.topological_order()).toEqual(["a", "b", "c"]);
    expect(registry.get("lineal").name).toBe("lineal");
    expect(registry.unregister("lineal")).toBe(true);
    expect(registry.unregister("lineal")).toBe(false);
    expect(() => registry.get("lineal")).toThrow(WorkflowNotFoundError);
    expect(() => registry.get_graph("lineal")).toThrow(WorkflowNotFoundError);
  });

  it("duplicado y compile=false diferido", () => {
    const registry = new WorkflowRegistry();
    registry.register(linear_definition());
    expect(() => registry.register(linear_definition())).toThrow(WorkflowAlreadyRegisteredError);
    registry.register({ name: "diferido", steps: [{ id: "a" }] }, { compile: false });
    // get_graph compila perezosamente
    expect(registry.get_graph("diferido").entry_steps()).toEqual(["a"]);
  });
});
