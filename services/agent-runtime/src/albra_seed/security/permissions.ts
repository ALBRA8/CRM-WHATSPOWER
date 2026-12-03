/**
 * Permissions — RBAC grant/revoke/has (espejo de security/permissions.py).
 *
 * Cadena de permisos en la semilla:
 *
 *     ROLE → PERMISSION → CAPABILITY → TOOL → ACTION
 *
 * Este módulo modela el segmento ROLE → PERMISSION → CAPABILITY. El firewall
 * y el motor de políticas completan la cadena (CAPABILITY → TOOL → ACTION).
 *
 * Los permisos son STRINGS (no enums): las capas de especialización definen
 * su propio namespace de capacidades (p. ej. "tool.execute.http"). La semilla
 * NO trae permisos de dominio.
 *
 * DEFAULT-DENY: `has(role, perm)` devuelve false salvo concesión explícita.
 *
 * NOTA: los tipos `RbacRole`/`RbacRoleRegistry` son el espejo local de
 * `security/roles.py` (Role/RoleRegistry). El roles.ts existente sigue un
 * diseño más plano (PERMISSIONS/ROLES/has_permission) y NO se toca: módulos
 * separados con roles similares es válido en este espejo.
 */

import { ValidationError } from "../core/errors.ts";
import { new_id } from "../core/types.ts";

/** Rol RBAC — paquete nombrado de permisos (espejo de security/roles.py). */
export class RbacRole {
  readonly role_id: string;
  name: string;
  description = "";
  permissions: string[] = [];
  parent_role_id: string | null = null;
  /** Los roles de sistema no se pueden sobreescribir ni borrar. */
  is_system = false;
  metadata: Record<string, unknown> = {};
  created_at: string;

  constructor(init: {
    role_id?: string;
    name: string;
    description?: string;
    permissions?: string[];
    parent_role_id?: string | null;
    is_system?: boolean;
    metadata?: Record<string, unknown>;
    created_at?: string;
  }) {
    this.role_id = init.role_id ?? new_id("role");
    this.name = init.name;
    this.description = init.description ?? "";
    this.permissions = [...(init.permissions ?? [])];
    this.parent_role_id = init.parent_role_id ?? null;
    this.is_system = init.is_system ?? false;
    this.metadata = { ...(init.metadata ?? {}) };
    this.created_at = init.created_at ?? new Date().toISOString();
  }

  has_permission(permission_id: string): boolean {
    return this.permissions.includes(permission_id);
  }

  grant(permission_id: string): void {
    if (!this.permissions.includes(permission_id)) this.permissions.push(permission_id);
  }

  revoke(permission_id: string): void {
    const idx = this.permissions.indexOf(permission_id);
    if (idx >= 0) this.permissions.splice(idx, 1);
  }
}

/** Registro en memoria de roles RBAC (espejo de security/roles.py). */
export class RbacRoleRegistry {
  private _roles = new Map<string, RbacRole>();

  constructor() {
    // Rol de sistema built-in: anonymous — jamás borrado, sin permisos.
    const anon = new RbacRole({
      role_id: "anonymous",
      name: "anonymous",
      description: "Default role for unauthenticated principals. No permissions.",
      is_system: true,
    });
    this._roles.set(anon.role_id, anon);
  }

  register(role: RbacRole): RbacRole {
    const existing = this._roles.get(role.role_id);
    if (existing && existing.is_system) {
      throw new ValidationError(`cannot overwrite system role: ${role.role_id}`);
    }
    this._roles.set(role.role_id, role);
    return role;
  }

  get(role_id: string): RbacRole | null {
    return this._roles.get(role_id) ?? null;
  }

  /** Exige la existencia del rol; si no, error "no encontrado". */
  require(role_id: string): RbacRole {
    const role = this.get(role_id);
    if (role === null) throw new Error(`role not found: ${role_id}`);
    return role;
  }

  list_roles(): RbacRole[] {
    return [...this._roles.values()];
  }

  delete(role_id: string): boolean {
    const role = this._roles.get(role_id);
    if (!role || role.is_system) return false;
    this._roles.delete(role_id);
    return true;
  }

  /** Reúne los permisos de los roles dados + sus padres. */
  permissions_for(role_ids: string[]): Set<string> {
    const seen = new Set<string>();
    const permissions = new Set<string>();
    const stack = [...role_ids];
    while (stack.length > 0) {
      const rid = stack.pop() as string;
      if (seen.has(rid)) continue;
      seen.add(rid);
      const role = this._roles.get(rid);
      if (!role) continue;
      for (const p of role.permissions) permissions.add(p);
      if (role.parent_role_id) stack.push(role.parent_role_id);
    }
    return permissions;
  }
}

/**
 * Un permiso individual (concesión de capacidad).
 *
 * `id` es la ruta de capacidad con puntos (p. ej. "tool.execute.http").
 * Jerárquico: conceder "tool.execute" implica "tool.execute.http" (ver
 * `matches`). `is_dangerous` marca permisos que exigen HITL aun con
 * autonomía alta (DEFAULT-DENY sobre permisos peligrosos).
 */
