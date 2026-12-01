/**
 * E2E TRI-SERVICIO — Fase B2 (Parte C del ADR-001, D-041).
 *
 * Conduce los TRES servicios REALES en localhost por sus superficies HTTP y
 * demuestra la propiedad nueva del dueño único (E-2/H-07): el consentimiento,
 * las bajas y los candados viven en el CRM-WHATSPOWER y 2A/2B los consumen
 * por el CrmPort con caché fail-closed. WhatsApp simulado: todos los
 * transportes van en modo mock/guard — **SENT=0** (ningún envío real).
 *
 * Receta de arranque (autocontenida, igual que los demás e2e-*):
 *
 *   0) Postgres con las 38 migraciones + infra SQL corriendo (B1).
 *
 *   1) CRM (apps/web): `pnpm dev` con este .env mínimo:
 *        DATABASE_URL=postgres://postgres@127.0.0.1:5433/app
 *        APP_BASE_URL=http://127.0.0.1:3000
 *        BETTER_AUTH_SECRET=…  ENCRYPTION_KEY=…  META_WEBHOOK_VERIFY_TOKEN=…
 *        ORG_RESOLUCION=llave
 *        BOT_API_KEY=botkey_principal_local_e2e_0001
 *        BOT_API_KEY_ORG_B2_E2E=botkey_b2_e2e_org_local_00001
 *        ALLOW_REAL_DISPATCH=false
 *      (el .mjs siembra la organización/contacto/conversación por SQL si
 *       faltan — el único acceso directo a BD del arnés, solo sembrar).
 *
 *   2) 2A (WHATSPOWER): `TRANSPORT=mock PORT=3003 CRM_PORT_MODE=whatspower-crm \
 *        WHATSPOWER_CRM_URL=http://127.0.0.1:3000 \
 *        WHATSPOWER_CRM_BOT_API_KEYS="org_b2_e2e:<BOT_API_KEY_ORG_B2_E2E>" \
 *        WHATSPOWER_CRM_CACHE_TTL_MS=3000 \
 *        ORG_SERVICE_CREDENTIALS="org_b2_e2e:<cred>" WEBHOOK_SECRETS="org_b2_e2e:<secreto>" \
 *        ALLOW_REAL_DISPATCH=false node --experimental-strip-types src/server.ts`
 *
 *   3) 2B (WHATSPOWER-ULTRA): server + worker por el MISMO archivo SQLite.
 *      El guard ALLOW_REAL_DISPATCH=false está ON: los ítems que PASAN los
 *      checks JIT mueren en la salvaguarda física (FAILED_FATAL por
 *      DISPATCH_BLOCKED_BY_SAFETY_GUARD) — eso ES la demostración de SENT=0.
 *        server:  `PORT=3004 ADMIN_API_KEYS="org_b2_e2e:clave_admin_e2e_local_00001" \
 *                   CRM_PORT_MODE=whatspower-crm WHATSPOWER_CRM_URL=http://127.0.0.1:3000 \
 *                   WHATSPOWER_CRM_BOT_API_KEYS="org_b2_e2e:<BOT_API_KEY_ORG_B2_E2E>" \
 *                   WHATSPOWER_CRM_CACHE_TTL_MS=3000 ALLOW_REAL_DISPATCH=false TRANSPORT_ENGINE= \
 *                   BROADCAST_DB_PATH=<tmp>/broadcast.db node --experimental-strip-types src/server.ts`
 *        worker (opcional en el arnés): mismas env + WORKER_TICK_MS=400 \
 *                   WORKER_DISABLE_PACING=1 BUSINESS_HOURS_START=0 BUSINESS_HOURS_END=24 \
 *                   node --experimental-strip-types src/worker-main.ts`
 *
 *   El escenario S7 (CRM caído) NO necesita servicios extra del operador:
 *   el arnés mismo levanta 2A/2B aislados (BD temporales, puertos libres)
 *   apuntando a un puerto muerto y los detiene al terminar. Con
 *   E2E_WP_DIR / E2E_ULTRA_DIR se fijan explícitamente los repos de 2A/2B
 *   (si no, se descubren como hermanos por package.json name).
 *
 * Sale con código 1 si algún check falla. Sin datos personales: contactos
 * sintéticos 57310E2E000x; sin tokens reales; llaves locales de laboratorio.
 */
