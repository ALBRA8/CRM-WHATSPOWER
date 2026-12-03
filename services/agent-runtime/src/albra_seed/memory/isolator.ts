/**
 * MemoryIsolator — validación de identidad y clave de aislamiento (T9, S4.4).
 *
 * Invariantes:
 * - La clave de aislamiento es (org_id, agent_id, domain, user_id, context_id)
 *   con org_id SIEMPRE primero.
 * - Un agent_id con prefijo D-014 `org:<X>` rechaza un org_id que no
 *   coincida con PermissionDeniedError, en TODAS las operaciones.
 */

import { MEMORY_ISOLATION_KEY_ORDER, ORG_IDENTITY_PREFIX } from "../core/constants.ts";
import { PermissionDeniedError } from "../core/errors.ts";
import type { MemoryRecord, MemoryWriteInput } from "../core/types.ts";

export class MemoryIsolator {
  /**
   * D-014: identidad de agente ligada a organización. `org:acme` sólo opera
   * con org_id "acme". Sin prefijo, la identidad es universal.
   */
  static validate_identity(org_id: string, agent_id: string): void {
    if (agent_id.startsWith(ORG_IDENTITY_PREFIX)) {
      const bound = agent_id.slice(ORG_IDENTITY_PREFIX.length);
      if (bound !== org_id) {
        throw new PermissionDeniedError(
          "identidad de agente pertenece a otra organización (D-014)",
          { agent_id, org_id, bound_org: bound },
        );
      }
    }
  }

  /** Clave de aislamiento canónica — org_id PRIMERO, orden congelado. */
  static isolation_key(parts: {
    org_id: string;
    agent_id: string;
    domain: string;
    user_id: string;
    context_id: string;
  }): string {
    // Serialización estable por orden fijo de MEMORY_ISOLATION_KEY_ORDER.
    const ordered = MEMORY_ISOLATION_KEY_ORDER.map((field) => parts[field]);
    return JSON.stringify(ordered);
  }

  static is_cross_org(requesting_org: string, record_org: string): boolean {
    return requesting_org !== record_org;
  }

  /** Valida + normaliza un input de escritura (org por defecto: ""). */
  static prepare(input: MemoryWriteInput): MemoryWriteInput {
    const org_id = input.org_id ?? "";
    MemoryIsolator.validate_identity(org_id, input.agent_id);
    return { ...input, org_id, agent_id: input.agent_id };
  }

  /** Doble verificación sobre un record ya materializado. */
  static assert_isolated(record: MemoryRecord, org_id: string): void {
    MemoryIsolator.validate_identity(org_id, record.agent_id);
    if (MemoryIsolator.is_cross_org(org_id, record.org_id)) {
      throw new PermissionDeniedError(
        "registro pertenece a otra organización",
        { record_org: record.org_id, requesting_org: org_id, id: record.id },
      );
    }
  }
}
