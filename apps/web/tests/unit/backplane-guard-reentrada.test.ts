import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * T2 (2026-12-05) — justificación del guard de reentrada del backplane SSE
 * (`s.starting`), tras la auditoría del patrón que causó el fallo «1 solo
 * tick» del worker 2B: «una promesa en vuelo asignada a una función async que
 * se ejecuta de inmediato, cuyo finally limpia esa misma variable».
 *
 * En `backplane.ts` la limpieza es `s.starting = start().finally(() => {
 * s.starting = null })` — el clear vive FUERA del cuerpo async (como
 * continuación `.finally`), así que corre SIEMPRE como microtarea, después de
 * la asignación síncrona: el guard jamás atrapa una promesa ya asentada.
 * Difiere del patrón peligroso (limpiar DENTRO del cuerpo) y estas pruebas lo
 * demuestran en los tres caminos:
 *
 *   BG-01  camino SÍNCRONO sin DATABASE_URL (start() completa sin un solo
 *          await): el guard se libera igual y una segunda llamada arranca de
 *          nuevo (con el patrón peligroso quedaría pegada para siempre).
 *   BG-02  vuelo ÚNICO: llamadas concurrentes devuelven LA MISMA promesa y
 *          solo hay un intento de LISTEN.
 *   BG-03  fallo del LISTEN: la promesa asienta (el fallo queda en el
 *          estado), el guard se libera y el reintento puede abrir un intento
 *          NUEVO (no se devuelve la misma promesa vieja).
 *
 * El módulo `postgres` se sustituye por un doble controlado: sin BD real, la
 * suite sigue corriendo en CI sin DATABASE_URL.
 */

const listenDoble = vi.hoisted(() => vi.fn());

vi.mock("postgres", () => {
  const fabrica = () => ({
    listen: listenDoble,
    end: vi.fn(async () => {}),
  });
  return { default: fabrica };
});

const { ensureBackplane, stopBackplane, backplaneStatus } = await import(
  "@/server/conversations/events/backplane"
);

function limpiarEstadoGlobal() {
  const g = globalThis as unknown as Record<string, unknown>;
  delete g.__whatspowerBus;
  delete g.__whatspowerSseBackplane;
}

beforeEach(() => {
  limpiarEstadoGlobal();
  listenDoble.mockReset();
  process.env.SSE_BACKPLANE = "postgres";
});

afterEach(async () => {
  // corta el reintento exponencial del caso anterior y cierra la conexión
  await stopBackplane();
  limpiarEstadoGlobal();
  delete process.env.SSE_BACKPLANE;
  delete process.env.DATABASE_URL;
  delete process.env.DATABASE_URL_RUNTIME;
});

describe("backplane SSE — guard de reentrada s.starting (T2)", () => {
  it("BG-01: camino SÍNCRONO sin DATABASE_URL no deja el guard pegado — la 2ª llamada arranca de nuevo", async () => {
    // start() completa sin un solo await (url ausente → return temprano):
    // exactamente el camino que atascaba al guard del worker 2B.
    delete process.env.DATABASE_URL;
    delete process.env.DATABASE_URL_RUNTIME;

    const p1 = ensureBackplane(() => {});
    await expect(p1).resolves.toBeUndefined();
    expect(backplaneStatus().lastError).toContain("sin DATABASE_URL");
    expect(listenDoble).not.toHaveBeenCalled();

    // tras asentar, una llamada NUEVA no devuelve la promesa vieja:
    // con el patrón peligroso (limpieza dentro del cuerpo) p2 sería p1.
    const p2 = ensureBackplane(() => {});
    expect(p2).not.toBe(p1);
    await expect(p2).resolves.toBeUndefined();
  });

  it("BG-02: vuelo único — llamadas concurrentes comparten LA MISMA promesa y un solo intento de LISTEN", async () => {
    process.env.DATABASE_URL = "postgres://backplane-de-prueba:5432/falsa";
    // LISTEN pendiente: el intento queda EN VUELO mientras controlamos la promesa.
    const control: { suelta: (() => void) | null } = { suelta: null };
    listenDoble.mockImplementation(
      () => new Promise<void>((resolve) => { control.suelta = resolve; })
    );

    const p1 = ensureBackplane(() => {});
    const p2 = ensureBackplane(() => {});
    expect(p2).toBe(p1); // single-flight: la MISMA promesa en vuelo
    expect(listenDoble).toHaveBeenCalledTimes(1); // un solo intento de LISTEN

    control.suelta?.();
    await expect(p1).resolves.toBeUndefined();
    expect(backplaneStatus().connected).toBe(true);
  });

  it("BG-03: fallo del LISTEN — la promesa asienta, el guard se libera y el reintento abre un intento NUEVO", async () => {
    process.env.DATABASE_URL = "postgres://backplane-de-prueba:5432/falsa";
    listenDoble.mockRejectedValueOnce(new Error("la BD no responde"));

    const p1 = ensureBackplane(() => {});
    await expect(p1).resolves.toBeUndefined(); // el fallo NO rompe el arranque: queda en el estado
    expect(backplaneStatus().connected).toBe(false);
    expect(backplaneStatus().lastError).toContain("la BD no responde");

    // el guard se liberó al asentar (.finally FUERA del cuerpo): una segunda
    // llamada abre un intento NUEVO en vez de devolver la promesa vieja.
    const p2 = ensureBackplane(() => {});
    expect(p2).not.toBe(p1);
    await expect(p2).resolves.toBeUndefined();
    expect(listenDoble).toHaveBeenCalledTimes(2);
  });
});