export class Permission {
  permission_id: string;
  id: string;
  description = "";
  is_dangerous = false;
  requires_audit = false;
  metadata: Record<string, unknown> = {};
  created_at: string;

  constructor(init: {
    permission_id?: string;
    id: string;
    description?: string;
    is_dangerous?: boolean;
    requires_audit?: boolean;
    metadata?: Record<string, unknown>;
    created_at?: string;
  }) {
    this.permission_id = init.permission_id ?? new_id("perm");
    this.id = init.id;
    this.description = init.description ?? "";
    this.is_dangerous = init.is_dangerous ?? false;
    this.requires_audit = init.requires_audit ?? false;
    this.metadata = { ...(init.metadata ?? {}) };
    this.created_at = init.created_at ?? new Date().toISOString();
  }

  /** Coincidencia jerárquica: "tool.execute" cubre "tool.execute.http". */
  matches(requested: string): boolean {
    if (this.id === requested) return true;
    const prefix = this.id.endsWith(".") ? this.id : this.id + ".";
    return requested.startsWith(prefix);
  }
}

/** Resuelve el id de rol desde Role | string (espejo del Python). */
function role_id_of(role: RbacRole | string): string {
  return typeof role === "string" ? role : role.role_id;
}

/** Resuelve el id de permiso desde Permission | string. */
function permission_id_of(permission: Permission | string): string {
  return typeof permission === "string" ? permission : permission.id;
}

/**
 * Registro de permisos + concesiones rol→permiso.
 *
 * DEFAULT-DENY: `has(role, perm)` es false salvo concesión explícita (o un
 * permiso padre en la jerarquía que lo cubra).
 */
export class PermissionRegistry {
  private _permissions = new Map<string, Permission>();
  /** role_id -> Set(permission_id) */
  private _grants = new Map<string, Set<string>>();
  readonly roles: RbacRoleRegistry;

  constructor(roles?: RbacRoleRegistry) {
    this.roles = roles ?? new RbacRoleRegistry();
  }

  // -- catálogo de permisos ------------------------------------------------

  register(permission: Permission): Permission {
    this._permissions.set(permission.id, permission);
    return permission;
  }

  get_permission(permission_id: string): Permission | null {
    return this._permissions.get(permission_id) ?? null;
  }

  list_permissions(): Permission[] {
    return [...this._permissions.values()];
  }

  // -- concesiones ---------------------------------------------------------

  /** Concede un permiso a un rol. Idempotente. */
  grant(role: RbacRole | string, permission: Permission | string): void {
    const role_id = role_id_of(role);
    const perm_id = permission_id_of(permission);
    // Validar que el rol exista (no se auto-registran roles desconocidos:
    // explícito es mejor que implícito).
    if (this.roles.get(role_id) === null) {
      throw new Error(`cannot grant to unknown role: ${role_id}`);
    }
    // Si llegó un string desconocido, se auto-registra un permiso stub
    // (el llamador puede enriquecerlo después).
    if (typeof permission === "string" && !this._permissions.has(permission)) {
      this._permissions.set(permission, new Permission({ id: permission }));
    }
    const grants = this._grants.get(role_id) ?? new Set<string>();
    grants.add(perm_id);
    this._grants.set(role_id, grants);
    // Espejo sobre el objeto Role para introspección.
    const role_obj = this.roles.get(role_id);
    if (role_obj !== null) role_obj.grant(perm_id);
  }

  revoke(role: RbacRole | string, permission: Permission | string): boolean {
    const role_id = role_id_of(role);
    const perm_id = permission_id_of(permission);
    const granted = this._grants.get(role_id);
    if (!granted || !granted.has(perm_id)) return false;
    granted.delete(perm_id);
    const role_obj = this.roles.get(role_id);
    if (role_obj !== null) role_obj.revoke(perm_id);
    return true;
  }

  /**
   * DEFAULT-DENY: true sólo si una concesión explícita (o un permiso padre
   * jerárquico del mismo rol) cubre el permiso solicitado.
   */
  has(role: RbacRole | string, permission: Permission | string): boolean {
    const role_id = role_id_of(role);
    const requested = permission_id_of(permission);
    const granted = this._grants.get(role_id) ?? new Set<string>();
    // Coincidencia directa.
    if (granted.has(requested)) return true;
    // Jerárquico: ¿algún permiso concedido cubre `requested`?
    for (const granted_perm_id of granted) {
      const perm = this._permissions.get(granted_perm_id);
      if (perm && perm.matches(requested)) return true;
      // Chequeo jerárquico manual (cubre concesiones sólo-string).
      const prefix = granted_perm_id.endsWith(".") ? granted_perm_id : granted_perm_id + ".";
      if (requested.startsWith(prefix)) return true;
    }
    return false;
  }

  /** True si ALGUNO de los roles tiene el permiso. */
  has_any(role_ids: string[], permission: Permission | string): boolean {
    return role_ids.some((rid) => this.has(rid, permission));
  }
}
