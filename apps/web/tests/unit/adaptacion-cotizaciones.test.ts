import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * adaptacion-cotizaciones.test.ts — A.4 (D-037): la adaptación de EJEMPLO
 * «cotizaciones», demostración ejecutable de GUIA_EXTENSION.md.
 *
 * Congela las garantías que la guía promete para una adaptación bien hecha:
 *  - el vallado de organización en TODA query (scoped con la org de la sesión);
 *  - la auditoría con las acciones PROPIAS del módulo (adaptacion.cotizacion.*),
 *    sin tocar ACCIONES_AUDIT del núcleo;
 *  - el número único POR organización (índice compuesto, el 409 es honesto);
 *  - la máquina de estados simple y fail-closed (transiciones ilegales → 422);
 *  - la FK a un contacto PROPIO de la organización (404 ante contacto ajeno);
 *  - el patrón 066: sin MODULO_COTIZACIONES las rutas responden 404 mudo
 *    ANTES de pedir credenciales (la superficie no delata que existe);
 *  - el runner de migraciones con su vallado (rechaza SQL no-aditivo fuera
 *    del prefijo adapt_ del módulo).
 */

const st = vi.hoisted(() => ({
  /** Secuencia de selects: cada select() consume UNA cola; si está vacía usa filas. */
  colas: [] as unknown[][],
  /** Filas del último select/returning (cuando no hay cola). */
  filas: [] as unknown[],
  /** Cada values(...) que pasó por insert() con su tabla (objeto drizzle). */
  insertados: [] as { tabla: unknown; fila: Record<string, unknown> }[],
  /** Deletes registrados. */
  borrados: 0,
  /** Cada llamada a scoped(col, org, ...). */
  scoped: [] as unknown[][],
  updates: 0,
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
    n.returning = vi.fn((): Promise<unknown[]> => Promise.resolve(filas));
    n.values = encadena(() => {});
    n.set = encadena(() => {});
    n.then = (
      res?: (v: unknown[]) => unknown,
      rej?: (e: unknown) => unknown
    ) => Promise.resolve(filas).then(res, rej);
    n.catch = (rej: (e: unknown) => unknown) => Promise.resolve(filas).catch(rej);
    return n;
  };
  const db = () => ({
    select: vi.fn(() => nodo(st.colas.length ? st.colas.shift()! : st.filas)),
    insert: vi.fn((t: unknown) => {
      const n = nodo([]);
      const originalValues = n.values as (...a: unknown[]) => unknown;
      n.values = vi.fn((...a: unknown[]) => {
        st.insertados.push({ tabla: t, fila: a[0] as Record<string, unknown> });
        return originalValues(...a);
      });
      return n;
    }),
    update: vi.fn(() => {
      st.updates++;
      return nodo(st.filas);
    }),
    delete: vi.fn(() => {
      st.borrados++;
      return nodo([]);
    }),
    execute: vi.fn(async () => []),
  });
  return { getDb: db, PG_CONNECTION_OPTIONS: {}, schema };
});

vi.mock("@/lib/audit", () => ({
  ACCIONES_AUDIT: {},
  registrarAuditoria: vi.fn(async () => {}),
}));

const ORG1 = "org_uno";
const ORG2 = "org_dos";
const USUARIO = "user_uno";

beforeEach(() => {
  st.colas = [];
  st.filas = [];
  st.insertados = [];
  st.borrados = 0;
  st.updates = 0;
  st.scoped = [];
  delete process.env.MODULO_COTIZACIONES;
  vi.mocked(registrarAuditoria).mockClear?.();
});

import { registrarAuditoria } from "@/lib/audit";
import {
  ACCIONES_COTIZACION,
  ENTITY_COTIZACION,
} from "@/lib/adaptaciones/cotizaciones/acciones";
import { habilitado } from "@/lib/adaptaciones/cotizaciones/bandera";
import { cotizacion } from "@/lib/adaptaciones/cotizaciones/tablas";
import {
  borrar,
  crear,
  editar,
  esquemaNueva,
  listar,
  porId,
  serializar,
} from "@/lib/adaptaciones/cotizaciones/servicio";
import { getTableName } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WEB_ROOT = join(import.meta.dirname, "..", "..");

describe("la bandera: patrón 066 del módulo", () => {
  it("sin MODULO_COTIZACIONES el módulo no existe (habilitado=false)", () => {
    expect(habilitado()).toBe(false);
    process.env.MODULO_COTIZACIONES = "off";
    expect(habilitado()).toBe(false);
  });

  it("con la bandera encendida (formas razonables) el módulo existe", () => {
    for (const v of ["on", "1", "true", "sí", "yes"]) {
      process.env.MODULO_COTIZACIONES = v;
      expect(habilitado(), v).toBe(true);
    }
  });
});

