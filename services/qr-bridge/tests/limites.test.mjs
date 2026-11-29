import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtempSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  LimitadorPorOrg,
  Ventana24h,
  calcularJitter,
  numeroDeEnv,
  limitesDeEntorno,
  DEFAULTS_LIMITES,
} from "../lib/limites.mjs";

/**
 * Pendiente 9 — límites de envío por organización (por minuto y por día,
 * configurables), jitter y VENTANA DE 24 H: fuera de la ventana no se puede
 * enviar por QR (sin plantillas, sin contacto en frío).
 */

test("límite por minuto: la 4.ª petición de la misma org cae con reintento", () => {
  const t0 = 1_000_000;
  let t = t0;
  const l = new LimitadorPorOrg({ porMinuto: 3, porDia: 100, ahora: () => t });
  for (let i = 0; i < 3; i++) assert.equal(l.consumir("org_a").ok, true);
  const rechazo = l.consumir("org_a");
  assert.equal(rechazo.ok, false);
  assert.equal(rechazo.motivo, "minuto");
  assert.ok(rechazo.reintentoEnMs > 0);
});

test("límite por día: el día lleno bloquea aunque el minuto esté libre", () => {
  let t = 1_000_000;
  const l = new LimitadorPorOrg({ porMinuto: 10, porDia: 5, ahora: () => t });
  for (let i = 0; i < 5; i++) assert.equal(l.consumir("org_a").ok, true);
  const rechazo = l.consumir("org_a");
  assert.equal(rechazo.ok, false);
  assert.equal(rechazo.motivo, "dia");
  assert.ok(rechazo.reintentoEnMs >= 60_000, "el reintento apunta al día siguiente");
});

test("el cupo de una organización NO toca el de otra", () => {
  let t = 1_000_000;
  const l = new LimitadorPorOrg({ porMinuto: 2, porDia: 100, ahora: () => t });
  assert.equal(l.consumir("org_a").ok, true);
  assert.equal(l.consumir("org_a").ok, true);
  assert.equal(l.consumir("org_a").ok, false);
  assert.equal(l.consumir("org_b").ok, true, "la org B sigue teniendo su cupo");
});

test("la ventana deslizante libera cupo cuando pasa el minuto", () => {
  let t = 1_000_000;
  const l = new LimitadorPorOrg({ porMinuto: 2, porDia: 100, ahora: () => t });
  assert.equal(l.consumir("org").ok, true);
  assert.equal(l.consumir("org").ok, true);
  assert.equal(l.consumir("org").ok, false);
  t += 61_000; // pasa la ventana del minuto
  assert.equal(l.consumir("org").ok, true);
});

/* ---------- Ventana de 24 h ---------- */

function ventanaDe(archivoSinExtension) {
  const dir = mkdtempSync(join(tmpdir(), "qr-ventana-"));
  return new Ventana24h({ archivo: archivoSinExtension ? undefined : join(dir, "ventanas.json") });
}

test("fuera de la ventana de 24 h NO se puede enviar: la ventana cerrada rechaza", () => {
  const t0 = 10_000_000;
  let t = t0;
  const v = new Ventana24h({ archivo: undefined, ahora: () => t });
  v.registrarEntrada("5215512345678");
  t += 24 * 60 * 60 * 1000 + 1; // 24 h y 1 ms después
  const r = v.dentroDeVentana("5215512345678");
  assert.equal(r.abierta, false);
  assert.equal(r.motivo, "ventana_cerrada");
});

test("dentro de la ventana (el contacto escribió hace 2 h) sí se puede responder", () => {
  const t0 = 10_000_000;
  let t = t0;
  const v = new Ventana24h({ archivo: undefined, ahora: () => t });
  v.registrarEntrada("5215512345678");
  t += 2 * 60 * 60 * 1000;
  const r = v.dentroDeVentana("5215512345678");
  assert.equal(r.abierta, true);
  assert.ok(r.expiraEnMs > 0);
});