import { createHmac } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const CRM = process.env.APP_BASE_URL ?? 'http://127.0.0.1:3000'
const A2 = process.env.A2_BASE_URL ?? 'http://127.0.0.1:3003'
const B2 = process.env.B2_BASE_URL ?? 'http://127.0.0.1:3004'

const ORG = 'org_b2_e2e'
const BOT_KEY = process.env.BOT_API_KEY_ORG_B2_E2E ?? 'botkey_b2_e2e_org_local_00001'
const CRED_2A = process.env.ORG_SERVICE_CRED_2A ?? 'cred_2a_e2e_local'
const SECRETO_2A = process.env.WEBHOOK_SECRET_2A ?? 'sec_webhook_2a_e2e_local'
const ADMIN_KEY = process.env.ADMIN_KEY_2B ?? 'clave_admin_e2e_local_00001'
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5433/app'

const C1 = '573102000031' // contacto de consentimiento/baja (2A y candados; solo dígitos)
const C2 = '573102000032' // contacto de la campaña de 2B (solo dígitos)
const C3 = '573102000034' // contacto del escenario CRM caído (solo dígitos)
const TTL = Number(process.env.WHATSPOWER_CRM_CACHE_TTL_MS ?? 3000)
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

let checks = 0
let fallos = 0
function ok(nombre, cond, extra = '') {
  checks++
  if (cond) console.log(`  OK  ${nombre}`)
  else {
    fallos++
    console.log(`  FAIL ${nombre}${extra ? ` — ${extra}` : ''}`)
  }
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms))

async function http(base, ruta, opciones = {}) {
  const res = await fetch(`${base}${ruta}`, {
    ...opciones,
    headers: { 'content-type': 'application/json', ...(opciones.headers ?? {}) },
  })
  let json = null
  try { json = await res.clone().json() } catch {}
  return { res, json }
}
const bot = (ruta, o = {}) => http(CRM, ruta, { ...o, headers: { 'x-api-key': BOT_KEY, ...(o.headers ?? {}) } })

/** Firma HMAC v2 del inbound de 2A (contrato real): hex(HMAC(secreto, `${timestamp}.${rawBody}`)). */
function firmaInbound(timestamp, cuerpo) {
  return createHmac('sha256', SECRETO_2A).update(`${timestamp}.${cuerpo}`, 'utf8').digest('hex')
}

// ─── 0. Siembra (única vía SQL del arnés: organización, contacto, conversación) ───
async function sembrar() {
  const { default: postgres } = await import('postgres')
  const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => {} })
  // Auto-limpieza: la org sintética del arnés se recrea fresca en cada corrida
  // (cascade borra sus contactos/conversaciones/decisiones/candados previos).
  await sql`DELETE FROM organization WHERE id = ${ORG}`
  await sql`
    INSERT INTO organization (id, name, slug, created_at)
    VALUES (${ORG}, 'Org E2E B2 (sintética)', 'org-b2-e2e', now())`
  await sql`
    INSERT INTO contact (id, organization_id, channel, wa_identity, phone, name, name_source, created_at, updated_at)
    VALUES ('ct_b2_e2e_a', ${ORG}, 'whatsapp', ${C1}, ${C1}, 'Contacto E2E B2', 'manual', now(), now())
    ON CONFLICT (organization_id, channel, wa_identity) DO NOTHING`
  await sql`
    INSERT INTO conversation (id, organization_id, contact_id, channel, is_test, ai_enabled, created_at, updated_at)
    VALUES ('cv_b2_e2e_a', ${ORG}, 'ct_b2_e2e_a', 'whatsapp', false, false, now(), now())
    ON CONFLICT (id) DO NOTHING`
  // la conversación debe pertenecer al contacto; si existe de otra corrida, ya está
  const filas = await sql`SELECT count(*) AS n FROM conversation WHERE id = 'cv_b2_e2e_a' AND organization_id = ${ORG}`
  await sql.end()
  return Number(filas[0].n) === 1
}

