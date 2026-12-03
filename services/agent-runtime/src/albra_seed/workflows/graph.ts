/**
 * WorkflowGraph — DAG construido desde una definición de Workflow.
 *
 * Espejo Node de `albra_seed/workflows/graph.py`. Las primitivas
 * NODE / EDGE / CONDITION / INTERRUPT / RETRY / FALLBACK / HITL se
 * codifican así:
 *
 *   - NODE      -> un WorkflowStep en el grafo
 *   - EDGE      -> una arista en `_edges` (src -> dst)
 *   - CONDITION -> lista `branches` del step (evaluada tras el éxito)
 *   - INTERRUPT -> un step HITL que pausa el ejecutor
 *   - RETRY     -> `retry_policy` del step (consumido por el ejecutor)
 *   - FALLBACK  -> un sucesor cuyo name empieza con `fallback:` (o id con
 *                  `fallback_`)
 *   - HITL      -> bandera `hitl_required` + step interrupt
 *
 * El grafo detecta ciclos en build-time (orden topológico de Kahn) y
 * lanza WorkflowCycleError.
 */

import { SeedError } from "../core/errors.ts";
import { normalize_step, type WorkflowStepData } from "./step.ts";

export class WorkflowGraphError extends SeedError {
  constructor(message: string, details?: unknown, code = "workflow_graph_error") {
    super(code, message, details);
  }
}

/** Detectado un ciclo en el DAG del workflow. */
export class WorkflowCycleError extends WorkflowGraphError {
  constructor(message = "ciclo detectado en el grafo del workflow") {
    super(message, undefined, "workflow_cycle");
  }
}

/** Un step referencia una dependencia o destino de rama desconocido. */
export class WorkflowValidationError extends WorkflowGraphError {
  constructor(message: string) {
    super(message, undefined, "workflow_validation");
  }
}

/** Definición cruda de workflow (equivalente al modelo Workflow de Python). */
export interface WorkflowDefinition {
  name: string;
  version?: string;
  steps: Array<Partial<WorkflowStepData> & { id?: string; name?: string }>;
  edges?: Array<{ src?: string; from?: string; dst?: string; to?: string }>;
}

export class WorkflowGraph {
  name: string;
  version: string;
  private steps = new Map<string, WorkflowStepData>();
  private edges = new Map<string, string[]>(); // src -> [dsts]

  constructor(opts?: { name?: string; version?: string }) {
    this.name = opts?.name ?? "anonymous";
    this.version = opts?.version ?? "1.0.0";
  }

  // ------------------------------------------------------------------
  // Construcción
  // ------------------------------------------------------------------
  add_step(step: WorkflowStepData): WorkflowGraph {
    if (this.steps.has(step.id)) {
      throw new WorkflowValidationError(`id de step duplicado: ${step.id}`);
    }
    this.steps.set(step.id, step);
    return this;
  }

  add_edge(src: string, dst: string): WorkflowGraph {
    this.require_step(src);
    this.require_step(dst);
    const dsts = this.edges.get(src) ?? [];
    if (!dsts.includes(dst)) {
      dsts.push(dst);
      this.edges.set(src, dsts);
    }
    return this;
  }

  add_edges(...pairs: Array<[string, string]>): WorkflowGraph {
    for (const [src, dst] of pairs) this.add_edge(src, dst);
    return this;
  }

  // ------------------------------------------------------------------
  // Build desde una definición
  // ------------------------------------------------------------------
  static from_workflow(wf: WorkflowDefinition): WorkflowGraph {
    const graph = new WorkflowGraph({ name: wf.name, version: wf.version ?? "1.0.0" });
    for (const raw_step of wf.steps) {
      graph.add_step(normalize_step(raw_step));
    }
    // Aristas desde la lista explícita `edges`
    for (const raw_edge of wf.edges ?? []) {
      const src = raw_edge.src ?? raw_edge.from;
      const dst = raw_edge.dst ?? raw_edge.to;
      if (!src || !dst) {
        throw new WorkflowValidationError(`arista inválida: ${JSON.stringify(raw_edge)}`);
      }
      graph.add_edge(src, dst);
    }
    // Aristas implícitas desde `dependencies`
    for (const step of graph.steps_list()) {
      for (const dep of step.dependencies) {
        if (graph.steps.has(dep)) graph.add_edge(dep, step.id);
      }
    }
    graph.validate();
    return graph;
  }

