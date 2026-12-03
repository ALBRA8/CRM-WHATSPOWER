/**
 * AutonomyProfile — nivel + permisos del agente.
 * Ambas condiciones deben cumplirse para ejecutar: nivel Y permiso.
 */

import { AutonomyLevel } from "./levels.ts";

export class AutonomyProfile {
  level: number;
  readonly permissions: Set<string>;

  constructor(level: number = AutonomyLevel.L1_ANSWER, permissions: string[] = []) {
    this.level = level;
    this.permissions = new Set(permissions);
  }

  can(permission: string): boolean {
    if (this.permissions.has("*")) return true;
    return this.permissions.has(permission);
  }

  grant(...permissions: string[]): void {
    for (const permission of permissions) this.permissions.add(permission);
  }

  revoke(permission: string): void {
    this.permissions.delete(permission);
  }

  with_level(level: number): AutonomyProfile {
    const clone = new AutonomyProfile(level, [...this.permissions]);
    return clone;
  }

  snapshot(): { level: number; permissions: string[] } {
    return { level: this.level, permissions: [...this.permissions].sort() };
  }
}