// ─── escenarios ───
async function S0_salud() {
  console.log('\nS0 — salud de los tres servicios')
  const crm = await bot(`/api/bot/lock?conversationId=cv_b2_e2e_a`)
  ok('CRM responde /api/bot/lock (auth + eco)', crm.res.status === 200 && crm.json?.organizationId === ORG, JSON.stringify(crm.json))
  const a = await http(A2, '/api/health')
  ok('2A responde /api/health', a.res.status === 200 || a.res.status === 404, `status ${a.res.status}`)
  const b = await http(B2, '/api/health')
  ok('2B responde /api/health', b.res.status === 200, `status ${b.res.status}`)
}

async function S1_consentimiento_desde_crm_leido_por_2A() {
  console.log('\nS1 — el CRM fija el «sí»; 2A lo lee por el CrmPort')
  const fijar = await bot('/api/bot/consentimiento', {
    method: 'POST',
    body: JSON.stringify({ contacto: C1, channel: 'whatsapp', consentido: true, fuente: 'e2e-b2', nota: 'sí sintético del arnés' }),
  })
  ok('CRM: consentimiento fijado (eco de org)', fijar.res.status === 200 && fijar.json?.contactable === true && fijar.json?.organizationId === ORG, JSON.stringify(fijar.json))
  await esperar(TTL + 50) // la lectura previa de 2A (si la hubo) expira
  const leido = await http(A2, `/api/internal/suppression/${C1}`, { headers: { authorization: `Bearer ${CRED_2A}`, 'x-org-id': ORG } })
  ok('2A: internal suppression refleja al dueño (no suprimido + eco)', leido.res.status === 200 && leido.json?.suppressed === false && leido.json?.organizationId === ORG, JSON.stringify(leido.json))
}

async function S2_baja_por_keyword_llega_al_dueño() {
  console.log('\nS2 — «baja» en 2A → la decisión vive en el CRM (espejo local como respaldo)')
  const cuerpo = JSON.stringify({
    eventId: `e2e_baja_${Date.now()}`,
    orgId: ORG,
    correlationId: `corr_baja_${Date.now()}`,
    timestamp: new Date().toISOString(),
    channel: 'whatsapp',
    contact: { phone: C1 },
    message: { id: `m_baja_${Date.now()}`, text: 'baja', type: 'text' },
  })
  const timestamp = String(Date.now()) // epoch ms (contrato x-timestamp)
  const firma = firmaInbound(timestamp, cuerpo)
  const r = await http(A2, '/api/inbound', {
    method: 'POST',
    headers: { 'x-signature-sha256': firma, 'x-timestamp': timestamp },
    body: cuerpo,
  })
  ok('2A: inbound «baja» procesado (suppression_opt_out)', r.res.status === 200 && r.json?.actionTaken === 'suppression_opt_out', JSON.stringify(r.json))
  const enDueno = await bot(`/api/bot/consentimiento?contacto=${C1}`)
  ok('CRM: la baja está en el dueño (suprimido:true, contactable:false)', enDueno.json?.suprimido === true && enDueno.json?.contactable === false, JSON.stringify(enDueno.json))
  await esperar(TTL + 50)
  const leido = await http(A2, `/api/internal/suppression/${C1}`, { headers: { authorization: `Bearer ${CRED_2A}`, 'x-org-id': ORG } })
  ok('2A: el espejo del dueño ahora dice suprimido', leido.res.status === 200 && leido.json?.suppressed === true, JSON.stringify(leido.json))
}

async function S3_reactivar() {
  console.log('\nS3 — la reactivación: el espejo local SOLO acota (E-8) y la vía 2A sincroniza al dueño')
  const quitar = await bot('/api/bot/supresion', { method: 'DELETE', body: JSON.stringify({ contacto: C1, channel: 'whatsapp' }) })
  ok('CRM: supresión quitada (el consentimiento NO vuelve solo)', quitar.res.status === 200 && quitar.json?.suprimido === false && quitar.json?.consentido === true, JSON.stringify(quitar.json))
  await esperar(TTL + 50)
  const espejo = await http(A2, `/api/internal/suppression/${C1}`, { headers: { authorization: `Bearer ${CRED_2A}`, 'x-org-id': ORG } })
  ok('2A: el espejo local sigue CONSERVADOR tras la baja del dueño (solo acota, jamás autoriza — corte completo de fuente única en B3)', espejo.res.status === 200 && espejo.json?.suppressed === true, JSON.stringify(espejo.json))
  // la vía LEGÍTIMA de reactivar desde 2A: su endpoint interno (admin) → el puerto escribe al dueño
  const reactivar = await http(A2, `/api/internal/suppression/${C1}`, { method: 'DELETE', headers: { authorization: `Bearer ${CRED_2A}`, 'x-org-id': ORG } })
  ok('2A: reactivación por la vía de 2A procesada', reactivar.res.status === 200, JSON.stringify(reactivar.json))
  const enDueno = await bot(`/api/bot/consentimiento?contacto=${C1}`)
  ok('CRM: la reactivación de 2A llegó AL DUEÑO (suprimido:false)', enDueno.res.status === 200 && enDueno.json?.suprimido === false, JSON.stringify(enDueno.json))
  await esperar(TTL + 50)
  const leido = await http(A2, `/api/internal/suppression/${C1}`, { headers: { authorization: `Bearer ${CRED_2A}`, 'x-org-id': ORG } })
  ok('2A: espejo y dueño de acuerdo (no suprimido)', leido.res.status === 200 && leido.json?.suppressed === false, JSON.stringify(leido.json))
}

