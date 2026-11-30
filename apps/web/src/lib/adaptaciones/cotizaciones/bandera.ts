import { parseBandera } from "@/lib/banderas";

/**
 * La bandera del módulo «cotizaciones» (A.4, D-037): patrón 066 — el código
 * viaja en main y lo que decide si EXISTE la superficie es una variable de
 * despliegue. Sin MODULO_COTIZACIONES=on, rutas y pantalla responden 404 mudo.
 */
export function habilitado(): boolean {
  return parseBandera(process.env.MODULO_COTIZACIONES);
}
