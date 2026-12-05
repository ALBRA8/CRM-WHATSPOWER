/**
 * Calentamiento de las rutas bot del CRM y memoria del CRM en dev
 * (TAREA 2026-12-05, TAREA A — evidencia y criterios en
 * `CONTEXTO CRM/08_SESSIONS/TAREA_2026-12-05_ARRANQUE_DEV_Y_TIMEOUT_2B.md`).
 *
 * Por qué existe: en `next dev` cada ruta se compila en la PRIMERA llamada
 * (medido en el PC del propietario: /api/bot/handoff 43,8 s · /api/health
 * 31,9 s). El arranque levantaba 2A y 2B contra un CRM frío y la comprobación
 * de campaña moría con `CRM_INALCANZABLE: … aborted due to timeout` antes de
 * que la ruta del consentimiento existiera. Aquí se golpean las rutas del
 * turno ANTES de levantar los demás servicios: 120 s de margen por ruta y el
 * código de respuesta SE IGNORA (401/409/422/500 también dejan la ruta
 * compilada — la autenticación corre dentro del handler, sin middleware delante).
 *
 * Este módulo no tiene estado ni efectos colaterales: se importa desde
 * `scripts/arrancar-ecosistema.mjs` y desde las pruebas unitarias
 * (`apps/web/tests/unit/calentar-rutas-bot.test.ts`).
 */

/** Las rutas bot que el ecosistema usa en el turno, en orden de calentamiento. */
export const RUTAS_BOT_TURNO = [
  '/api/bot/profile',
  '/api/bot/lock',
  '/api/bot/consentimiento',
  // El contexto del turno: misma forma que la llamada real del 2B (el eco de
  // organización se pide con la llave de bot; la identidad de prueba es
  // sintética y sin datos personales).
  '/api/bot/context?waIdentity=ecosistema-calentamiento',
]

/** Margen por ruta (medido: 43,8 s en el peor caso; 120 s deja margen). */
export const CALIENTE_TIMEOUT_POR_RUTA_MS = 120_000

/**
 * Heap (MB) que hereda el hijo del CRM en `--dev` si el entorno no define ya
 * NODE_OPTIONS: con 4096 el CRM medido deja de auto-reiniciarse («Server is
 * approaching the used memory threshold, restarting...») y queda listo en
 * 15-20 s. En `--prod` no se toca nada.
 */
export const MEMORIA_CRM_DEV_DEFAULT_MB = 4096

/**
 * NODE_OPTIONS del hijo del CRM en modo dev: SOLO si el entorno no lo define
 * ya (ni el `process.env` del lanzador ni el `.env` del CRM) para no pisar
 * una configuración del usuario. Devuelve null cuando hay que respetar lo
 * que el usuario puso.
 */
export function nodoOptionsCrmDev(nodeOptionsPreexistente) {
  if (typeof nodeOptionsPreexistente === 'string' && nodeOptionsPreexistente.trim() !== '') return null
  return `--max-old-space-size=${MEMORIA_CRM_DEV_DEFAULT_MB}`
}

/**
 * @typedef {Object} OpcionesCalentamiento
 * @property {string} baseUrl Base del CRM, p. ej. `http://127.0.0.1:3000`.
 * @property {string} [botApiKey] Llave de bot (BOT_API_KEY); va en `x-api-key`.
 * @property {string[]} [rutas] Rutas a calentar (default RUTAS_BOT_TURNO).
 * @property {number} [timeoutPorRutaMs] Margen por ruta (default 120 000 ms).
 * @property {typeof fetch} [fetchImpl] Inyectable para pruebas.
 */

/**
 * Calienta las rutas bot del turno: GET secuencial con `x-api-key`, un
 * AbortSignal de 120 s por ruta y CERO interpretación de la respuesta.
 *
 * Tolerante por diseño: una respuesta de error (401/422/500…) cuenta como
 * ruta compilada y un fallo de red o timeout de UNA ruta no aborta las
 * demás (el arranque continúa; la salud del CRM ya se verificó aparte y los
 * servicios que dependen de estas rutas fallarán después con su propio
 * diagnóstico, no por compilación en frío).
 *
 * Devuelve { duracionMs, total, calientes, resultados[] } donde cada
 * resultado es { ruta, respuesta: 'compilada' | 'sin_respuesta', ms }.
 *
 * @param {OpcionesCalentamiento} opciones
 */
export async function calentarRutasBot({
  baseUrl,
  botApiKey = '',
  rutas = RUTAS_BOT_TURNO,
  timeoutPorRutaMs = CALIENTE_TIMEOUT_POR_RUTA_MS,
  fetchImpl = fetch,
} = {}) {
  const inicio = Date.now()
  const resultados = []
  for (const ruta of rutas) {
    const url = `${baseUrl}${ruta}`
    const t0 = Date.now()
    let respuesta = 'compilada'
    try {
      const res = await fetchImpl(url, {
        headers: { 'x-api-key': botApiKey },
        signal: AbortSignal.timeout(timeoutPorRutaMs),
      })
      // Se ignora res.status a propósito. Se drena el cuerpo para no dejar
      // el socket colgado (la respuesta puede venir grande o cortada).
      await res.arrayBuffer().catch(() => {})
    } catch {
      respuesta = 'sin_respuesta'
    }
    resultados.push({ ruta, respuesta, ms: Date.now() - t0 })
  }
  const calientes = resultados.filter((r) => r.respuesta === 'compilada').length
  return { duracionMs: Date.now() - inicio, total: resultados.length, calientes, resultados }
}