test("contacto en frío PROHIBIDO: sin registro la ventana está cerrada (fail-closed)", () => {
  const v = new Ventana24h({ archivo: undefined });
  const r = v.dentroDeVentana("5215500000000");
  assert.equal(r.abierta, false);
  assert.equal(r.motivo, "sin_entrada");
  // Un envío fuera de la ventana devuelve el motivo exacto con el que el
  // daemon responde 403 (sin plantillas, sin contacto en frío).
  assert.equal(v.dentroDeVentana("5215500000000").motivo !== "ventana_abierta", true);
});

test("un mensaje entrante REFRESCA la ventana y el registro sobrevive al reinicio", () => {
  const dir = mkdtempSync(join(tmpdir(), "qr-ventana-"));
  const archivo = join(dir, "ventanas.json");
  const t0 = 1_000_000;
  const v1 = new Ventana24h({ archivo, ahora: () => t0 });
  v1.registrarEntrada("5215511111111");
  assert.ok(existsSync(archivo), "el registro se persiste junto a la sesión");
  // Reinicio del puente: una instancia nueva lee el registro del disco.
  const v2 = new Ventana24h({ archivo, ahora: () => t0 });
  assert.equal(v2.dentroDeVentana("5215511111111").abierta, true);
  // Y un registro ilegible NO abre ventanas: fail-closed.
  const roto = join(dir, "roto.json");
  writeFileSync(roto, "{ no es json");
  const v3 = new Ventana24h({ archivo: roto, ahora: () => t0 });
  assert.equal(v3.dentroDeVentana("5215511111111").abierta, false);
});

test("el registro se guarda a 0600 y poda los contactos viejos", () => {
  const dir = mkdtempSync(join(tmpdir(), "qr-ventana-"));
  const archivo = join(dir, "ventanas.json");
  let t = 1_000_000;
  const v = new Ventana24h({ archivo, ahora: () => t });
  v.registrarEntrada("5215500000001"); // viejo
  t += 31 * 24 * 60 * 60 * 1000;
  v.registrarEntrada("5215500000002"); // reciente
  v.guardar();
  if (process.platform !== "win32") {
    const modo = statSync(archivo).mode & 0o777;
    assert.equal(modo.toString(8), "600");
  }
  const bruto = JSON.parse(readFileSync(archivo, "utf8"));
  assert.equal(bruto["5215500000001"], undefined, "el viejo se poda");
  assert.ok(bruto["5215500000002"]);
});

/* ---------- Jitter y configuración ---------- */

test("jitter: entre 0.5x y 1.5x de la base; base 0 = apagado", () => {
  for (let i = 0; i < 200; i++) {
    const j = calcularJitter(300, () => 0.5);
    assert.equal(j, 300); // 0.5 + 0.5 = 1.0x con aleatorio fijo
  }
  assert.equal(calcularJitter(0), 0);
  assert.equal(calcularJitter(-5), 0);
  const minimos = [];
  for (let i = 0; i < 100; i++) minimos.push(calcularJitter(200, () => (i % 2) / 2));
  for (const j of minimos) {
    assert.ok(j >= 100 && j <= 300, `${j} fuera de [100, 300]`);
  }
});

test("numeroDeEnv y limitesDeEntorno: defaults sanos y variables configurables", () => {
  assert.deepEqual(DEFAULTS_LIMITES, { porMinuto: 30, porDia: 1000, jitterMs: 300 });
  assert.equal(numeroDeEnv("5", 30), 5);
  assert.equal(numeroDeEnv(undefined, 30), 30);
  assert.equal(numeroDeEnv("basura", 30), 30);
  assert.equal(numeroDeEnv("0", 30, 1), 1);
  assert.equal(numeroDeEnv("0", 300, 0), 0, "el jitter sí puede ser 0 (apagado)");
  const l = limitesDeEntorno({
    QR_SEND_MAX_PER_MINUTE: "60",
    QR_SEND_MAX_PER_DAY: "500",
    QR_SEND_JITTER_MS: "50",
  });
  assert.deepEqual(l, { porMinuto: 60, porDia: 500, jitterMs: 50 });
  assert.deepEqual(limitesDeEntorno({}), { porMinuto: 30, porDia: 1000, jitterMs: 300 });
});
