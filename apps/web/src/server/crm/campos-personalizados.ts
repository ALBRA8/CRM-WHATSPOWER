import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { registrarAuditoria } from "@/lib/audit";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";

/**
 * Campos personalizados por organización (PARTE A.3, D-036).
 *
 * El equivalente multi-tenant de los custom fields de CRM-ALBRA (D-008:
 * especificaciones sí, código no — reconstruido independiente): CADA
 * organización define sus campos sobre contactos o leads y sus valores viven
 * en `custom_field_value`, uno por (org, campo, entidad), guardado canónico.
 *
 * Fronteras: módulo del dominio `crm`, solo toca lib/ (db, audit, ids, tenant)
 * — no abre ninguna arista nueva entre dominios. La auditoría usa acciones
 * literales `custom_field.*`: ACCIONES_AUDIT está congelado por vigía y las
 * acciones nuevas de un módulo no deben mutarlo (GUIA_EXTENSION.md §1.5).
 */

export const ENTIDADES = ["contact", "lead"] as const;
export type EntidadCampo = (typeof ENTIDADES)[number];

export const TIPOS = ["texto", "numero", "fecha", "booleano", "seleccion"] as const;
export type TipoCampo = (typeof TIPOS)[number];

/** La clave es estable de por vida: minúsculas, dígitos y _, empieza por letra. */
export const RE_CLAVE = /^[a-z][a-z0-9_]{0,39}$/;

const MAX_VALOR = 2000;

export type DefinicionCampo = typeof schema.customField.$inferSelect;

export const esquemaDefinicion = z.object({
  entity: z.enum(ENTIDADES),
  clave: z.string().trim().regex(RE_CLAVE, "clave inválida (a-z, 0-9, _)"),
  etiqueta: z.string().trim().min(1).max(120),
  tipo: z.enum(TIPOS).default("texto"),
  opciones: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  requerido: z.boolean().default(false),
  posicion: z.number().int().min(0).max(9999).default(0),
});

export const esquemaEdicionDefinicion = esquemaDefinicion
  .partial()
  .omit({ entity: true, clave: true });

/** El cuerpo de escritura de valores: { clave: valor | null }; null vacía. */
export const esquemaValores = z.record(
  z.string(),
  z.union([z.string().max(MAX_VALOR), z.number(), z.boolean(), z.null()])
);

/* ============================================================
 * Validación canónica por tipo
 * ============================================================ */

export type ResultadoCanonico = { valor: string | null } | { error: string };

function canonicoTexto(v: unknown): ResultadoCanonico {
  const s = String(v).trim();
  if (s.length > MAX_VALOR) return { error: `máximo ${MAX_VALOR} caracteres` };
  return { valor: s };
}

function canonicoNumero(v: unknown): ResultadoCanonico {
  const n = typeof v === "number" ? v : Number(String(v).trim().replace(",", "."));
  if (!Number.isFinite(n)) return { error: "no es un número" };
  return { valor: String(n) };
}

function canonicoFecha(v: unknown): ResultadoCanonico {
  const s = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { error: "esperada fecha AAAA-MM-DD" };
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    return { error: "fecha inexistente" };
  }
  return { valor: s };
}

function canonicoBooleano(v: unknown): ResultadoCanonico {
  if (typeof v === "boolean") return { valor: v ? "si" : "no" };
  const s = String(v).trim().toLowerCase();
  if (["si", "sí", "true", "1", "yes"].includes(s)) return { valor: "si" };
  if (["no", "false", "0"].includes(s)) return { valor: "no" };
  return { error: "esperado si/no" };
}

function canonicoSeleccion(v: unknown, opciones: string[] | null): ResultadoCanonico {
  const s = String(v).trim();
  if (!opciones || opciones.length === 0) return { error: "el campo no tiene opciones" };
  if (!opciones.includes(s)) return { error: `debe ser una de: ${opciones.join(", ")}` };
  return { valor: s };
}

/** El valor canónico de un campo según su tipo; error si no encaja. */
export function canonico(
  def: Pick<DefinicionCampo, "tipo" | "opciones">,
  v: unknown
): ResultadoCanonico {
  switch (def.tipo) {
    case "texto":
      return canonicoTexto(v);
    case "numero":
      return canonicoNumero(v);
    case "fecha":
      return canonicoFecha(v);
    case "booleano":
      return canonicoBooleano(v);
    case "seleccion":
      return canonicoSeleccion(v, def.opciones ?? null);
  }
}

/* ============================================================
 * Definiciones
 * ============================================================ */

export async function listarDefiniciones(
  organizationId: string,
  entity?: EntidadCampo
): Promise<DefinicionCampo[]> {
  const db = getDb();
  return db
    .select()
    .from(schema.customField)
    .where(
      scoped(
        schema.customField.organizationId,
        organizationId,
        entity ? eq(schema.customField.entity, entity) : undefined
      )
    )
    .orderBy(asc(schema.customField.posicion), asc(schema.customField.clave));
}

