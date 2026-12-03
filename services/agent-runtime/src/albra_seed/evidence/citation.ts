/**
 * Citation gate — exige citas para afirmaciones fácticas
 * (espejo de evidence/citation.py).
 *
 * Interfaz para agentes que deben rechazar, marcar-no-verificado o pedir
 * evidencia antes de emitir una afirmación fáctica. El gate jamás fabrica
 * evidencia.
 */

import { ValidationError } from "../core/errors.ts";
import { new_id } from "../core/types.ts";

/** Acción decidida por el gate. */
export type CitationAction = "cite" | "refuse" | "unverified" | "request_evidence";

/** Decisión individual del gate de citas. */
export interface CitationDecision {
  decision_id: string;
  action: CitationAction;
  claim: string;
  evidence_id: string | null;
  reason: string | null;
  query: string | null;
  timestamp: string;
}

function make_decision(init: {
  action: CitationAction;
  claim: string;
  evidence_id?: string | null;
  reason?: string | null;
  query?: string | null;
}): CitationDecision {
  return {
    decision_id: new_id("citdec"),
    action: init.action,
    claim: init.claim,
    evidence_id: init.evidence_id ?? null,
    reason: init.reason ?? null,
    query: init.query ?? null,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Gate para exigir citas en afirmaciones fácticas.
 *
 * Métodos:
 *   require_evidence(claim)  -> marca a la espera de evidencia
 *   cite(claim, evidence_id) -> cita un evidence id concreto
 *   refuse(claim, reason)    -> rechaza afirmar (p. ej. ambiguo)
 *   mark_unverified(claim)   -> emite la afirmación sin evidencia
 *   request_evidence(query)  -> pide evidencia al sistema/usuario
 */
export class CitationGate {
  private _history: CitationDecision[] = [];

  /** Copia del historial de decisiones. */
  get history(): CitationDecision[] {
    return [...this._history];
  }

  require_evidence(claim: string): CitationDecision {
    const d = make_decision({
      action: "request_evidence",
      claim,
      reason: "evidence required before factual claim",
    });
    this._history.push(d);
    return d;
  }

  cite(claim: string, evidence_id: string): CitationDecision {
    if (!evidence_id) {
      throw new ValidationError("cite requires a non-empty evidence_id");
    }
    const d = make_decision({
      action: "cite",
      claim,
      evidence_id,
      reason: null,
    });
    this._history.push(d);
    return d;
  }

  refuse(claim: string, reason: string): CitationDecision {
    const d = make_decision({
      action: "refuse",
      claim,
      reason: reason || "refused without reason",
    });
    this._history.push(d);
    return d;
  }

  mark_unverified(claim: string, reason?: string | null): CitationDecision {
    const d = make_decision({
      action: "unverified",
      claim,
      reason: reason || "no supporting evidence available",
    });
    this._history.push(d);
    return d;
  }

  request_evidence(query: string): CitationDecision {
    const d = make_decision({
      action: "request_evidence",
      claim: query,
      query,
      reason: "evidence requested by citation gate",
    });
    this._history.push(d);
    return d;
  }

  has_citation_for(claim: string): boolean {
    return this._history.some(
      (d) => d.action === "cite" && d.claim === claim && !!d.evidence_id,
    );
  }

  refused(claim: string): boolean {
    return this._history.some((d) => d.action === "refuse" && d.claim === claim);
  }

  unverified(claim: string): boolean {
    return this._history.some((d) => d.action === "unverified" && d.claim === claim);
  }

  last(): CitationDecision | null {
    return this._history.length > 0 ? this._history[this._history.length - 1]! : null;
  }

  reset(): void {
    this._history = [];
  }
}
