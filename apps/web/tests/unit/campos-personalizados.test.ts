import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * campos-personalizados.test.ts — A.3 (D-036): campos personalizados por
 * organización, el equivalente multi-tenant de los custom fields de CRM-ALBRA
 * (D-008: especificaciones sí, código no — reconstrucción independiente).
 *
 * Congela AQUÍ la lógica pura y la FORMA (mismo estilo que audit.test.ts):
 *  - la validación canónica por tipo (texto/número/fecha/booleano/selección);
 *  - las reglas fail-closed ANTES de tocar la base (selección sin opciones,
 *    clave ajena, valor inválido, requerido vacío, entidad ajena);
 *  - la forma de cada escritura: insert en la tabla correcta, upsert con el
 *    conflicto (org, field, entity) y evento de auditoría `custom_field.*`;
 *  - que TODA query pasa por scoped() con la organización de la sesión
 *    (el aislamiento REAL de filas lo prueba la batería T1-T15 contra
 *    PostgreSQL, como el resto del producto).
 */

const st = vi.hoisted(() => ({
  /** Filas que devuelve el siguiente select/returning (o el único). */
  filas: [] as unknown[],
  /** Secuencia de selects: cada select() consume UNA cola; si está vacía usa filas. */
  colas: [] as unknown[][],
  /** Cada values(...) que pasó por insert(), con su tabla. */
  insertados: [] as { tabla: string; fila: Record<string, unknown> }[],
  /** Cada onConflictDoUpdate con su target y set. */
  upserts: [] as { target: unknown[]; set: Record<string, unknown> }[],
  /** Deletes registrados. */
  borrados: 0,
  /** Cada llamada a scoped(col, org, ...): para congelar el vallado de org. */
  scoped: [] as unknown[][],
}));

vi.mock("@/lib/db/tenant", () => ({
  scoped: (...args: unknown[]) => {
    st.scoped.push(args);
    return { __scoped: args };
  },
}));

vi.mock("@/lib/db", () => {
  const schema = new Proxy({}, { get: (_t, k) => ({ __tabla: String(k) }) });
  const nodo = (filas: unknown[]): Record<string, unknown> => {
    const n: Record<string, unknown> = {};
    const encadena = (fn: (...a: unknown[]) => void) =>
      vi.fn((...a: unknown[]) => {
        fn(...a);
        return n;
      });
    n.from = encadena(() => {});
    n.where = encadena(() => {});
    n.orderBy = encadena(() => {});
    n.limit = vi.fn((): Promise<unknown[]> => Promise.resolve(filas));
    n.values = encadena((...a: unknown[]) => {
      n.__fila = a[0];
    });
    n.onConflictDoUpdate = encadena((...a: unknown[]) => {
      const opts = a[0] as { target: unknown[]; set: Record<string, unknown> };
      st.upserts.push({ target: opts.target, set: opts.set });
    });
    n.set = encadena(() => {});
    n.returning = vi.fn((): Promise<unknown[]> => Promise.resolve(filas));
    n.then = (
      res?: (v: unknown[]) => unknown,
      rej?: (e: unknown) => unknown
    ) => Promise.resolve(filas).then(res, rej);
    n.catch = (rej: (e: unknown) => unknown) => Promise.resolve(filas).catch(rej);
    void n;
    return n;
  };
  const db = () => ({
    select: vi.fn(() => nodo(st.colas.length ? st.colas.shift()! : st.filas)),
    insert: vi.fn((t: { __tabla: string }) => {
      const n = nodo([]);
      // envuelve values() para grabar la fila al insertar
      const originalValues = n.values as (...a: unknown[]) => unknown;
      n.values = vi.fn((fila: unknown) => {
        st.insertados.push({ tabla: t.__tabla, fila: fila as Record<string, unknown> });
        return originalValues(fila);
      });
      return n;
    }),
    update: vi.fn(() => nodo(st.filas)),
    delete: vi.fn(() => {
      st.borrados++;
      return nodo(st.filas);
    }),
    execute: vi.fn(async () => []),
  });
  return { getDb: db, PG_CONNECTION_OPTIONS: {}, schema };
});

vi.mock("@/lib/audit", () => ({
  ACCIONES_AUDIT: {},
  registrarAuditoria: vi.fn(async () => {}),
}));

vi.mock("@/lib/db/instancia", () => ({ SLUG_ORG_DEMO: "demo" }));

import { registrarAuditoria } from "@/lib/audit";
import {
  borrarDefinicion,
  canonico,
  crearDefinicion,
  editarDefinicion,
  esquemaDefinicion,
  guardarValores,
  listarDefiniciones,
  valoresDeEntidad,
} from "@/server/crm/campos-personalizados";
import { newId } from "@/lib/db/ids";

