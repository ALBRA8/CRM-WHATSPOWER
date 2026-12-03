/**
 * LearningManager — orquesta el ciclo de vida de propuestas con HITL
 * (espejo de learning/manager.py).
 *
 * El manager es el *actor* del pipeline de Universal Learning. Posee un
 * `LearningStore`, guía cada `LearningProposal` por su ciclo de vida y
 * fuerza el invariante HITL:
 *
 *     PROPOSED → REVIEW_REQUIRED → APPROVED → APPLIED
 *
 * Reglas de diseño CRÍTICAS:
 *   * `apply()` NO debe auto-modificar código, skills ni memoria. Sólo
 *     marca la propuesta como APPLIED y registra `applied_at`. El cambio
 *     real ocurre EXTERNAMENTE (un humano/dev lo aplica); el sistema de
 *     learning sólo sigue el ciclo.
 *   * PROPOSED → APPLIED directo está PROHIBIDO. `apply()` sólo procede
 *     con status == APPROVED — esa es la compuerta HITL.
 *   * El CorrelationTracker se reutiliza best-effort (no fatal si falta).
 *   * El ProvenanceTracker se reutiliza best-effort (try/catch) — mismo
 *     patrón que FeedbackManager.
 *
 * El manager es HERMANO de FeedbackManager / DecisionMemory — comparten la
 * misma disciplina de correlación pero el LearningStore es un espacio de
 * persistencia independiente (prefijo de id `learn_`).
 */

import { correlation } from "../context/correlation.ts";
import type { ProvenanceTracker } from "../provenance/chain.ts";
import { InMemoryLearningStore, type LearningQueryFilter, type LearningStore } from "./store.ts";
import {
  copy_learning_proposal,
  type LearningProposal,
  type ProposalStatus,
} from "./types.ts";

export class LearningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LearningError";
  }
}

export class LearningManager {
  store: LearningStore;
  private readonly provenance_tracker: ProvenanceTracker | null;

  constructor(store?: LearningStore | null, opts: { provenance_tracker?: ProvenanceTracker | null } = {}) {
    this.store = store ?? new InMemoryLearningStore();
    // ProvenanceTracker opcional — best-effort; ausente está OK.
    this.provenance_tracker = opts.provenance_tracker ?? null;
  }

  // ------------------------------------------------------------------
  // Write: propose
  // ------------------------------------------------------------------

  async propose(proposal: LearningProposal): Promise<string> {
    /** Registra una propuesta en estado PROPOSED.
     *
     * La propuesta se normaliza: el status se fuerza a PROPOSED y
     * applied_at / reviewed_at / reviewed_by / rejection_reason se limpian
     * para que un llamador no pueda colar un registro pre-aprobado.
     */
    const p = copy_learning_proposal(proposal);

    // Auto-correlación desde el contexto (best-effort) si falta.
    const frame = correlation.current();
    if (p.execution_id === null && frame !== null) {
      p.execution_id = frame.execution_id;
    }
    if (p.correlation_id === null && frame !== null) {
      p.correlation_id = frame.correlation_id;
    }

    // Fuerza los campos de ciclo de vida a un estado PROPOSED limpio.
    p.status = "proposed";
    p.reviewed_at = null;
    p.reviewed_by = null;
    p.applied_at = null;
    p.rejection_reason = null;

    // Provenance best-effort — jamás falla la escritura de la propuesta.
    this.attach_provenance(p);

    await this.store.write(p);
    return p.proposal_id;
  }

  private attach_provenance(proposal: LearningProposal): void {
    /** Intenta registrar un paso de provenance via el tracker configurado.
     * No fatal — se omite silenciosamente si no hay tracker o falla. */
    const tracker = this.provenance_tracker;
    if (tracker === null) return;
    try {
      const chain_id = tracker.start();
      tracker.track(chain_id, {
        actor: "learning-manager",
        action: "learning_proposal",
        resource: proposal.proposal_id,
        correlation_id: proposal.correlation_id ?? undefined,
      });
    } catch {
      // El attach de provenance nunca rompe el registro de la propuesta.
      return;
    }
  }

  // ------------------------------------------------------------------
  // Transiciones de ciclo de vida
  // ------------------------------------------------------------------

  async request_review(proposal_id: string): Promise<boolean> {
    /** PROPOSED → REVIEW_REQUIRED. Devuelve true en éxito, false si la
     * propuesta no existe o no está en PROPOSED. */
    const rec = await this.store.read(proposal_id);
    if (rec === null || rec.status !== "proposed") return false;
    return this.store.update(proposal_id, {
      status: "review_required" satisfies ProposalStatus,
      reviewed_at: null, // la revisión se pide, no se completa
    });
  }

  async approve(proposal_id: string, approver: string): Promise<boolean> {
    /** REVIEW_REQUIRED → APPROVED. Registra aprobador + timestamp.
     * Devuelve false si no existe o no está en REVIEW_REQUIRED.
     *
     * Se acepta APPROVED → APPROVED como transición idempotente no-op
     * (re-aprobación por otro aprobador actualiza reviewed_by). Es
     * intencional — un humano puede reafirmar una aprobación.
     */
    const rec = await this.store.read(proposal_id);
    if (rec === null) return false;
    if (rec.status !== "review_required" && rec.status !== "approved") return false;
    return this.store.update(proposal_id, {
      status: "approved" satisfies ProposalStatus,
      reviewed_by: approver,
      reviewed_at: new Date().toISOString(),
    });
  }

