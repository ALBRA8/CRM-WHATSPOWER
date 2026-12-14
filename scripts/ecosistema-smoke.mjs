/**
 * Smoke del ecosistema WhatsPower — `pnpm ecosistema:smoke`.
 *
 * Requiere el ecosistema LEVANTADO en desarrollo:
 *
 *   pnpm ecosistema:start --dev --no-browser
 *
 * y PostgreSQL arriba. Lo que ejercita, paso a paso, contra los procesos
 * REALES (CRM :3000, agent-runtime :3005, 2A :3003, 2B :3004):
 *
 *   1. Mensaje entrante simulado (la puerta de mocks de WhatsApp del CRM) →
 *      bandeja → despacho firmado → agent-runtime → respuesta del agente.
 *   2. La respuesta queda MARCADA COMO IA en la bandeja (ai_generated, origin).
 *   3. Herramientas del agente: guardar_ficha, mover_etapa, escalar_humano —
 *      cada una con su efecto visible en el CRM.
 *   4. Compuertas: humano activo (handoff) e IA pausada — el turno NO se
 *      despacha y el agente no contesta.
 *   5. Campaña de 2B con un contacto SIN consentimiento → SKIPPED y SENT=0,
 *      con el eco de organización del CRM correcto (sin TENANT_MISMATCH).
 *
 * El "cerebro" del agente es un LLM FALSO local (OpenAI-compatible, con guion
 * por paso): la llave de IA de la organización se repunta TEMPORALMENTE al
 * servidor falso mientras dura la prueba y SE RESTAURA al terminar (también
 * ante un error a mitad de ejecución y ante SIGINT/SIGTERM — todo lo que el
 * smoke toca queda como estaba).
 *
 * SEGURIDAD DE LOS DATOS (2026-12-05):
 *   - El smoke se niega a correr si la BD del CRM no parece instancia de
 *     prueba (nombre terminado en _test o _dev), salvo que se pase la bandera
 *     explícita --instancia-de-prueba.
 *   - NO es destructivo con la conexión real: si la instancia ya tiene un
 *     número conectado se REUTILIZA su phone_number_id (con el arranque en
 *     --dev, META_GRAPH_BASE_URL apunta al mock del CRM y el envío sale por el
 *     simulador); solo en una instancia sin conexión se crea una de humo.
 *   - TODO lo que crea queda ETIQUETADO: contactos «Humo de Prueba
 *     (ecosistema-smoke)», mensajes con marcadores [SMOKE-n], etapas
 *     SMOKE_* del pipeline, campaña «ecosistema-smoke-…» en 2B.
 *   - Al terminar (en el finally, con cualquier excepción, y ante
 *     SIGINT/SIGTERM) RESTAURA credencial de IA e interruptor del agente,
 *     elimina la credencial de WhatsApp de humo (SOLO si se creó) y BORRA sus
 *     datos (contactos con conversaciones/mensajes/leads/despachos en cascada,
 *     etapas SMOKE_* y la campaña de 2B). Cada paso imprime OK/FALLA y el
 *     proceso sale 0 solo si TODOS los pasos pasaron.
 */
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PADRE = path.dirname(RAIZ)
const DIR_CRM_WEB = path.join(RAIZ, 'apps', 'web')
const DIR_2B = process.env.WHATSPOWER_2B_DIR ?? path.join(PADRE, 'WHATSPOWER-ULTRA')

/** El SQLite de 2B (node:sqlite) se carga por require: es builtin experimental
 * y así el módulo no se resuelve en tiempo de empaquetado/pruebas. */
const requerir = createRequire(import.meta.url)

const PUERTO_CRM = Number(process.env.PORT ?? 3000)
const PUERTO_AGENT = Number(process.env.AGENT_RUNTIME_PORT ?? 3005)
const PUERTO_2A = Number(process.env.PORT_2A ?? 3003)
const PUERTO_2B = Number(process.env.PORT_2B ?? 3004)

/** Etiqueta con la que el smoke MARCA todo lo que crea (y por la que lo borra). */
export const ETIQUETA_HUMO = 'ecosistema-smoke'

const resultados = []
function paso(nombre, ok, detalle = '') {
  resultados.push({ nombre, ok, detalle })
  console.log(`${ok ? '[OK]  ' : '[FALLA]'} ${nombre}${detalle ? ` — ${detalle}` : ''}`)
}
function terminar() {
  console.log('============================================================')
  const fallas = resultados.filter((r) => !r.ok)
  for (const r of resultados) console.log(`${r.ok ? '  ✓' : '  ✗'} ${r.nombre}`)
  if (fallas.length > 0) {
    console.error(`SMOKE: FALLA (${fallas.length} de ${resultados.length} pasos)`)
    process.exit(1)
  }
  console.log(`SMOKE: OK (${resultados.length} pasos)`)
  process.exit(0)
}

function leerEnv(rutaEnv) {
  if (!fs.existsSync(rutaEnv)) return {}
  const res = {}
  for (const linea of fs.readFileSync(rutaEnv, 'utf8').split(/\r?\n/)) {
    const limpia = linea.trim()
    if (!limpia || limpia.startsWith('#')) continue
    const idx = limpia.indexOf('=')
    if (idx <= 0) continue
    let v = limpia.slice(idx + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    res[limpia.slice(0, idx).trim()] = v
  }
  return res
}

const nano = () => crypto.randomBytes(9).toString('hex') // ids con el mismo espíritu que newId
const idDe = (prefijo) => `${prefijo}_smoke_${nano()}`

// ------------------------------------------------------------ infrastructura

async function salud(url) {
  try {
    // 2 s era demasiado para un equipo con poca RAM: con el CRM en dev
    // compilando o el disco ocupado, /api/health tarda 1,6-6 s y el smoke
    // declaraba «caído» un servicio que estaba perfectamente vivo. Un falso
    // negativo aquí invalida toda la prueba, así que se da margen. (23d53b3)
    //
    // 10 s tampoco basta cuando `next dev` compila la ruta en frío: medido en
    // este PC, /api/health tras cambiar de rama tardó **31,9 s** (y 26-32 s en
    // varias tomas) y el paso 0 daba el CRM por caído. El probe solo pregunta
    // «¿está el servicio?»; esperar de más no debilita ninguna aserción.
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
    return res.ok
  } catch {
    return false
  }
}

async function esperar(condicion, timeoutMs, cadaMs = 1000) {
  const inicio = Date.now()
  while (Date.now() - inicio < timeoutMs) {
    const valor = await condicion()
    if (valor) return valor
    await new Promise((r) => setTimeout(r, cadaMs))
  }
  return null
}

function cifrarToken(claveBase64, plano) {
  const key = Buffer.from(claveBase64, 'base64')
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY debe ser 32 bytes en base64')
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(plano, 'utf8'), cipher.final()])
  return { cipher: enc.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') }
}

/** El LLM FALSO: OpenAI-compatible, guiado por MARCADORES del mensaje del
 * cliente (no por un guion consumido en orden: el bucle de herramientas del
 * agente hace un número de llamadas que no conocemos de antemano). Si el
 * turno ya trae resultados de herramientas (role:"tool"), responde con el
 * texto final; si no, pide la herramienta del escenario. */
