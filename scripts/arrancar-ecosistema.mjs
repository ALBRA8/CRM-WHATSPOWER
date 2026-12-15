/**
 * Arranque unificado del ecosistema WhatsPower
 * (CRM :3000 + QR :3002 + 2A :3003 + 2B :3004 + agent-runtime :3005).
 *
 * Uso:
 *   node scripts/arrancar-ecosistema.mjs               # arranca todo y abre http://127.0.0.1:3000
 *   node scripts/arrancar-ecosistema.mjs --no-browser  # arranca todo sin abrir navegador
 *   node scripts/arrancar-ecosistema.mjs --dev         # modo desarrollo (recarga en caliente)
 *   node scripts/arrancar-ecosistema.mjs --stop        # detiene SOLO los procesos del ecosistema
 *   node scripts/arrancar-ecosistema.mjs --stop --forzar  # además mata un proceso ajeno en un puerto del ecosistema
 *
 * Cableado que este script garantiza al arrancar (y verifica, no solo promete):
 *   1. El CRM y el agent-runtime comparten los SECRETOS DEDICADOS del contrato
 *      de despacho (CONTRATOS_INTEGRACION §2): AGENT_API_KEY (Bearer) y
 *      ALBRA_CRM_HMAC_SECRET (HMAC del cuerpo). Sin ellos en ambos lados el
 *      despacho muere con 401 — el arranque hace un despacho firmado de prueba
 *      y FALLA EN VOZ ALTA si el puente no lo acepta.
 *   2. La organización se descubre del CRM (id real `org_…`, el que la API del
 *      bot devuelve en su eco) y se usa en las credenciales por organización de
 *      2A y 2B — con el id inventado «principal» 2B respondía TENANT_MISMATCH
 *      en cada chequeo JIT de campaña. Se puede fijar con ORG_ID.
 *   3. La comprobación de campaña: se crea una campaña de prueba en 2B con un
 *      contacto SIN consentimiento; debe quedar SKIPPED (SENT=0) y sin
 *      TENANT_MISMATCH — la prueba real del cableado CRM ↔ 2B.
 *
 * El `--stop` SOLO mata procesos del ecosistema: comprueba el registro
 * (pids.json, con la hora de inicio guardada para no confundir un PID reusado),
 * la línea de comandos y el directorio de trabajo. Un proceso ajeno ocupando un
 * puerto del ecosistema se REPORTA (nombre y PID) y NO se mata — sale con
 * código distinto de 0 —, salvo con `--forzar`.
 */
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { calentarRutasBot, nodoOptionsCrmDev } from './calentar-rutas-bot.mjs'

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
/** --stop: mata también un proceso ajeno que ocupe un puerto del ecosistema. */
const FORZAR_STOP = args.has('--forzar') || args.has('--force')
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

/** Normaliza un camino para compararlo entre plataformas. */
function normalizarRuta(p) {
  const s = String(p).replace(/\\/g, '/')
  return ES_WINDOWS ? s.toLowerCase() : s
}

const RAICES_ECOSISTEMA = () =>
  [RAIZ, DIR_2A, DIR_2B].map(normalizarRuta).filter((r, i, todas) => todas.indexOf(r) === i)

/**
 * Quién es un PID: vivo, línea de comandos, nombre y hora de inicio (ms).
 *
 * La hora de inicio es la pieza anti-reutilización: un PID de `pids.json` que
 * hoy pertenece a OTRO proceso (el viejo murió y el SO reasignó el número) se
 * reconoce porque su hora de inicio no coincide con la guardada, y NO se mata.
 */
function pidVivo(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: existe pero es de otro usuario. ESRCH: no existe.
    return e?.code === "EPERM";
  }
}

