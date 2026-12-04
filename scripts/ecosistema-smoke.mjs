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
 * servidor falso mientras dura la prueba (quedará apuntando al final; quítala
 * desde Ajustes → IA si la necesitas real). Todo se imprime como OK/FALLA y
 * el proceso sale 0 solo si TODOS los pasos pasaron.
 */
import { createRequire } from 'node:module'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PADRE = path.dirname(RAIZ)
const DIR_CRM_WEB = path.join(RAIZ, 'apps', 'web')
const DIR_2B = process.env.WHATSPOWER_2B_DIR ?? path.join(PADRE, 'WHATSPOWER-ULTRA')

const PUERTO_CRM = Number(process.env.PORT ?? 3000)
const PUERTO_AGENT = Number(process.env.AGENT_RUNTIME_PORT ?? 3005)
const PUERTO_2A = Number(process.env.PORT_2A ?? 3003)
const PUERTO_2B = Number(process.env.PORT_2B ?? 3004)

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
    // negativo aquí invalida toda la prueba, así que se da margen.
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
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
      // `mover_etapa` fallaba solo cuando reusaba la conversación).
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

  const db = createRequire(path.join(DIR_CRM_WEB, 'package.json'))('postgres')
  const sql = db(envCrm.DATABASE_URL, { max: 1, onnotice: () => {} })

  // ---- Paso 0c: organización real del CRM -------------------------------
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
    '0c. La organización real del CRM responde su eco (org_…)',
    Boolean(orgId),
    orgId ?? 'sin organización: regístrate en el CRM y vuelve a correr el smoke'
  )
  if (!orgId) {
    await sql.end({ timeout: 1 })
    terminar()
  }

  // ---- Paso 1: LLM falso + credencial de IA de la org --------------------
  const llm = await arrancarLlmFalso()
  const token = `sk-smoke-${nano()}`
  const enc = cifrarToken(envCrm.ENCRYPTION_KEY, token)
  // Higiene: una corrida anterior interrumpida pudo dejar su conexión de humo.
  // Se reconoce por su marca (SMOKE_WABA / smoke_pn_) y no toca ninguna real.
  await sql`DELETE FROM meta_credentials WHERE organization_id = ${orgId} AND (waba_id = 'SMOKE_WABA' OR phone_number_id LIKE 'smoke_pn_%')`
  // La credencial de IA se sustituye por el LLM falso… y se DEVUELVE al final
  // (o se borra si la instancia no tenía ninguna): el smoke no es dueño de la
  // configuración del negocio.
  const [iaPrevia] = await sql`
    SELECT * FROM ai_credentials WHERE organization_id = ${orgId} LIMIT 1
  `
  await sql`
    INSERT INTO ai_credentials (id, organization_id, provider, base_url, model, token_cipher, token_iv, token_tag, token_last4, status, updated_at)
    VALUES (${idDe('aicred')}, ${orgId}, 'openai_compatible', ${llm.base_url}, 'smoke-model', ${enc.cipher}, ${enc.iv}, ${enc.tag}, ${token.slice(-4)}, 'active', now())
    ON CONFLICT (organization_id) DO UPDATE SET
      provider = 'openai_compatible', base_url = ${llm.base_url}, model = 'smoke-model',
      token_cipher = ${enc.cipher}, token_iv = ${enc.iv}, token_tag = ${enc.tag},
      token_last4 = ${token.slice(-4)}, status = 'active', status_reason = null, updated_at = now()
  `
  paso('1. LLM falso arriba y la credencial de IA de la organización apunta a él ( temporal, Ajustes → IA)', true, llm.base_url)

  // Conexión de WhatsApp simulada: el webhook enruta por phone_number_id.
  //
  // NO es destructivo: si la instancia ya tiene un número conectado (real), se
  // REUTILIZA su phone_number_id y no se toca la fila. Con el arranque en --dev,
  // `META_GRAPH_BASE_URL` ya apunta al mock del CRM, así que el envío sale igual
  // por el simulador. Solo en una instancia sin conexión se crea una de humo, y
  // en ese caso se borra al terminar.
  const [existente] = await sql`
    SELECT phone_number_id FROM meta_credentials WHERE organization_id = ${orgId} LIMIT 1
  `
  let phoneNumberId
  let credencialCreada = false
  if (existente?.phone_number_id) {
    phoneNumberId = existente.phone_number_id
  } else {
    phoneNumberId = `smoke_pn_${nano()}`
    const tokenEnc = cifrarToken(envCrm.ENCRYPTION_KEY, token)
    await sql`
      INSERT INTO meta_credentials (id, organization_id, waba_id, phone_number_id, display_phone_number, token_cipher, token_iv, token_tag, status)
      VALUES (${idDe('cred')}, ${orgId}, 'SMOKE_WABA', ${phoneNumberId}, '5215599990000', ${tokenEnc.cipher}, ${tokenEnc.iv}, ${tokenEnc.tag}, 'connected')
    `
    credencialCreada = true
  }
  // El interruptor del Agente (036): sin él, la ingesta NO encola despachos.
  // Se recuerda el valor previo para devolverlo al final (la instancia es del
  // dueño, no del smoke).
  const [perfilPrevio] = await sql`
    SELECT enabled FROM agent_profile WHERE organization_id = ${orgId} LIMIT 1
  `
  await sql`UPDATE agent_profile SET enabled = true WHERE organization_id = ${orgId}`

  const entrante = async (from, texto) => {
    const res = await fetch(`http://127.0.0.1:${PUERTO_CRM}/api/dev/wa-mock/inbound`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phoneNumberId, from, name: 'Humo de Prueba', text: texto }),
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

  // ---- Paso 2: mensaje entrante → respuesta del agente marcada como IA + guardar_ficha
  try {
    await entrante(telefono1, '[SMOKE-1] Hola, me interesa un apartamento en Chapinero')
    const conv1 = await esperar(() => conversacionDe('SMOKE-1'), 30_000, 1000)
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
    const stgAvanzar = idDe('stg')
    // Idempotente: si una corrida anterior ya dejó las etapas de humo, se
    // reutilizan en vez de duplicarlas (dos SMOKE_AVANZAR con la misma
    // posición hacían ambiguo el `nextStages` que recibe el agente).
    await sql`
      INSERT INTO pipeline_stage (id, organization_id, name, position, kind)
      SELECT ${idDe('stg')}, ${orgId}, 'SMOKE_INICIO', 900, 'open'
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
    await entrante(telefono3, '[SMOKE-3] Quiero hablar con una persona, por favor')
    const conv3 = await esperar(() => conversacionDe('SMOKE-3'), 30_000, 1000)
    conv3Id = conv3?.conversation_id ?? null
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

  await llm.cerrar()


  // ---- Paso 7: campaña de 2B con contacto SIN consentimiento ------------
  try {
    const env2B = leerEnv(path.join(DIR_2B, '.env'))
    const especificacion = (env2B.ADMIN_API_KEYS ?? `${orgId}:dev_admin_local_00001`)
      .split(',')
      .map((s) => s.trim())
      .find((s) => s.startsWith(`${orgId}:`)) ?? `${orgId}:dev_admin_local_00001`
    const adminKey = especificacion.split(':').pop() ?? ''
    const crear = await fetch(`http://127.0.0.1:${PUERTO_2B}/api/campaigns`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${adminKey}` },
      body: JSON.stringify({
        name: `smoke-${Date.now()}`,
        templateSpintax: 'Hola {nombre}, esto es una prueba de humo del ecosistema.',
        csvContent: 'phone\n3215550009',
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!crear.ok) throw new Error(`crear campaña respondió ${crear.status}: ${await crear.text()}`)
    const campaign = await crear.json()
    const campaignId = campaign.id ?? campaign.campaign?.id
    if (!campaignId) throw new Error('la respuesta de 2B no trae id de campaña')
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
      const resueltos = Number(c.sentCount ?? 0) + Number(c.failedCount ?? 0) + Number(c.skippedCount ?? 0)
      if (Number(c.totalTargets ?? 0) > 0 && resueltos >= Number(c.totalTargets ?? 0)) {
        estado = { c, items: body.items ?? [] }
      } else {
        await new Promise((r2) => setTimeout(r2, 2000))
      }
    }
    if (!estado) throw new Error('la campaña no cicló con los pasos /step en 12 intentos')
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

  // Devolver la instancia a como estaba: la credencial de humo (si se creó) y
  // el interruptor del Agente. Sin esto, correr el smoke cambiaba el negocio.
  if (credencialCreada) {
    await sql`DELETE FROM meta_credentials WHERE organization_id = ${orgId} AND phone_number_id = ${phoneNumberId}`
  }
  if (perfilPrevio) {
    await sql`UPDATE agent_profile SET enabled = ${perfilPrevio.enabled} WHERE organization_id = ${orgId}`
  }
  if (iaPrevia) {
    await sql`
      UPDATE ai_credentials SET
        provider = ${iaPrevia.provider}, base_url = ${iaPrevia.base_url}, model = ${iaPrevia.model},
        token_cipher = ${iaPrevia.token_cipher}, token_iv = ${iaPrevia.token_iv}, token_tag = ${iaPrevia.token_tag},
        token_last4 = ${iaPrevia.token_last4}, status = ${iaPrevia.status},
        status_reason = ${iaPrevia.status_reason}, updated_at = ${iaPrevia.updated_at}
      WHERE organization_id = ${orgId}
    `
  } else {
    await sql`DELETE FROM ai_credentials WHERE organization_id = ${orgId}`
  }

  await sql.end({ timeout: 2 })
  terminar()
}

main().catch(async (err) => {
  console.error(`[FALLA] El smoke abortó: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