const ORG1 = "org_uno";
const ORG2 = "org_dos";
const USUARIO = "user_uno";

const base = {
  entity: "contact" as const,
  clave: "color_favorito",
  etiqueta: "Color favorito",
  tipo: "texto" as const,
  opciones: undefined,
  requerido: false,
  posicion: 0,
};

function def_congelada(
  sobre: Partial<Omit<import("@/server/crm/campos-personalizados").DefinicionCampo, "organizationId" | "id" | "createdAt">> & {
    clave?: string;
  } = {}
) {
  return {
    id: newId("customField"),
    organizationId: ORG1,
    entity: "contact" as const,
    clave: "color_favorito",
    etiqueta: "Color favorito",
    tipo: "texto" as const,
    opciones: null,
    requerido: false,
    posicion: 0,
    createdAt: new Date(),
    ...sobre,
  };
}

beforeEach(() => {
  st.filas = [];
  st.colas = [];
  st.insertados = [];
  st.upserts = [];
  st.borrados = 0;
  st.scoped = [];
  vi.mocked(registrarAuditoria).mockClear();
});

describe("validación canónica por tipo (pura, sin base)", () => {
  it("texto: recorta espacios", () => {
    expect(canonico({ tipo: "texto", opciones: null }, "  hola  ")).toEqual({ valor: "hola" });
  });

  it("numero: acepta coma decimal y canoniza; rechaza no-números", () => {
    expect(canonico({ tipo: "numero", opciones: null }, 42)).toEqual({ valor: "42" });
    expect(canonico({ tipo: "numero", opciones: null }, " 3,5 ")).toEqual({ valor: "3.5" });
    expect(canonico({ tipo: "numero", opciones: null }, "abc")).toHaveProperty("error");
    expect(canonico({ tipo: "numero", opciones: null }, Infinity)).toHaveProperty("error");
  });

  it("fecha: solo AAAA-MM-DD real", () => {
    expect(canonico({ tipo: "fecha", opciones: null }, "2026-02-28")).toEqual({ valor: "2026-02-28" });
    for (const mala of ["2026-02-30", "28-02-2026", "2026-13-01", "2026-9-22", ""])
      expect(canonico({ tipo: "fecha", opciones: null }, mala), mala).toHaveProperty("error");
  });

  it("booleano: canoniza a si/no desde varias formas", () => {
    expect(canonico({ tipo: "booleano", opciones: null }, true)).toEqual({ valor: "si" });
    expect(canonico({ tipo: "booleano", opciones: null }, "SÍ")).toEqual({ valor: "si" });
    expect(canonico({ tipo: "booleano", opciones: null }, false)).toEqual({ valor: "no" });
    expect(canonico({ tipo: "booleano", opciones: null }, "0")).toEqual({ valor: "no" });
    expect(canonico({ tipo: "booleano", opciones: null }, "tal vez")).toHaveProperty("error");
  });

  it("seleccion: solo una de las opciones de ESTA organización", () => {
    expect(canonico({ tipo: "seleccion", opciones: ["oro", "plata"] }, "oro")).toEqual({ valor: "oro" });
    expect(canonico({ tipo: "seleccion", opciones: ["oro", "plata"] }, "bronce")).toHaveProperty("error");
    expect(canonico({ tipo: "seleccion", opciones: [] }, "oro")).toHaveProperty("error");
    expect(canonico({ tipo: "seleccion", opciones: null }, "oro")).toHaveProperty("error");
  });
});

