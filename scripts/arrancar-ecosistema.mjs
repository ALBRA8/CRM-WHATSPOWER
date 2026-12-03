/**
 * Arranque unificado del ecosistema WhatsPower (CRM :3000 + 2A :3003 + 2B :3004 + worker 2B + agent-runtime :3005).
 * Uso:
 *   node scripts/arrancar-ecosistema.mjs               # arranca todo y abre http://127.0.0.1:3000
 *   node scripts/arrancar-ecosistema.mjs --no-browser  # arranca todo sin abrir navegador
 *   node scripts/arrancar-ecosistema.mjs --stop        # detiene los procesos registrados
 */
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PADRE = path.dirname(RAIZ)
const DIR_CRM_WEB = path.join(RAIZ, 'apps', 'web')
const DIR_2A = process.env.WHATSPOWER_2A_DIR ?? path.join(PADRE, 'WHATSPOWER')
const DIR_2B = process.env.WHATSPOWER_2B_DIR ?? path.join(PADRE, 'WHATSPOWER-ULTRA')
const DIR_QR = path.join(RAIZ, 'services', 'qr-bridge')
const DIR_AGENT_RUNTIME = path.join(RAIZ, 'services', 'agent-runtime')
const DIR_LOGS = path.join(RAIZ, '.logs-ecosistema')
const ARCHIVO_PIDS = path.join(DIR_LOGS, 'pids.json')

const args = new Set(process.argv.slice(2))
const ES_STOP = args.has('--stop')
const SIN_NAVEGADOR = args.has('--no-browser') || args.has('--sin-navegador')
/** Modo desarrollo (recarga en caliente, MUCHO más lento y pesado). Por defecto: producción. */
const ES_DEV = args.has('--dev') || args.has('--development')
/** Fuerza recompilar aunque el build parezca al día. */
const FORZAR_BUILD = args.has('--build')
const ES_WINDOWS = process.platform === 'win32'

const PUERTO_CRM = Number(process.env.PORT ?? 3000)
const PUERTO_QR = Number(process.env.QR_BRIDGE_PORT ?? 3002)
const PUERTO_2A = Number(process.env.PORT_2A ?? 3003)
const PUERTO_2B = Number(process.env.PORT_2B ?? 3004)
const PUERTO_AGENT_RUNTIME = Number(process.env.AGENT_RUNTIME_PORT ?? 3005)

function leerEnv(rutaEnv) {
  if (!fs.existsSync(rutaEnv)) return {}
  const res = {}
  const lineas = fs.readFileSync(rutaEnv, 'utf8').split(/\r?\n/)
  for (const linea of lineas) {
    const limpia = linea.trim()
    if (!limpia || limpia.startsWith('#')) continue
    const idx = limpia.indexOf('=')
    if (idx <= 0) continue
    const k = limpia.slice(0, idx).trim()
    let v = limpia.slice(idx + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1)
    }
    res[k] = v
  }
  return res
}

/**
 * PIDs que están ESCUCHANDO en los puertos dados.
 *
 * El registro `pids.json` no basta: si el ecosistema se arrancó por otra vía
 * (a mano, con otro script, o el registro se perdió), el `--stop` antiguo no
 * apagaba nada y el doble clic parecía roto. El puerto es la verdad.
 */
function pidsEscuchando(puertos) {
  const encontrados = new Set()
  try {
    if (ES_WINDOWS) {
      const salida = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' })
      for (const linea of salida.split(/\r?\n/)) {
        if (!/LISTENING/i.test(linea)) continue
        if (!puertos.some((p) => new RegExp(`[:.]${p}\\s`).test(linea))) continue
        const m = linea.match(/\s(\d+)\s*$/)
        if (m) encontrados.add(Number(m[1]))
      }
    } else {
      // POSIX: `ss -ltnp` es la verdad de quién escucha en cada puerto.
      const salida = execFileSync('ss', ['-ltnp'], { encoding: 'utf8' })
      for (const linea of salida.split(/\r?\n/)) {
        if (!puertos.some((p) => new RegExp(`[:.]${p}\\s`).test(linea))) continue
        const pids = [...linea.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1]))
        for (const pid of pids) encontrados.add(pid)
      }
    }
  } catch {}
  return [...encontrados]
}

