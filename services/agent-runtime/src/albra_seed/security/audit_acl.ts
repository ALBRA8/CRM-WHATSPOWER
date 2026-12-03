/**
 * AuditACL — solo principals con audit:read pueden leer auditoría.
 * La escritura de auditoría NO pasa por ACL (es obligación del runtime).
 */

import type { Principal } from "../core/types.ts";
import { has_permission } from "./roles.ts";

export function can_read_audit(principal: Principal | null): boolean {
  if (!principal) return false;
  return has_permission(principal, "audit:read");
}
