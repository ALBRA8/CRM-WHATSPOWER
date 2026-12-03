/**
 * ProvenanceTracker — registra provenance para los artefactos principales de
 * la semilla.
 *
 * Espejo Node de `provenance/tracker.py`. Envuelve un ProvenanceStore y da
 * builders convenientes para los record kinds canónicos:
 *   input | output | memory | evidence | tool_call | provider_call |
 *   decision | workflow
 *
 * NOTA: el ProvenanceStore de este módulo es el espejo del ABC de
 * `provenance/store.py` (record / get / find_by_ref / children) con su store
 * in-memory por defecto. `provenance/store.ts` ya declara otro store (de
 * cadenas, para chain.ts) y no se toca; `provenance/chain.ts` tampoco.
 */

import { new_id } from "../core/types.ts";

/** Registro de provenance (espejo del modelo Provenance de core/types.py). */
export interface Provenance {
  provenance_id: string;
  source: string;
  source_type: string;
  timestamp: string;
  confidence: number;
  evidence_ids: string[];
  parent_provenance_id: string | null;
  execution_id: string | null;
  correlation_id: string | null;
  modified_at: string | null;
  version: number;
}

/** kwargs de store.record (espejo de ProvenanceStore.record). */
export interface ProvenanceRecordArgs {
  record_kind?: string;
  record_ref?: string | null;
}

/**
 * Contrato del store de provenance (espejo del ABC ProvenanceStore de
 * provenance/store.py).
 */
export interface ProvenanceStoreContract {
  record(provenance: Provenance, opts?: ProvenanceRecordArgs): Promise<string>;
  get(provenance_id: string): Promise<Provenance | null>;
  find_by_ref(record_kind: string, record_ref: string): Promise<Provenance[]>;
  find_by_execution(execution_id: string): Promise<Provenance[]>;
  find_by_correlation(correlation_id: string): Promise<Provenance[]>;
  children(parent_provenance_id: string): Promise<Provenance[]>;
}

interface StoredRecord {
  provenance: Provenance;
  record_kind: string;
  record_ref: string | null;
}

/** Store en RAM (espejo de InMemoryProvenanceStore) — CORE_ONLY sin deps. */
export class InMemoryProvenanceStore implements ProvenanceStoreContract {
  private _by_id = new Map<string, StoredRecord>();

  async record(provenance: Provenance, opts: ProvenanceRecordArgs = {}): Promise<string> {
    this._by_id.set(provenance.provenance_id, {
      provenance,
      record_kind: opts.record_kind ?? "unknown",
      record_ref: opts.record_ref ?? null,
    });
    return provenance.provenance_id;
  }

  async get(provenance_id: string): Promise<Provenance | null> {
    return this._by_id.get(provenance_id)?.provenance ?? null;
  }

  async find_by_ref(record_kind: string, record_ref: string): Promise<Provenance[]> {
    const out: Provenance[] = [];
    for (const rec of this._by_id.values()) {
      if (rec.record_kind === record_kind && rec.record_ref === record_ref) {
        out.push(rec.provenance);
      }
    }
    return out;
  }

  async find_by_execution(execution_id: string): Promise<Provenance[]> {
    const out: Provenance[] = [];
    for (const rec of this._by_id.values()) {
      if (rec.provenance.execution_id === execution_id) out.push(rec.provenance);
    }
    return out;
  }

  async find_by_correlation(correlation_id: string): Promise<Provenance[]> {
    const out: Provenance[] = [];
    for (const rec of this._by_id.values()) {
      if (rec.provenance.correlation_id === correlation_id) out.push(rec.provenance);
    }
    return out;
  }

  async children(parent_provenance_id: string): Promise<Provenance[]> {
    const out: Provenance[] = [];
    for (const rec of this._by_id.values()) {
      if (rec.provenance.parent_provenance_id === parent_provenance_id) {
        out.push(rec.provenance);
      }
    }
    return out;
  }
}

/** Opciones compartidas por los builders del tracker. */
export interface TrackOptions {
  record_ref?: string | null;
  confidence?: number;
  evidence_ids?: string[];
  execution_id?: string | null;
  correlation_id?: string | null;
  parent_provenance_id?: string | null;
}