  // ------------------------------------------------------------------
  // Consulta
  // ------------------------------------------------------------------
  step(step_id: string): WorkflowStepData {
    return this.require_step(step_id);
  }

  steps_list(): WorkflowStepData[] {
    return [...this.steps.values()];
  }

  successors(step_id: string): string[] {
    return [...(this.edges.get(step_id) ?? [])];
  }

  /** Steps que nunca son destino de ninguna arista. */
  entry_steps(): string[] {
    const targets = new Set<string>();
    for (const dsts of this.edges.values()) {
      for (const dst of dsts) targets.add(dst);
    }
    return [...this.steps.keys()].filter((sid) => !targets.has(sid));
  }

  /** Orden topológico (Kahn). Lanza WorkflowCycleError si hay ciclos. */
  topological_order(): string[] {
    const in_degree = new Map<string, number>();
    for (const sid of this.steps.keys()) in_degree.set(sid, 0);
    for (const dsts of this.edges.values()) {
      for (const dst of dsts) {
        in_degree.set(dst, (in_degree.get(dst) ?? 0) + 1);
      }
    }
    const queue: string[] = [];
    for (const [sid, d] of in_degree) if (d === 0) queue.push(sid);
    const order: string[] = [];
    while (queue.length > 0) {
      const sid = queue.shift() as string;
      order.push(sid);
      for (const dst of this.edges.get(sid) ?? []) {
        const nd = (in_degree.get(dst) ?? 0) - 1;
        in_degree.set(dst, nd);
        if (nd === 0) queue.push(dst);
      }
    }
    if (order.length !== this.steps.size) {
      throw new WorkflowCycleError();
    }
    return order;
  }

  // ------------------------------------------------------------------
  // Validación
  // ------------------------------------------------------------------
  validate(): void {
    if (this.steps.size === 0) return;
    // Dependencias y destinos de rama deben referenciar steps existentes.
    for (const step of this.steps.values()) {
      for (const dep of step.dependencies) {
        if (!this.steps.has(dep)) {
          throw new WorkflowValidationError(
            `el step '${step.id}' depende del step desconocido '${dep}'`,
          );
        }
      }
      for (const branch of step.branches) {
        const tgt = branch.target ?? branch.to;
        if (tgt && !this.steps.has(tgt)) {
          throw new WorkflowValidationError(
            `el step '${step.id}' ramifica hacia el step desconocido '${tgt}'`,
          );
        }
      }
    }
    // Detección de ciclos.
    this.topological_order();
  }

  // ------------------------------------------------------------------
  // Introspección
  // ------------------------------------------------------------------
  has_cycle(): boolean {
    try {
      this.topological_order();
      return false;
    } catch (error) {
      if (error instanceof WorkflowCycleError) return true;
      throw error;
    }
  }

  to_dict(): Record<string, unknown> {
    const edge_list: Array<{ src: string; dst: string }> = [];
    for (const [src, dsts] of this.edges) {
      for (const dst of dsts) edge_list.push({ src, dst });
    }
    return {
      name: this.name,
      version: this.version,
      steps: this.steps_list().map((s) => ({ ...s })),
      edges: edge_list,
    };
  }

  private require_step(step_id: string): WorkflowStepData {
    const step = this.steps.get(step_id);
    if (step === undefined) {
      throw new WorkflowValidationError(`step desconocido: ${step_id}`);
    }
    return step;
  }
}