async function S4_candados_la_dueno_arbitra() {
  console.log('\nS4 — candado de conversación: la dueña es el árbitro único')
  const porContacto = await bot(`/api/bot/lock?contacto=${C1}`)
  ok('CRM: lock por contacto resuelve conversationId', porContacto.res.status === 200 && porContacto.json?.conversationId === 'cv_b2_e2e_a', JSON.stringify(porContacto.json))
  const adquirir = await bot('/api/bot/lock', { method: 'POST', body: JSON.stringify({ conversationId: 'cv_b2_e2e_a', holder: '2a', ttlSegundos: 60 }) })
  ok('CRM: holder 2a adquiere el lease', adquirir.res.status === 200 && adquirir.json?.locked === true, JSON.stringify(adquirir.json))
  const segundo = await bot('/api/bot/lock', { method: 'POST', body: JSON.stringify({ conversationId: 'cv_b2_e2e_a', holder: '2b' }) })
  ok('CRM: 409 lock_held para otro holder (fail-closed de negocio)', segundo.res.status === 409 && segundo.json?.holder === '2a' && segundo.json?.organizationId === ORG, JSON.stringify(segundo.json))
  const ajena = await bot('/api/bot/lock', { method: 'DELETE', body: JSON.stringify({ conversationId: 'cv_b2_e2e_a', holder: '2b' }) })
  ok('CRM: liberación ajena rechazada', ajena.res.status === 409, JSON.stringify(ajena.json))
  const propia = await bot('/api/bot/lock', { method: 'DELETE', body: JSON.stringify({ conversationId: 'cv_b2_e2e_a', holder: '2a' }) })
  ok('CRM: liberación propia OK', propia.res.status === 200 && propia.json?.locked === false, JSON.stringify(propia.json))
}