export async function defPorId(
  organizationId: string,
  id: string
): Promise<DefinicionCampo | null> {
  const [def] = await getDb()
    .select()
    .from(schema.customField)
    .where(scoped(schema.customField.organizationId, organizationId, eq(schema.customField.id, id)))
    .limit(1);
  return def ?? null;
}

async function audit(
  organizationId: string,
  actorId: string,
  action: string,
  entity: string,
  entityId: string,
  meta: Record<string, unknown>
): Promise<void> {
  await registrarAuditoria({
    organizationId,
    actorType: "user",
    actorId,
    action,
    entity,
    entityId,
    meta,
  });
}

/** Crea la definición. Unicidad (org, entity, clave) → 409 si ya existe. */
export async function crearDefinicion(
  organizationId: string,
  actorId: string,
  input: z.infer<typeof esquemaDefinicion>
): Promise<{ def: DefinicionCampo } | { respuesta: Response }> {
  if (input.tipo === "seleccion" && (!input.opciones || input.opciones.length === 0)) {
    return { respuesta: apiError(422, "invalid_body", "Un campo de selección necesita opciones") };
  }
  const db = getDb();
  const [chocada] = await db
    .select({ id: schema.customField.id })
    .from(schema.customField)
    .where(
      scoped(
        schema.customField.organizationId,
        organizationId,
        eq(schema.customField.entity, input.entity),
        eq(schema.customField.clave, input.clave)
      )
    )
    .limit(1);
  if (chocada) {
    return { respuesta: apiError(409, "already_exists", `Ya existe un campo «${input.clave}» para ${input.entity}`) };
  }
  const def: DefinicionCampo = {
    id: newId("customField"),
    organizationId,
    entity: input.entity,
    clave: input.clave,
    etiqueta: input.etiqueta,
    tipo: input.tipo,
    opciones: input.tipo === "seleccion" ? (input.opciones ?? null) : null,
    requerido: input.requerido,
    posicion: input.posicion,
    createdAt: new Date(),
  };
  await db.insert(schema.customField).values(def);
  await audit(organizationId, actorId, "custom_field.created", input.entity, def.id, {
    clave: def.clave,
    tipo: def.tipo,
  });
  return { def };
}

/** Edita etiqueta/tipo/opciones/requerido/posicion. La clave y la entidad no se mueven. */
export async function editarDefinicion(
  organizationId: string,
  actorId: string,
  id: string,
  patch: z.infer<typeof esquemaEdicionDefinicion>
): Promise<{ def: DefinicionCampo } | { respuesta: Response }> {
  const actual = await defPorId(organizationId, id);
  if (!actual) return { respuesta: apiError(404, "not_found", "Campo no encontrado") };

  const tipoFinal = patch.tipo ?? actual.tipo;
  if (tipoFinal === "seleccion") {
    const opcionesFuturas = patch.opciones ?? actual.opciones;
    if (!opcionesFuturas || opcionesFuturas.length === 0) {
      return { respuesta: apiError(422, "invalid_body", "Un campo de selección necesita opciones") };
    }
  }

  const [def] = await getDb()
    .update(schema.customField)
    .set({
      etiqueta: patch.etiqueta ?? actual.etiqueta,
      tipo: tipoFinal,
      // Cambiar el tipo fuera de `seleccion` apaga las opciones (el valor ya
      // guardado queda a salvo: lo valida el tipo en la próxima escritura).
      opciones: tipoFinal === "seleccion" ? (patch.opciones ?? actual.opciones ?? null) : null,
      requerido: patch.requerido ?? actual.requerido,
      posicion: patch.posicion ?? actual.posicion,
    })
    .where(scoped(schema.customField.organizationId, organizationId, eq(schema.customField.id, id)))
    .returning();
  if (!def) return { respuesta: apiError(404, "not_found", "Campo no encontrado") };
  await audit(organizationId, actorId, "custom_field.updated", def.entity, def.id, {
    clave: def.clave,
    cambios: Object.keys(patch),
  });
  return { def };
}

/** Borra la definición (sus valores caen por cascade). */
export async function borrarDefinicion(
  organizationId: string,
  actorId: string,
  id: string
): Promise<{ ok: true } | { respuesta: Response }> {
  const actual = await defPorId(organizationId, id);
  if (!actual) return { respuesta: apiError(404, "not_found", "Campo no encontrado") };
  await getDb()
    .delete(schema.customField)
    .where(scoped(schema.customField.organizationId, organizationId, eq(schema.customField.id, id)));
  await audit(organizationId, actorId, "custom_field.deleted", actual.entity, id, {
    clave: actual.clave,
  });
  return { ok: true };
}