describe("el servicio: vallado de organización en toda query", () => {
  it("listar pasa por scoped con la org de la sesión y ordena", async () => {
    const fila = {
      id: "cotq_1",
      organizationId: ORG1,
      numero: "COT-0001",
      contactId: "ct_1",
      titulo: "Remodelación",
      montoCents: 150000,
      moneda: "MXN",
      estado: "borrador",
      notas: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    st.filas = [fila];
    const out = await listar(ORG1);
    expect(out).toHaveLength(1);
    expect(serializar(out[0]!)).toMatchObject({ numero: "COT-0001", estado: "borrador" });
    expect(st.scoped[0]?.[1]).toBe(ORG1);
  });

  it("crear exige un contacto PROPIO de la organización: ajeno → 404 y nada escrito", async () => {
    st.colas = [[]]; // contactoPropio no encuentra nada EN ESTA org
    const r = await crear(ORG2, USUARIO, {
      contactId: "ct_de_otra",
      titulo: "Trabajo X",
    });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(404);
    expect(st.insertados).toHaveLength(0);
    expect(registrarAuditoria).not.toHaveBeenCalled();
  });

  it("crear válido: inserta en la tabla del módulo, número por organización y auditoría propia", async () => {
    st.colas = [[{ id: "ct_1" }], []]; // contacto vivo; sin cotizaciones previas
    const r = await crear(ORG1, USUARIO, {
      contactId: "ct_1",
      titulo: "Remodelación terraza",
      monto: 1500,
      moneda: "MXN",
    });
    expect("respuesta" in r).toBe(false);
    const cot = (r as { cot: import("@/lib/adaptaciones/cotizaciones/servicio").Cotizacion }).cot;
    expect(cot.id).toMatch(/^cotq_[a-z0-9]{20}$/); // id PROPIO del módulo, ids.ts del núcleo intacto
    expect(cot.numero).toBe("COT-0001"); // conteo POR organización (0 previas + 1)
    expect(cot.montoCents).toBe(150000); // centavos enteros, convención del núcleo
    expect(cot.estado).toBe("borrador");
    expect(st.insertados).toHaveLength(1);
    expect(getTableName(st.insertados[0]!.tabla as Parameters<typeof getTableName>[0])).toBe(
      "adapt_cotizacion__cotizacion"
    ); // la tabla REAL del módulo (prefijo adapt_), no una del núcleo
    expect(st.insertados[0]!.fila.organizationId).toBe(ORG1);
    expect(registrarAuditoria).toHaveBeenCalledTimes(1);
    expect(vi.mocked(registrarAuditoria).mock.calls[0]?.[0]).toMatchObject({
      organizationId: ORG1,
      action: ACCIONES_COTIZACION.creada,
      entity: ENTITY_COTIZACION,
    });
    expect(ACCIONES_COTIZACION.creada).toBe("adaptacion.cotizacion.created");
  });

  it("el número explícito duplicado en la misma org → 409 honesto (índice compuesto)", async () => {
    st.colas = [[{ id: "ct_1" }], [{ id: "cotq_ya" }]]; // contacto vivo; choque de número
    const r = await crear(ORG1, USUARIO, {
      contactId: "ct_1",
      titulo: "Duplicada",
      numero: "COT-0001",
    });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(409);
    expect(st.insertados).toHaveLength(0);
  });

  it("el cuerpo rechaza claves raras en numero (falla el esquema, no la base)", () => {
    expect(esquemaNueva.shape.numero.safeParse("COT-2026-07").success).toBe(true);
    expect(esquemaNueva.shape.numero.safeParse("../../../etc").success).toBe(false);
    expect(esquemaNueva.shape.numero.safeParse("con espacio").success).toBe(false);
  });
});

describe("la máquina de estados: simple y fail-closed", () => {
  const filaBase = {
    id: "cotq_a",
    organizationId: ORG1,
    numero: "COT-0001",
    contactId: "ct_1",
    titulo: "Remodelación",
    montoCents: null,
    moneda: null,
    estado: "borrador",
    notas: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("borrador → enviada es legal y audita con de/a", async () => {
    st.colas = [[filaBase]];
    st.filas = [{ ...filaBase, estado: "enviada" }];
    const r = await editar(ORG1, USUARIO, "cotq_a", { estado: "enviada" });
    expect("respuesta" in r).toBe(false);
    expect(vi.mocked(registrarAuditoria).mock.calls[0]?.[0]).toMatchObject({
      action: ACCIONES_COTIZACION.actualizada,
      meta: { cambios: ["estado"], de: "borrador", a: "enviada" },
    });
  });

  it("aceptada → cualquier cosa es ilegal (terminal): 422 sin escribir", async () => {
    st.colas = [[{ ...filaBase, estado: "aceptada" }]];
    const r = await editar(ORG1, USUARIO, "cotq_a", { estado: "enviada" });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(422);
    expect(st.updates).toBe(0);
  });

  it("una cotización de OTRA organización → 404 (scoped en porId)", async () => {
    st.colas = [[]];
    const r = await editar(ORG2, USUARIO, "cotq_a", { titulo: "X" });
    expect("respuesta" in r).toBe(true);
    expect((r as { respuesta: Response }).respuesta.status).toBe(404);
  });

  it("borrar audita con la acción propia; ajeno → 404 y ningún delete", async () => {
    st.colas = [[filaBase]];
    const r = await borrar(ORG1, USUARIO, "cotq_a");
    expect("respuesta" in r).toBe(false);
    expect(st.borrados).toBe(1);
    expect(vi.mocked(registrarAuditoria).mock.calls[0]?.[0]).toMatchObject({
      action: ACCIONES_COTIZACION.borrada,
      entity: ENTITY_COTIZACION,
    });

    st.colas = [[]];
    const r2 = await borrar(ORG2, USUARIO, "cotq_a");
    expect("respuesta" in r2).toBe(true);
  });

  it("porId con vallado: la org de la sesión es SIEMPRE condición", async () => {
    st.filas = [filaBase];
    await porId(ORG1, "cotq_a");
    expect(st.scoped.at(-1)?.[1]).toBe(ORG1);
  });
});

describe("la tabla del módulo: prefijo y org-first (guía §1.1, sin tocar schema.ts)", () => {
  it("la tabla vive en el módulo con su prefijo adapt_cotizacion__", () => {
    // drizzle no expone el nombre SQL sin drivers: se verifica contra la
    // migración del módulo, que es la fuente de verdad de la estructura.
    const sql = readFileSync(
      join(WEB_ROOT, "migraciones-adaptaciones", "cotizaciones", "0001_cotizacion.sql"),
      "utf8"
    );
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS adapt_cotizacion__cotizacion");
    expect(sql).toContain("organization_id text        NOT NULL REFERENCES organization(id)");
    expect(sql).toContain("REFERENCES contact(id) ON DELETE CASCADE");
    expect(sql).toContain("UNIQUE INDEX IF NOT EXISTS adapt_cotizacion__org_numero_uq");
    // índices org-first
    expect(sql).toContain("ON adapt_cotizacion__cotizacion (organization_id)");
    expect(sql).not.toMatch(/CREATE TABLE\s+IF NOT EXISTS\s+(?!adapt_)[a-z_]+/);
  });

  it("el enum de estado de la tabla coincide con el del servicio", () => {
    const sql = readFileSync(
      join(WEB_ROOT, "migraciones-adaptaciones", "cotizaciones", "0001_cotizacion.sql"),
      "utf8"
    );
    expect(sql).toContain("'borrador','enviada','aceptada','rechazada'");
    expect(cotizacion.estado.enumValues).toEqual(["borrador", "enviada", "aceptada", "rechazada"]);
  });
});

describe("el runner de migraciones: vallado de la guía §1.2", () => {
  it("rechaza un SQL que toque tablas fuera del prefijo adapt_", async () => {
    const runner = await import("node:vm");
    const fuente = readFileSync(join(WEB_ROOT, "scripts", "adaptacion-migrate.mjs"), "utf8");
    // El vallado vive en validarSql: se evalúa aislado (sin ejecutar el runner).
    const contexto = { console: { error: () => {} } } as Record<string, unknown>;
    const m = /function validarSql\(adaptacion, sql\) \{[\s\S]*?\n\}/.exec(fuente);
    expect(m).toBeTruthy();
    runner.createContext(contexto);
    runner.runInContext(m![0]!, contexto);
    const validar = contexto.validarSql as (a: string, s: string) => void;
    expect(() => validar("cotizaciones", "DROP TABLE contact;")).toThrow(/ADITIVAS|adapt_/);
    expect(() => validar("cotizaciones", "TRUNCATE conversation;")).toThrow();
    expect(() => validar("cotizaciones", "ALTER TABLE organization ADD COLUMN x text;")).toThrow();
    // lo propio del módulo pasa
    expect(() =>
      validar("cotizaciones", "CREATE INDEX IF NOT EXISTS x ON adapt_cotizacion__cotizacion (id);")
    ).not.toThrow();
    expect(() => validar("cotizaciones", "ALTER TABLE adapt_cotizacion__cotizacion ADD COLUMN nota2 text;")).not.toThrow();
  });

  it("un SQL que no menciona adapt_ se rechaza (¿es de este módulo?)", async () => {
    const runner = await import("node:vm");
    const fuente = readFileSync(join(WEB_ROOT, "scripts", "adaptacion-migrate.mjs"), "utf8");
    const contexto = { console: { error: () => {} } } as Record<string, unknown>;
    const m = /function validarSql\(adaptacion, sql\) \{[\s\S]*?\n\}/.exec(fuente);
    runner.createContext(contexto);
    runner.runInContext(m![0]!, contexto);
    const validar = contexto.validarSql as (a: string, s: string) => void;
    expect(() => validar("cotizaciones", "SELECT 1;")).toThrow(/adapt_/);
  });
});
