/**
 * SkillLifecycle — seguimiento de instalación / activación / versiones
 * (espejo de skills/lifecycle.py).
 *
 * Una skill atraviesa varios estados durante su vida:
 *   PENDING    (recién registrada)
 *   ACTIVE     (validada + habilitada)
 *   INACTIVE   (deshabilitada, pero aún registrada)
 *   DEPRECATED (a punto de eliminarse)
 *   REMOVED    (desinstalada)
 *
 * Cada transición se registra con timestamp + razón para que la auditoría
 * pueda reconstruir la historia de cualquier skill.
 */

export type SkillState = "pending" | "active" | "inactive" | "deprecated" | "removed";

export const SKILL_STATES: readonly SkillState[] = [
  "pending",
  "active",
  "inactive",
  "deprecated",
  "removed",
] as const;

export interface LifecycleEvent {
  skill_id: string;
  from_state: SkillState | null;
  to_state: SkillState;
  reason: string;
  timestamp: string;
  metadata: Record<string, unknown>;
}

const VALID_TRANSITIONS: Record<SkillState, readonly SkillState[]> = {
  pending: ["active", "inactive", "removed"],
  active: ["inactive", "deprecated", "removed"],
  inactive: ["active", "deprecated", "removed"],
  deprecated: ["removed", "inactive"],
  removed: [],
};

export class InvalidTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTransitionError";
  }
}

export class SkillNotInstalledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillNotInstalledError";
  }
}

export interface LifecycleEventInit {
  skill_id: string;
  from_state: SkillState | null;
  to_state: SkillState;
  reason: string;
  metadata?: Record<string, unknown>;
}

function make_event(init: LifecycleEventInit): LifecycleEvent {
  return {
    skill_id: init.skill_id,
    from_state: init.from_state,
    to_state: init.to_state,
    reason: init.reason,
    timestamp: new Date().toISOString(),
    metadata: { ...(init.metadata ?? {}) },
  };
}

export class SkillLifecycle {
  private readonly states = new Map<string, SkillState>();
  private readonly versions = new Map<string, string>();
  private readonly history: LifecycleEvent[] = [];

  install(skill_id: string, version = "1.0.0"): SkillState {
    if (this.states.has(skill_id)) {
      throw new SkillNotInstalledError(`skill '${skill_id}' ya instalada`);
    }
    this.states.set(skill_id, "pending");
    this.versions.set(skill_id, version);
    this.history.push(
      make_event({ skill_id, from_state: null, to_state: "pending", reason: "installed" }),
    );
    return "pending";
  }

  activate(skill_id: string, reason = "activated"): SkillState {
    return this.transition(skill_id, "active", reason);
  }

  deactivate(skill_id: string, reason = "deactivated"): SkillState {
    return this.transition(skill_id, "inactive", reason);
  }

  deprecate(skill_id: string, reason = "deprecated"): SkillState {
    return this.transition(skill_id, "deprecated", reason);
  }

  remove(skill_id: string, reason = "removed"): SkillState {
    return this.transition(skill_id, "removed", reason);
  }

  upgrade_version(skill_id: string, new_version: string): string {
    const current = this.states.get(skill_id);
    if (current === undefined) {
      throw new SkillNotInstalledError(`skill '${skill_id}' no instalada`);
    }
    const old = this.versions.get(skill_id) ?? "unknown";
    this.versions.set(skill_id, new_version);
    this.history.push(
      make_event({
        skill_id,
        from_state: current,
        to_state: current,
        reason: `version upgrade ${old} -> ${new_version}`,
        metadata: { old_version: old, new_version },
      }),
    );
    return new_version;
  }

  state(skill_id: string): SkillState | null {
    return this.states.get(skill_id) ?? null;
  }

  version(skill_id: string): string | null {
    return this.versions.get(skill_id) ?? null;
  }

  is_active(skill_id: string): boolean {
    return this.states.get(skill_id) === "active";
  }

  history_for(skill_id?: string | null): LifecycleEvent[] {
    if (skill_id === undefined || skill_id === null) {
      return [...this.history];
    }
    return this.history.filter((e) => e.skill_id === skill_id);
  }

  all_states(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [sid, s] of this.states) out[sid] = s;
    return out;
  }

  private transition(skill_id: string, to_state: SkillState, reason: string): SkillState {
    const current = this.states.get(skill_id);
    if (current === undefined) {
      throw new SkillNotInstalledError(`skill '${skill_id}' no instalada`);
    }
    const allowed = VALID_TRANSITIONS[current] ?? [];
    if (!allowed.includes(to_state)) {
      throw new InvalidTransitionError(
        `transición inválida ${current} -> ${to_state} para skill '${skill_id}'`,
      );
    }
    this.states.set(skill_id, to_state);
    this.history.push(make_event({ skill_id, from_state: current, to_state, reason }));
    return to_state;
  }
}