function matarPid(pid) {
  if (!pid || typeof pid !== 'number') return
  try {
    if (ES_WINDOWS) {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      // detached: el hijo es líder de su grupo de procesos -> señal al grupo.
      process.kill(-pid, 'SIGTERM')
    }
  } catch {
    try { process.kill(pid, 'SIGTERM') } catch {}
  }
}

/** Escalada a SIGKILL para quien ignore SIGTERM (servidores con drenaje largo). */
function matarPidDuro(pid) {
  if (!pid || typeof pid !== 'number') return
  try { process.kill(-pid, 'SIGKILL') } catch { try { process.kill(pid, 'SIGKILL') } catch {} }
}

const PUERTOS_ECOSISTEMA = () => [PUERTO_CRM, PUERTO_2A, PUERTO_2B, PUERTO_QR, PUERTO_AGENT_RUNTIME]

/**
 * Detiene TODO: lo registrado y lo que esté escuchando en los puertos.
 * Verifica de verdad que quedaron libres; si algo sigue vivo, devuelve false
 * para que el .bat muestre el error en vez de cerrarse como si hubiera hecho algo.
 */
async function detenerTodo() {
  const puertos = PUERTOS_ECOSISTEMA()
  const objetivos = new Map()
  if (fs.existsSync(ARCHIVO_PIDS)) {
    try {
      for (const item of JSON.parse(fs.readFileSync(ARCHIVO_PIDS, 'utf8'))) {
        if (item?.pid) objetivos.set(item.pid, item.nombre)
      }
    } catch {}
  }
  for (const pid of pidsEscuchando(puertos)) {
    if (!objetivos.has(pid)) objetivos.set(pid, `servicio en un puerto del ecosistema`)
  }

  if (objetivos.size === 0) {
    console.log('[ecosistema] No hay nada que detener: puertos libres y sin procesos registrados.')
    fs.rmSync(ARCHIVO_PIDS, { force: true })
    return true
  }

  for (const [pid, nombre] of objetivos) {
    console.log(`[ecosistema] Deteniendo ${nombre} (PID ${pid})...`)
    matarPid(pid)
  }
  fs.rmSync(ARCHIVO_PIDS, { force: true })

  const inicio = Date.now()
  while (Date.now() - inicio < 10_000) {
    const vivos = pidsEscuchando(puertos)
    if (vivos.length === 0) {
      console.log(`[OK] Ecosistema detenido: ${puertos.join(' / ')} libres.`)
      return true
    }
    for (const pid of vivos) matarPid(pid)
    // Quien ignore SIGTERM 4 s (drenaje largo o cuelgue) recibe SIGKILL.
    if (Date.now() - inicio > 4_000) {
      for (const pid of vivos) matarPidDuro(pid)
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  const restantes = pidsEscuchando(puertos)
  console.error(`[ERROR] Siguen vivos los PIDs: ${restantes.join(', ')} (puertos: ${puertos.join(', ')})`)
  console.error('[ERROR] Fuerza el cierre con: taskkill /PID <pid> /T /F (Windows) o kill -9 <pid> (POSIX)')
  return false
}

function puertoAbierto(host, port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port })
    sock.setTimeout(1000)
    sock.on('connect', () => { sock.destroy(); resolve(true) })
    sock.on('timeout', () => { sock.destroy(); resolve(false) })
    sock.on('error', () => resolve(false))
  })
}

async function esperarSalud(nombre, url, timeoutMs = 60_000) {
  const inicio = Date.now()
  while (Date.now() - inicio < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (res.ok) return true
    } catch {}
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`${nombre} no respondió saludable en ${url} tras ${Math.round(timeoutMs / 1000)}s`)
}