export type TrackArgs = TrackOptions & { source: string; source_type: string; record_kind: string };

/** Punto único de entrada para el tracking de provenance en la semilla. */
export class ProvenanceTracker {
  static readonly KIND_INPUT = "input";
  static readonly KIND_OUTPUT = "output";
  static readonly KIND_MEMORY = "memory";
  static readonly KIND_EVIDENCE = "evidence";
  static readonly KIND_TOOL_CALL = "tool_call";
  static readonly KIND_PROVIDER_CALL = "provider_call";
  static readonly KIND_DECISION = "decision";
  static readonly KIND_WORKFLOW = "workflow";

  readonly store: ProvenanceStoreContract;

  constructor(store?: ProvenanceStoreContract) {
    // Store in-memory por defecto para que el modo CORE_ONLY funcione sin deps.
    this.store = store ?? new InMemoryProvenanceStore();
  }

  async track(args: TrackArgs): Promise<Provenance> {
    const provenance: Provenance = {
      provenance_id: new_id("prov"),
      source: args.source,
      source_type: args.source_type,
      timestamp: new Date().toISOString(),
      confidence: Math.max(0.0, Math.min(1.0, Number(args.confidence ?? 0.0))),
      evidence_ids: [...(args.evidence_ids ?? [])],
      parent_provenance_id: args.parent_provenance_id ?? null,
      execution_id: args.execution_id ?? null,
      correlation_id: args.correlation_id ?? null,
      modified_at: null,
      version: 1,
    };
    await this.store.record(provenance, {
      record_kind: args.record_kind,
      record_ref: args.record_ref ?? null,
    });
    return provenance;
  }

  // --- builders convenientes ------------------------------------------

  track_input(opts: TrackOptions & { source: string }): Promise<Provenance> {
    return this.track({
      ...opts,
      source_type: "user",
      record_kind: ProvenanceTracker.KIND_INPUT,
    });
  }

  track_output(opts: TrackOptions & { source: string }): Promise<Provenance> {
    return this.track({
      ...opts,
      source_type: "agent",
      record_kind: ProvenanceTracker.KIND_OUTPUT,
    });
  }

  track_memory(opts: TrackOptions & { source: string }): Promise<Provenance> {
    return this.track({
      ...opts,
      source_type: "agent",
      record_kind: ProvenanceTracker.KIND_MEMORY,
    });
  }

  track_evidence(
    opts: TrackOptions & { source: string; source_type: string },
  ): Promise<Provenance> {
    return this.track({
      ...opts,
      record_kind: ProvenanceTracker.KIND_EVIDENCE,
    });
  }

  track_tool_call(opts: TrackOptions & { tool_name: string }): Promise<Provenance> {
    return this.track({
      ...opts,
      source: opts.tool_name,
      source_type: "tool",
      record_kind: ProvenanceTracker.KIND_TOOL_CALL,
    });
  }

  track_provider_call(opts: TrackOptions & { provider_name: string }): Promise<Provenance> {
    return this.track({
      ...opts,
      source: opts.provider_name,
      source_type: "provider",
      record_kind: ProvenanceTracker.KIND_PROVIDER_CALL,
    });
  }

  track_decision(opts: TrackOptions & { decision: string }): Promise<Provenance> {
    return this.track({
      ...opts,
      source: opts.decision,
      source_type: "agent",
      record_kind: ProvenanceTracker.KIND_DECISION,
    });
  }

  track_workflow(opts: TrackOptions & { workflow: string }): Promise<Provenance> {
    return this.track({
      ...opts,
      source: opts.workflow,
      source_type: "workflow",
      record_kind: ProvenanceTracker.KIND_WORKFLOW,
    });
  }

  // --- helpers de consulta --------------------------------------------

  for_record(record_kind: string, record_ref: string): Promise<Provenance[]> {
    return this.store.find_by_ref(record_kind, record_ref);
  }

  for_execution(execution_id: string): Promise<Provenance[]> {
    return this.store.find_by_execution(execution_id);
  }

  for_correlation(correlation_id: string): Promise<Provenance[]> {
    return this.store.find_by_correlation(correlation_id);
  }
}
