/**
 * Banderas de despliegue con valores "on" (constitución II.3: el código viaja
 * siempre en main y lo que decide si EXISTE la superficie es una variable).
 *
 * Vive en lib/ y no en identity: el doctor (platform), el arranque
 * (instrumentation-node) y el acceso de prueba (identity) la leen los tres, y
 * así ninguna frontera entre dominios se abre por un parser de 6 líneas.
 */

export const PRUEBA_EMAIL = "prueba@whatspower.test";

const ON_VALUES = new Set(["on", "1", "true", "si", "sí", "yes"]);

/** true para cualquier forma razonable de escribir "encendida". */
export function parseBandera(raw: string | undefined | null): boolean {
  return ON_VALUES.has((raw ?? "").trim().toLowerCase());
}

/**
 * La bandera del acceso de prueba (D-033): `PRUEBA_MODE` o su nombre legacy
 * `DEMO_MODE` (D-031/D-032, despliegues vivos). Aquí se decide SI la puerta
 * existe; el aviso en voz alta de arranque y doctor es aparte (avisar no es
 * habilitar).
 */
export function accesoPruebaActivo(
  source: Record<string, string | undefined>
): { activa: boolean; cual: string | null } {
  if (parseBandera(source.PRUEBA_MODE)) return { activa: true, cual: "PRUEBA_MODE" };
  if (parseBandera(source.DEMO_MODE)) return { activa: true, cual: "DEMO_MODE" };
  return { activa: false, cual: null };
}
