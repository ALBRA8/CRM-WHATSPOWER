/**
 * Skill Evolution — agregación de métricas + propuestas de mejora
 * (espejo de skills/evolution.py).
 *
 * ADITIVO: extiende el sistema de skills existente. NO reemplaza al
 * SkillRegistry ni al SkillLifecycle.
 *
 *   * SkillMetrics          — estadísticas agregadas por skill.
 *   * ImprovementProposal   — propuesta estructurada para evolucionar una skill.
 *   * SkillEvolutionManager — colecta métricas y guía propuestas por
 *                             PROPOSED → REVIEW_REQUIRED → APPROVED → APPLIED.
 *
 * CRÍTICO (espeja al LearningManager de GAP-2):
 *   * apply() NO modifica el *código* de la skill. Sólo marca la propuesta
 *     como APPLIED; si `proposed_version` está fijado, delega en el
 *     SkillRegistry.upgrade_version() existente (bump de versión + evento
 *     de SkillLifecycle). El código del handler queda intacto.
 *   * PROPOSED → APPLIED está PROHIBIDO. apply() sólo procede en estado
 *     APPROVED — esa es la compuerta HITL.
 *   * El prefijo de id `skillprop_` es distinto de `fb_`/`ev_`/`aud_`/`dec_`/
 *     `learn_`/`prov_` para que la tienda de propuestas nunca se confunda
 *     con las otras tiendas.
 *
 * Hermano del LearningManager (GAP-2). Una ImprovementProposal puede llevar
 * `source_learning_proposal_id` enlazando a una LearningProposal con
 * target_component="skill" — los dos pipelines se componen sin acoplarse.
 */

import { new_id } from "../core/types.ts";
import type { SkillContract } from "./contract.ts";

export class SkillEvolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillEvolutionError";
  }
}

export class SkillMetrics {
  skill_id: string;
  total_executions = 0;
  successful = 0;
  failed = 0;
  avg_duration_ms = 0;
  last_executed_at: string | null = null;
  last_error: string | null = null;
  feedback_summary: Record<string, number> = {};

  constructor(skill_id: string) {
    this.skill_id = skill_id;
  }

  get success_rate(): number {
    return this.total_executions > 0 ? this.successful / this.total_executions : 0;
  }

  /** Copia profunda (el snapshot de una propuesta no muta después). */
  copy(): SkillMetrics {
    const c = new SkillMetrics(this.skill_id);
    c.total_executions = this.total_executions;
    c.successful = this.successful;
    c.failed = this.failed;
    c.avg_duration_ms = this.avg_duration_ms;
    c.last_executed_at = this.last_executed_at;
    c.last_error = this.last_error;
    c.feedback_summary = { ...this.feedback_summary };
    return c;
  }

  to_dict(): Record<string, unknown> {
    return {
      skill_id: this.skill_id,
      total_executions: this.total_executions,
      successful: this.successful,
      failed: this.failed,
      avg_duration_ms: this.avg_duration_ms,
      last_executed_at: this.last_executed_at,
      last_error: this.last_error,
      feedback_summary: { ...this.feedback_summary },
    };
  }
}

export interface ImprovementProposal {
  proposal_id: string;
  skill_id: string;
  current_version: string;
  /** null = misma versión, sólo un ajuste. */
  proposed_version: string | null;
  change_description: string;
  rationale: string;
  evidence_ids: string[];
  source_feedback_ids: string[];
  /** Enlace a una LearningProposal (composición sin acoplamiento). */
  source_learning_proposal_id: string | null;
  metrics_snapshot: SkillMetrics | null;
  status:
    | "proposed"
    | "review_required"
    | "approved"
    | "applied"
    | "rejected"
    | "superseded";
  rejection_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  applied_at: string | null;
  metadata: Record<string, unknown>;
}

/** Interfaz mínima del registro que consume el manager (evita ciclo). */
export interface SkillRegistryLike {
  get(skill_id: string): SkillContract;
  upgrade_version(skill_id: string, new_version: string): string;
}

export interface ProposeImprovementInput {
  skill_id: string;
  change_description: string;
  rationale: string;
  proposed_version?: string | null;
  evidence_ids?: string[];
  source_feedback_ids?: string[];
  source_learning_proposal_id?: string | null;
  snapshot_metrics?: boolean;
  metadata?: Record<string, unknown>;
}

export class SkillEvolutionManager {
  private readonly registry: SkillRegistryLike;
  private readonly metrics = new Map<string, SkillMetrics>();
  private readonly proposals = new Map<string, ImprovementProposal>();

