/**
 * Adaptación «cotizaciones» (A.4, D-037) — catálogo de acciones de auditoría
 * DEL MÓDULO. Regla de la guía §1.5: ACCIONES_AUDIT es del núcleo y está
 * congelado por vigía; las acciones de una adaptación son literales con su
 * propio espacio de nombres `adaptacion.<modulo>.<accion>`, documentadas aquí.
 */
export const ACCIONES_COTIZACION = {
  creada: "adaptacion.cotizacion.created",
  actualizada: "adaptacion.cotizacion.updated",
  estadoCambiado: "adaptacion.cotizacion.state_changed",
  borrada: "adaptacion.cotizacion.deleted",
} as const;

export const ENTITY_COTIZACION = "cotizacion";