function arrancarLlmFalso() {
  let llamadas = 0
  const servidor = http.createServer((req, res) => {
    const trozos = []
    req.on('data', (c) => trozos.push(c))
    req.on('end', () => {
      if (!req.url.includes('/chat/completions')) {
        res.writeHead(404).end(JSON.stringify({ error: { code: 'not_found' } }))
        return
      }
      llamadas++
      let cuerpo = {}
      try { cuerpo = JSON.parse(Buffer.concat(trozos).toString('utf8')) } catch {}
      const mensajes = Array.isArray(cuerpo.messages) ? cuerpo.messages : []
      const ultimaTarea = [...mensajes].reverse().find((m) => m.role === 'user')?.content ?? ''
      // «Este turno ya ejecutó una herramienta» = hay un resultado `tool`
      // DESPUÉS del último mensaje del cliente. Mirar solo si existe algún
      // `tool` en el payload era un error: en un SEGUNDO turno de la misma
      // conversación el historial ya trae el resultado del turno anterior, el
      // falso respondía texto y la herramienta no se pedía nunca (por eso
      // `mover_etapa` fallaba solo cuando reusaba la conversación). (21fea99)
      const roles = mensajes.map((m) => m.role)
      const conResultados = roles.lastIndexOf('tool') > roles.lastIndexOf('user')
      let mensaje
      if (ultimaTarea.includes('[SMOKE-1]')) {
        mensaje = conResultados
          ? { content: 'Listo, anoté tu zona de interés y te escribo en un momento.' }
          : { tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'guardar_ficha', arguments: JSON.stringify({ ficha: { zona: 'Chapinero', presupuesto: '3 millones' } }) } }] }
      } else if (ultimaTarea.includes('[SMOKE-2]')) {
        mensaje = conResultados
          ? { content: 'Te moví de etapa, seguimos adelante.' }
          : { tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'mover_etapa', arguments: JSON.stringify({ stage: etapaParaMover ?? 'SMOKE_AVANZAR' }) } }] }
      } else if (ultimaTarea.includes('[SMOKE-3]')) {
        mensaje = conResultados
          ? { content: 'Te paso con una persona del equipo.' }
          : { tool_calls: [{ id: 'call_3', type: 'function', function: { name: 'escalar_humano', arguments: JSON.stringify({ reason: 'cliente' }) } }] }
      } else {
        mensaje = { content: 'Hola, soy la respuesta de humo del LLM falso.' }
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { content: mensaje.content ?? '', tool_calls: mensaje.tool_calls } }],
          usage: { total_tokens: 7 },
        })
      )
    })
  })
  return new Promise((resolve) => {
    servidor.listen(0, '127.0.0.1', () => {
      const { port } = servidor.address()
      resolve({
        base_url: `http://127.0.0.1:${port}`,
        fijarEtapaMover: (etapa) => { etapaParaMover = etapa },
        llamadas: () => llamadas,
        cerrar: () => new Promise((r) => servidor.close(r)),
      })
    })
  })
}
let etapaParaMover = 'SMOKE_AVANZAR'

// ------------------------------------------------- instancia de prueba (guard)

