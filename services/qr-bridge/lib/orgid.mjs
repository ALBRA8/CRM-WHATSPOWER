/**
 * Pendiente 7 — el orgId es lo ÚNICO que entra por la API del puente y termina
 * como NOMBRE DE DIRECTORIO bajo SESSIONS_DIR. Un valor como `..`, `../otra`
 * o una ruta absoluta, sin validar, convertiría cualquier rmSync/rmdirSync del
 * ciclo de vida de sesiones en un borrado FUERA del directorio de sesiones.
 *
 * Valla 1 — la forma: `^[A-Za-z0-9_-]{1,64}$`. Son los ids del CRM
 * (p. ej. `mem`, `org`… prefijos + [a-z0-9]); cualquier otra cosa es inválida
 * y la ruta responde 400 ANTES de tocar disco.
 *
 * Valla 2 — el confinamiento: aunque la regex ya excluye `..`, `/` y `\`,
 * `rutaSesion` re-verifica que la ruta resuelta siga DENTRO de SESSIONS_DIR
 * (defensa en profundidad: si alguien relaja mañana la regex, el confinamiento
 * sigue de pie).
 */

import { resolve, sep } from "node:path";

export const RE_ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** orgId válido normalizado (recortado) o null. Nunca lanza. */
export function validarOrgId(orgId) {
  if (typeof orgId !== "string") return null;
  const v = orgId.trim();
  if (!RE_ORG_ID.test(v)) return null;
  // Rechazo explícito de lo que la regex ya excluye, por si algún día la
  // regex cambia: nada de segmentos de ruta ni absolutos.
  if (v === "." || v === "..") return null;
  return v;
}

/** El rechazo de orgId lleva su propio error para responder 400 con motivo. */
export class ErrorOrgInvalido extends Error {
  constructor(orgId) {
    super("orgId inválido");
    this.name = "ErrorOrgInvalido";
    // En el error queda SOLO la forma del rechazo, no el valor: los logs del
    // puente no deben acumular basura enviada por quien firma (puede ser un
    // atacante con el secreto o un cliente con un bug).
    this.motivo = RE_ORG_ID.test(String(orgId ?? ""))
      ? "orgId fuera de rango"
      : "orgId no casa con /^[A-Za-z0-9_-]{1,64}$/";
  }
}

/**
 * La ruta del directorio de sesión de una organización, DENTRO de
 * SESSIONS_DIR o error. Es la ÚNICA puerta por la que el puente convierte un
 * orgId en ruta de disco (mkdir, rmSync, existsSync de sesiones).
 */
export function rutaSesion(SESSIONS_DIR, orgId) {
  const v = validarOrgId(orgId);
  if (!v) throw new ErrorOrgInvalido(orgId);
  const base = resolve(SESSIONS_DIR);
  const ruta = resolve(base, v);
  const dentroDe =
    ruta === base ||
    ruta.startsWith(base.endsWith(sep) ? base : base + sep);
  if (!dentroDe) throw new ErrorOrgInvalido(orgId);
  return ruta;
}