  async reject(proposal_id: string, approver: string, reason: string): Promise<boolean> {
    /** Cualquier propuesta pre-APPLIED → REJECTED. Registra aprobador +
     * razón + timestamp. Devuelve false si no existe o ya está
     * APPLIED/SUPERSEDED (no se puede rechazar algo ya aplicado). */
    const rec = await this.store.read(proposal_id);
    if (rec === null) return false;
    if (rec.status === "applied" || rec.status === "superseded") return false;
    return this.store.update(proposal_id, {
      status: "rejected" satisfies ProposalStatus,
      reviewed_by: approver,
      reviewed_at: new Date().toISOString(),
      rejection_reason: reason,
    });
  }

  async apply(proposal_id: string, applied_by: string): Promise<boolean> {
    /** APPROVED → APPLIED.
     *
     * CRÍTICO: este método NO debe auto-modificar código, skills ni
     * memoria. Sólo marca la propuesta como APPLIED y registra el
     * timestamp + quién lo marcó. El cambio real se aplica externamente
     * (por un proceso humano/dev) — el sistema de learning sólo sigue el
     * ciclo.
     *
     * Compuerta HITL: PROPOSED → APPLIED directo está PROHIBIDO. Este
     * método lanza `LearningError` si la propuesta no está APPROVED.
     */
    const rec = await this.store.read(proposal_id);
    if (rec === null) {
      throw new LearningError(
        `Propuesta de learning '${proposal_id}' no encontrada; no se puede aplicar.`,
      );
    }
    if (rec.status === "proposed") {
      throw new LearningError(
        `Propuesta '${proposal_id}' sigue PROPOSED; HITL exige estado APPROVED antes de apply().`,
      );
    }
    if (rec.status === "review_required") {
      throw new LearningError(
        `Propuesta '${proposal_id}' está REVIEW_REQUIRED pero aún no APPROVED; no se puede aplicar sin aprobación HITL.`,
      );
    }
    if (rec.status === "rejected") {
      throw new LearningError(`Propuesta '${proposal_id}' fue REJECTED; no se puede aplicar.`);
    }
    if (rec.status === "superseded") {
      throw new LearningError(`Propuesta '${proposal_id}' fue SUPERSEDED; no se puede aplicar.`);
    }
    if (rec.status === "applied") {
      // Idempotente: re-aplicar una propuesta ya aplicada es un no-op que
      // devuelve true (la propuesta YA está aplicada).
      return true;
    }
    if (rec.status !== "approved") {
      throw new LearningError(
        `Propuesta '${proposal_id}' está en estado inesperado '${rec.status}'; no se puede aplicar.`,
      );
    }

    const now = new Date().toISOString();
    return this.store.update(proposal_id, {
      status: "applied" satisfies ProposalStatus,
      applied_at: now,
      // Conserva el aprobador original en reviewed_by; registra applied_by
      // en metadata.
      metadata: { ...rec.metadata, applied_by, applied_at: now },
    });
  }

  async supersede(proposal_id: string, new_proposal_id: string): Promise<boolean> {
    /** Marca `proposal_id` como SUPERSEDED por `new_proposal_id`. La nueva
     * propuesta NO se modifica — queda en su estado actual.
     *
     * Devuelve false si la vieja no existe o ya está en estado terminal
     * (APPLIED/REJECTED/SUPERSEDED). */
    const rec = await this.store.read(proposal_id);
    if (rec === null) return false;
    if (rec.status === "applied" || rec.status === "rejected" || rec.status === "superseded") {
      return false;
    }
    return this.store.update(proposal_id, {
      status: "superseded" satisfies ProposalStatus,
      metadata: { ...rec.metadata, superseded_by: new_proposal_id },
    });
  }

  // ------------------------------------------------------------------
  // Lectura
  // ------------------------------------------------------------------

  async get(proposal_id: string): Promise<LearningProposal | null> {
    return this.store.read(proposal_id);
  }

  async query(filter: LearningQueryFilter = {}): Promise<LearningProposal[]> {
    return this.store.query(filter);
  }

  async count(): Promise<number> {
    return this.store.count();
  }

  // ------------------------------------------------------------------
  // Conveniencia: introspección del ciclo
  // ------------------------------------------------------------------

  async pending_review(filter: { agent_id?: string | null; limit?: number } = {}): Promise<LearningProposal[]> {
    /** Propuestas en REVIEW_REQUIRED (opcionalmente por agente). */
    return this.query({ agent_id: filter.agent_id, status: "review_required", limit: filter.limit });
  }

  async approved_pending_apply(filter: { agent_id?: string | null; limit?: number } = {}): Promise<LearningProposal[]> {
    /** Propuestas APPROVED aún no APPLIED. */
    const recs = await this.query({ agent_id: filter.agent_id, status: "approved", limit: filter.limit });
    return recs.filter((r) => r.applied_at === null);
  }
}
