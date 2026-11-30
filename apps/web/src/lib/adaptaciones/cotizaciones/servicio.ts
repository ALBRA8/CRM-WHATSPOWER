import { customAlphabet } from "nanoid";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { registrarAuditoria } from "@/lib/audit";
import { getDb } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { ACCIONES_COTIZACION, ENTITY_COTIZACION } from "./acciones";
import { cotizacion, type EstadoCotizacion } from "./tablas";

/**
 * El id del módulo NO entra en `ids.ts` del núcleo (guía §0: cero toques):
 * mismo alfabeto y forma que los ids del producto, con prefijo propio.
 */
const nano = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 20);
function nuevoId(): string {
  return `cotq_${nano()}`;
}

/**
 * Adaptación «cotizaciones» (A.4, D-037) — servicio del módulo.
 *
 * Demuestra la guía §1: toda query pasa por scoped() con la organización de
 * la sesión, toda escritura es auditada con las acciones del módulo, y la
 * máquina de estados es simple y explícita. Nada de esto toca el núcleo: vive
 * íntegro en la carpeta de la adaptación.
 */

export type Cotizacion = typeof cotizacion.$inferSelect;

/** Máquina de estados: qué transiciones son legales. Terminales sin salida. */
const TRANSICIONES: Record<EstadoCotizacion, EstadoCotizacion[]> = {
  borrador: ["enviada"],
  enviada: ["aceptada", "rechazada", "borrador"],
  aceptada: [],
  rechazada: [],
};

export const RE_ID_COTIZACION = /^cotq_[a-z0-9]{1,60}$/;

export const esquemaNueva = z.object({
  contactId: z.string().trim().regex(/^ct_[a-z0-9]{1,60}$/, "contactId inválido"),
  titulo: z.string().trim().min(1).max(160),
  /** Monto en pesos ENTEROS (la API es humana): se guarda en centavos. */
  monto: z.number().int().min(0).max(10_000_000_000).optional(),
  moneda: z.string().trim().length(3).toUpperCase().optional(),
  notas: z.string().trim().max(4000).optional(),
  numero: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,24}$/, "numero inválido (A-Z, 0-9, -, _)")
    .optional(),
});

export const esquemaEdicion = z.object({
  titulo: z.string().trim().min(1).max(160).optional(),
  monto: z.number().int().min(0).max(10_000_000_000).optional(),
  moneda: z.string().trim().length(3).toUpperCase().optional(),
  notas: z.string().trim().max(4000).nullable().optional(),
  estado: z.enum(["borrador", "enviada", "aceptada", "rechazada"]).optional(),
});

async function audit(
  organizationId: string,
  actorId: string,
  action: string,
  entityId: string,
  meta: Record<string, unknown>
): Promise<void> {
  await registrarAuditoria({
    organizationId,
    actorType: "user",
    actorId,
    action,
    entity: ENTITY_COTIZACION,
    entityId,
    meta,
  });
}

/** El contacto vive EN ESTA organización; sin contacto propio no hay cotización. */
async function contactoPropio(organizationId: string, contactId: string): Promise<boolean> {
  const { contact } = (await import("@/lib/db/schema")) as typeof import("@/lib/db/schema");
  const [fila] = await getDb()
    .select({ id: contact.id })
    .from(contact)
    .where(scoped(contact.organizationId, organizationId, eq(contact.id, contactId)))
    .limit(1);
  return Boolean(fila);
}

export async function listar(organizationId: string): Promise<Cotizacion[]> {
  return getDb()
    .select()
    .from(cotizacion)
    .where(scoped(cotizacion.organizationId, organizationId))
    .orderBy(asc(cotizacion.createdAt));
}

export async function porId(organizationId: string, id: string): Promise<Cotizacion | null> {
  const [fila] = await getDb()
    .select()
    .from(cotizacion)
    .where(scoped(cotizacion.organizationId, organizationId, eq(cotizacion.id, id)))
    .limit(1);
  return fila ?? null;
}

/**
 * Crea la cotización con su número POR organización: el que venga o
 * `COT-<n>` con el conteo de la org. La unicidad (org, numero) es de la base;
 * un choque es un 409 honesto, no una sobreescritura.
 */