async function S5_campania_2b_lee_consentimiento_del_dueño() {
  console.log('\nS5 — campaña de 2B: los checks JIT leen consentimiento al dueño (SENT local, SENT=0 real)')
  const fijar = await bot('/api/bot/consentimiento', {
    method: 'POST',
    body: JSON.stringify({ contacto: C2, channel: 'whatsapp', consentido: true, fuente: 'e2e-b2', nota: 'opt-in sintético' }),
  })
  ok('CRM: opt-in de C2 fijado', fijar.res.status === 200 && fijar.json?.contactable === true, JSON.stringify(fijar.json))

  const crear = await http(B2, '/api/campaigns', {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN_KEY}` },
    body: JSON.stringify({ name: 'E2E B2 — consentimiento vía CRM', templateSpintax: 'Hola {amigo|cliente} E2E', csvContent: `phone,name,consent_origin\n${C2},Sintetica,sintetica_e2e`, organizationId: ORG }),
  })
  ok('2B: campaña creada (DRAFT)', crear.res.status === 201 && crear.json?.id, JSON.stringify(crear.json))
  const campaignId = crear.json?.id

  const resume = await http(B2, `/api/campaigns/${campaignId}/resume`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN_KEY}` },
  })
  ok('2B: campaña en RUNNING', resume.res.status === 200, JSON.stringify(resume.json))

  // El motor se conduce por POST /api/campaigns/:id/step — el MISMO
  // processNextItem que consume el worker persistente, por HTTP y determinista.
  // El guard ALLOW_REAL_DISPATCH=false está ON: los checks JIT leen el «sí» AL
  // DUEÑO y el despacho muere en la salvaguarda física (SENT=0 garantizado).
  const paso1 = await http(B2, `/api/campaigns/${campaignId}/step`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN_KEY}` },
  })
  const detalle = await http(B2, `/api/campaigns/${campaignId}`, { headers: { authorization: `Bearer ${ADMIN_KEY}` } })
  const items = detalle.json?.items ?? []
  const estado = items?.[0]?.status
  const razon = items?.[0]?.errorReason || items?.[0]?.error_reason || ''
  ok('2B: el paso del engine corrió', paso1.res.status === 200, JSON.stringify(paso1.json))
  ok('2B: el ítem PASÓ los checks JIT (consentimiento leído AL DUEÑO) y el guard bloqueó el envío real (SENT=0)', estado === 'FAILED_FATAL' && /SAFETY_GUARD/.test(razon), `status=${estado} razon=${razon}`)
}

async function S6_sin_consentimiento_en_el_dueno_no_envia() {
  console.log('\nS6 — silencio ≠ consentimiento: sin decisión en el dueño, 2B NO envía')
  const crear = await http(B2, '/api/campaigns', {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN_KEY}` },
    body: JSON.stringify({ name: 'E2E B2 — sin consentimiento', templateSpintax: 'Hola {a|b}', csvContent: `phone,name,consent_origin\n573102000033,Sintetica,sintetica_e2e`, organizationId: ORG }),
  })
  const campaignId = crear.json?.id
  await http(B2, `/api/campaigns/${campaignId}/resume`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN_KEY}:e2eadmin` } })
  await http(B2, `/api/campaigns/${campaignId}/step`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN_KEY}` } })
  const detalle = await http(B2, `/api/campaigns/${campaignId}`, { headers: { authorization: `Bearer ${ADMIN_KEY}` } })
  const estado = (detalle.json?.items ?? [])[0]?.status
  ok('2B: el ítem quedó SKIPPED_NO_CONSENT (el dueño manda)', estado === 'SKIPPED_NO_CONSENT', `status=${estado}`)
}

// ─── S7: CRM CAÍDO (P4 de la revisión de integración, previa a B3/B4) ───
// La evidencia del fail-closed NO puede ser solo el contador SENT=0 (eso
// podría venir de la salvaguarda ALLOW_REAL_DISPATCH=false): el ítem debe
// quedar en un ESTADO SKIPPED_*_UNAVAILABLE en la BD y 2A debe responder
// suppression_unavailable — la compuerta JIT actúo ANTES de cualquier despacho.
function descubrirRepo(etiqueta, envVar, nombre) {
  if (process.env[envVar]) {
    const dir = path.resolve(process.env[envVar])
    if (!fs.existsSync(path.join(dir, 'package.json'))) throw new Error(`${envVar}=${dir} no contiene package.json`)
    return dir
  }
  const bases = new Set([path.dirname(RAIZ), path.dirname(path.dirname(RAIZ)), path.dirname(path.dirname(path.dirname(RAIZ)))])
  for (const base of bases) {
    for (const entrada of fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
      const dir = path.join(base, entrada)
      try {
        if (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name !== nombre) continue
        // Descartar el workspace del CRM (raíz pnpm; su servicio real vive en apps/web)
        if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) continue
        if (!fs.existsSync(path.join(dir, 'src', 'server.ts'))) continue
        return dir
      } catch { /* no es un repo candidato */ }
    }
  }
  throw new Error(`${etiqueta}: repo no encontrado (define ${envVar})`)
}

async function esperarSalud(base, etiqueta, proceso, presupuestoMs = 60_000) {
  const inicio = Date.now()
  while (Date.now() - inicio < presupuestoMs) {
    try {
      const r = await fetch(`${base}/api/health`)
      if (r.ok || r.status === 404) return true
    } catch { /* aún no arranca */ }
    if (proceso.exitCode !== null) throw new Error(`${etiqueta} terminó antes de saludar (exit ${proceso.exitCode})`)
    await esperar(500)
  }
  return false
}