  constructor(registry: SkillRegistryLike) {
    this.registry = registry;
  }

  // --------------------------------------------------------------
  // Ingesta de métricas
  // --------------------------------------------------------------

  async record_execution(
    skill_id: string,
    success: boolean,
    duration_ms: number,
    error?: string | null,
  ): Promise<SkillMetrics> {
    /** Llamado por SkillExecutor tras cada ejecución. Actualiza las
     * métricas rodantes de la skill. */
    const m = this.metrics_for(skill_id);
    // Promedio rodante incremental: new_avg = old_avg + (x - old_avg)/n
    const n = m.total_executions;
    m.avg_duration_ms = (m.avg_duration_ms * n + duration_ms) / (n + 1);
    m.total_executions = n + 1;
    if (success) {
      m.successful += 1;
      // No sobreescribe un last_error previo en éxito; el llamador puede
      // limpiarlo explícitamente si lo desea.
    } else {
      m.failed += 1;
      m.last_error = error ?? "unknown error";
    }
    m.last_executed_at = new Date().toISOString();
    return m;
  }

  async record_feedback(skill_id: string, feedback_type: string): Promise<SkillMetrics> {
    /** Llamado cuando se vincula feedback a una skill. `feedback_type` es
     * la etiqueta (o el str de un FeedbackType) — se guarda como conteo. */
    const m = this.metrics_for(skill_id);
    m.feedback_summary[feedback_type] = (m.feedback_summary[feedback_type] ?? 0) + 1;
    return m;
  }

  async get_metrics(skill_id: string): Promise<SkillMetrics | null> {
    return this.metrics.get(skill_id) ?? null;
  }

  async all_metrics(): Promise<SkillMetrics[]> {
    return [...this.metrics.values()];
  }

  // --------------------------------------------------------------
  // Ciclo de vida de propuestas
  // --------------------------------------------------------------

  async propose_improvement(input: ProposeImprovementInput): Promise<string> {
    /** Crea una ImprovementProposal en estado `proposed`. Si
     * `snapshot_metrics` es true y existen métricas, adjunta una copia
     * profunda como evidencia. */
    let current_version = "unknown";
    try {
      current_version = this.registry.get(input.skill_id).version;
    } catch {
      // La skill puede haberse eliminado ya; se permite proponer con
      // current_version="unknown".
    }

    let metrics_snapshot: SkillMetrics | null = null;
    if (input.snapshot_metrics !== false) {
      const m = this.metrics.get(input.skill_id);
      if (m !== undefined) metrics_snapshot = m.copy();
    }

    const proposal: ImprovementProposal = {
      proposal_id: new_id("skillprop"),
      skill_id: input.skill_id,
      current_version,
      proposed_version: input.proposed_version ?? null,
      change_description: input.change_description,
      rationale: input.rationale,
      evidence_ids: [...(input.evidence_ids ?? [])],
      source_feedback_ids: [...(input.source_feedback_ids ?? [])],
      source_learning_proposal_id: input.source_learning_proposal_id ?? null,
      metrics_snapshot,
      status: "proposed",
      rejection_reason: null,
      created_at: new Date().toISOString(),
      reviewed_at: null,
      reviewed_by: null,
      applied_at: null,
      metadata: { ...(input.metadata ?? {}) },
    };
    this.proposals.set(proposal.proposal_id, proposal);
    return proposal.proposal_id;
  }

  async request_review(proposal_id: string): Promise<boolean> {
    /** PROPOSED → REVIEW_REQUIRED. Estado intermedio opcional. */
    const p = this.proposals.get(proposal_id);
    if (p === undefined || p.status !== "proposed") return false;
    p.status = "review_required";
    return true;
  }

  async approve(proposal_id: string, reviewer: string): Promise<boolean> {
    /** PROPOSED/REVIEW_REQUIRED/APPROVED → APPROVED. Acepta el paso
     * directo PROPOSED → APPROVED (algunos revisores saltan REVIEW_REQUIRED);
     * la compuerta HITL sigue vigente: apply() exige estado APPROVED. */
    const p = this.proposals.get(proposal_id);
    if (p === undefined) return false;
    if (p.status !== "proposed" && p.status !== "review_required" && p.status !== "approved") {
      return false;
    }
    p.status = "approved";
    p.reviewed_by = reviewer;
    p.reviewed_at = new Date().toISOString();
    return true;
  }