describe("el catálogo de definiciones es DE la organización", () => {
  it("POST válido inserta en custom_field con la org de la sesión y audit custom_field.created", async () => {
    const r = await crearDefinicion(ORG1, USUARIO, { ...base });
    expect("def" in r).toBe(true);
    expect(st.insertados).toHaveLength(1);
    const { tabla, fila } = st.insertados[0]!;
    expect(tabla).toBe("customField");
    expect(fila.organizationId).toBe(ORG1);
    expect(String(fila.id)).toMatch(/^cf_/);
    expect(String(fila.clave)).toBe("color_favorito");
    expect(registrarAuditoria).toHaveBeenCalledTimes(1);
    expect(vi.mocked(registrarAuditoria).mock.calls[0]?.[0]).toMatchObject({
      organizationId: ORG1,
      actorType: "user",
      action: "custom_field.created",
      entity: "contact",
    });
    // la creación consulta el choque de clave CON el vallado de org
    expect(st.scoped.length).toBeGreaterThan(0);
    expect(st.scoped[0]?.[1]).toBe(ORG1);
  });

  it("la misma clave en OTRA organización es válida: la unicidad es (org, entity, clave)", async () => {
    st.filas = []; // sin choque
    const r1 = await crearDefinicion(ORG1, USUARIO, { ...base, clave: "rfc" });
    expect("def" in r1).toBe(true);
    const r2 = await crearDefinicion(ORG2, USUARIO, { ...base, clave: "rfc" });
    expect("def" in r2).toBe(true);
  });

  it("la misma clave en la misma org y entidad → 409 (el catálogo no se duplica)", async () => {
    st.filas = [{ id: "cf_existente" }]; // ya hay una
    const r = await crearDefinicion(ORG1, USUARIO, { ...base, clave: "rfc" });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(409);
    expect(st.insertados).toHaveLength(0); // no se insertó nada
  });

  it("selección sin opciones → 422 ANTES de tocar la base", async () => {
    const r = await crearDefinicion(ORG1, USUARIO, { ...base, tipo: "seleccion", opciones: [] });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(422);
    expect(st.insertados).toHaveLength(0);
    expect(registrarAuditoria).not.toHaveBeenCalled();
  });

  it("selección CON opciones las guarda; otro tipo no guarda opciones", async () => {
    const r = await crearDefinicion(ORG1, USUARIO, {
      ...base,
      tipo: "seleccion",
      opciones: ["oro", "plata"],
    });
    expect("def" in r).toBe(true);
    expect((r as { def: { opciones: string[] } }).def.opciones).toEqual(["oro", "plata"]);

    const r2 = await crearDefinicion(ORG1, USUARIO, { ...base, tipo: "texto", opciones: ["x"] });
    expect("def" in r2).toBe(true);
    expect((r2 as { def: { opciones: string[] | null } }).def.opciones).toBeNull();
  });

  it("la clave acepta el formato y el esquema rechaza el resto", () => {
    for (const buena of ["a", "nombre_completo_2", "abc_def_ghi"]) {
      expect(esquemaDefinicion.shape.clave.safeParse(buena).success).toBe(true);
    }
    for (const mala of ["2abc", "-abc", "Mi Campo", "campo-valor", "", "x".repeat(41)]) {
      expect(esquemaDefinicion.shape.clave.safeParse(mala).success, mala).toBe(false);
    }
  });

  it("listar ordena por posición y pasa SIEMPRE por scoped con la org", async () => {
    st.filas = [def_congelada()];
    await listarDefiniciones(ORG1);
    expect(st.scoped.at(-1)?.[1]).toBe(ORG1);
    await listarDefiniciones(ORG1, "lead");
    expect(st.scoped.at(-1)?.[1]).toBe(ORG1);
  });
});

