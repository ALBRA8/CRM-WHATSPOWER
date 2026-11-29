import { afterEach, describe, expect, it, vi } from "vitest";
import { checkAccesoPrueba } from "@/server/platform/doctor/checks";
import { avisarAccesoPrueba } from "@/instrumentation-node";
import { accesoPruebaActivo, parseBandera } from "@/lib/banderas";

/**
 * Pendiente 1 — la puerta de pruebas (D-033) se mantiene POR AHORA, pero el
 * arranque y el doctor la gritan cuando está encendida, y su retiro es un
 * punto BLOQUEANTE del checklist de producción (C8). El 404 de la ruta con la
 * bandera apagada lo congela tests/unit/prueba-sesion.test.ts («con la bandera
 * apagada la ruta no existe y no toca nada»).
 */

const envAntes = {
  PRUEBA_MODE: process.env.PRUEBA_MODE,
  DEMO_MODE: process.env.DEMO_MODE,
};

afterEach(() => {
  for (const k of ["PRUEBA_MODE", "DEMO_MODE"] as const) {
    if (envAntes[k] === undefined) delete process.env[k];
    else process.env[k] = envAntes[k];
  }
  vi.restoreAllMocks();
});

describe("accesoPruebaActivo (lib/banderas)", () => {
  it.each(["on", "1", "true", "SI", " yes "])("PRUEBA_MODE=%s está activa", (v) => {
    expect(accesoPruebaActivo({ PRUEBA_MODE: v })).toEqual({ activa: true, cual: "PRUEBA_MODE" });
  });
  it("DEMO_MODE legacy sigue contando y se dice cuál es", () => {
    expect(accesoPruebaActivo({ DEMO_MODE: "on" })).toEqual({ activa: true, cual: "DEMO_MODE" });
  });
  it.each([undefined, "", "off", "0"])("con %s está apagada", (v) => {
    expect(accesoPruebaActivo({ PRUEBA_MODE: v, DEMO_MODE: v })).toEqual({
      activa: false,
      cual: null,
    });
  });
  it("parseBandera no acepta valores inventados", () => {
    expect(parseBandera("apagado")).toBe(false);
    expect(parseBandera("ON ")).toBe(true);
  });
});

describe("avisarAccesoPrueba (arranque)", () => {
  it("con la bandera apagada el arranque NO avisa", () => {
    delete process.env.PRUEBA_MODE;
    delete process.env.DEMO_MODE;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    avisarAccesoPrueba();
    expect(err).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it.each(["PRUEBA_MODE", "DEMO_MODE"] as const)(
    "con %s encendida el arranque avisa EN VOZ ALTA (banner con la bandera y la cuenta)",
    (bandera) => {
      delete process.env.DEMO_MODE;
      delete process.env.PRUEBA_MODE;
      process.env[bandera] = "on";
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      avisarAccesoPrueba();
      expect(err.mock.calls.length).toBeGreaterThanOrEqual(5);
      const banner = err.mock.calls.map((c) => c.join(" ")).join("\n");
      expect(banner).toContain("ACCESO DE PRUEBA");
      expect(banner).toContain(bandera);
      expect(banner).toContain("prueba@whatspower.test");
      expect(banner).toContain("CHECKLIST_PRODUCCION_PUENTE");
    }
  );
});

describe("checkAccesoPrueba (doctor)", () => {
  it("con la bandera encendida es un aviso (warn) con el arreglo exacto", () => {
    const r = checkAccesoPrueba({ PRUEBA_MODE: "on" });
    expect(r.status).toBe("warn");
    expect(r.detail).toContain("PRUEBA_MODE");
    expect(r.fix).toContain("prueba@whatspower.test");
    expect(r.fix).toContain("BLOQUEANTE");
  });
  it("DEMO_MODE legacy también avisa", () => {
    const r = checkAccesoPrueba({ DEMO_MODE: "1" });
    expect(r.status).toBe("warn");
    expect(r.detail).toContain("DEMO_MODE");
  });
  it("con la bandera apagada sale sin aviso y recuerda que la ruta no existe", () => {
    const r = checkAccesoPrueba({ PRUEBA_MODE: undefined, DEMO_MODE: undefined });
    expect(r.status).toBe("ok");
    expect(r.detail).toContain("404");
    expect(r.fix).toBeUndefined();
  });
});