function lanzarSegundoPlano(nombre, cmd, cmdArgs, cwd, envExtra) {
  fs.mkdirSync(DIR_LOGS, { recursive: true })
  const logPath = path.join(DIR_LOGS, `${nombre}.log`)
  const fd = fs.openSync(logPath, 'w')
  const child = spawn(cmd, cmdArgs, {
    cwd,
    env: { ...process.env, ...envExtra },
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  })
  child.unref()
  fs.closeSync(fd)
  return { nombre, pid: child.pid, logPath }
}

function abrirNavegador(url) {
  try {
    if (ES_WINDOWS) {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref()
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref()
    }
  } catch {}
}

/**
 * Secretos compartidos del cerebro (AGENT_API_KEY y ALBRA_CRM_HMAC_SECRET).
 * Si están en apps/web/.env se reusan; si no, se generan UNA vez y quedan
 * persistidos en .logs-ecosistema/ (mismo par para el CRM y el runtime, para
 * que el gateway firme y el puente verifique).
 */
function secretosDelCerebro(envCrm) {
  fs.mkdirSync(DIR_LOGS, { recursive: true })
  const archivo = path.join(DIR_LOGS, 'agent-runtime.secrets.json')
  const deEnv = {
    AGENT_API_KEY: envCrm.AGENT_API_KEY ?? process.env.AGENT_API_KEY ?? '',
    ALBRA_CRM_HMAC_SECRET: envCrm.ALBRA_CRM_HMAC_SECRET ?? process.env.ALBRA_CRM_HMAC_SECRET ?? '',
  }
  if (deEnv.AGENT_API_KEY && deEnv.ALBRA_CRM_HMAC_SECRET) return deEnv
  let persistido = {}
  try {
    if (fs.existsSync(archivo)) persistido = JSON.parse(fs.readFileSync(archivo, 'utf8'))
  } catch {}
  const secretos = {
    AGENT_API_KEY: deEnv.AGENT_API_KEY || persistido.AGENT_API_KEY || `ak_eco_${crypto.randomBytes(24).toString('hex')}`,
    ALBRA_CRM_HMAC_SECRET: deEnv.ALBRA_CRM_HMAC_SECRET || persistido.ALBRA_CRM_HMAC_SECRET || `hs_eco_${crypto.randomBytes(32).toString('hex')}`,
  }
  fs.writeFileSync(archivo, JSON.stringify(secretos, null, 2), { mode: 0o600 })
  if (!deEnv.AGENT_API_KEY || !deEnv.ALBRA_CRM_HMAC_SECRET) {
    console.log('[ecosistema] Secretos del cerebro generados y persistidos en .logs-ecosistema/agent-runtime.secrets.json')
  }
  return secretos
}

/**
 * ¿El build compilado quedó viejo respecto al código? Mirar `BUILD_ID` y las
 * fechas de `src/` evita dos males: arrancar producción con código que no es
 * el que está en disco (bug fantasma) o recompilar 15 minutos cada vez.
 */
function buildDesactualizado() {
  const idPath = path.join(DIR_CRM_WEB, '.next', 'BUILD_ID')
  if (!fs.existsSync(idPath)) return true
  const corte = fs.statSync(idPath).mtimeMs
  const raices = ['src', 'package.json', 'next.config.ts'].map((p) => path.join(DIR_CRM_WEB, p))
  for (const raiz of raices) {
    if (!fs.existsSync(raiz)) continue
    const st = fs.statSync(raiz)
    if (st.isFile()) {
      if (st.mtimeMs > corte) return true
      continue
    }
    const pila = [raiz]
    while (pila.length > 0) {
      const dir = pila.pop()
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '.next') continue
        const p = path.join(dir, e.name)
        if (e.isDirectory()) pila.push(p)
        else if (fs.statSync(p).mtimeMs > corte) return true
      }
    }
  }
  return false
}