describe("valores: upsert validado, fail-closed y auditado", () => {
  it("un contacto de OTRA organización → 404 sin escribir nada", async () => {
    st.filas = []; // entidadViva no encuentra el contacto en ESTA org
    const r = await guardarValores(ORG2, USUARIO, "contact", "ct_org1", { color: "verde" });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(404);
    expect(st.upserts).toHaveLength(0);
  });

  it("una clave desconocida → 422 y ninguna escritura (nunca se inventa un campo)", async () => {
    st.filas = [{ id: "ct_org1" }]; // el contacto vive
    const r = await guardarValores(ORG1, USUARIO, "contact", "ct_org1", { campo_ajeno: "x" });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(422);
    expect(st.upserts).toHaveLength(0);
    expect(registrarAuditoria).not.toHaveBeenCalled();
  });

  it("un valor inválido para el tipo → 422 y ninguna escritura", async () => {
    st.filas = [{ id: "ct_org1" }];
    vi.spyOn(console, "error").mockImplementation(() => {});
    // listarDefiniciones devuelve la definición de edad (numero)
    const primera = { ...def_congelada({ clave: "edad", etiqueta: "Edad", tipo: "numero" as const }) };
    // La primera select (entidadViva) y la segunda (listar) devuelven lo suyo:
    // como el fake devuelve st.filas para todas, ordenamos: primero contacto, luego defs.
    st.colas = [[{ id: "ct_org1" }], [primera]];
    const r = await guardarValores(ORG1, USUARIO, "contact", "ct_org1", { edad: "no-soy-numero" });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(422);
    expect(st.upserts).toHaveLength(0);
  });

  it("escritura válida: upsert con conflicto (org, field, entity) y auditoría", async () => {
    const def = def_congelada();
    st.colas = [[{ id: "ct_org1" }], [def]];
    const r = await guardarValores(ORG1, USUARIO, "contact", "ct_org1", { color_favorito: "verde" });
    expect("respuesta" in r).toBe(false);
    expect(st.upserts).toHaveLength(1);
    expect(st.upserts[0]!.set).toMatchObject({ valor: "verde" });
    expect(st.upserts[0]!.target).toHaveLength(3); // org + field + entity
    expect(registrarAuditoria).toHaveBeenCalledTimes(1);
    expect(vi.mocked(registrarAuditoria).mock.calls[0]?.[0]).toMatchObject({
      organizationId: ORG1,
      action: "custom_field.values_updated",
      entity: "contact",
      entityId: "ct_org1",
    });
  });

  it("acepta número y booleano crudos y los canoniza contra SU definición", async () => {
    const edad = def_congelada({ clave: "edad", etiqueta: "Edad", tipo: "numero" });
    st.colas = [[{ id: "ct_org1" }], [edad]];
    const r = await guardarValores(ORG1, USUARIO, "contact", "ct_org1", { edad: "3,5" });
    expect("respuesta" in r).toBe(false);
    expect(st.upserts[0]!.set.valor).toBe("3.5");

    const activo = def_congelada({ clave: "activo", etiqueta: "Activo", tipo: "booleano" });
    st.colas = [[{ id: "ct_org1" }], [activo]];
    const r2 = await guardarValores(ORG1, USUARIO, "contact", "ct_org1", { activo: true });
    expect("respuesta" in r2).toBe(false);
    expect(st.upserts[1]!.set.valor).toBe("si");
  });

  it("null vacía un campo normal y se graba como null (vacío honesto, no \"\")", async () => {
    const def = def_congelada();
    st.colas = [[{ id: "ct_org1" }], [def]];
    const r = await guardarValores(ORG1, USUARIO, "contact", "ct_org1", { color_favorito: null });
    expect("respuesta" in r).toBe(false);
    expect(st.upserts[0]!.set.valor).toBeNull();
  });

  it("null en un campo REQUERIDO → 422 (el requisito no se esquiva)", async () => {
    const def = def_congelada({ requerido: true });
    st.colas = [[{ id: "ct_org1" }], [def]];
    const r = await guardarValores(ORG1, USUARIO, "contact", "ct_org1", { color_favorito: null });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(422);
    expect(st.upserts).toHaveLength(0);
  });

  it("valores para leads: entidad y forma iguales, audit con entity=lead", async () => {
    const def = def_congelada({ clave: "motivo", entity: "lead" as const });
    st.colas = [[{ id: "ld_org1" }], [def]];
    const r = await guardarValores(ORG1, USUARIO, "lead", "ld_org1", { motivo: "precio" });
    expect("respuesta" in r).toBe(false);
    expect(vi.mocked(registrarAuditoria).mock.calls[0]?.[0]).toMatchObject({
      action: "custom_field.values_updated",
      entity: "lead",
      entityId: "ld_org1",
    });
  });

  it("lectura: devuelve TODOS los campos definidos, con null los sin valor", async () => {
    const color = def_congelada();
    const edad = def_congelada({ clave: "edad", etiqueta: "Edad", tipo: "numero" as const });
    // 1ª select: defs (2 filas); 2ª select: valores (1 fila)
    st.colas = [[color, edad], [{ fieldId: color.id, valor: "verde" }]];
    const leidos = await valoresDeEntidad(ORG1, "contact", "ct_org1");
    expect(leidos.map((v) => [v.clave, v.valor])).toEqual([
      ["color_favorito", "verde"],
      ["edad", null],
    ]);
    expect(st.scoped.at(-1)?.[1]).toBe(ORG1);
  });
});

describe("edición y borrado de definiciones", () => {
  it("editar: 404 si la definición es de otra org (scoped), update con org y audit", async () => {
    st.filas = []; // defPorId no la encuentra EN ESTA org
    const r = await editarDefinicion(ORG2, USUARIO, "cf_ajeno", { etiqueta: "X" });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(404);

    const def = def_congelada();
    st.colas = [[def]]; // defPorId
    st.filas = [def]; // update.returning
    const r2 = await editarDefinicion(ORG1, USUARIO, def.id, { etiqueta: "Nuevo nombre" });
    expect("respuesta" in r2).toBe(false);
    expect(registrarAuditoria).toHaveBeenCalledTimes(1);
    expect(vi.mocked(registrarAuditoria).mock.calls[0]?.[0]).toMatchObject({
      action: "custom_field.updated",
      organizationId: ORG1,
    });
  });

  it("borrar: delete + audit custom_field.deleted; ajeno a la org → 404", async () => {
    const def = def_congelada();
    st.filas = [def];
    const r = await borrarDefinicion(ORG1, USUARIO, def.id);
    expect("respuesta" in r).toBe(false);
    expect(st.borrados).toBe(1);
    expect(registrarAuditoria).toHaveBeenCalledTimes(1);
    expect(vi.mocked(registrarAuditoria).mock.calls[0]?.[0]).toMatchObject({
      action: "custom_field.deleted",
      entity: "contact",
    });

    st.filas = [];
    st.borrados = 0;
    const r2 = await borrarDefinicion(ORG2, USUARIO, def.id);
    expect("respuesta" in r2).toBe(true);
    expect(st.borrados).toBe(0);
  });
});
