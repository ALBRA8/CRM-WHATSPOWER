/**
 * 2026-12-14 — Timeouts hacia el CRM y hacia el proxy LLM.
 *
 * Antes estaban fijos: 10 s para las llamadas a /api/bot/* (bot_client y la
 * entrega del turn_executor) y 60 s para el proxy LLM. En --dev la primera
 * llamada a una ruta compila y puede pasar de 10 s, y el turno se abortaba sin
 * decir qué URL había esperado ni cuánto. Ahora se pueden subir por entorno
 * SIN cambiar los defaults:
 *
 *   AGENT_CRM_TIMEOUT_MS   (defecto 10 000)
 *   AGENT_LLM_TIMEOUT_MS   (defecto 60 000)
 *
 * Si la configuración trae un timeout explícito (bot_api.timeout_ms), ese manda.
 */
export interface AbortLogger {
  warn(event: string, fields?: Record<string, unknown>): void;
}

const DEFAULT_CRM_MS = 10_000;
const DEFAULT_LLM_MS = 60_000;

function de_entorno(nombre: string): number | null {
  const crudo = (process.env[nombre] ?? "").trim();
  if (!crudo) return null;
  const n = Number(crudo);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

export function crm_timeout_ms(configurado?: number): number {
  return configurado ?? de_entorno("AGENT_CRM_TIMEOUT_MS") ?? DEFAULT_CRM_MS;
}

export function llm_timeout_ms(configurado?: number): number {
  return configurado ?? de_entorno("AGENT_LLM_TIMEOUT_MS") ?? DEFAULT_LLM_MS;
}
