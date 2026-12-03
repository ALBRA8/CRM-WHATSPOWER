/**
 * SkillRegistry — registro/validación/ejecución/versionado de skills
 * (espejo de skills/registry.py).
 *
 * Las skills se instalan DESPUÉS de la inicialización de la semilla sin
 * modificar el núcleo. Cada `SkillContract` se empareja con un handler
 * callable y se tracked por `SkillLifecycle`.
 */

import { NotFoundError } from "../core/errors.ts";
import type { RunContext } from "../core/types.ts";
import type { SkillContract } from "./contract.ts";
import {
  SkillExecutor,
  type SkillExecutionTrace,
  type SkillHandler,
  type SkillToolResult,
} from "./executor.ts";
import { SkillLifecycle } from "./lifecycle.ts";
import { SkillValidator, type SkillValidationResult } from "./validator.ts";

export interface SkillRecord {
  contract: SkillContract;
  handler: SkillHandler;
  enabled: boolean;
  metadata: Record<string, unknown>;
}

export class SkillRegistry {
  private readonly skills = new Map<string, SkillRecord>();
  private readonly validator: SkillValidator;
  private readonly lifecycle: SkillLifecycle;
  private readonly executor: SkillExecutor;

  constructor(deps: {
    validator?: SkillValidator;
    executor?: SkillExecutor;
    lifecycle?: SkillLifecycle;
  } = {}) {
    this.validator = deps.validator ?? new SkillValidator();
    this.lifecycle = deps.lifecycle ?? new SkillLifecycle();
    this.executor =
      deps.executor ?? new SkillExecutor({ validator: this.validator, lifecycle: this.lifecycle });
  }

  // --------------------------------------------------------------
  // Registro / eliminación
  // --------------------------------------------------------------

  register(
    contract: SkillContract,
    handler: SkillHandler,
    opts: { metadata?: Record<string, unknown>; validate?: boolean } = {},
  ): SkillValidationResult {
    if (this.skills.has(contract.name)) {
      throw new Error(`skill ya registrada: ${contract.name}`);
    }
    let result: SkillValidationResult = { valid: true, errors: [], warnings: [] };
    if (opts.validate !== false) {
      result = this.validator.validate(contract);
      if (!result.valid) return result;
    }
    this.skills.set(contract.name, {
      contract,
      handler,
      enabled: true,
      metadata: { ...(opts.metadata ?? {}) },
    });
    this.lifecycle.install(contract.skill_id, contract.version);
    this.lifecycle.activate(contract.skill_id, "registered");
    return result;
  }

  remove(skill_id: string): boolean {
    // Acepta tanto el skill_id como el name como clave de búsqueda.
    const key = this.resolve_key(skill_id);
    if (key === null) return false;
    const rec = this.skills.get(key);
    if (rec === undefined) return false;
    this.skills.delete(key);
    this.lifecycle.remove(rec.contract.skill_id, "unregistered");
    return true;
  }

  // --------------------------------------------------------------
  // Búsqueda / estado
  // --------------------------------------------------------------

  get(skill_id: string): SkillContract {
    return this.require(skill_id).contract;
  }

  get_handler(skill_id: string): SkillHandler {
    return this.require(skill_id).handler;
  }

  list(): string[] {
    return [...this.skills.keys()];
  }

  list_enabled(): string[] {
    return [...this.skills.entries()]
      .filter(([, r]) => r.enabled && this.lifecycle.is_active(r.contract.skill_id))
      .map(([name]) => name);
  }

  is_enabled(skill_id: string): boolean {
    const rec = this.lookup(skill_id);
    if (rec === null) return false;
    return rec.enabled && this.lifecycle.is_active(rec.contract.skill_id);
  }

  disable(skill_id: string): void {
    const rec = this.require(skill_id);
    rec.enabled = false;
    this.lifecycle.deactivate(rec.contract.skill_id, "disabled");
  }

  enable(skill_id: string): void {
    const rec = this.require(skill_id);
    rec.enabled = true;
    this.lifecycle.activate(rec.contract.skill_id, "enabled");
  }

  upgrade_version(skill_id: string, new_version: string): string {
    const rec = this.require(skill_id);
    rec.contract = rec.contract.with_updates({ version: new_version });
    this.lifecycle.upgrade_version(rec.contract.skill_id, new_version);
    return new_version;
  }

  // --------------------------------------------------------------
  // Ejecución
  // --------------------------------------------------------------

  async execute(
    skill_id: string,
    args: Record<string, unknown>,
    opts: {
      caller_permissions?: Iterable<string> | null;
      context?: RunContext | null;
    } = {},
  ): Promise<SkillToolResult> {
    const rec = this.require(skill_id);
    return this.executor.execute(rec.contract, rec.handler, args, {
      caller_permissions: opts.caller_permissions,
      context: opts.context ?? null,
    });
  }

  // --------------------------------------------------------------
  // Snapshot
  // --------------------------------------------------------------

  snapshot(): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const [, r] of this.skills) {
      const state = this.lifecycle.state(r.contract.skill_id);
      out.push({
        skill_id: r.contract.skill_id,
        name: r.contract.name,
        version: r.contract.version,
        enabled: r.enabled,
        lifecycle_state: state,
        permissions: [...r.contract.permissions],
        risk_level: r.contract.risk_level,
      });
    }
    return out;
  }

  // --------------------------------------------------------------
  // Internos
  // --------------------------------------------------------------

  private resolve_key(identifier: string): string | null {
    /** Dado un id que puede ser el name O el skill_id, devuelve la clave
     * del mapa (que es el name). */
    if (this.skills.has(identifier)) return identifier;
    for (const [name, rec] of this.skills) {
      if (rec.contract.skill_id === identifier) return name;
    }
    return null;
  }

  private lookup(identifier: string): SkillRecord | null {
    const key = this.resolve_key(identifier);
    return key === null ? null : (this.skills.get(key) ?? null);
  }

  private require(identifier: string): SkillRecord {
    const rec = this.lookup(identifier);
    if (rec === null) {
      throw new NotFoundError(`skill no encontrada: ${identifier}`);
    }
    return rec;
  }

  get executor_component(): SkillExecutor {
    return this.executor;
  }

  get lifecycle_component(): SkillLifecycle {
    return this.lifecycle;
  }

  get validator_component(): SkillValidator {
    return this.validator;
  }
}

export type { SkillExecutionTrace, SkillHandler, SkillToolResult };
