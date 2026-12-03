/**
 * WorkflowRegistry — registra, busca y lista definiciones de Workflow.
 *
 * Espejo Node de `albra_seed/workflows/registry.py`. Registro en memoria
 * indexado por nombre de workflow. Lo usa el WorkflowEngine para buscar
 * graphs en tiempo de ejecución.
 */

import { SeedError } from "../core/errors.ts";
import { WorkflowGraph, type WorkflowDefinition } from "./graph.ts";

export class WorkflowNotFoundError extends SeedError {
  constructor(name: string) {
    super("workflow_not_found", `workflow '${name}' no registrado`, { name });
  }
}

export class WorkflowAlreadyRegisteredError extends SeedError {
  constructor(name: string) {
    super("workflow_already_registered", `workflow '${name}' ya registrado`, { name });
  }
}

export class WorkflowRegistry {
  private workflows = new Map<string, WorkflowDefinition>();
  private graphs = new Map<string, WorkflowGraph>();

  // ------------------------------------------------------------------
  // Registro / baja
  // ------------------------------------------------------------------
  register(workflow: WorkflowDefinition, opts?: { compile?: boolean }): WorkflowDefinition {
    if (this.workflows.has(workflow.name)) {
      throw new WorkflowAlreadyRegisteredError(workflow.name);
    }
    this.workflows.set(workflow.name, workflow);
    if (opts?.compile ?? true) {
      this.graphs.set(workflow.name, WorkflowGraph.from_workflow(workflow));
    }
    return workflow;
  }

  unregister(name: string): boolean {
    const existed = this.workflows.delete(name);
    this.graphs.delete(name);
    return existed;
  }

  // ------------------------------------------------------------------
  // Consulta
  // ------------------------------------------------------------------
  get(name: string): WorkflowDefinition {
    const wf = this.workflows.get(name);
    if (wf === undefined) throw new WorkflowNotFoundError(name);
    return wf;
  }

  get_graph(name: string): WorkflowGraph {
    const g = this.graphs.get(name);
    if (g !== undefined) return g;
    const wf = this.get(name);
    const compiled = WorkflowGraph.from_workflow(wf);
    this.graphs.set(name, compiled);
    return compiled;
  }

  list(): string[] {
    return [...this.workflows.keys()];
  }

  list_workflows(): WorkflowDefinition[] {
    return [...this.workflows.values()];
  }

  get size(): number {
    return this.workflows.size;
  }

  has(name: string): boolean {
    return this.workflows.has(name);
  }
}
