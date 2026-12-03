/**
 * Roles y permisos RBAC.
 *
 * "*" = wildcard total (solo admin). Los grants específicos se declaran por
 * rol; una especialización puede añadir roles SIN tocar la semilla.
 */

import type { Principal } from "../core/types.ts";

export const PERMISSIONS = [
  "execution:run",
  "execution:read",
  "execution:read:any",
  "approval:list",
  "approval:decide",
  "audit:read",
  "diagnostics:read",
  "memory:read",
  "memory:write",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface RoleDefinition {
  name: string;
  permissions: string[];
}

export const ROLES: Record<string, RoleDefinition> = {
  admin: { name: "admin", permissions: ["*"] },
  reviewer: {
    name: "reviewer",
    permissions: ["execution:read", "approval:list", "approval:decide", "audit:read"],
  },
  agent: { name: "agent", permissions: ["execution:run"] },
  auditor: { name: "auditor", permissions: ["audit:read", "diagnostics:read"] },
};

export function has_permission(principal: Principal, permission: string): boolean {
  if (principal.roles.includes("admin")) return true;
  if (principal.roles.some((r) => ROLES[r]?.permissions.includes("*"))) return true;
  // Grants directos del principal (p. ej. especializaciones).
  if (principal.permissions?.includes("*")) return true;
  if (principal.permissions?.includes(permission)) return true;
  const granted = new Set<string>();
  for (const role of principal.roles) {
    for (const p of ROLES[role]?.permissions ?? []) granted.add(p);
  }
  return granted.has(permission);
}

export function role_definition(name: string): RoleDefinition | null {
  return ROLES[name] ?? null;
}