function procesoInfo(pid) {
  if (!pid || typeof pid !== 'number' || !Number.isFinite(pid)) return null
  try {
    if (ES_WINDOWS) {
      const filtro = `ProcessId=${pid}`
      const salida = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$p = Get-CimInstance Win32_Process -Filter "${filtro}" | Select-Object -First 1; ` +
            'if ($p) { ' +
            '[pscustomobject]@{ pid = $p.ProcessId; name = $p.Name; cmd = $p.CommandLine; ' +
            'start = [DateTimeOffset]::Parse($p.CreationDate).ToUnixTimeMilliseconds() } | ConvertTo-Json -Compress }',
        ],
        { encoding: 'utf8', timeout: 15_000 }
      )
      const limpio = salida.trim()
      if (!limpio || limpio === 'null') return null
      const info = JSON.parse(limpio)
      return {
        vivo: true,
        pid,
        cmd: String(info.cmd ?? ''),
        nombre: String(info.name ?? `PID ${pid}`),
        inicioMs: Number(info.start ?? 0) || null,
        cwd: null, // Windows: el cwd de otro proceso no es legible; manda la línea de comandos.
      }
    }
    // POSIX: etimes (segundos vivos) es robusto y sin ambigüedad de locale.
    const salida = execFileSync('ps', ['-p', String(pid), '-o', 'etimes=', '-o', 'args='], { encoding: 'utf8' })
    const lineas = salida.split(/\r?\n/).filter((l) => l.trim())
    if (lineas.length === 0) return null
    const etimes = Number(lineas[0].trim().split(/\s+/)[0])
    const cmd = lineas.slice(1).join(' ').trim()
    let cwd = null
    try { cwd = fs.readlinkSync(`/proc/${pid}/cwd`) } catch {}
    let nombre = cmd.split(/\s+/)[0] ?? ''
    try { nombre = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' }).trim() || nombre } catch {}
    return {
      vivo: cmd.length > 0 || etimes >= 0,
      pid,
      cmd,
      nombre: nombre || `PID ${pid}`,
      inicioMs: Number.isFinite(etimes) && etimes >= 0 ? Date.now() - etimes * 1000 : null,
      cwd,
    }
  } catch {
    return null
  }
}

/** ¿El proceso vive (cmd o cwd) dentro de las carpetas del ecosistema? */
function perteneceAlEcosistema(info) {
  if (!info) return false
  const raices = RAICES_ECOSISTEMA()
  const cmd = normalizarRuta(info.cmd ?? '')
  if (cmd && raices.some((r) => cmd.includes(r))) return true
  const cwd = normalizarRuta(info.cwd ?? '')
  if (cwd && raices.some((r) => cwd === r || cwd.startsWith(`${r}/`))) return true
  return false
}

/**
 * PIDs que están ESCUCHANDO en los puertos dados.
 *
 * El registro `pids.json` no basta: si el ecosistema se arrancó por otra vía
 * (a mano, con otro script, o el registro se perdió), el `--stop` antiguo no
 * apagaba nada y el doble clic parecía roto. El puerto es la verdad; la
 * PERTENENCIA al ecosistema la decide `perteneceAlEcosistema`.
 */
function pidsEscuchando(puertos) {
  const encontrados = new Map() // pid -> puerto
  try {
    if (ES_WINDOWS) {
      const salida = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' })
      for (const linea of salida.split(/\r?\n/)) {
        if (!/LISTENING/i.test(linea)) continue
        for (const p of puertos) {
          if (new RegExp(`[:.]${p}\\s`).test(linea)) {
            const m = linea.match(/\s(\d+)\s*$/)
            if (m) encontrados.set(Number(m[1]), p)
          }
        }
      }
    } else {
      // POSIX: `ss -ltnp` es la verdad de quién escucha en cada puerto.
      const salida = execFileSync('ss', ['-ltnp'], { encoding: 'utf8' })
      for (const linea of salida.split(/\r?\n/)) {
        for (const p of puertos) {
          if (new RegExp(`[:.]${p}\\s`).test(linea)) {
            for (const m of linea.matchAll(/pid=(\d+)/g)) encontrados.set(Number(m[1]), p)
          }
        }
      }
    }
  } catch {}
  return encontrados
}

/**
 * PIDs VIVOS cuya LÍNEA DE COMANDOS pertenece al ecosistema (carpetas
 * incluidas), tenga o no puerto: el worker de 2B no escucha ninguno y un
 * `pids.json` reescrito por otra corrida lo dejaba huérfano para siempre.
 */
function pidsPorLineaDeComandos() {
  const encontrados = new Map() // pid -> { cmd, inicioMs, nombre }
  try {
    if (ES_WINDOWS) {
      const salida = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | ' +
            'ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; cmd = $_.CommandLine; ' +
            'start = [DateTimeOffset]::Parse($_.CreationDate).ToUnixTimeMilliseconds() } } | ' +
            'ConvertTo-Json -Compress',
        ],
        { encoding: 'utf8', timeout: 30_000 }
      )
      const limpio = salida.trim()
      if (!limpio) return encontrados
      const filas = limpio.startsWith('[') ? JSON.parse(limpio) : [JSON.parse(limpio)]
      for (const f of filas) {
        if (f?.pid && f?.cmd) encontrados.set(Number(f.pid), { cmd: String(f.cmd), inicioMs: Number(f.start ?? 0) || null, nombre: 'proceso' })
      }
    } else {
      const salida = execFileSync('ps', ['-eo', 'pid=', '-o', 'etimes=', '-o', 'args='], { encoding: 'utf8' })
      for (const linea of salida.split(/\r?\n/)) {
        const limpia = linea.trim()
        if (!limpia) continue
        const partes = limpia.split(/\s+/)
        const pid = Number(partes[0])
        const etimes = Number(partes[1])
        const cmd = partes.slice(2).join(' ')
        if (!Number.isFinite(pid) || pid <= 0) continue
        encontrados.set(pid, {
          cmd,
          inicioMs: Number.isFinite(etimes) && etimes >= 0 ? Date.now() - etimes * 1000 : null,
          nombre: 'proceso',
        })
      }
    }
  } catch {}
  const delEcosistema = new Map()
  for (const [pid, info] of encontrados) {
    if (perteneceAlEcosistema({ cmd: info.cmd, cwd: null })) delEcosistema.set(pid, info)
  }
  return delEcosistema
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

function leerPidsRegistrados() {
  if (!fs.existsSync(ARCHIVO_PIDS)) return []
  try {
    const datos = JSON.parse(fs.readFileSync(ARCHIVO_PIDS, 'utf8'))
    return Array.isArray(datos) ? datos.filter((d) => d && typeof d.pid === 'number') : []
  } catch {
    return []
  }
}

/**
 * Detiene SOLO los procesos del ecosistema: los registrados (pids.json, con su
 * hora de inicio) y los que escuchan en los puertos y DEMUESTRAN ser del
 * ecosistema (línea de comandos o directorio de trabajo dentro de sus
 * carpetas). Un proceso ajeno se reporta con nombre y PID, NO se mata y el
 * script sale con código distinto de 0 — salvo `--forzar`.
 */
async function detenerTodo() {
  const puertos = PUERTOS_ECOSISTEMA()
  const registrados = leerPidsRegistrados()
  const enPuertos = pidsEscuchando(puertos)
  const porLinea = pidsPorLineaDeComandos()

  // Candidatos: los registrados + los que hoy ocupan un puerto del ecosistema
  // + los que DEMUESTRAN ser del ecosistema por su línea de comandos (el
  // worker de 2B no tiene puerto; un pids.json reescrito lo huérfana).
  const candidatos = new Map() // pid -> { motivo, puerto }
  for (const item of registrados) {
    candidatos.set(item.pid, { motivo: `registrado (${item.nombre ?? 'ecosistema'})`, puerto: null, inicioGuardado: item.inicioMs ?? null })
  }
  for (const [pid, puerto] of enPuertos) {
    if (!candidatos.has(pid)) candidatos.set(pid, { motivo: 'escuchando en un puerto del ecosistema', puerto, inicioGuardado: null })
  }
  for (const [pid, info] of porLinea) {
    if (!candidatos.has(pid)) candidatos.set(pid, { motivo: 'línea de comandos del ecosistema', puerto: null, inicioGuardado: info.inicioMs })
  }

  const matar = [] // { pid, etiqueta }
  const ajenos = [] // { pid, nombre, puerto, motivo }
  for (const [pid, meta] of candidatos) {
    // El barrido por línea de comandos encuentra a ESTE propio script: nunca
    // se mata a sí mismo.
    if (pid === process.pid) continue
    const info = procesoInfo(pid)
    if (!info || (!info.vivo && info.cmd === '')) {
      // Ya murió (y su entrada del registro se limpia más abajo).
      continue
    }
    // Un PID registrado con OTRA hora de inicio es un PID reusado: no es quien
    // el registro cree, y matarlo sería matar a un inocente.
    const horaCoincide =
      meta.inicioGuardado === null ||
      info.inicioMs === null ||
      Math.abs(info.inicioMs - meta.inicioGuardado) <= 5_000
    const delEcosistema = perteneceAlEcosistema(info) && horaCoincide
    if (delEcosistema) {
      const puertoTxt = meta.puerto ? ` :${meta.puerto}` : ''
      matar.push({ pid, etiqueta: `${info.nombre} (PID ${pid}${puertoTxt})` })
    } else {
      ajenos.push({ pid, nombre: info.nombre, cmd: info.cmd, puerto: meta.puerto, motivo: meta.motivo })
    }
  }

  if (candidatos.size === 0) {
    console.log('[ecosistema] No hay nada que detener: puertos libres y sin procesos registrados.')
    fs.rmSync(ARCHIVO_PIDS, { force: true })
    return true
  }

  if (ajenos.length > 0) {
    console.error('[ecosistema] Procesos AJENOS al ecosistema en sus puertos (NO se matan):')
    for (const a of ajenos) {
      console.error(`  - ${a.nombre} (PID ${a.pid})${a.puerto ? ` en el puerto :${a.puerto}` : ''}`)
    }
    if (!FORZAR_STOP) {
      console.error('[ecosistema] Si sabes que son desplegables, deténlos tú; o repite con --forzar para matarlos.')
      return false
    }
    console.log('[ecosistema] --forzar: matando también los procesos ajenos listados arriba.')
    for (const a of ajenos) matar.push({ pid: a.pid, etiqueta: `${a.nombre} (PID ${a.pid}, ajeno)` })
  }

  for (const { pid, etiqueta } of matar) {
    console.log(`[ecosistema] Deteniendo ${etiqueta}...`)
    matarPid(pid)
  }
  fs.rmSync(ARCHIVO_PIDS, { force: true })

  const inicio = Date.now()
  while (Date.now() - inicio < 10_000) {
    const vivosPuertos = pidsEscuchando(puertos)
    const restantes = [...vivosPuertos.keys()].filter((pid) => {
      const info = procesoInfo(pid)
      // Solo sigue martillando lo del ecosistema: un ajeno que resistió no se toca.
      return info && perteneceAlEcosistema(info)
    })
    if (restantes.length === 0 && vivosPuertos.size === 0) {
      console.log(`[OK] Ecosistema detenido: ${puertos.join(' / ')} libres.`)
      return true
    }
    for (const pid of restantes) matarPid(pid)
    // Quien ignore SIGTERM 4 s (drenaje largo o cuelgue) recibe SIGKILL.
    if (Date.now() - inicio > 4_000) {
      for (const pid of restantes) matarPidDuro(pid)
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  const restantes = [...pidsEscuchando(puertos).keys()]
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
  const inicioMs = Date.now()
  const child = spawn(cmd, cmdArgs, {
    cwd,
    env: { ...process.env, ...envExtra },
    detached: true,
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  })
  child.unref()
  fs.closeSync(fd)
  return { nombre, pid: child.pid, inicioMs, logPath }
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

/**
 * El id REAL de la organización (org_…): el CRM es la única verdad. Se
 * descubre por la API del bot (el eco de organización que devuelven todas las
 * rutas /api/bot/*) con la llave del bot; se puede fijar con ORG_ID. Con el id
 * inventado «principal», 2A/2B firmaban peticiones que el CRM respondía para
 * OTRO inquilino (org_…) y 2B abortaba cada chequeo JIT con TENANT_MISMATCH.
 */
async function descubrirOrgId(envCrm) {
  const fijado = (process.env.ORG_ID ?? envCrm.ORG_ID ?? '').trim()
  if (fijado) {
    console.log(`[ecosistema] ORG_ID fijado por entorno: ${fijado}`)
    return fijado
  }
  const botKey = envCrm.BOT_API_KEY ?? ''
  if (botKey.length < 16) return null
  const url = `http://127.0.0.1:${PUERTO_CRM}/api/bot/lock?contacto=ecosistema-descubrimiento-org`
  try {
    const res = await fetch(url, {
      headers: { 'x-api-key': botKey },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const body = await res.json()
    const org = typeof body.organizationId === 'string' ? body.organizationId : ''
    return org.startsWith('org_') ? org : null
  } catch {
    return null
  }
}

/** Firma del contrato de despacho (CONTRATOS_INTEGRACION §2): HMAC(cuerpo+ts). */
function firmarDespacho(secreto, cuerpo, ts) {
  return crypto.createHmac('sha256', secreto).update(cuerpo + ts, 'utf8').digest('hex')
}

/**
 * Verificación del cableado CRM → agent-runtime: un DESPACHO FIRMADO de
 * prueba, igual al que el CRM manda en cada turno. Si el puente lo rechaza
 * (401), el arranque FALLA EN VOZ ALTA: mejor no levantar la ilusión de un
 * cerebro que no contesta. La conversación de prueba no existe en el CRM, así
 * que el turno termina en no-op limpio dentro del agente (sin efectos).
 */
async function verificarCableado({ orgId, secretos, puertoAgente }) {
  const ahora = Date.now()
  const evento = {
    event: 'conversation.turn.received',
    event_id: `evt_cableado_${ahora}`,
    conversation: { id: `cv_cableado_${ahora}`, channel: 'whatsapp', test: true },
    contact: { id: 'ct_cableado', identity: '5215599999999', name: 'Prueba de cableado' },
    organization: { id: orgId, agentId: `org:${orgId}`, timezone: 'America/Bogota', locale: 'es' },
    messageIds: ['msg_cableado'],
    turn: { text: '[prueba de cableado del arranque]', media: [], sinceLastReplyMs: 0 },
    capabilities: { booking: true, stageMoves: [], windowOpenUntil: '1970-01-01T00:00:00.000Z' },
  }
  const cuerpo = JSON.stringify(evento)
  const ts = String(Math.floor(Date.now() / 1000))
  const url = `http://127.0.0.1:${puertoAgente}/crm/dispatch`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${secretos.AGENT_API_KEY}`,
      'x-signature': firmarDespacho(secretos.ALBRA_CRM_HMAC_SECRET, cuerpo, ts),
      'x-timestamp': ts,
      'x-org-id': orgId,
    },
    body: cuerpo,
    signal: AbortSignal.timeout(15_000),
  })
  let texto = await res.text()
  if (res.status === 401) {
    console.error(`[ERROR] El despacho de prueba al cerebro fue RECHAZADO: HTTP 401 ${texto.slice(0, 300)}`)
    console.error('[ERROR] 401 en /crm/dispatch: el CRM firma con AGENT_API_KEY (Bearer) + ALBRA_CRM_HMAC_SECRET (HMAC).')
    console.error('[ERROR] El agent-runtime debe recibir LOS MISMOS valores (CONTRATOS_INTEGRACION §2).')
    console.error('[ERROR] Revisa .logs-ecosistema/agent-runtime.secrets.json y apps/web/.env (AGENT_API_KEY / ALBRA_CRM_HMAC_SECRET).')
    return false
  }
  let ack = {}
  try { ack = JSON.parse(texto) } catch { ack = {} }
  if (res.ok && ack.accepted === true) {
    console.log(`[OK] Cableado CRM → agent-runtime verificado con un despacho firmado (ACK ${ack.event_id ?? ''}).`)
    return true
  }
  console.error(`[ERROR] El despacho de prueba al cerebro fue RECHAZADO: HTTP ${res.status} ${texto.slice(0, 300)}`)
  return false
}

/**
 * Comprobación de campaña en 2B con la organización real: se crea una campaña
 * de prueba con UN contacto sin consentimiento; el ciclo JIT del 2B consulta
 * el consentimiento AL CRM (eco de organización incluido) y el ítem queda
 * SKIPPED con SENT=0. Si el 2B responde TENANT_MISMATCH, la organización está
 * mal cableada y el arranque falla en voz alta.
 */
async function verificarCampana2B({ orgId, adminKey2B, puerto2B }) {
  const ahora = Date.now()
  const url = `http://127.0.0.1:${puerto2B}/api/campaigns`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${adminKey2B}`,
    },
    body: JSON.stringify({
      name: `cableado-${ahora}`,
      templateSpintax: 'Hola, esta es una prueba de cableado del ecosistema.',
      csvContent: 'phone\n3215550001',
    }),
    signal: AbortSignal.timeout(15_000),
  })
  const texto = await res.text()
  if (!res.ok) {
    console.error(`[ERROR] Crear la campaña de prueba en 2B falló: HTTP ${res.status} ${texto.slice(0, 300)}`)
    return false
  }
  let campaign
  try { campaign = JSON.parse(texto) } catch { campaign = null }
  const id = campaign?.id ?? campaign?.campaign?.id
  if (!id) {
    console.error(`[ERROR] La respuesta de 2B no trae el id de campaña: ${texto.slice(0, 300)}`)
    return false
  }
  // Las campañas nacen DRAFT: el worker NO auto-arranca (la puesta en marcha
  // es decisión del operador). El arranque la pasa a RUNNING y cicla.
  const arranque = await fetch(`http://127.0.0.1:${puerto2B}/api/campaigns/${id}/resume`, {
    method: 'POST',
    headers: { authorization: `Bearer ${adminKey2B}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (!arranque.ok) {
    console.error(`[ERROR] No se pudo pasar a RUNNING la campaña de prueba (${id}): HTTP ${arranque.status} ${await arranque.text().catch(() => '')}`.slice(0, 300))
    return false
  }

  const inicio = Date.now()
  let estado = null
  let items = []
  while (Date.now() - inicio < 45_000) {
    await new Promise((r) => setTimeout(r, 1500))
    try {
      const r2 = await fetch(`http://127.0.0.1:${puerto2B}/api/campaigns/${id}`, {
        headers: { authorization: `Bearer ${adminKey2B}` },
        signal: AbortSignal.timeout(5000),
      })
      if (!r2.ok) continue
      const body = await r2.json()
      estado = body.campaign ?? body
      items = Array.isArray(body.items) ? body.items : (estado.items ?? [])
      const total = Number(estado.totalTargets ?? 0)
      const resueltos = Number(estado.sentCount ?? 0) + Number(estado.failedCount ?? 0) + Number(estado.skippedCount ?? 0)
      if (String(estado.status) === 'COMPLETED' || (total > 0 && resueltos >= total)) break
    } catch {}
  }
  if (!estado) {
    console.error(`[ERROR] No se pudo leer el estado de la campaña de prueba (${id}) en 2B.`)
    return false
  }
  const conMismatch = items.some((i) => String(i.error_reason ?? '').includes('TENANT_MISMATCH'))
  // FUERA DEL HORARIO DE ENVÍO 2B pausa la campaña (regla del producto: no se
  // manda WhatsApp de madrugada) y el chequeo JIT nunca llega a ejecutarse. Eso
  // NO es un fallo del cableado, y el arranque no puede depender de la hora del
  // día: se avisa y se sigue. Antes se reportaba «NO quedó resuelta: PENDING»,
  // que parecía un bug del JIT y mandaba a depurar donde no había nada.
  if (String(estado.status ?? '') === 'PAUSED_OFF_HOURS') {
    const horaInicio = process.env.BUSINESS_HOURS_START ?? '8'
    const horaFin = process.env.BUSINESS_HOURS_END ?? '18'
    const zona = process.env.BUSINESS_HOURS_TZ ?? 'America/Bogota'
    console.warn(`[AVISO] Comprobación de campaña NO CONCLUYENTE: 2B pausó la campaña por horario de envío (PAUSED_OFF_HOURS).`)
    console.warn(`[AVISO] La ventana anti-ban de 2B es ${horaInicio}:00-${horaFin}:00 (${zona}); fuera de ella el ítem queda PENDING y el JIT no se ejecuta. Repite el arranque dentro de la ventana, o ajusta BUSINESS_HOURS_START/END/TZ si tu operación lo necesita.`)
    return true
  }
  const enviados = Number(estado.sentCount ?? 0)
  const saltados = Number(estado.skippedCount ?? 0)
  // El ítem debe haber sido resuelto por el CRM (SKIPPED_NO_CONSENT o
  // SUPPRESSED). Un *_UNAVAILABLE es fail-closed SIN respuesta del CRM: no
  // prueba el cableado, lo escondería.
  const resueltosPorElCrm = items.some((i) =>
    ['SKIPPED_NO_CONSENT', 'SUPPRESSED'].includes(String(i.status ?? ''))
  )
  const disponible = items.some((i) =>
    String(i.status ?? '').includes('_UNAVAILABLE') || String(i.status ?? '') === 'QUARANTINED_NO_ORG'
  )
  if (conMismatch || disponible || !resueltosPorElCrm) {
    const resumen = items.length > 0
      ? items.map((i) => `${i.status ?? '?'}${i.error_reason ? ` (${String(i.error_reason).slice(0, 120)})` : ''}`).join('; ')
      : '(sin ítems aún)'
    console.error(`[ERROR] La campaña de prueba en 2B NO quedó resuelta por el CRM: ${resumen}`)
    if (conMismatch) console.error('[ERROR] TENANT_MISMATCH: la organización de 2B no coincide con la del CRM.')
    return false
  }
  if (enviados !== 0) {
    console.error(`[ERROR] La campaña de prueba despachó ${enviados} mensajes (esperaba SENT=0 con un contacto sin consentimiento).`)
    return false
  }
  console.log(`[OK] Campaña de prueba en 2B creada y cicló con la organización real (${orgId}): SENT=${enviados}, SKIPPED=${saltados}.`)
  return true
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
  // Laboratorio de mensajería simulada (solo desarrollo): la puerta
  // /api/dev/wa-mock/* existe con WA_MOCK_ENABLED=true y fuera de producción.
  // Con el mock activo, la Graph API de Meta apunta al mock del propio CRM
  // (misma receta del self-test 036): el envío real no sale a internet y la
  // respuesta del agente queda guardada y enviada de verdad en el mock.
  const waMockDev = ES_DEV && String(envCrm.WA_MOCK_ENABLED ?? 'true').toLowerCase() !== 'false'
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
    // Memoria del CRM en dev (TAREA 2026-12-05 A): next dev se auto-reinicia
    // por memoria («Server is approaching the used memory threshold,
    // restarting...» → «Ready in 47.1s»); con 4096 MB medidos deja de
    // reiniciarse y queda listo en 15-20 s. El hijo hereda el NODE_OPTIONS
    // SOLO si el entorno no lo define ya (no se pisa la configuración del
    // usuario). En --prod no se toca nada.
    const nodeOptionsCrm = ES_DEV ? nodoOptionsCrmDev(process.env.NODE_OPTIONS ?? envCrm.NODE_OPTIONS) : null
    if (ES_DEV) {
      console.log(nodeOptionsCrm
        ? `[ecosistema] NODE_OPTIONS del CRM (dev): ${nodeOptionsCrm} (default; el entorno no lo definía)`
        : '[ecosistema] NODE_OPTIONS del CRM (dev): se respeta el definido por el entorno')
    }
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
        // Mocks de WhatsApp en dev (TAREA 2026-12-05): el smoke simula los
        // mensajes con `/api/dev/wa-mock/*`, que responde 404 sin esta bandera.
        // Arrancar el ecosistema con el lanzador y que el smoke no pueda entrar
        // por ahí no tiene sentido: en dev se encienden salvo que el entorno
        // diga lo contrario (en producción los mocks están apagados por código).
        ...(ES_DEV && envCrm.WA_MOCK_ENABLED === undefined ? { WA_MOCK_ENABLED: 'true' } : {}),
        ...(nodeOptionsCrm ? { NODE_OPTIONS: nodeOptionsCrm } : {}),
        APP_BASE_URL: envCrm.APP_BASE_URL ?? `http://127.0.0.1:${PUERTO_CRM}`,
        ALLOW_REAL_DISPATCH: envCrm.ALLOW_REAL_DISPATCH ?? 'false',
        // El único cerebro (D-003): el CRM despacha al agent-runtime :3005.
        BRAIN_DISPATCH_URL: envCrm.BRAIN_DISPATCH_URL ?? `http://127.0.0.1:${PUERTO_AGENT_RUNTIME}/crm/dispatch`,
        BRAIN_HEALTH_URL: envCrm.BRAIN_HEALTH_URL ?? `http://127.0.0.1:${PUERTO_AGENT_RUNTIME}/api/v1/health`,
        // Secretos DEDICADOS del contrato de despacho (§2): el CRM firma con
        // ESTOS, no con la BOT_API_KEY (esa es la llave de la dirección
        // contraria, Agente → CRM por /api/bot/*).
        AGENT_API_KEY: secretosCerebro.AGENT_API_KEY,
        ALBRA_CRM_HMAC_SECRET: secretosCerebro.ALBRA_CRM_HMAC_SECRET,
        ...(waMockDev
          ? {
              WA_MOCK_ENABLED: envCrm.WA_MOCK_ENABLED ?? 'true',
              ...(envCrm.META_GRAPH_BASE_URL
                ? {}
                : { META_GRAPH_BASE_URL: `http://127.0.0.1:${PUERTO_CRM}/api/dev/wa-mock/graph` }),
            }
          : {}),
      }
    ))
  }

  // ---- La organización REAL se descubre ANTES de lanzar 2A/2B -------------
  // Necesita el CRM arriba: su salud es la primera espera.
  let crmSaludable = crmYaArriba
  if (!crmYaArriba) {
    try {
      await esperarSalud('CRM', `http://127.0.0.1:${PUERTO_CRM}/api/health`, 300_000)
      crmSaludable = true
      console.log(`[OK] CRM saludable en http://127.0.0.1:${PUERTO_CRM}`)
    } catch (err) {
      crmSaludable = false
      console.warn(`[AVISO] ${err instanceof Error ? err.message : String(err)}`)
      console.warn('[AVISO] El CRM sigue arrancando en segundo plano; revisa .logs-ecosistema/crm.log')
    }
  }

  // ---- Calentamiento de las rutas bot (TAREA 2026-12-05 A) -----------------
  // En dev el CRM compila cada ruta en la PRIMERA llamada (medido: 43,8 s en
  // /api/bot/handoff); si 2A y 2B arrancan contra un CRM frío, la comprobación
  // de campaña muere con CRM_INALCANZABLE antes de que la ruta del
  // consentimiento exista. Se calienta AQUÍ: CRM saludable, aún sin 2A/2B.
  // El código de respuesta se ignora a propósito: solo se busca que la ruta
  // quede compilada (la autenticación corre dentro del handler). En
  // producción no se calienta: las rutas ya vienen compiladas por el build.
  if (ES_DEV && crmSaludable) {
    const calentamiento = await calentarRutasBot({
      baseUrl: `http://127.0.0.1:${PUERTO_CRM}`,
      botApiKey: envCrm.BOT_API_KEY ?? process.env.BOT_API_KEY ?? '',
    })
    const sinRespuesta = calentamiento.resultados.filter((r) => r.respuesta !== 'compilada')
    if (sinRespuesta.length > 0) {
      console.warn(`[AVISO] ${sinRespuesta.length} de ${calentamiento.total} rutas no respondieron durante el calentamiento (${sinRespuesta.map((r) => r.ruta.split('?')[0]).join(', ')}); el arranque continúa.`)
    }
    console.log(`[OK] Rutas del turno calientes en ${calentamiento.duracionMs} ms (${calentamiento.calientes}/${calentamiento.total} rutas)`)
  }

  const orgId = await descubrirOrgId(envCrm)
  let ORG = 'principal'
  if (orgId) {
    ORG = orgId
    console.log(`[OK] Organización del CRM descubierta: ${orgId} (se usa en las credenciales de 2A y 2B).`)
  } else {
    console.warn('[AVISO] No se pudo descubrir el id real de la organización del CRM (sin org creada, sin BOT_API_KEY o CRM caído).')
    console.warn('[AVISO] 2A/2B arrancan con el id de reserva «principal»: los chequeos contra el CRM (consentimiento, candados) fallarán hasta que la instancia tenga organización. Fija ORG_ID o reinicia tras registrarla.')
  }

  // Credenciales por organización de 2A/2B: `orgId:valor` (contrato de
  // INTERNAL_API_KEYS / ADMIN_API_KEYS / ORG_SERVICE_CREDENTIALS /
  // WHATSPOWER_CRM_BOT_API_KEYS / WHATSPOWER_ORG_CREDENTIALS).
  const botKeyPrincipal = envCrm.BOT_API_KEY ? `${ORG}:${envCrm.BOT_API_KEY}` : ''
  const admin2A = env2A.INTERNAL_API_KEYS ?? `${ORG}:dev_admin_local_00001`
  const admin2B = env2B.ADMIN_API_KEYS ?? `${ORG}:dev_admin_local_00001`
  const cred2A = env2A.ORG_SERVICE_CREDENTIALS ?? `${ORG}:dev_cred_2a_local_00001`
  const cred2B = env2B.WHATSPOWER_ORG_CREDENTIALS ?? cred2A

  const a2YaArriba = await puertoAbierto('127.0.0.1', PUERTO_2A)
  if (a2YaArriba) {
    console.log(`[OK] WHATSPOWER (2A) ya estaba escuchando en http://127.0.0.1:${PUERTO_2A}`)
  } else {
    console.log(`[ecosistema] Iniciando WHATSPOWER (2A) en http://127.0.0.1:${PUERTO_2A}...`)
    pids.push(lanzarSegundoPlano(
      '2a',
      process.execPath,
      ['--experimental-strip-types', path.join(DIR_2A, 'src', 'server.ts')],
      DIR_2A,
      {
        ...env2A,
        PORT: String(PUERTO_2A),
        CRM_PORT_MODE: env2A.CRM_PORT_MODE ?? 'whatspower-crm',
        WHATSPOWER_CRM_URL: env2A.WHATSPOWER_CRM_URL ?? `http://127.0.0.1:${PUERTO_CRM}`,
        WHATSPOWER_CRM_BOT_API_KEYS: env2A.WHATSPOWER_CRM_BOT_API_KEYS ?? botKeyPrincipal,
        INTERNAL_API_KEYS: admin2A,
        // Compat con herramientas que aún leen ADMIN_API_KEYS de 2A (p. ej.
        // scripts/e2e-3-servicios.mjs): misma pareja org:secreto.
        ADMIN_API_KEYS: admin2A,
        ORG_SERVICE_CREDENTIALS: cred2A,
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
      ADMIN_API_KEYS: admin2B,
      // Credenciales de servicio hacia 2A (el par que 2A registra en
      // ORG_SERVICE_CREDENTIALS): mismas que la de 2A por defecto.
      WHATSPOWER_ORG_CREDENTIALS: cred2B,
      ALLOW_REAL_DISPATCH: env2B.ALLOW_REAL_DISPATCH ?? 'false',
      BROADCAST_DB_PATH: dbPath2B,
      // En DEV el CRM compila rutas y atiende turnos a la vez: con el timeout
      // de producción (2000 ms) 2B corta con CRM_INALCANZABLE en cuanto el CRM
      // tarda (medido: el smoke fallaba en el paso 7 mientras el arranque, con
      // el CRM ocioso, pasaba el mismo chequeo). En dev se da margen; en
      // producción se respeta el valor del entorno (default 2000 del repo).
      ...(ES_DEV && env2B.CRM_PORT_TIMEOUT_MS === undefined ? { CRM_PORT_TIMEOUT_MS: '8000' } : {}),
    }
    pids.push(lanzarSegundoPlano('2b-server', process.execPath, ['--experimental-strip-types', path.join(DIR_2B, 'src', 'server.ts')], DIR_2B, envComun2B))
    const pidWorker2B = lanzarSegundoPlano('2b-worker', process.execPath, ['--experimental-strip-types', path.join(DIR_2B, 'src', 'worker-main.ts')], DIR_2B, envComun2B)
    pids.push(pidWorker2B)

    // 2026-12-08 — El worker de 2B puede MORIR al arrancar si la BD de difusión
    // está bloqueada un instante (ocurrió: `database is locked`); entonces el
    // servidor sigue sano, las campañas quedan en PENDING y el arranque fallaba
    // más tarde con un mensaje que no decía nada del worker. Se comprueba aquí,
    // con nombre y afichero de log, en vez de dejar que se descubra por un
    // PENDING sin explicación.
    await new Promise((r) => setTimeout(r, 8000))
    if (pidWorker2B?.pid && !pidVivo(pidWorker2B.pid)) {
      console.error('[ERROR] El worker de 2B murió al arrancar. Sin él las campañas quedan en PENDING y no se envía nada.')
      console.error(`[ERROR] Revisa: ${path.join(DIR_LOGS, '2b-worker.log')}`)
      console.error('[ERROR] Causa típica: la BD de difusión estaba bloqueada por otra instancia (cierra el ecosistema anterior y repite).')
      return false
    }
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
      pids.push(lanzarSegundoPlano('qr-bridge', process.execPath, [path.join(DIR_QR, 'daemon.mjs')], DIR_QR, {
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
      ['--experimental-strip-types', path.join(DIR_AGENT_RUNTIME, 'src', 'albra_specialization', 'crm', 'serve.ts')],
      DIR_AGENT_RUNTIME,
      {
        AGENT_RUNTIME_PORT: String(PUERTO_AGENT_RUNTIME),
        AGENT_RUNTIME_HOST: '127.0.0.1',
        APP_ENV: ES_DEV ? '' : 'production',
        // Token dev de la semilla: SOLO development sin AGENT_API_KEY; aquí
        // siempre hay AGENT_API_KEY (el fallback dev queda inerte).
        ALBRA_DEV_TOKEN: `dev_ar_${crypto.randomBytes(16).toString('hex')}`,
        AGENT_API_KEY: secretosCerebro.AGENT_API_KEY,
        ALBRA_CRM_HMAC_SECRET: secretosCerebro.ALBRA_CRM_HMAC_SECRET,
        ALBRA_CRM_BOT_API_URL: `http://127.0.0.1:${PUERTO_CRM}`,
        ALBRA_CRM_BOT_API_KEY: envCrm.BOT_API_KEY ?? '',
        ALBRA_LOG_LEVEL: 'info',
        ALBRA_MEMORY_DB: path.join(DIR_LOGS, 'agent-runtime-memory.sqlite3'),
        // 2026-12-14 — En --dev la primera llamada a una ruta del CRM compila y
        // puede pasar de los 10 s por defecto; el turno se abortaba sin decir
        // dónde. Se dan márgenes holgados SOLO en dev; en producción se
        // conservan los defaults (10 s CRM, 60 s LLM).
        ...(ES_DEV
          ? {
              AGENT_CRM_TIMEOUT_MS: envCrm.AGENT_CRM_TIMEOUT_MS ?? process.env.AGENT_CRM_TIMEOUT_MS ?? '30000',
              AGENT_LLM_TIMEOUT_MS: envCrm.AGENT_LLM_TIMEOUT_MS ?? process.env.AGENT_LLM_TIMEOUT_MS ?? '120000',
            }
          : {}),
      }
    ))
  }

  if (pids.length > 0) {
    fs.writeFileSync(ARCHIVO_PIDS, JSON.stringify(pids, null, 2))
  }

  // Salud del RESTO (el CRM ya se esperó arriba).
  const esperas = [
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

  // ---- Verificación del CABLEADO (no solo prometerlo) ---------------------
  let cableOk = true
  if (orgId) {
    cableOk = await verificarCableado({ orgId, secretos: secretosCerebro, puertoAgente: PUERTO_AGENT_RUNTIME })
  } else {
    console.warn('[AVISO] Verificación de cableado omitida: sin organización real no hay despacho de prueba válido (fail-closed del contrato).')
  }

  let campanaOk = true
  if (orgId && !b2YaArriba) {
    // La pareja org:secreto de ESTA organización (o la última de la lista).
    const pareja = admin2B.split(',').map((s) => s.trim()).find((s) => s.startsWith(`${ORG}:`)) ?? admin2B.split(',').pop() ?? ''
    campanaOk = await verificarCampana2B({ orgId, adminKey2B: pareja.split(':').pop() ?? '', puerto2B: PUERTO_2B })
  } else if (!orgId) {
    console.warn('[AVISO] Comprobación de campaña en 2B omitida: sin organización real del CRM el chequeo JIT no es significativo.')
  } else {
    console.log('[AVISO] 2B ya estaba arriba: la comprobación de campaña se deja para el smoke (pnpm ecosistema:smoke).')
  }

  console.log(`[ecosistema] Logs en: ${DIR_LOGS}`)
  console.log(`[ecosistema] El CRM despacha al cerebro (agent-runtime) en: BRAIN_DISPATCH_URL=http://127.0.0.1:${PUERTO_AGENT_RUNTIME}/crm/dispatch`)
  console.log(`[ecosistema] Organización del ecosistema: ${ORG}`)
  console.log('[ecosistema] Para detener todo: DETENER_ECOSISTEMA.bat (o pnpm ecosistema:stop)')
  console.log('[ecosistema] Prueba integral: pnpm ecosistema:smoke (con el ecosistema en --dev)')

  if (!cableOk || !campanaOk) {
    console.error('[ERROR] El cableado del ecosistema NO pasó la verificación del arranque: revisa los mensajes de arriba y los logs.')
    process.exit(1)
  }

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
