/**
 * Pendiente 9 — límites de envío por organización en el camino QR:
 *
 * - LIMITES (mensajes por minuto y por día, configurables): ventana
 *   deslizante por organización; quien pasa el cupo recibe 429 con el tiempo
 *   de reintento. Son topes de SANIDAD (no anti-spam de terceros: el puente
 *   solo acepta peticiones firmadas con el secreto del CRM), para que un
 *   bucle en el CRM no derrame miles de mensajes a WhatsApp por una org y
 *   arda la sesión de todos.
 * - JITTER: cada envío espera un retardo aleatorio en torno a la base
 *   configurada (0.5x–1.5x). La ráfaga de una bandeja entera sale espaciada
 *   en vez de como una ametralladora del mismo milisegundo.
 * - VENTANA DE 24 H: el protocolo de WhatsApp Web manda texto libre, PERO la
 *   política del puente es la misma que la de la Cloud API: fuera de las 24 h
 *   desde el último mensaje ENTRANTE del contacto, NO se envía. Sin plantillas
 *   por QR (son función de la Cloud API de Meta) y sin contacto en frío: para
 *   escribirle a alguien, ese alguien tiene que haber escrito antes (o
 *   responder la última vez dentro de la ventana). El registro de la última
 *   entrada por contacto se guarda junto a la sesión de la org (0600, dentro
 *   del directorio 0700) para que el reinicio del puente no reabra ventanas
 *   que ya habían cerrado.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/* ---------- Límites por organización ---------- */

export const DEFAULTS_LIMITES = {
  porMinuto: 30,
  porDia: 1000,
  jitterMs: 300,
};

/** Entero >= mínimo o el default; 0 en jitterMs = apagado. Nunca lanza.
 * Cadena vacía (como las paneles suelen inyectar) cuenta como ausente, igual
 * que hace src/lib/env.ts en el CRM. */
export function numeroDeEnv(valor, default_, minimo = 1) {
  const limpio = (valor ?? "").toString().trim();
  if (limpio === "") return default_;
  const n = Number(limpio);
  if (!Number.isFinite(n)) return default_;
  return Math.max(minimo, Math.floor(n));
}

/** Cupos por organización leídos del entorno (variables documentadas en README). */
export function limitesDeEntorno(env = process.env) {
  return {
    porMinuto: numeroDeEnv(env.QR_SEND_MAX_PER_MINUTE, DEFAULTS_LIMITES.porMinuto),
    porDia: numeroDeEnv(env.QR_SEND_MAX_PER_DAY, DEFAULTS_LIMITES.porDia),
    jitterMs: numeroDeEnv(env.QR_SEND_JITTER_MS, DEFAULTS_LIMITES.jitterMs, 0),
  };
}

const MINUTO = 60_000;
const DIA = 86_400_000;

export class LimitadorPorOrg {
  constructor({ porMinuto, porDia, ahora = () => Date.now() } = {}) {
    this.porMinuto = porMinuto;
    this.porDia = porDia;
    this.ahora = ahora;
    /** orgId → lista de marcas de tiempo de envíos intentados. */
    this.envios = new Map();
  }

  /**
   * Consume un cupo de envío para la organización. NO distingue éxito de
   * fallo: se cuenta el intento (un envío que WhatsApp rechaza igualmente
   * gastó la sanidad de la sesión).
   */
  consumir(orgId) {
    const t = this.ahora();
    const lista = (this.envios.get(orgId) ?? []).filter(
      (x) => t - x < DIA
    );
    const enMinuto = lista.filter((x) => t - x < MINUTO).length;
    if (enMinuto >= this.porMinuto) {
      const reintentoEnMs = MINUTO - (t - lista[lista.length - this.porMinuto]);
      this.envios.set(orgId, lista);
      return { ok: false, motivo: "minuto", reintentoEnMs: Math.max(reintentoEnMs, 1) };
    }
    if (lista.length >= this.porDia) {
      const reintentoEnMs = DIA - (t - lista[lista.length - this.porDia]);
      this.envios.set(orgId, lista);
      return { ok: false, motivo: "dia", reintentoEnMs: Math.max(reintentoEnMs, 1) };
    }
    lista.push(t);
    this.envios.set(orgId, lista);
    return {
      ok: true,
      enMinuto: enMinuto + 1,
      enDia: lista.length,
      restanMinuto: this.porMinuto - enMinuto - 1,
      restanDia: this.porDia - lista.length,
    };
  }
}

