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
 * Sale con código 1 si algún check falla. Sin datos personales: contactos
 * sintéticos 57310E2E000x; sin tokens reales; llaves locales de laboratorio.
 */
import { createHmac } from 'node:crypto'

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
const TTL = Number(process.env.WHATSPOWER_CRM_CACHE_TTL_MS ?? 3000)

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

console.log(`\n== RESUMEN E2E B2: ${checks - fallos}/${checks} checks OK · ${fallos} fallos ==`)
process.exit(fallos === 0 ? 0 : 1)