export async function crear(
  organizationId: string,
  actorId: string,
  input: z.infer<typeof esquemaNueva>
): Promise<{ cot: Cotizacion } | { respuesta: Response }> {
  if (!(await contactoPropio(organizationId, input.contactId))) {
    return { respuesta: apiError(404, "not_found", "Contacto no encontrado") };
  }
  let numero = input.numero;
  if (!numero) {
    const existentes = await getDb()
      .select({ id: cotizacion.id })
      .from(cotizacion)
      .where(scoped(cotizacion.organizationId, organizationId));
    numero = `COT-${String(existentes.length + 1).padStart(4, "0")}`;
  }
  // La unicidad (org, numero) es de la base (índice compuesto); el chequeo de
  // aquí arriba solo da un 409 CLARO en vez del error crudo del índice.
  const [choca] = await getDb()
    .select({ id: cotizacion.id })
    .from(cotizacion)
    .where(
      scoped(cotizacion.organizationId, organizationId, eq(cotizacion.numero, numero))
    )
    .limit(1);
  if (choca) {
    return { respuesta: apiError(409, "already_exists", `El número ${numero} ya existe; manda uno propio`) };
  }

  const fila: Cotizacion = {
    id: nuevoId(),
    organizationId,
    numero,
    contactId: input.contactId,
    titulo: input.titulo,
    montoCents: input.monto === undefined ? null : input.monto * 100,
    moneda: input.moneda ?? null,
    estado: "borrador",
    notas: input.notas ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await getDb().insert(cotizacion).values(fila);
  await audit(organizationId, actorId, ACCIONES_COTIZACION.creada, fila.id, {
    numero: fila.numero,
    contactId: fila.contactId,
  });
  return { cot: fila };
}

/**
 * Edita título/monto/moneda/notas y, si viene `estado`, aplica la TRANSICIÓN
 * legal (422 si no). El estado es la única parte con máquina: el resto es
 * texto y números de la propia cotización.
 */
export async function editar(
  organizationId: string,
  actorId: string,
  id: string,
  patch: z.infer<typeof esquemaEdicion>
): Promise<{ cot: Cotizacion } | { respuesta: Response }> {
  const actual = await porId(organizationId, id);
  if (!actual) return { respuesta: apiError(404, "not_found", "Cotización no encontrada") };

  let estado = actual.estado;
  if (patch.estado && patch.estado !== actual.estado) {
    const legal = (TRANSICIONES[actual.estado] ?? []).includes(patch.estado);
    if (!legal) {
      return {
        respuesta: apiError(
          422,
          "invalid_transition",
          `No se pasa de ${actual.estado} a ${patch.estado}`
        ),
      };
    }
    estado = patch.estado;
  }

  const [fila] = await getDb()
    .update(cotizacion)
    .set({
      titulo: patch.titulo ?? actual.titulo,
      montoCents: patch.monto === undefined ? actual.montoCents : patch.monto * 100,
      moneda: patch.moneda ?? actual.moneda,
      notas: patch.notas === undefined ? actual.notas : patch.notas,
      estado,
      updatedAt: new Date(),
    })
    .where(scoped(cotizacion.organizationId, organizationId, eq(cotizacion.id, id)))
    .returning();
  if (!fila) return { respuesta: apiError(404, "not_found", "Cotización no encontrada") };

  await audit(organizationId, actorId, ACCIONES_COTIZACION.actualizada, id, {
    cambios: Object.keys(patch),
    ...(patch.estado ? { de: actual.estado, a: estado } : {}),
  });
  return { cot: fila };
}

export async function borrar(
  organizationId: string,
  actorId: string,
  id: string
): Promise<{ ok: true } | { respuesta: Response }> {
  const actual = await porId(organizationId, id);
  if (!actual) return { respuesta: apiError(404, "not_found", "Cotización no encontrada") };
  await getDb()
    .delete(cotizacion)
    .where(scoped(cotizacion.organizationId, organizationId, eq(cotizacion.id, id)));
  await audit(organizationId, actorId, ACCIONES_COTIZACION.borrada, id, {
    numero: actual.numero,
  });
  return { ok: true };
}

export function serializar(c: Cotizacion) {
  return {
    id: c.id,
    numero: c.numero,
    contactId: c.contactId,
    titulo: c.titulo,
    montoCents: c.montoCents,
    moneda: c.moneda,
    estado: c.estado,
    notas: c.notas,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