/** Nombre de la base de datos de una URL de conexión (postgres://…/nombre?…). */
export function nombreBaseDe(url) {
  if (!url || typeof url !== 'string') return null
  try {
    const u = new URL(url)
    const nombre = (u.pathname ?? '').replace(/^\//, '').split('?')[0]
    if (nombre) return decodeURIComponent(nombre)
  } catch { /* formato no-URL: se intenta con regexp */ }
  const m = String(url).match(/\/([^/?#]+)(?:\?|#|$)/)
  return m ? decodeURIComponent(m[1]) : null
}

/** ¿El nombre de la BD PARECE de instancia de prueba? (_test / _dev al final) */
export function pareceInstanciaDePrueba(nombre) {
  if (!nombre || typeof nombre !== 'string') return false
  return /(?:_test|_dev)$/i.test(nombre.trim())
}

/**
 * El smoke RESTAURA y BORRA datos: solo corre contra instancias de prueba.
 * La BD pasa si su nombre termina en _test/_dev; si no, solo con la bandera
 * explícita --instancia-de-prueba (a sabiendas).
 */
export function comprobarInstanciaDePrueba({ databaseUrl, banderaExplicita = false }) {
  const nombre = nombreBaseDe(databaseUrl)
  if (pareceInstanciaDePrueba(nombre)) {
    return { ok: true, nombre, motivo: `la BD «${nombre}» termina en _test/_dev` }
  }
  if (banderaExplicita) {
    return { ok: true, nombre, motivo: `bandera --instancia-de-prueba explícita (la BD «${nombre ?? '¿?'}» NO parece de prueba: bajo tu responsabilidad)` }
  }
  return {
    ok: false,
    nombre,
    motivo:
      `la BD del CRM «${nombre ?? '¿?'}» no parece instancia de prueba (no termina en _test ni _dev)` +
      ` — el smoke borra y restaura datos: renombra la BD (…_test / …_dev) o pasa --instancia-de-prueba a sabiendas`,
  }
}

// -------------------------- restauración del estado (credenciales e interruptor)

/** FOTO ANTES DE TOCAR NADA: credencial de IA de la org e interruptor del agente. */
export async function capturarEstadoOriginal(sql, orgId) {
  const credencialIa = (await sql`SELECT * FROM ai_credentials WHERE organization_id = ${orgId} LIMIT 1`)[0] ?? null
  const perfil = (await sql`SELECT enabled FROM agent_profile WHERE organization_id = ${orgId} LIMIT 1`)[0] ?? null
  return {
    credencialIa,
    /** null = la org no tiene fila de agent_profile (el UPDATE del humo no tocó nada). */
    interruptorAgente: perfil ? Boolean(perfil.enabled) : null,
  }
}

/**
 * MUTACIONES del smoke: credencial de IA → LLM falso, credencial de WhatsApp
 * de humo (SOLO si la instancia no tiene conexión) e interruptor del agente
 * ON. Todo queda anotado en `mutaciones` para que la restauración sepa qué
 * deshacer.
 */
export async function aplicarMutacionesHumo(sql, orgId, estadoOriginal, { llmBaseUrl, token, encryptionKey }) {
  const enc = cifrarToken(encryptionKey, token)
  const tokenCredHumo = cifrarToken(encryptionKey, token)
  // Higiene (23d53b3): una corrida anterior interrumpida pudo dejar su conexión
  // de humo. Se reconoce por su marca (SMOKE_WABA / smoke_pn_) y no toca ninguna real.
  await sql`DELETE FROM meta_credentials WHERE organization_id = ${orgId} AND (waba_id = 'SMOKE_WABA' OR phone_number_id LIKE 'smoke_pn_%')`
  const aiCredentialId = estadoOriginal.credencialIa?.id ?? idDe('aicred')
  await sql`
    INSERT INTO ai_credentials (id, organization_id, provider, base_url, model, token_cipher, token_iv, token_tag, token_last4, status, updated_at)
    VALUES (${aiCredentialId}, ${orgId}, 'openai_compatible', ${llmBaseUrl}, 'smoke-model', ${enc.cipher}, ${enc.iv}, ${enc.tag}, ${token.slice(-4)}, 'active', now())
    ON CONFLICT (organization_id) DO UPDATE SET
      provider = 'openai_compatible', base_url = ${llmBaseUrl}, model = 'smoke-model',
      token_cipher = ${enc.cipher}, token_iv = ${enc.iv}, token_tag = ${enc.tag},
      token_last4 = ${token.slice(-4)}, status = 'active', status_reason = null, updated_at = now()
  `
  // Conexión de WhatsApp simulada: el webhook enruta por phone_number_id.
  //
  // NO es destructivo (23d53b3): si la instancia ya tiene un número conectado
  // (real), se REUTILIZA su phone_number_id y no se toca la fila. Con el
  // arranque en --dev, `META_GRAPH_BASE_URL` ya apunta al mock del CRM, así
  // que el envío sale igual por el simulador. Solo en una instancia sin
  // conexión se crea una de humo, y en ese caso se borra al terminar.
  const existente = (await sql`SELECT phone_number_id FROM meta_credentials WHERE organization_id = ${orgId} LIMIT 1`)[0]
  let phoneNumberId
  let credencialHumoCreada = false
  if (existente?.phone_number_id) {
    phoneNumberId = existente.phone_number_id
  } else {
    phoneNumberId = `smoke_pn_${nano()}`
    await sql`
      INSERT INTO meta_credentials (id, organization_id, waba_id, phone_number_id, display_phone_number, token_cipher, token_iv, token_tag, status)
      VALUES (${idDe('cred')}, ${orgId}, 'SMOKE_WABA', ${phoneNumberId}, '5215599990000', ${tokenCredHumo.cipher}, ${tokenCredHumo.iv}, ${tokenCredHumo.tag}, 'connected')
    `
    credencialHumoCreada = true
  }
  // El interruptor del Agente (036): sin él, la ingesta NO encola despachos.
  await sql`UPDATE agent_profile SET enabled = true WHERE organization_id = ${orgId}`
  return { aiCredentialId, phoneNumberId, credencialHumoCreada }
}

/**
 * RESTAURACIÓN del estado original (idempotente, mejor esfuerzo por ítem):
 * credencial de IA (UPDATE de vuelta, o DELETE si la org no tenía),
 * interruptor del agente y credencial de humo de WhatsApp (SOLO si el smoke
 * la creó: la conexión real de la instancia jamás se toca).
 */
export async function restaurarEstadoHumo(sql, orgId, estadoOriginal, mutaciones) {
  const restaurados = []
  const errores = []
  // 1) Credencial de IA: como estaba ANTES del smoke.
  try {
    const c = estadoOriginal?.credencialIa
    if (c) {
      await sql`UPDATE ai_credentials SET provider = ${c.provider}, base_url = ${c.base_url}, model = ${c.model}, token_cipher = ${c.token_cipher}, token_iv = ${c.token_iv}, token_tag = ${c.token_tag}, token_last4 = ${c.token_last4}, status = ${c.status}, status_reason = ${c.status_reason ?? null}, updated_at = ${c.updated_at} WHERE id = ${c.id}`
      restaurados.push(`credencial de IA restaurada (${c.provider}/${c.model ?? '?'})`)
    } else if (mutaciones?.aiCredentialId) {
      await sql`DELETE FROM ai_credentials WHERE id = ${mutaciones.aiCredentialId}`
      restaurados.push('credencial de IA de humo eliminada (la org no tenía)')
    }
  } catch (e) {
    errores.push(`credencial de IA: ${e instanceof Error ? e.message : String(e)}`)
  }
  // 2) Interruptor del agente: como estaba ANTES del smoke.
  try {
    if (estadoOriginal?.interruptorAgente !== null && estadoOriginal?.interruptorAgente !== undefined) {
      await sql`UPDATE agent_profile SET enabled = ${estadoOriginal.interruptorAgente} WHERE organization_id = ${orgId}`
      restaurados.push(`interruptor del agente = ${estadoOriginal.interruptorAgente}`)
    }
  } catch (e) {
    errores.push(`interruptor del agente: ${e instanceof Error ? e.message : String(e)}`)
  }
  // 3) Credencial de humo de WhatsApp: fuera — pero SOLO la que creó el smoke.
  try {
    if (mutaciones?.credencialHumoCreada && mutaciones?.phoneNumberId) {
      await sql`DELETE FROM meta_credentials WHERE organization_id = ${orgId} AND phone_number_id = ${mutaciones.phoneNumberId}`
      restaurados.push('credencial de WhatsApp de humo eliminada')
    }
  } catch (e) {
    errores.push(`credencial de WhatsApp de humo: ${e instanceof Error ? e.message : String(e)}`)
  }
  return { restaurados, errores }
}

// ------------------------------------------------------- limpieza de datos

/**
 * BORRA los datos ETIQUETADOS del smoke en el CRM: contactos (en cascada se
 * van sus conversaciones, mensajes, leads y despachos — FKs ON DELETE CASCADE)
 * y etapas SMOKE_* del pipeline. Por id capturado en la corrida y, como red
 * de seguridad, por teléfono y por etiqueta de nombre.
 */
export async function limpiarDatosHumo(sql, orgId, inventario) {
  const borrados = []
  const errores = []
  const contactos = [...(inventario?.contactos ?? [])]
  const telefonos = [...(inventario?.telefonos ?? [])]
  const etapas = [...(inventario?.etapas ?? [])]
  // 1) Contactos del humo (por id capturado y por identidad). Las foráneas
  //    cascadean: conversation → message/dispatch, lead → historial de etapas.
  //    OJO: la columna es `wa_identity` (contrato publicado), NO `identity`:
  //    con el nombre equivocado la sentencia entera falla y no se borra nada.
  if (contactos.length > 0 || telefonos.length > 0) {
    try {
      const r = await sql`DELETE FROM contact WHERE organization_id = ${orgId} AND (id = ANY(${contactos}) OR wa_identity = ANY(${telefonos}))`
      borrados.push(`${Number(r?.count ?? 0)} contacto(s) con conversaciones, mensajes, leads y despachos en cascada`)
    } catch (e) {
      errores.push(`contactos: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  // 1b) Red de seguridad: cualquier contacto etiquetado que quedara sin capturar.
  try {
    const r = await sql`DELETE FROM contact WHERE organization_id = ${orgId} AND name LIKE ${'%(' + ETIQUETA_HUMO + ')%'}`
    if (Number(r?.count ?? 0) > 0) borrados.push(`${Number(r.count)} contacto(s) etiquetados (red de seguridad por nombre)`)
  } catch (e) {
    errores.push(`contactos etiquetados: ${e instanceof Error ? e.message : String(e)}`)
  }
  // 2) Etapas de humo del pipeline. Antes de borrarlas hay que SOLTAR a los
  //    leads que las referencian (FK `lead_stage_id_pipeline_stage_id_fk`): el
  //    paso 3 del smoke mueve un lead a SMOKE_AVANZAR a propósito, así que el
  //    borrado directo siempre chocaba. Se buscan por id capturado Y por
  //    nombre (las etapas son idempotentes: una corrida anterior pudo dejarlas
  //    y esta no las vuelve a crear), se reasignan sus leads a la primera etapa
  //    abierta que NO sea de humo y solo entonces se borran. Si no hay refugio,
  //    se dejan: mejor un residuo inocuo que romper el pipeline del negocio.
  try {
    const objetivos = (
      await sql`
        SELECT id FROM pipeline_stage
         WHERE organization_id = ${orgId} AND (id = ANY(${etapas}) OR name LIKE 'SMOKE_%')
      `
    ).map((r) => r.id)
    if (objetivos.length > 0) {
      const [refugio] = await sql`
        SELECT id FROM pipeline_stage
         WHERE organization_id = ${orgId} AND name NOT LIKE 'SMOKE_%'
         ORDER BY position
         LIMIT 1
      `
      if (!refugio?.id) {
        errores.push('etapas del pipeline: no hay una etapa no-humo a la que soltar los leads; se dejan como están')
      } else {
        await sql`
          UPDATE lead SET stage_id = ${refugio.id}
           WHERE organization_id = ${orgId} AND stage_id = ANY(${objetivos})
        `
        const r = await sql`DELETE FROM pipeline_stage WHERE id = ANY(${objetivos})`
        borrados.push(`${Number(r?.count ?? 0)} etapa(s) SMOKE_* del pipeline (leads devueltos a «${refugio.id}»)`)
      }
    }
  } catch (e) {
    errores.push(`etapas del pipeline: ${e instanceof Error ? e.message : String(e)}`)
  }
  return { borrados, errores }
}

/**
 * Borra la CAMPAÑA de humo de 2B (SQLite de broadcast, el mismo archivo que
 * usa server/worker): ítems, enlaces rastreados y clics, leads realtime,
 * fatiga y la campaña. Best-effort: si el archivo no está, no explota.
 */
export async function borrarCampana2B({ dbPath, campaignId }) {
  if (!campaignId || !dbPath || !fs.existsSync(dbPath)) {
    return { ok: false, motivo: campaignId ? `sin BD de 2B en ${dbPath}` : 'sin campaña que borrar' }
  }
  const { DatabaseSync } = requerir('node:sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    // Esquema REAL de 2B (`src/db.ts`): `tracked_links` usa `code` como clave
    // (no `id`), `tracked_link_clicks` apunta por `code` (no `tracked_link_id`)
    // y `contact_fatigue.last_campaign_id` es NOT NULL, asi que no se pone a
    // NULL: se borra la fila de esa campana. Con los nombres inventados el
    // borrado fallaba entero y la campana quedaba en la BD de difusion.
    db.prepare('DELETE FROM tracked_link_clicks WHERE code IN (SELECT code FROM tracked_links WHERE campaign_id = ?)').run(campaignId)
    db.prepare('DELETE FROM tracked_links WHERE campaign_id = ?').run(campaignId)
    db.prepare('DELETE FROM realtime_leads WHERE campaign_id = ?').run(campaignId)
    db.prepare('DELETE FROM contact_fatigue WHERE last_campaign_id = ?').run(campaignId)
    db.prepare('DELETE FROM campaign_items WHERE campaign_id = ?').run(campaignId)
    db.prepare('DELETE FROM campaigns WHERE id = ?').run(campaignId)
    return { ok: true, motivo: 'campaña de humo de 2B eliminada (con ítems y enlaces)' }
  } finally {
    db.close()
  }
}

/**
 * RED DE SEGURIDAD del smoke: reúne restauración de estado + limpieza de datos
 * + borrado de la campaña de 2B + cierre del LLM falso. Es IDEMPOTENTE (la
 * primera llamada gana) para poder colgarla del finally Y de las señales.
 */
export function crearRedDeSeguridad({ sql, orgId, estadoOriginal, mutaciones, inventario, llm, log = () => {} }) {
  let hecha = false
  let ultimo = null
  return {
    get hecha() { return hecha },
    async restaurar(motivo) {
      if (hecha) return ultimo
      hecha = true
      const restauracion = await restaurarEstadoHumo(sql, orgId, estadoOriginal, mutaciones)
      const limpieza = await limpiarDatosHumo(sql, orgId, inventario)
      const campana2B = inventario?.campana2B ?? null
      let campana = null
      try {
        const r = await borrarCampana2B({ dbPath: campana2B?.dbPath, campaignId: campana2B?.campaignId })
        if (r.ok) campana = r.motivo
      } catch (e) {
        limpieza.errores.push(`campaña de 2B: ${e instanceof Error ? e.message : String(e)}`)
      }
      try { await llm?.cerrar?.() } catch { /* el servidor falso ya estaba cerrado */ }
      ultimo = {
        motivo,
        restaurados: restauracion.restaurados,
        borrados: limpieza.borrados,
        campana,
        errores: [...restauracion.errores, ...limpieza.errores],
      }
      const hecho = [...ultimo.restaurados, ...ultimo.borrados, ...(campana ? [campana] : [])]
      log(`[smoke] restauración (${motivo}): ${hecho.join('; ') || 'nada que restaurar'}${ultimo.errores.length ? ` — ERRORES: ${ultimo.errores.join(' | ')}` : ''}`)
      return ultimo
    },
  }
}

// ---------------------------------------------------------------------- main

async function main() {
  console.log('============================================================')
  console.log('  WHATSPOWER — SMOKE DEL ECOSISTEMA (CRM + CEREBRO + 2A + 2B)')
  console.log('============================================================')

  // ---- Paso 0: precondiciones ------------------------------------------
  const servicios = [
    ['CRM', `http://127.0.0.1:${PUERTO_CRM}/api/health`, PUERTO_CRM],
    ['agent-runtime', `http://127.0.0.1:${PUERTO_AGENT}/api/v1/health`, PUERTO_AGENT],
    ['WHATSPOWER (2A)', `http://127.0.0.1:${PUERTO_2A}/api/health`, PUERTO_2A],
    ['WHATSPOWER-ULTRA (2B)', `http://127.0.0.1:${PUERTO_2B}/api/health`, PUERTO_2B],
  ]
  const caidos = []
  for (const [nombre, url] of servicios) if (!(await salud(url))) caidos.push(nombre)
  paso(
    '0. Servicios del ecosistema arriba (CRM, agent-runtime, 2A, 2B)',
    caidos.length === 0,
    caidos.length === 0 ? 'los 4 responden salud' : `caídos: ${caidos.join(', ')}. Levántalos con: pnpm ecosistema:start --dev`
  )
  if (caidos.length > 0) terminar()

  const envCrm = leerEnv(path.join(DIR_CRM_WEB, '.env'))
  const faltan = ['DATABASE_URL', 'BOT_API_KEY', 'ENCRYPTION_KEY', 'META_WEBHOOK_VERIFY_TOKEN', 'AGENT_API_KEY', 'ALBRA_CRM_HMAC_SECRET'].filter(
    (k) => !(envCrm[k] ?? '').trim()
  )
  paso(
    '0b. apps/web/.env con lo necesario (BD, llave de bot, cifrado, webhook, secretos del despacho)',
    faltan.length === 0,
    faltan.length === 0 ? '' : `faltan: ${faltan.join(', ')} (pnpm init-env)`
  )
  if (faltan.length > 0) terminar()

  // ---- Paso 0c: la BD debe SER una instancia de prueba -------------------
  // (antes de conectar y de tocar una sola fila: el smoke borra y restaura).
  const comprobacion = comprobarInstanciaDePrueba({
    databaseUrl: envCrm.DATABASE_URL,
    banderaExplicita: process.argv.includes('--instancia-de-prueba'),
  })
  paso('0c. La BD del CRM es instancia de prueba (_test/_dev, o --instancia-de-prueba)', comprobacion.ok, comprobacion.motivo)
  if (!comprobacion.ok) terminar()

  const db = createRequire(path.join(DIR_CRM_WEB, 'package.json'))('postgres')
  const sql = db(envCrm.DATABASE_URL, { max: 1, onnotice: () => {} })

  // ---- Paso 0d: organización real del CRM -------------------------------
  let orgId = null
  try {
    const res = await fetch(`http://127.0.0.1:${PUERTO_CRM}/api/bot/lock?contacto=smoke-descubrimiento-org`, {
      headers: { 'x-api-key': envCrm.BOT_API_KEY },
      // Igual que el probe de salud: en dev la primera llamada compila la ruta
      // (20-45 s en un equipo lento) y 5 s convertían eso en «sin organización».
      signal: AbortSignal.timeout(60_000),
    })
    if (res.ok) {
      const body = await res.json()
      if (typeof body.organizationId === 'string' && body.organizationId.startsWith('org_')) orgId = body.organizationId
    }
  } catch {}
  paso(
    '0d. La organización real del CRM responde su eco (org_…)',
    Boolean(orgId),
    orgId ?? 'sin organización: regístrate en el CRM y vuelve a correr el smoke'
  )
  if (!orgId) {
    await sql.end({ timeout: 1 })
    terminar()
  }

  // Ruta de la BD de broadcast de 2B (para borrar la campaña de humo al final).
  const env2B = leerEnv(path.join(DIR_2B, '.env'))
  const rutaBd2B = env2B.BROADCAST_DB_PATH ?? path.join(DIR_2B, 'db', 'broadcast.db')

  const llm = await arrancarLlmFalso()
  const token = `sk-smoke-${nano()}`
  // HIGIENE ANTES DE CAPTURAR: una corrida abortada deja la credencial de IA
  // apuntando al LLM falso de ESA corrida (un puerto que ya no existe). El CRM
  // la cachea ~5 s, así que el PRIMER turno se iría a un LLM muerto y el paso 2
  // fallaría sin explicación. Solo se borra lo que es del humo: base_url local
  // y modelo `smoke-model`; cualquier credencial real (URL externa) se respeta.
  const restosIa = await sql`
    DELETE FROM ai_credentials
     WHERE organization_id = ${orgId}
       AND model = 'smoke-model'
       AND base_url LIKE 'http://127.0.0.1:%'
  `
  if (Number(restosIa?.count ?? 0) > 0) console.log(`[smoke] higiene: ${Number(restosIa.count)} credencial(es) de IA de una corrida anterior eliminada(s)`)
  const estadoOriginal = await capturarEstadoOriginal(sql, orgId)
  const mutaciones = await aplicarMutacionesHumo(sql, orgId, estadoOriginal, { llmBaseUrl: llm.base_url, token, encryptionKey: envCrm.ENCRYPTION_KEY })
  // El CRM cachea la credencial de IA ~5 s: sin esta espera, el primer turno
  // puede salir con la credencial anterior. 6,5 s cubre la caché con margen.
  await new Promise((r) => setTimeout(r, 6500))
  const inventario = {
    contactos: new Set(),
    telefonos: new Set(),
    conversaciones: new Set(),
    etapas: new Set(),
    campana2B: null, // { dbPath, campaignId } cuando el paso 7 la crea
  }
  const red = crearRedDeSeguridad({ sql, orgId, estadoOriginal, mutaciones, inventario, llm, log: (l) => console.log(l) })

  // Restauración ante señales: Ctrl-C / kill terminan BIEN (estado como estaba).
  const salirPorSenal = (senal, codigo) => {
    void (async () => {
      console.error(`\n[smoke] ${senal} recibido: restaurando el estado antes de salir…`)
      try { await red.restaurar(senal) } catch (e) { console.error(`[smoke] restauración interrumpida: ${e instanceof Error ? e.message : String(e)}`) }
      process.exit(codigo)
    })()
  }
  process.once('SIGINT', () => salirPorSenal('SIGINT', 130))
  process.once('SIGTERM', () => salirPorSenal('SIGTERM', 143))

  try {
    paso('1. LLM falso arriba y la credencial de IA de la organización apunta a él (SE RESTAURA al final)', true, llm.base_url)

    const entrante = async (from, texto) => {
      const res = await fetch(`http://127.0.0.1:${PUERTO_CRM}/api/dev/wa-mock/inbound`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phoneNumberId: mutaciones.phoneNumberId, from, name: 'Humo de Prueba (ecosistema-smoke)', text: texto }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`wa-mock/inbound respondió ${res.status}: ${await res.text()}`)
      return res.json()
    }

    const conversacionDe = async (marcador) =>
      (
        await sql`
        SELECT m.conversation_id, m.organization_id
        FROM message m
        WHERE m.text LIKE ${'%' + marcador + '%'} AND m.direction = 'in'
        ORDER BY m.created_at DESC LIMIT 1`
      )[0]

    const mensajesIaDe = async (conversationId) =>
      Number(
        (
          await sql`
          SELECT count(*)::int AS n FROM message
          WHERE conversation_id = ${conversationId} AND direction = 'out' AND ai_generated = true`
        )[0]?.n ?? 0
      )

    const esperaRespuestaIa = (conversationId, desde = 0) =>
      esperar(async () => {
        const n = await mensajesIaDe(conversationId)
        return n > desde ? n : null
      }, 150_000, 1500)

    // Teléfono con SOLO dígitos (el mock de Meta rechaza destinatarios que no
    // son dígitos con el 131026, igual que Meta de verdad).
    const telefono1 = `521559${Math.floor(100000 + Math.random() * 899999)}`
    inventario.telefonos.add(telefono1)

    // ---- Paso 1b: CALENTAR TODAS las rutas que usan los pasos 2-7. En `next
    // dev` la PRIMERA llamada a cada ruta la compila (medido: /api/bot/handoff
    // 43,8 s; una copia recién clonada, sin caché, 164 s en total).
    //
    // 2026-12-14 — Reglas:
    //  1) la lista cubre TODAS las rutas de los pasos siguientes, incluido el
    //     proxy del LLM, el webhook de WhatsApp y el mock de Graph (por donde
    //     sale la respuesta del agente);
    //  2) cada ruta se visita con margen LARGO (300 s: la primera vez compila) y
    //     se RE-VISITA con margen CORTO (5 s, hasta 3 intentos). Si no responde
    //     a tiempo, la ruta NO quedó caliente y el paso 1b FALLA con el detalle;
    //     antes el resultado se ignoraba y los timeouts salían en los pasos 2-7;
    //  3) el inbound va AL FINAL: es el que dispara al cerebro y, si se pide
    //     antes, sus llamadas compiten con la compilación de las demás rutas
    //     (medido: 4 de 14 rutas «no calientes» solo por esa carrera).
    {
      // Teléfono aparte para el calentamiento: no contamina los escenarios.
      const telefonoWarm = telefono1.slice(0, -1) + (telefono1.endsWith('9') ? '8' : '9')
      inventario.telefonos.add(telefonoWarm)
      const BASE_CRM = `http://127.0.0.1:${PUERTO_CRM}`
      const cabecerasWarm = { 'content-type': 'application/json', 'x-api-key': envCrm.BOT_API_KEY }
      const calientes = []
      const pedir = (ruta, metodo, cuerpo, ms) =>
        fetch(`${BASE_CRM}${ruta}`, {
          method: metodo,
          headers: cabecerasWarm,
          ...(cuerpo !== undefined ? { body: JSON.stringify(cuerpo) } : {}),
          signal: AbortSignal.timeout(ms),
        })
      const verificarCaliente = async (ruta, metodo, cuerpo) => {
        for (let intento = 1; intento <= 3; intento++) {
          try {
            const r = await pedir(ruta, metodo, cuerpo, 5_000)
            await r.arrayBuffer().catch(() => {})
            return true
          } catch {
            await new Promise((res) => setTimeout(res, 2_000))
          }
        }
        return false
      }
      const calentar = async (nombre, metodo, ruta, cuerpo) => {
        try {
          const primera = await pedir(ruta, metodo, cuerpo, 300_000)
          await primera.arrayBuffer().catch(() => {})
        } catch (e) {
          calientes.push({ nombre, ok: false, motivo: `primera visita: ${String(e?.message ?? e).slice(0, 80)}` })
          return
        }
        const caliente = await verificarCaliente(ruta, metodo, cuerpo)
        calientes.push(
          caliente
            ? { nombre, ok: true }
            : { nombre, ok: false, motivo: 'no quedó caliente: 3 revisiones de 5 s sin respuesta' }
        )
      }

      const t0 = Date.now()
      const rutasDirectas = [
        ['bot/profile', 'GET', '/api/bot/profile'],
        ['bot/context?waIdentity', 'GET', `/api/bot/context?waIdentity=${telefonoWarm}`],
        ['bot/context?conversationId', 'GET', '/api/bot/context?conversationId=warm'],
        ['bot/lock', 'GET', `/api/bot/lock?contacto=${telefonoWarm}`],
        ['bot/consentimiento', 'GET', `/api/bot/consentimiento?contacto=${telefonoWarm}&channel=whatsapp`],
        ['bot/ficha', 'PUT', '/api/bot/ficha', { conversationId: 'warm', contactId: 'warm', ficha: {} }],
        ['bot/stage', 'POST', '/api/bot/stage', { conversationId: 'warm', stage: 'warm' }],
        ['bot/handoff', 'POST', '/api/bot/handoff', { conversationId: 'warm' }],
        ['bot/messages', 'POST', '/api/bot/messages', { conversationId: 'warm', text: 'warm' }],
        ['bot/typing', 'POST', '/api/bot/typing', { conversationId: 'warm' }],
        ['bot/llm/chat/completions', 'POST', '/api/bot/llm/chat/completions', { model: 'warm', messages: [{ role: 'user', content: 'warm' }] }],
        ['webhooks/wa', 'POST', `/api/webhooks/wa/${envCrm.META_WEBHOOK_VERIFY_TOKEN}`, {}],
        [
          'wa-mock/graph',
          'POST',
          `/api/dev/wa-mock/graph/${envCrm.META_GRAPH_API_VERSION ?? 'v25.0'}/${mutaciones.phoneNumberId}/messages`,
          { messaging_product: 'whatsapp', to: telefonoWarm, type: 'text', text: { body: 'warm' } },
        ],
      ]
      for (const [nombre, metodo, ruta, cuerpo] of rutasDirectas) {
        await calentar(nombre, metodo, ruta, cuerpo)
      }

      // La cadena completa del turno: mock de Meta → webhook → despacho → cerebro.
      // Al final, con las rutas del cerebro ya calientes.
      {
        const ruta = '/api/dev/wa-mock/inbound'
        const cuerpo = {
          phoneNumberId: mutaciones.phoneNumberId,
          from: telefonoWarm,
          name: 'Humo de Prueba (ecosistema-smoke)',
          text: '[SMOKE-0] calentamiento',
        }
        try {
          const r = await fetch(`${BASE_CRM}${ruta}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(cuerpo),
            signal: AbortSignal.timeout(300_000),
          })
          await r.arrayBuffer().catch(() => {})
          if (!r.ok) {
            calientes.push({ nombre: 'wa-mock/inbound', ok: false, motivo: `HTTP ${r.status}` })
          } else {
            const caliente = await verificarCaliente(ruta, 'POST', cuerpo)
            calientes.push(
              caliente
                ? { nombre: 'wa-mock/inbound', ok: true }
                : { nombre: 'wa-mock/inbound', ok: false, motivo: 'no quedó caliente: 3 revisiones de 5 s sin respuesta' }
            )
          }
        } catch (e) {
          calientes.push({ nombre: 'wa-mock/inbound', ok: false, motivo: String(e?.message ?? e).slice(0, 80) })
        }
      }

      // El cerebro puede tardar en terminar su turno de calentamiento; se le da
      // un respiro para que no compita con los pasos 2-7.
      await new Promise((res) => setTimeout(res, 4_000))

      const malas = calientes.filter((c) => !c.ok)
      paso(
        '1b. Rutas del turno calientes (en dev la primera llamada las compila)',
        malas.length === 0,
        `${Date.now() - t0} ms · ${calientes.length - malas.length}/${calientes.length} rutas` +
          (malas.length > 0 ? ` — FALLA: ${malas.map((c) => `${c.nombre} (${c.motivo})`).join('; ')}` : '')
      )
    }

    // ---- Paso 2: mensaje entrante → respuesta del agente marcada como IA + guardar_ficha
    try {
      await entrante(telefono1, '[SMOKE-1] Hola, me interesa un apartamento en Chapinero')
      const conv1 = await esperar(() => conversacionDe('SMOKE-1'), 30_000, 1000)
      if (conv1) {
        inventario.conversaciones.add(conv1.conversation_id)
        const ct = (await sql`SELECT contact_id FROM conversation WHERE id = ${conv1.conversation_id}`)[0]?.contact_id
        if (ct) inventario.contactos.add(ct)
      }
      const respuestas = conv1 ? await esperaRespuestaIa(conv1.conversation_id) : null
      const fichaRow = conv1
        ? await esperar(async () => {
            const r = (await sql`SELECT ficha FROM contact WHERE id = (SELECT contact_id FROM conversation WHERE id = ${conv1.conversation_id})`)[0]
            return r?.ficha?.zona ? r.ficha : null
          }, 150_000, 1500)
        : null
      const okP2 = Boolean(respuestas && fichaRow?.zona === 'Chapinero')
      paso(
        '2. Mensaje entrante simulado → el agente responde (LLM falso) y queda MARCADO COMO IA',
        okP2,
        okP2 ? `respuestas IA=${respuestas}, ficha.zona=${fichaRow?.zona}` : `respuestas IA=${respuestas ?? 0}, ficha=${JSON.stringify(fichaRow ?? null).slice(0, 120)}`
      )
    } catch (err) {
      paso('2. Mensaje entrante simulado → respuesta IA', false, String(err).slice(0, 200))
    }

    // ---- Paso 3: mover_etapa (el CRM crea el lead solito en 'Nuevo'; el humo
    // agrega DOS etapas abiertas AL FINAL del pipeline para que queden en
    // lead.nextStages y el agente pueda avanzar solo hasta ellas)
    try {
      const conv1 = await conversacionDe('SMOKE-1')
      if (!conv1) throw new Error('la conversación del escenario 1 no existe')
      const contactId = (await sql`SELECT contact_id FROM conversation WHERE id = ${conv1.conversation_id}`)[0]?.contact_id
      if (contactId) inventario.contactos.add(contactId)
      const stgAvanzar = idDe('stg')
      const stgInicio = idDe('stg')
      inventario.etapas.add(stgAvanzar).add(stgInicio)
      // Idempotente (21fea99): si una corrida anterior ya dejó las etapas de
      // humo, se reutilizan en vez de duplicarlas (dos SMOKE_AVANZAR con la
      // misma posición hacían ambiguo el `nextStages` que recibe el agente).
      await sql`
        INSERT INTO pipeline_stage (id, organization_id, name, position, kind)
        SELECT ${stgInicio}, ${orgId}, 'SMOKE_INICIO', 900, 'open'
         WHERE NOT EXISTS (SELECT 1 FROM pipeline_stage WHERE organization_id = ${orgId} AND name = 'SMOKE_INICIO')
      `
      await sql`
        INSERT INTO pipeline_stage (id, organization_id, name, position, kind)
        SELECT ${stgAvanzar}, ${orgId}, 'SMOKE_AVANZAR', 901, 'open'
         WHERE NOT EXISTS (SELECT 1 FROM pipeline_stage WHERE organization_id = ${orgId} AND name = 'SMOKE_AVANZAR')
      `
      llm.fijarEtapaMover('SMOKE_AVANZAR')
      await entrante(telefono1, '[SMOKE-2] ¿Qué sigue ahora?')
      const etapa = await esperar(async () => {
        const r = (
          await sql`
          SELECT s.name AS etapa FROM lead l JOIN pipeline_stage s ON s.id = l.stage_id
          WHERE l.contact_id = ${contactId}`
        )[0]
        return r?.etapa === 'SMOKE_AVANZAR' ? 'SMOKE_AVANZAR' : null
      }, 150_000, 1500)
      paso(
        '3. Herramienta mover_etapa: el lead avanza SOLO a la etapa permitida (lead.nextStages)',
        etapa === 'SMOKE_AVANZAR',
        `etapa=${etapa ?? 'no avanzó'}`
      )
    } catch (err) {
      paso('3. Herramienta mover_etapa', false, String(err).slice(0, 200))
    }

    // ---- Paso 4: escalar_humano ------------------------------------------
    let conv3Id = null
    let telefono3 = ''
    try {
      telefono3 = `521558${Math.floor(100000 + Math.random() * 899999)}`
      inventario.telefonos.add(telefono3)
      await entrante(telefono3, '[SMOKE-3] Quiero hablar con una persona, por favor')
      const conv3 = await esperar(() => conversacionDe('SMOKE-3'), 30_000, 1000)
      conv3Id = conv3?.conversation_id ?? null
      if (conv3Id) {
        inventario.conversaciones.add(conv3Id)
        const ct3 = (await sql`SELECT contact_id FROM conversation WHERE id = ${conv3Id}`)[0]?.contact_id
        if (ct3) inventario.contactos.add(ct3)
      }
      const handoff = conv3Id
        ? await esperar(async () => {
            const r = (await sql`SELECT handoff_at IS NOT NULL AS hay FROM conversation WHERE id = ${conv3Id}`)[0]
            return r?.hay ? true : null
          }, 150_000, 1500)
        : null
      paso('4. Herramienta escalar_humano: la conversación pasa a un humano (handoff_at)', handoff === true, `handoff_at=${handoff === true}`)
    } catch (err) {
      paso('4. Herramienta escalar_humano', false, String(err).slice(0, 200))
    }

    // ---- Paso 5: compuerta de HUMANO ACTIVO -------------------------------
    // Con el handoff del paso 4, un mensaje nuevo NO abre despacho nuevo y el
    // agente no contesta: la bandeja queda para la persona.
    try {
      if (!conv3Id) throw new Error('sin la conversación del escenario 3 (handoff)')
      const despachosAntes = Number((await sql`SELECT count(*)::int AS n FROM dispatch WHERE conversation_id = ${conv3Id}`)[0]?.n ?? 0)
      const iaAntes = await mensajesIaDe(conv3Id)
      await entrante(telefono3 ?? '', '[SMOKE-4] Otra cosa, ya con el humano')
      await new Promise((r) => setTimeout(r, 20_000))
      const despachosDespues = Number((await sql`SELECT count(*)::int AS n FROM dispatch WHERE conversation_id = ${conv3Id}`)[0]?.n ?? 0)
      const iaDespues = await mensajesIaDe(conv3Id)
      const okP5 = despachosDespues === despachosAntes && iaDespues === iaAntes
      paso(
        '5. Compuerta HUMANO ACTIVO: con handoff el turno NO se despacha y el agente calla',
        okP5,
        `despachos=${despachosAntes}→${despachosDespues}, respuestas IA=${iaAntes}→${iaDespues}`
      )
    } catch (err) {
      paso('5. Compuerta de humano activo', false, String(err).slice(0, 200))
    }

    // ---- Paso 6: compuerta de IA PAUSADA ----------------------------------
    // La pausa DENTRO de la ventana de coalescing: el despacho queda encolado y
    // el worker lo DESCARTA («la IA se pausó antes de despachar»).
    try {
      const conv1 = await conversacionDe('SMOKE-1')
      if (!conv1) throw new Error('la conversación del escenario 1 no existe')
      const iaAntesP6 = await mensajesIaDe(conv1.conversation_id)
      const despachosAntesP6 = Number((await sql`SELECT count(*)::int AS n FROM dispatch WHERE conversation_id = ${conv1.conversation_id}`)[0]?.n ?? 0)
      await entrante(telefono1, '[SMOKE-5] ¿Sigues ahí?')
      // El despacho se ENCOLA al ingestar (pendiente) y el worker lo toma en la
      // ventana de coalescing: el turno nuevo es la fila que aparece DESPUÉS.
      const encolado = await esperar(async () => {
        const r = (await sql`SELECT id, status FROM dispatch WHERE conversation_id = ${conv1.conversation_id} ORDER BY created_at DESC LIMIT 1`)[0]
        return r && Number((await sql`SELECT count(*)::int AS n FROM dispatch WHERE conversation_id = ${conv1.conversation_id}`)[0]?.n) > despachosAntesP6 ? r : null
      }, 20_000, 500)
      if (!encolado) throw new Error('el turno nuevo no se encoló (¿IA ya pausada?)')
      await sql`UPDATE conversation SET ai_enabled = false, updated_at = now() WHERE id = ${conv1.conversation_id}`
      const descartado = await esperar(async () => {
        const r = (await sql`SELECT status, last_error FROM dispatch WHERE id = ${encolado.id}`)[0]
        return r?.status === 'descartado' ? r : null
      }, 30_000, 1000)
      const iaDespues = await mensajesIaDe(conv1.conversation_id)
      const okP6 = Boolean(descartado) && iaDespues === iaAntesP6 // ninguna respuesta nueva
      paso(
        '6. Compuerta IA PAUSADA: el turno encolado se DESCARTA sin cerebro',
        okP6,
        `despacho=${descartado ? 'descartado' : 'no descartado'}, respuestas IA=${iaAntesP6}→${iaDespues}`
      )
    } catch (err) {
      paso('6. Compuerta de IA pausada', false, String(err).slice(0, 200))
    }

    // ---- Paso 7: campaña de 2B con contacto SIN consentimiento ------------
    try {
      const especificacion = (env2B.ADMIN_API_KEYS ?? `${orgId}:dev_admin_local_00001`)
        .split(',')
        .map((s) => s.trim())
        .find((s) => s.startsWith(`${orgId}:`)) ?? `${orgId}:dev_admin_local_00001`
      const adminKey = especificacion.split(':').pop() ?? ''
      const crear = await fetch(`http://127.0.0.1:${PUERTO_2B}/api/campaigns`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminKey}` },
        body: JSON.stringify({
          name: `ecosistema-smoke-${Date.now()}`,
          templateSpintax: 'Hola {nombre}, esto es una prueba de humo del ecosistema.',
          csvContent: 'phone\n3215550009',
        }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!crear.ok) throw new Error(`crear campaña respondió ${crear.status}: ${await crear.text()}`)
      const campaign = await crear.json()
      const campaignId = campaign.id ?? campaign.campaign?.id
      if (!campaignId) throw new Error('la respuesta de 2B no trae id de campaña')
      inventario.campana2B = { dbPath: rutaBd2B, campaignId }
      // Las campañas nacen DRAFT: el worker NO auto-arranca (la puesta en
      // marcha es decisión del operador). El smoke la pasa a RUNNING.
      const arranque = await fetch(`http://127.0.0.1:${PUERTO_2B}/api/campaigns/${campaignId}/resume`, {
        method: 'POST',
        headers: { authorization: `Bearer ${adminKey}` },
        signal: AbortSignal.timeout(10_000),
      })
      if (!arranque.ok) throw new Error(`resume de campaña respondió ${arranque.status}`)
      // El paso de despacho se PIDE por la API de la capa 2B (el mismo botón
      // «procesar» del Studio): cada /step ejecuta los chequeos JIT contra el
      // dueño (consentimiento/candados en el CRM, con su eco de organización).
      let estado = null
      let ultimoEstado = null
      for (let i = 0; i < 12 && !estado; i++) {
        await fetch(`http://127.0.0.1:${PUERTO_2B}/api/campaigns/${campaignId}/step`, {
          method: 'POST',
          headers: { authorization: `Bearer ${adminKey}` },
          signal: AbortSignal.timeout(20_000),
        }).catch(() => {})
        const r = await fetch(`http://127.0.0.1:${PUERTO_2B}/api/campaigns/${campaignId}`, {
          headers: { authorization: `Bearer ${adminKey}` },
          signal: AbortSignal.timeout(5000),
        })
        if (!r.ok) continue
        const body = await r.json()
        const c = body.campaign ?? body
        ultimoEstado = String(c.status ?? '?')
        // 2B pausa la campaña fuera del horario de envío: es una regla del
        // producto (no se manda WhatsApp de madrugada), no un fallo del
        // cableado. Sin esto el smoke decía «no cicló» y parecía un bug del JIT.
        if (ultimoEstado === 'PAUSED_OFF_HOURS') {
          throw new Error('la campaña quedó PAUSED_OFF_HOURS (fuera de horario de envío permitido por 2B): el chequeo JIT no se ejecuta; repite en horario comercial o ajusta el horario de 2B')
        }
        const resueltos = Number(c.sentCount ?? 0) + Number(c.failedCount ?? 0) + Number(c.skippedCount ?? 0)
        if (Number(c.totalTargets ?? 0) > 0 && resueltos >= Number(c.totalTargets ?? 0)) {
          estado = { c, items: body.items ?? [] }
        } else {
          await new Promise((r2) => setTimeout(r2, 2000))
        }
      }
      if (!estado) throw new Error(`la campaña no cicló con los pasos /step en 12 intentos (último estado: ${ultimoEstado ?? '?'})`)
      const enviados = Number(estado.c.sentCount ?? 0)
      const saltados = Number(estado.c.skippedCount ?? 0)
      const conMismatch = estado.items.some((i) => String(i.error_reason ?? '').includes('TENANT_MISMATCH'))
      const resueltoPorElCrm = estado.items.some((i) => ['SKIPPED_NO_CONSENT', 'SUPPRESSED'].includes(String(i.status ?? '')))
      const okP7 = enviados === 0 && saltados > 0 && resueltoPorElCrm && !conMismatch
      paso(
        '7. Campaña en 2B con contacto SIN consentimiento → SKIPPED y SENT=0 (eco de organización correcto)',
        okP7,
        `SENT=${enviados}, SKIPPED=${saltados}, ítems=${estado.items.map((i) => i.status).join(',')}`
      )
    } catch (err) {
      paso('7. Campaña en 2B sin consentimiento', false, String(err).slice(0, 200))
    }
  } finally {
    // RESTAURACIÓN GARANTIZADA: ante cualquier excepción a mitad de ejecución
    // (y ante SIGINT/SIGTERM vía la misma red), el estado queda como estaba y
    // los datos de humo se borran. Sin esto, correr el smoke cambiaba el negocio.
    const limpieza = await red.restaurar('fin del smoke')
    const sinErrores = limpieza.errores.length === 0
    const hecho = [...limpieza.restaurados, ...limpieza.borrados, ...(limpieza.campana ? [limpieza.campana] : [])]
    paso(
      '8. Restauración del estado original y limpieza de los datos de humo',
      sinErrores,
      `${hecho.join('; ') || 'nada que restaurar'}${sinErrores ? '' : ` — ERRORES: ${limpieza.errores.join(' | ')}`}`
    )
    await sql.end({ timeout: 2 })
  }
  terminar()
}

// Solo se ejecuta cuando se corre DIRECTO (node scripts/ecosistema-smoke.mjs);
// al importarse como módulo (las pruebas) no arranca nada.
const esModuloPrincipal = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (esModuloPrincipal) {
  main().catch(async (err) => {
    console.error(`[FALLA] El smoke abortó: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