/* ============================================================
 * Valores
 * ============================================================ */

/** La entidad (contact|lead) existe EN ESTA organización; devuelve su dueño. */
async function entidadViva(
  organizationId: string,
  entity: EntidadCampo,
  entityId: string
): Promise<boolean> {
  const tabla =
    entity === "contact"
      ? { col: schema.contact.id, org: schema.contact.organizationId }
      : { col: schema.lead.id, org: schema.lead.organizationId };
  const [fila] = await getDb()
    .select({ id: tabla.col })
    .from(entity === "contact" ? schema.contact : schema.lead)
    .where(scoped(tabla.org, organizationId, eq(tabla.col, entityId)))
    .limit(1);
  return Boolean(fila);
}

export type ValorLeido = {
  fieldId: string;
  clave: string;
  etiqueta: string;
  tipo: TipoCampo;
  valor: string | null;
};

/** Los valores de una entidad: TODOS sus campos, con valor o vacíos (null). */
export async function valoresDeEntidad(
  organizationId: string,
  entity: EntidadCampo,
  entityId: string
): Promise<ValorLeido[]> {
  const defs = await listarDefiniciones(organizationId, entity);
  if (defs.length === 0) return [];
  const filas = await getDb()
    .select({ fieldId: schema.customFieldValue.fieldId, valor: schema.customFieldValue.valor })
    .from(schema.customFieldValue)
    .where(
      scoped(
        schema.customFieldValue.organizationId,
        organizationId,
        eq(schema.customFieldValue.entityId, entityId)
      )
    );
  const porCampo = new Map(filas.map((f) => [f.fieldId, f.valor]));
  return defs.map((d) => ({
    fieldId: d.id,
    clave: d.clave,
    etiqueta: d.etiqueta,
    tipo: d.tipo as TipoCampo,
    valor: porCampo.get(d.id) ?? null,
  }));
}

/**
 * Escribe valores (upsert) validando cada uno contra SU definición. `null`
 * vacía el campo (estado honesto), salvo que sea requerido. Un campo ajeno a
 * la organización o una clave desconocida NO se inventan: se rechazan.
 */
export async function guardarValores(
  organizationId: string,
  actorId: string,
  entity: EntidadCampo,
  entityId: string,
  valores: Record<string, string | number | boolean | null>
): Promise<{ escritos: string[] } | { respuesta: Response }> {
  if (!(await entidadViva(organizationId, entity, entityId))) {
    return { respuesta: apiError(404, "not_found", `${entity} no encontrado`) };
  }
  const defs = await listarDefiniciones(organizationId, entity);
  const porClave = new Map(defs.map((d) => [d.clave, d]));
  const porId = new Map(defs.map((d) => [d.id, d]));

  const escrituras: { def: DefinicionCampo; valor: string | null }[] = [];
  for (const [referencia, bruto] of Object.entries(valores)) {
    const def = porClave.get(referencia) ?? porId.get(referencia);
    if (!def) {
      return { respuesta: apiError(422, "invalid_body", `Campo desconocido: ${referencia}`) };
    }
    if (bruto === null) {
      if (def.requerido) {
        return { respuesta: apiError(422, "invalid_body", `«${def.etiqueta}» es requerido`) };
      }
      escrituras.push({ def, valor: null });
      continue;
    }
    const r = canonico(def, bruto);
    if ("error" in r) {
      return { respuesta: apiError(422, "invalid_body", `«${def.etiqueta}»: ${r.error}`) };
    }
    if (r.valor === null && def.requerido) {
      return { respuesta: apiError(422, "invalid_body", `«${def.etiqueta}» es requerido`) };
    }
    escrituras.push({ def, valor: r.valor ?? null });
  }

  const db = getDb();
  for (const { def, valor } of escrituras) {
    await db
      .insert(schema.customFieldValue)
      .values({
        id: newId("customFieldValue"),
        organizationId,
        fieldId: def.id,
        entityId,
        valor,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          schema.customFieldValue.organizationId,
          schema.customFieldValue.fieldId,
          schema.customFieldValue.entityId,
        ],
        set: { valor, updatedAt: new Date() },
      });
  }
  await audit(organizationId, actorId, "custom_field.values_updated", entity, entityId, {
    campos: escrituras.map((e) => e.def.clave),
  });
  return { escritos: escrituras.map((e) => e.def.id) };
}

/* ============================================================
 * Serialización para API v1 y pantallas
 * ============================================================ */

export function serializarDefinicion(d: DefinicionCampo) {
  return {
    id: d.id,
    entity: d.entity,
    clave: d.clave,
    etiqueta: d.etiqueta,
    tipo: d.tipo,
    opciones: d.opciones,
    requerido: d.requerido,
    posicion: d.posicion,
    createdAt: d.createdAt.toISOString(),
  };
}