async function main() {
  if (ES_STOP) {
    const ok = await detenerTodo()
    process.exit(ok ? 0 : 1)
  }

  console.log('============================================================')
  console.log('  WHATSPOWER — ARRANQUE UNIFICADO (CRM + 2A + 2B + CEREBRO :3005)')
  console.log('============================================================')

  for (const [nombre, ruta] of [['CRM (apps/web)', DIR_CRM_WEB], ['WHATSPOWER (2A)', DIR_2A], ['WHATSPOWER-ULTRA (2B)', DIR_2B], ['agent-runtime', DIR_AGENT_RUNTIME]]) {
    if (!fs.existsSync(ruta)) {
      console.error(`[ERROR] Falta la carpeta de ${nombre}: ${ruta}`)
      process.exit(1)
    }
  }

  const envCrmPath = path.join(DIR_CRM_WEB, '.env')
  if (!fs.existsSync(envCrmPath)) {
    console.log('[ecosistema] No existe apps/web/.env; ejecutando init-env...')
    execFileSync(ES_WINDOWS ? 'corepack.cmd' : 'corepack', ['pnpm', '--filter', '@whatspower/web', 'init-env'], {
      cwd: RAIZ,
      stdio: 'inherit',
      shell: ES_WINDOWS,
    })
  }

  const envCrm = leerEnv(envCrmPath)
  const env2A = leerEnv(path.join(DIR_2A, '.env'))
  const env2B = leerEnv(path.join(DIR_2B, '.env'))
  const botKeyPrincipal = envCrm.BOT_API_KEY ? `principal:${envCrm.BOT_API_KEY}` : ''

  // Secretos compartidos CRM ↔ agent-runtime (AGENT_API_KEY + HMAC).
  const secretosCerebro = secretosDelCerebro(envCrm)

  if (envCrm.DATABASE_URL) {
    try {
      const u = new URL(envCrm.DATABASE_URL)
      const pgOk = await puertoAbierto(u.hostname || '127.0.0.1', Number(u.port || 5432))
      if (!pgOk) {
        console.warn(`[AVISO] PostgreSQL no responde en ${u.hostname}:${u.port || 5432}. Si usas Docker ejecuta: pnpm infra:up`)
      }
    } catch {}
  }

  const pids = []
  const nextBin = path.join(DIR_CRM_WEB, 'node_modules', 'next', 'dist', 'bin', 'next')
  const crmYaArriba = await puertoAbierto('127.0.0.1', PUERTO_CRM)
  if (crmYaArriba) {
    console.log(`[OK] CRM ya estaba escuchando en http://127.0.0.1:${PUERTO_CRM}`)
  } else {
    // Producción por defecto: arranca en segundos y pesa ~200 MB en vez de
    // ~1,3 GB del modo dev, que además compila cada pantalla al abrirla.
    if (!ES_DEV && (FORZAR_BUILD || buildDesactualizado())) {
      console.log('[ecosistema] Compilando el CRM para producción (puede tardar varios minutos)...')
      try {
        execFileSync(process.execPath, [nextBin, 'build'], {
          cwd: DIR_CRM_WEB,
          stdio: 'inherit',
          env: {
            ...process.env,
            ...envCrm,
            NODE_ENV: 'production',
            NEXT_TELEMETRY_DISABLED: '1',
            NODE_OPTIONS: '--max-old-space-size=2560',
          },
        })
        console.log('[OK] CRM compilado.')
      } catch {
        console.error('[ERROR] La compilación del CRM falló. Revisa la salida de arriba.')
        process.exit(1)
      }
    }
    const modoCrm = ES_DEV ? 'dev (lento: solo para editar código)' : 'start (producción compilada)'
    console.log(`[ecosistema] Iniciando CRM (${modoCrm}) en http://127.0.0.1:${PUERTO_CRM}...`)
    const nextArgs = ES_DEV
      ? [nextBin, 'dev', '-H', '127.0.0.1', '-p', String(PUERTO_CRM)]
      : [nextBin, 'start', '-H', '127.0.0.1', '-p', String(PUERTO_CRM)]
    pids.push(lanzarSegundoPlano(
      'crm',
      process.execPath,
      nextArgs,
      DIR_CRM_WEB,
      {
        ...envCrm,
        PORT: String(PUERTO_CRM),
        HOSTNAME: '127.0.0.1',
        NODE_ENV: ES_DEV ? 'development' : 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        APP_BASE_URL: envCrm.APP_BASE_URL ?? `http://127.0.0.1:${PUERTO_CRM}`,
        ALLOW_REAL_DISPATCH: envCrm.ALLOW_REAL_DISPATCH ?? 'false',
        // El único cerebro (D-003): el CRM despacha al agent-runtime :3005.
        BRAIN_DISPATCH_URL: envCrm.BRAIN_DISPATCH_URL ?? `http://127.0.0.1:${PUERTO_AGENT_RUNTIME}/crm/dispatch`,
        BRAIN_HEALTH_URL: envCrm.BRAIN_HEALTH_URL ?? `http://127.0.0.1:${PUERTO_AGENT_RUNTIME}/api/v1/health`,
        AGENT_API_KEY: secretosCerebro.AGENT_API_KEY,
        ALBRA_CRM_HMAC_SECRET: secretosCerebro.ALBRA_CRM_HMAC_SECRET,
      }
    ))
  }

  const a2YaArriba = await puertoAbierto('127.0.0.1', PUERTO_2A)
  if (a2YaArriba) {
    console.log(`[OK] WHATSPOWER (2A) ya estaba escuchando en http://127.0.0.1:${PUERTO_2A}`)
  } else {
    console.log(`[ecosistema] Iniciando WHATSPOWER (2A) en http://127.0.0.1:${PUERTO_2A}...`)
    pids.push(lanzarSegundoPlano(
      '2a',
      process.execPath,
      ['--experimental-strip-types', 'src/server.ts'],
      DIR_2A,
      {
        ...env2A,
        PORT: String(PUERTO_2A),
        CRM_PORT_MODE: env2A.CRM_PORT_MODE ?? 'whatspower-crm',
        WHATSPOWER_CRM_URL: env2A.WHATSPOWER_CRM_URL ?? `http://127.0.0.1:${PUERTO_CRM}`,
        WHATSPOWER_CRM_BOT_API_KEYS: env2A.WHATSPOWER_CRM_BOT_API_KEYS ?? botKeyPrincipal,
        ADMIN_API_KEYS: env2A.ADMIN_API_KEYS ?? 'principal:dev_admin_local_00001',
        ORG_SERVICE_CREDENTIALS: env2A.ORG_SERVICE_CREDENTIALS ?? 'principal:dev_cred_2a_local_00001',
        ALLOW_REAL_DISPATCH: env2A.ALLOW_REAL_DISPATCH ?? 'false',
      }
    ))
  }

  const b2YaArriba = await puertoAbierto('127.0.0.1', PUERTO_2B)
  const dbPath2B = env2B.BROADCAST_DB_PATH ?? path.join(DIR_LOGS, 'ultra-broadcast.db')
  if (b2YaArriba) {
    console.log(`[OK] WHATSPOWER-ULTRA (2B) ya estaba escuchando en http://127.0.0.1:${PUERTO_2B}`)
  } else {
    console.log(`[ecosistema] Iniciando WHATSPOWER-ULTRA (2B server + worker) en http://127.0.0.1:${PUERTO_2B}...`)
    const envComun2B = {
      ...env2B,
      PORT: String(PUERTO_2B),
      CRM_PORT_MODE: env2B.CRM_PORT_MODE ?? 'whatspower-crm',
      WHATSPOWER_CRM_URL: env2B.WHATSPOWER_CRM_URL ?? `http://127.0.0.1:${PUERTO_CRM}`,
      WHATSPOWER_CRM_BOT_API_KEYS: env2B.WHATSPOWER_CRM_BOT_API_KEYS ?? botKeyPrincipal,
      ADMIN_API_KEYS: env2B.ADMIN_API_KEYS ?? 'principal:dev_admin_local_00001',
      ALLOW_REAL_DISPATCH: env2B.ALLOW_REAL_DISPATCH ?? 'false',
      BROADCAST_DB_PATH: dbPath2B,
    }
    pids.push(lanzarSegundoPlano('2b-server', process.execPath, ['--experimental-strip-types', 'src/server.ts'], DIR_2B, envComun2B))
    pids.push(lanzarSegundoPlano('2b-worker', process.execPath, ['--experimental-strip-types', 'src/worker-main.ts'], DIR_2B, envComun2B))
  }

  let qrActivo = false
  const qrInstalado = fs.existsSync(path.join(DIR_QR, 'vendor', 'node_modules', '@whiskeysockets', 'baileys'))
  if (qrInstalado && envCrm.WA_QR_BRIDGE_URL && envCrm.WA_QR_BRIDGE_SECRET) {
    qrActivo = true
    const qrYaArriba = await puertoAbierto('127.0.0.1', PUERTO_QR)
    if (qrYaArriba) {
      console.log(`[OK] Puente QR ya estaba escuchando en http://127.0.0.1:${PUERTO_QR}`)
    } else {
      fs.mkdirSync(DIR_LOGS, { recursive: true })
      const keyFile = path.join(DIR_LOGS, 'qr-sessions.key')
      let qrSessionsKey = envCrm.QR_SESSIONS_KEY ?? process.env.QR_SESSIONS_KEY
      if (!qrSessionsKey) {
        if (fs.existsSync(keyFile)) {
          qrSessionsKey = fs.readFileSync(keyFile, 'utf8').trim()
        } else {
          qrSessionsKey = crypto.randomBytes(32).toString('hex')
          fs.writeFileSync(keyFile, qrSessionsKey, { mode: 0o600 })
        }
      }
      console.log(`[ecosistema] Iniciando Puente QR en http://127.0.0.1:${PUERTO_QR}...`)
      pids.push(lanzarSegundoPlano('qr-bridge', process.execPath, ['daemon.mjs'], DIR_QR, {
        QR_BRIDGE_HOST: '127.0.0.1',
        QR_BRIDGE_PORT: String(PUERTO_QR),
        QR_BRIDGE_SECRET: envCrm.WA_QR_BRIDGE_SECRET,
        QR_SESSIONS_KEY: qrSessionsKey,
        QR_WEBHOOK_URL: `http://127.0.0.1:${PUERTO_CRM}/api/webhooks/wa-qr`,
      }))
    }
  }

  // ---- agent-runtime :3005 (el único cerebro, D-003) ----------------------
  const arYaArriba = await puertoAbierto('127.0.0.1', PUERTO_AGENT_RUNTIME)
  if (arYaArriba) {
    console.log(`[OK] agent-runtime ya estaba escuchando en http://127.0.0.1:${PUERTO_AGENT_RUNTIME}`)
  } else {
    console.log(`[ecosistema] Iniciando agent-runtime (${ES_DEV ? 'development' : 'production'}) en http://127.0.0.1:${PUERTO_AGENT_RUNTIME}...`)
    pids.push(lanzarSegundoPlano(
      'agent-runtime',
      process.execPath,
      ['--experimental-strip-types', 'src/albra_specialization/crm/serve.ts'],
      DIR_AGENT_RUNTIME,
      {
        AGENT_RUNTIME_PORT: String(PUERTO_AGENT_RUNTIME),
        AGENT_RUNTIME_HOST: '127.0.0.1',
        APP_ENV: ES_DEV ? '' : 'production',
        ALBRA_ENVIRONMENT: ES_DEV ? 'development' : 'production',
        // Token dev de la semilla: SOLO development sin AGENT_API_KEY; aquí
        // siempre hay AGENT_API_KEY (el fallback dev queda inerte).
        ALBRA_DEV_TOKEN: `dev_ar_${crypto.randomBytes(16).toString('hex')}`,
        AGENT_API_KEY: secretosCerebro.AGENT_API_KEY,
        ALBRA_CRM_HMAC_SECRET: secretosCerebro.ALBRA_CRM_HMAC_SECRET,
        ALBRA_CRM_BOT_API_URL: `http://127.0.0.1:${PUERTO_CRM}`,
        ALBRA_CRM_BOT_API_KEY: envCrm.BOT_API_KEY ?? '',
        ALBRA_LOG_LEVEL: 'info',
        ALBRA_MEMORY_DB: path.join(DIR_LOGS, 'agent-runtime-memory.sqlite3'),
      }
    ))
  }

  if (pids.length > 0) {
    fs.writeFileSync(ARCHIVO_PIDS, JSON.stringify(pids, null, 2))
  }

  // En un portátil con poca RAM `next dev` puede tardar varios minutos en
  // compilar: esperar la salud NO debe abortar el arranque (los servicios ya
  // están lanzados y en segundo plano). Se avisa y se sigue; al final se
  // comprueba de verdad qué quedó escuchando.
  const esperas = [
    ['CRM', `http://127.0.0.1:${PUERTO_CRM}/api/health`, PUERTO_CRM, 300_000],
    ['WHATSPOWER (2A)', `http://127.0.0.1:${PUERTO_2A}/api/health`, PUERTO_2A, 60_000],
    ['WHATSPOWER-ULTRA (2B)', `http://127.0.0.1:${PUERTO_2B}/api/health`, PUERTO_2B, 60_000],
    ['agent-runtime', `http://127.0.0.1:${PUERTO_AGENT_RUNTIME}/api/v1/health`, PUERTO_AGENT_RUNTIME, 60_000],
  ]
  if (qrActivo) esperas.push(['Puente QR', `http://127.0.0.1:${PUERTO_QR}/v1/health`, PUERTO_QR, 30_000])

  const caidos = []
  for (const [nombre, url, puerto, timeout] of esperas) {
    try {
      await esperarSalud(nombre, url, timeout)
      console.log(`[OK] ${nombre} saludable en http://127.0.0.1:${puerto}`)
    } catch (err) {
      caidos.push(nombre)
      console.warn(`[AVISO] ${err instanceof Error ? err.message : String(err)}`)
      console.warn(`[AVISO] ${nombre} sigue arrancando en segundo plano; revisa ${DIR_LOGS}.`)
    }
  }
  // Verificación honesta: ¿quedó algo escuchando de verdad?
  const sinEscuchar = []
  for (const [nombre, puerto] of [
    ['CRM', PUERTO_CRM],
    ['WHATSPOWER (2A)', PUERTO_2A],
    ['WHATSPOWER-ULTRA (2B)', PUERTO_2B],
    ['agent-runtime', PUERTO_AGENT_RUNTIME],
  ]) {
    if (!(await puertoAbierto('127.0.0.1', puerto))) sinEscuchar.push(`${nombre} (:${puerto})`)
  }
  if (sinEscuchar.length > 0) {
    console.error(`[ERROR] No quedaron escuchando: ${sinEscuchar.join(', ')}`)
    console.error(`[ERROR] Revisa los logs en: ${DIR_LOGS}`)
    process.exit(1)
  }
  if (caidos.length > 0) {
    console.log(`[AVISO] Aún sin salud (siguen compilando): ${caidos.join(', ')}`)
  }

  console.log(`[ecosistema] Logs en: ${DIR_LOGS}`)
  console.log(`[ecosistema] El CRM despacha al cerebro (agent-runtime) en: BRAIN_DISPATCH_URL=http://127.0.0.1:${PUERTO_AGENT_RUNTIME}/crm/dispatch`)
  console.log('[ecosistema] Para detener todo: DETENER_ECOSISTEMA.bat (o pnpm ecosistema:stop)')

  if (!SIN_NAVEGADOR) {
    abrirNavegador(`http://127.0.0.1:${PUERTO_CRM}`)
    abrirNavegador(`http://127.0.0.1:${PUERTO_2A}`)
    abrirNavegador(`http://127.0.0.1:${PUERTO_2B}`)
  }
}

main().catch((err) => {
  console.error(`[ERROR] ${err instanceof Error ? err.message : String(err)}`)
  console.error(`[ecosistema] Revisa los logs en: ${DIR_LOGS}`)
  process.exit(1)
})
