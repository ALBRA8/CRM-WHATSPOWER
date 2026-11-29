import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { RE_ORG_ID, rutaSesion, validarOrgId, ErrorOrgInvalido } from "../lib/orgid.mjs";

/**
 * Pendiente 7 — el orgId es lo único que se convierte en ruta de disco. Nada
 * de `..`, `../x`, rutas absolutas o separadores: 400 antes de tocar disco y,
 * defensa en profundidad, `rutaSesion` confina lo que ya validó.
 */

const BASE = mkdtempSync(join(tmpdir(), "qr-org-"));

const RECHAZADOS = [
  "..",
  "../x",
  "..\\x",
  "/etc/passwd",
  "C:\\Windows",
  "/absoluta",
  "./relativa",
  "org/..",
  "org/../escape",
  "..org",
  "org..",
  "con espacios",
  "con\nsalto",
  "a".repeat(65),
  "",
  "   ",
  null,
  undefined,
  42,
  {},
  "org$inyectada",
  "org;rm",
  "org-%2e%2e",
  "org\u0000",
];

const VALIDOS = ["org", "mem", "org_prueba", "org-prueba", "A".repeat(64), "0123456789", "org_x-y_z"];

test("la regex congelada del orgId es la del pendiente 7", () => {
  assert.equal(RE_ORG_ID.source, "^[A-Za-z0-9_-]{1,64}$");
});

test("rechaza todo lo peligroso (400 en la ruta): .., ../x, absolutas, separadores, largo", () => {
  for (const v of RECHAZADOS) {
    assert.equal(validarOrgId(v), null, `debería rechazar: ${JSON.stringify(String(v))}`);
  }
});

test("acepta los ids que el CRM envía de verdad", () => {
  for (const v of VALIDOS) {
    assert.equal(validarOrgId(v), v, `debería aceptar: ${v}`);
  }
});

test("rutaSesion confina: ningún rmSync puede salir de SESSIONS_DIR", () => {
  for (const v of VALIDOS) {
    const ruta = rutaSesion(BASE, v);
    // La ruta devuelta SIEMPRE vive dentro del directorio de sesiones.
    assert.ok(ruta.startsWith(BASE), `${ruta} sale de ${BASE}`);
  }
});

test("rutaSesion lanza ErrorOrgInvalido para lo rechazado (→ HTTP 400)", () => {
  for (const v of RECHAZADOS) {
    assert.throws(() => rutaSesion(BASE, v), ErrorOrgInvalido);
  }
});

test("casi-ataques que parecen válidos pero no lo son: recorte, punto único y doble punto en cualquier posición", () => {
  assert.equal(validarOrgId(" org_ok "), "org_ok"); // recorte permitido
  assert.equal(validarOrgId("."), null);
  assert.equal(validarOrgId(".."), null);
  // Puntos nunca son parte del alfabeto: ninguna combinación con «.» pasa.
  assert.equal(validarOrgId("org.x"), null);
});