  async reject(proposal_id: string, reviewer: string, reason: string): Promise<boolean> {
    /** Cualquier pre-APPLIED → REJECTED. Registra revisor + razón + fecha. */
    const p = this.proposals.get(proposal_id);
    if (p === undefined) return false;
    if (p.status === "applied" || p.status === "superseded") return false;
    p.status = "rejected";
    p.reviewed_by = reviewer;
    p.reviewed_at = new Date().toISOString();
    p.rejection_reason = reason;
    return true;
  }

  async apply(proposal_id: string, applied_by: string): Promise<boolean> {
    /** APPROVED → APPLIED. Compuerta HITL: lanza SkillEvolutionError si el
     * estado no es APPROVED.
     *
     * NO modifica el *código* de la skill. Sólo:
     *   1. Marca la propuesta APPLIED (applied_at + applied_by).
     *   2. Si proposed_version está fijado, delega en
     *      SkillRegistry.upgrade_version() (el handler queda intacto —
     *      el cambio real lo aplica un desarrollador externo).
     *
     * Idempotente en propuestas ya APPLIED.
     */
    const p = this.proposals.get(proposal_id);
    if (p === undefined) {
      throw new SkillEvolutionError(
        `Propuesta de mejora '${proposal_id}' no encontrada; no se puede aplicar.`,
      );
    }
    if (p.status === "proposed") {
      throw new SkillEvolutionError(
        `Propuesta '${proposal_id}' sigue PROPOSED; HITL exige estado APPROVED antes de apply().`,
      );
    }
    if (p.status === "review_required") {
      throw new SkillEvolutionError(
        `Propuesta '${proposal_id}' está REVIEW_REQUIRED pero aún no APPROVED; no se puede aplicar sin aprobación HITL.`,
      );
    }
    if (p.status === "rejected") {
      throw new SkillEvolutionError(`Propuesta '${proposal_id}' fue REJECTED; no se puede aplicar.`);
    }
    if (p.status === "superseded") {
      throw new SkillEvolutionError(
        `Propuesta '${proposal_id}' fue SUPERSEDED; no se puede aplicar.`,
      );
    }
    if (p.status === "applied") return true; // idempotente
    if (p.status !== "approved") {
      throw new SkillEvolutionError(
        `Propuesta '${proposal_id}' está en estado inesperado '${p.status}'; no se puede aplicar.`,
      );
    }

    if (p.proposed_version !== null) {
      try {
        this.registry.upgrade_version(p.skill_id, p.proposed_version);
      } catch (exc) {
        throw new SkillEvolutionError(
          `upgrade_version('${p.skill_id}', '${p.proposed_version}') falló: ${
            exc instanceof Error ? exc.message : String(exc)
          }`,
        );
      }
    }

    p.status = "applied";
    p.applied_at = new Date().toISOString();
    p.metadata["applied_by"] = applied_by;
    return true;
  }

  async supersede(proposal_id: string, new_proposal_id: string): Promise<boolean> {
    /** Marca `proposal_id` como SUPERSEDED por `new_proposal_id`. La nueva
     * propuesta NO se modifica — queda en su estado actual. */
    const p = this.proposals.get(proposal_id);
    if (p === undefined) return false;
    if (p.status === "applied" || p.status === "rejected" || p.status === "superseded") {
      return false;
    }
    p.status = "superseded";
    p.metadata["superseded_by"] = new_proposal_id;
    return true;
  }

  // --------------------------------------------------------------
  // Lectura
  // --------------------------------------------------------------

  async get_proposal(proposal_id: string): Promise<ImprovementProposal | null> {
    return this.proposals.get(proposal_id) ?? null;
  }

  async list_proposals(
    filter: { skill_id?: string | null; status?: ImprovementProposal["status"] | null } = {},
  ): Promise<ImprovementProposal[]> {
    const out: ImprovementProposal[] = [];
    for (const p of this.proposals.values()) {
      if (filter.skill_id !== undefined && filter.skill_id !== null && p.skill_id !== filter.skill_id) {
        continue;
      }
      if (filter.status !== undefined && filter.status !== null && p.status !== filter.status) {
        continue;
      }
      out.push(p);
    }
    // Orden determinista por created_at.
    out.sort((a, b) => a.created_at.localeCompare(b.created_at));
    return out;
  }

  private metrics_for(skill_id: string): SkillMetrics {
    let m = this.metrics.get(skill_id);
    if (m === undefined) {
      m = new SkillMetrics(skill_id);
      this.metrics.set(skill_id, m);
    }
    return m;
  }
}
