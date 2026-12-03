/**
 * EscalationPolicy — qué hacer cuando una aprobación expira.
 * Fase 1: marca de escalado (canal/destinatario). Notificación real en fase 2.
 */

export interface EscalationConfig {
  escalate_to?: string | null;
  channels?: string[];
}

export interface EscalationResult {
  escalated: boolean;
  escalate_to: string | null;
  channels: string[];
}

export class EscalationPolicy {
  private readonly config: EscalationConfig;

  constructor(config?: EscalationConfig) {
    this.config = config ?? {};
  }

  /** Evalúa el resultado de expiración y decide el escalamiento. */
  on_expire(): EscalationResult {
    return {
      escalated: Boolean(this.config.escalate_to),
      escalate_to: this.config.escalate_to ?? null,
      channels: this.config.channels ?? [],
    };
  }
}