async function S7_crm_caido() {
  console.log('\nS7 — CRM CAÍDO: 2A/2B NO envían y quedan en SKIPPED_*_UNAVAILABLE (evidencia de ESTADO, no solo guard SENT=0)')
  // Puerto garantizado MUERTO: se reserva, se lee y se cierra — nada escucha ahí.
  const puertoMuerto = await new Promise((resolver) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolver(p)) })
  })
  const CRM_MUERTO = `http://127.0.0.1:${puertoMuerto}`
  ok('puerto muerto reservado — nada escucha en él', Number.isInteger(puertoMuerto) && puertoMuerto > 0, String(puertoMuerto))

  const dirA = descubrirRepo('2A', 'E2E_WP_DIR', 'whatspower')
  const dirB = descubrirRepo('2B', 'E2E_ULTRA_DIR', 'whatspower-ultra')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-b2-crm-muerto-'))
  const hijos = []
  const puertosLibres = await new Promise((resolver) => {
    const s1 = net.createServer(); const s2 = net.createServer(); let a; let b
    s1.listen(0, '127.0.0.1', () => { a = s1.address().port; s2.listen(0, '127.0.0.1', () => { b = s2.address().port; s1.close(() => s2.close(() => resolver([a, b]))) }) })
  })
  const [puertoA, puertoB] = puertosLibres
  const A2_MUERTO = `http://127.0.0.1:${puertoA}`
  const B2_MUERTO = `http://127.0.0.1:${puertoB}`

  const envSatelites = {
    ...process.env,
    CRM_PORT_MODE: 'whatspower-crm',
    WHATSPOWER_CRM_URL: CRM_MUERTO,
    WHATSPOWER_CRM_BOT_API_KEYS: `${ORG}:${BOT_KEY}`,
    WHATSPOWER_CRM_CACHE_TTL_MS: '3000',
    ALLOW_REAL_DISPATCH: 'false',
    NODE_ENV: '',
  }
  try {
    // 2A aislado: BD temporal propia (WP_DB_PATH / WP_REPLAY_DB_PATH)
    hijos.push(spawn('node', ['--experimental-strip-types', 'src/server.ts'], {
      cwd: dirA,
      env: { ...envSatelites, TRANSPORT: 'mock', PORT: String(puertoA), WP_DB_PATH: path.join(tmp, '2a.db'), WP_REPLAY_DB_PATH: path.join(tmp, 'replay.db'), ORG_SERVICE_CREDENTIALS: `${ORG}:${CRED_2A}`, WEBHOOK_SECRETS: `${ORG}:${SECRETO_2A}` },
      stdio: 'ignore',
    }))
    // 2B aislado: BD temporal propia (BROADCAST_DB_PATH) + horario ampliado de laboratorio
    hijos.push(spawn('node', ['--experimental-strip-types', 'src/server.ts'], {
      cwd: dirB,
      env: { ...envSatelites, PORT: String(puertoB), BROADCAST_DB_PATH: path.join(tmp, '2b.db'), ADMIN_API_KEYS: `${ORG}:${ADMIN_KEY}`, TRANSPORT_ENGINE: '', BUSINESS_HOURS_START: '0', BUSINESS_HOURS_END: '24' },
      stdio: 'ignore',
    }))
    const saludA = await esperarSalud(A2_MUERTO, '2A(caído-CRM)', hijos[0])
    ok('2A aislado arriba (apuntando al CRM muerto)', saludA, A2_MUERTO)
    const saludB = await esperarSalud(B2_MUERTO, '2B(caído-CRM)', hijos[1])
    ok('2B aislado arriba (apuntando al CRM muerto)', saludB, B2_MUERTO)

    // S7a — la CREACIÓN de campaña en 2B falla CERRADA (el pre-filtro no puede
    // leer al dueño: jamás se inventa una clasificación).
    const crear = await http(B2_MUERTO, '/api/campaigns', {
      method: 'POST',
      headers: { authorization: `Bearer ${ADMIN_KEY}` },
      body: JSON.stringify({ name: 'E2E CRM caído', templateSpintax: 'Hola {a|b}', csvContent: `phone,name\n${C3},Sintetica`, organizationId: ORG }),
    })
    ok('2B: creación de campaña con dueño caído NO abre (fail-closed del pre-filtro)', crear.res.status >= 400, `status ${crear.res.status}`)

    // S7b — el ítem YA EN COLA (sembrado directo, única vía SQL de laboratorio)
    // queda en SKIPPED_SUPPRESSION_UNAVAILABLE: la compuerta JIT D1 actuó antes
    // de cualquier despacho — evidencia de ESTADO, no un contador SENT=0.
    const db = new DatabaseSync(path.join(tmp, '2b.db'))
    const cmp = 'cmp_e2e_crm_muerto'
    const ahora = Math.floor(Date.now() / 1000)
    db.prepare(`INSERT INTO campaigns (id, organization_id, name, template_spintax, status, total_targets, created_at) VALUES (?, ?, ?, ?, 'RUNNING', 1, ?)`)
      .run(cmp, ORG, 'E2E CRM caído (ítem en cola)', 'Hola {a|b}', ahora)
    db.prepare(`INSERT INTO campaign_items (id, campaign_id, organization_id, contact_phone, contact_name, status, retry_count, idempotency_key) VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?)`)
      .run('it_e2e_crm_muerto_1', cmp, ORG, C3, 'Sintetica', 'idem_e2e_crm_muerto_1')
    db.close()
    const paso = await http(B2_MUERTO, `/api/campaigns/${cmp}/step`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN_KEY}` } })
    ok('2B: el paso del engine corrió con el dueño caído', paso.res.status === 200, JSON.stringify(paso.json))
    const detalle = await http(B2_MUERTO, `/api/campaigns/${cmp}`, { headers: { authorization: `Bearer ${ADMIN_KEY}` } })
    const items = detalle.json?.items ?? []
    const estado = items[0]?.status
    const razon = items[0]?.errorReason || items[0]?.error_reason || ''
    ok('2B: el ítem quedó SKIPPED_SUPPRESSION_UNAVAILABLE (la compuerta JIT falló cerrada — NO es la salvaguarda del guard)', estado === 'SKIPPED_SUPPRESSION_UNAVAILABLE', `status=${estado} razon=${razon}`)
    ok('2B: nada despachado (dispatched_at NULL y sent_count 0)', (items[0]?.dispatchedAt ?? null) === null && (detalle.json?.sentCount ?? detalle.json?.sent_count ?? 0) === 0, JSON.stringify(items[0] ?? {}))

    // S7c — 2A con el dueño caído: el inbound se responde suppression_unavailable
    const cuerpo = JSON.stringify({
      eventId: `e2e_muerto_${Date.now()}`,
      orgId: ORG,
      correlationId: `corr_muerto_${Date.now()}`,
      timestamp: new Date().toISOString(),
      channel: 'whatsapp',
      contact: { phone: C3 },
      message: { id: `m_muerto_${Date.now()}`, text: 'hola', type: 'text' },
    })
    const timestamp = String(Date.now())
    const firma = firmaInbound(timestamp, cuerpo)
    const r = await http(A2_MUERTO, '/api/inbound', { method: 'POST', headers: { 'x-signature-sha256': firma, 'x-timestamp': timestamp }, body: cuerpo })
    ok('2A: inbound con dueño caído → suppression_unavailable (nada se envía)', r.res.status === 200 && r.json?.actionTaken === 'suppression_unavailable', JSON.stringify(r.json))
  } finally {
    for (const h of hijos) { try { h.kill('SIGTERM') } catch {} }
    await esperar(300)
    for (const h of hijos) { try { h.kill('SIGKILL') } catch {} }
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
}

// ─── ejecución ───
console.log('== E2E TRI-SERVICIO B2 — CRM-WHATSPOWER + WHATSPOWER (2A) + WHATSPOWER-ULTRA (2B) ==')
console.log(`   CRM=${CRM}  2A=${A2}  2B=${B2}  org=${ORG}  TTL caché=${TTL}ms  (SENT=0: transportes simulados)`)

if (!(await sembrar())) {
  console.log('FAIL siembra: la conversación de prueba no quedó en la BD')
  process.exit(1)
}
await S0_salud()
await S1_consentimiento_desde_crm_leido_por_2A()
await S2_baja_por_keyword_llega_al_dueño()
await S3_reactivar()
await S4_candados_la_dueno_arbitra()
await S5_campania_2b_lee_consentimiento_del_dueño()
await S6_sin_consentimiento_en_el_dueno_no_envia()
await S7_crm_caido()

console.log(`\n== RESUMEN E2E B2: ${checks - fallos}/${checks} checks OK · ${fallos} fallos ==`)
process.exit(fallos === 0 ? 0 : 1)