/* ---------- Jitter ---------- */

/**
 * Retardo aleatorio en torno a la base: base*0.5 .. base*1.5. Con base 0 → 0
 * (apagado de propósito). Inyectable `aleatorio` para pruebas.
 */
export function calcularJitter(baseMs, aleatorio = Math.random) {
  if (!Number.isFinite(baseMs) || baseMs <= 0) return 0;
  return Math.round(baseMs * (0.5 + aleatorio()));
}

export function dormir(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/* ---------- Ventana de 24 h por contacto ---------- */

const RETENCION_MS = 30 * DIA; // poda el registro para que no crezca sin fin

export class Ventana24h {
  /**
   * @param {object} o
   * @param {string} o.archivo  ruta del registro (dentro del dir de sesión de la org)
   * @param {Function} o.ahora  reloj inyectable
   */
  constructor({ archivo, ahora = () => Date.now() } = {}) {
    this.archivo = archivo;
    this.ahora = ahora;
    /** waId → última entrada (ms). Solo dígitos del teléfono, sin contenido. */
    this.contactos = {};
    if (archivo && existsSync(archivo)) {
      try {
        const bruto = JSON.parse(readFileSync(archivo, "utf8"));
        if (bruto && typeof bruto === "object") this.contactos = { ...bruto };
      } catch {
        // Registro ilegible: se empieza de cero (ventanas cerradas). Jamás se
        // abre una ventana por un fallo de disco: fail-closed.
        this.contactos = {};
      }
    }
  }

  /** Un mensaje ENTRANTE del contacto abre (o refresca) su ventana de 24 h. */
  registrarEntrada(waId, cuandoMs = this.ahora()) {
    if (typeof waId !== "string" || !waId) return;
    this.contactos[waId] = Math.max(cuandoMs, this.contactos[waId] ?? 0);
    this.guardar();
  }

  /**
   * ¿Puede salir un mensaje hacia waId AHORA? Solo si su última entrada
   * ocurrió dentro de las últimas 24 h. Sin registro → cerrada (contacto en
   * frío prohibido).
   */
  dentroDeVentana(waId, cuandoMs = this.ahora()) {
    const ultima = this.contactos[waId] ?? null;
    if (ultima === null || !Number.isFinite(ultima)) {
      return { abierta: false, desde: null, motivo: "sin_entrada" };
    }
    const abierta = cuandoMs - ultima < DIA;
    return {
      abierta,
      desde: new Date(ultima).toISOString(),
      expiraEnMs: Math.max(0, ultima + DIA - cuandoMs),
      motivo: abierta ? "ventana_abierta" : "ventana_cerrada",
    };
  }

  guardar() {
    if (!this.archivo) return;
    try {
      this.podar();
      const tmp = `${this.archivo}.tmp`;
      mkdirSync(dirname(this.archivo), { recursive: true });
      writeFileSync(tmp, JSON.stringify(this.contactos), { mode: 0o600 });
      renameSync(tmp, this.archivo);
    } catch {
      // El registro es mejor esfuerzo: si no se puede escribir, la memoria
      // del proceso sigue mandando y la próxima entrada lo reintenta.
    }
  }

  /** Los contactos que no escriben hace 30 días dejan de ocupar el registro. */
  podar(ahoraMs = this.ahora()) {
    for (const [waId, ts] of Object.entries(this.contactos)) {
      if (ahoraMs - ts > RETENCION_MS) delete this.contactos[waId];
    }
  }
}
