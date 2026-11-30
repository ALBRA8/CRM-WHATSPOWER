import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Pendiente 2 — audit_log recibe eventos desde registro, claves de API,
 * cambios de rol y borrados (MODELO_MULTI_TENANT §2). Aquí se congela LA
 * FORMA: quién es el actor, qué acción, qué entidad y qué meta (ids, nunca
 * secretos ni correos). El encadenado de hash lo hace el TRIGGER de la base;
 * que la cadena sobrevive a una restauración REAL se prueba en el host con
 * Postgres corriendo verificar-restauracion.mjs (V3).
 */

const st = vi.hoisted(() => ({
  /** Cada values(...) que pasó por insert() (tabla, fila). */
  valores: [] as { tabla: unknown; fila: unknown }[],
  /** Filas que devuelve el siguiente select/returning. */
  filas: [] as unknown[],
  orgReales: 0,
}));

vi.mock("@/lib/db", () => {
  // Tabla simulada por NOMBRE (un Proxy: schema.auditLog === "auditLog", etc.)
  // para poder distinguir qué fila cayó en qué tabla.
  const schema = new Proxy({}, { get: (_t, k) => String(k) });
  const nodoEncadenable = (filas: unknown[]) => {
    const nodo: Record<string, unknown> = { __tabla: undefined };
    const encadenar = (fn: (...a: unknown[]) => void) =>
      vi.fn((...a: unknown[]) => {
        fn(...a);
        return nodo;
      });
    nodo.values = encadenar((fila) => st.valores.push({ tabla: nodo.__tabla, fila }));
    nodo.set = encadenar(() => {});
    nodo.from = encadenar((t) => {
      nodo.__tabla = t;
    });
    nodo.where = encadenar(() => {});
    nodo.orderBy = encadenar(() => {});
    nodo.onConflictDoNothing = encadenar(() => {});
    nodo.returning = vi.fn(() => Promise.resolve(filas));
    nodo.limit = vi.fn(() => Promise.resolve(filas));
    nodo.then = (
      res?: (v: unknown[]) => unknown,
      rej?: (e: unknown) => unknown
    ) => Promise.resolve(filas).then(res, rej);
    nodo.catch = (rej: (e: unknown) => unknown) => Promise.resolve(filas).catch(rej);
    return nodo;
  };
  const db = () => ({
    insert: vi.fn((t: unknown) => {
      const n = nodoEncadenable(st.filas);
      n.__tabla = t;
      return n;
    }),
    update: vi.fn((t: unknown) => {
      const n = nodoEncadenable(st.filas);
      n.__tabla = t;
      return n;
    }),
    delete: vi.fn(() => nodoEncadenable(st.filas)),
    select: vi.fn(() => nodoEncadenable(st.filas)),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txMock)),
    execute: vi.fn(async () => []),
  });
  const txMock = {
    insert: vi.fn((t: unknown) => {
      const n = nodoEncadenable(st.filas);
      n.__tabla = t;
      return n;
    }),
    update: vi.fn(() => nodoEncadenable(st.filas)),
    select: vi.fn(() => nodoEncadenable(st.filas)),
    execute: vi.fn(async () => []),
  };
  return { getDb: db, getSql: db, PG_CONNECTION_OPTIONS: {}, schema };
});
vi.mock("@/lib/db/instancia", () => ({
  contarOrganizacionesReales: vi.fn(async () => st.orgReales),
}));
vi.mock("@/lib/db/tenant", () => ({
  scoped: (...args: unknown[]) => args,
}));
vi.mock("@/lib/auth", () => ({
  getAuth: vi.fn(() => ({
    api: {
      signUpEmail: vi.fn(async () => ({ user: { id: "usr_nuevo" } })),
    },
  })),
  runInternalSignup: (fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/auth/session", () => ({
  requireSession: vi.fn(),
  UnauthorizedError: class extends Error {},
}));

import { registrarAuditoria, ACCIONES_AUDIT } from "@/lib/audit";
import { schema } from "@/lib/db";
import { onUserCreated } from "@/server/identity/auth/on-signup";
import { crearLlave, revocarLlave } from "@/server/integrations/api-v1/llaves";
import { PATCH, POST } from "@/app/api/settings/team/route";
import { DELETE } from "@/app/api/conversations/[id]/route";
import { requireSession } from "@/lib/auth/session";

const filaAudit = () => {
  const eventos = st.valores.filter((v) => v.tabla === (schema as unknown as { auditLog: symbol }).auditLog);
  return eventos[eventos.length - 1]?.fila as
    | { action: string; actorType: string; actorId: string; entity: string; entityId: string | null; meta: Record<string, unknown>; organizationId: string }
    | undefined;
};

beforeEach(() => {
  st.valores.length = 0;
  st.filas = [];
  st.orgReales = 0;
  vi.mocked(requireSession).mockReset();
});

describe("registrarAuditoria", () => {
  it("inserta la forma completa: actor, acción, entidad y meta con ids", async () => {
    await registrarAuditoria({
      organizationId: "org_a",
      actorType: "user",
      actorId: "usr_1",
      action: "team.role_changed",
      entity: "member",
      entityId: "mb_1",
      meta: { antes: "member", despues: "admin" },
    });
    const fila = st.valores.at(-1)!;
    expect(fila.tabla).toBe((schema as unknown as { auditLog: symbol }).auditLog);
    const e = fila.fila as Record<string, unknown>;
    expect(e.organizationId).toBe("org_a");
    expect(e.actorType).toBe("user");
    expect(e.actorId).toBe("usr_1");
    expect(e.action).toBe("team.role_changed");
    expect(e.entity).toBe("member");
    expect(e.entityId).toBe("mb_1");
    expect(e.meta).toEqual({ antes: "member", despues: "admin" });
  });

  it("un fallo de auditoría NUNCA tumba la operación de negocio: queda en el log", async () => {
    st.valores.length = 0;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    // Un ejecutor roto: el insert lanza.
    const roto = {
      insert: vi.fn(() => {
        throw new Error("bd caída");
      }),
    } as unknown as Parameters<typeof registrarAuditoria>[1];
    await expect(
      registrarAuditoria(
        { organizationId: "org_a", actorType: "system", actorId: "s", action: "x", entity: "y" },
        roto
      )
    ).resolves.toBeUndefined();
    expect(err).toHaveBeenCalledWith(
      expect.stringContaining("EVENTO PERDIDO"),
    );
    expect(err).toHaveBeenCalledWith(expect.stringContaining("action=x"));
  });

  it("las acciones congeladas son las del pendiente 2 + B1 (D-039/D-040)", () => {
    expect(ACCIONES_AUDIT).toEqual({
      registro: "auth.signup",
      llaveCreada: "api_key.created",
      llaveRevocada: "api_key.revoked",
      miembroAnadido: "team.member_added",
      rolCambiado: "team.role_changed",
      conversacionBorrada: "conversation.deleted",
      contactoBorrado: "contact.deleted",
      // B1 (ADR-001 §1): las decisiones de consentimiento y supresión
      // dejan huella; los candados de conversación NO auditan (alta frecuencia).
      consentimientoFijado: "contact.consent_updated",
      supresionAnadida: "contact.suppressed",
      supresionQuitada: "contact.unsuppressed",
    });
  });
});

describe("audit desde el registro (D-033/D-080: el alta normal)", () => {
  it("onUserCreated deja auth.signup en la MISMA transacción con actor y organización", async () => {
    await onUserCreated("usr_nuevo", "Andrés");
    const fila = filaAudit();
    expect(fila, "el evento de registro se insertó").toBeDefined();
    expect(fila!.action).toBe("auth.signup");
    expect(fila!.actorType).toBe("user");
    expect(fila!.actorId).toBe("usr_nuevo");
    expect(fila!.entity).toBe("user");
    expect(fila!.meta.rol).toBe("owner");
    expect(String(fila!.meta.organizacion)).toMatch(/^org_/);
  });
});

describe("audit desde las claves de API (069)", () => {
  it("crearLlave deja api_key.created con prefijo y últimos 4 (jamás el valor)", async () => {
    st.filas = [{ id: "ak_1", name: "n8n", prefix: "vk_abcdefg1", last4: "Xy9z", scopes: ["read"], createdAt: new Date(), lastUsedAt: null, requestCount: 0 }];
    const r = await crearLlave({ organizationId: "org_a", userId: "usr_1", name: "n8n", scopes: ["read"] });
    expect("valor" in r && r.valor.startsWith("vk_")).toBe(true);
    const fila = filaAudit();
    expect(fila!.action).toBe("api_key.created");
    expect(fila!.actorId).toBe("usr_1");
    expect(fila!.entityId).toBe("ak_1");
    // El meta describe la llave EXACTAMENTE como la UI: prefijo + últimos 4,
    // tomados de la llave generada (el mismo que devuelve el valor una vez).
    expect(fila!.meta.last4).toBe((r as { valor: string }).valor.slice(-4));
    expect(fila!.meta.prefix).toBe((r as { valor: string }).valor.slice(0, 10));
    // Y jamás viaja el valor completo a la bitácora.
    expect(JSON.stringify(fila)).not.toContain((r as { valor: string }).valor);
  });

  it("revocarLlave deja api_key.revoked con quien la revocó", async () => {
    st.filas = [{ id: "ak_1", name: "n8n", prefix: "vk_abcdefg1", last4: "Xy9z" }];
    const ok = await revocarLlave("org_a", "ak_1", "usr_1");
    expect(ok).toBe(true);
    const fila = filaAudit();
    expect(fila!.action).toBe("api_key.revoked");
    expect(fila!.actorType).toBe("user");
    expect(fila!.actorId).toBe("usr_1");
    expect(fila!.entityId).toBe("ak_1");
  });

  it("revocar sin actor humano queda como system", async () => {
    st.filas = [{ id: "ak_2", name: "k", prefix: "vk_abcdefg1", last4: "Aa1b" }];
    await revocarLlave("org_a", "ak_2");
    const fila = filaAudit();
    expect(fila!.actorType).toBe("system");
    expect(fila!.actorId).toBe("system");
  });

  it("revocar una llave que no existe NO escribe nada en la bitácora", async () => {
    st.filas = [];
    expect(await revocarLlave("org_a", "fantasma")).toBe(false);
    expect(filaAudit()).toBeUndefined();
  });
});

describe("audit desde los cambios de rol (PATCH /api/settings/team)", () => {
  const pedir = (body: unknown) =>
    PATCH(
      new Request("http://localhost/api/settings/team", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    );

  beforeEach(() => {
    vi.mocked(requireSession).mockResolvedValue({
      userId: "usr_owner",
      organizationId: "org_a",
      role: "owner",
    } as Awaited<ReturnType<typeof requireSession>>);
  });

  it("owner cambia member→admin y la bitácora guarda antes/después", async () => {
    st.filas = [{ id: "mb_1", userId: "usr_otro", role: "member" }];
    const res = await pedir({ memberId: "mb_1", role: "admin" });
    expect(res.status).toBe(200);
    const fila = filaAudit();
    expect(fila!.action).toBe("team.role_changed");
    expect(fila!.actorId).toBe("usr_owner");
    expect(fila!.entityId).toBe("mb_1");
    expect(fila!.meta).toEqual({ usuario: "usr_otro", antes: "member", despues: "admin" });
  });

  it("un miembro sin permiso de configurar recibe 403 y no se escribe nada", async () => {
    vi.mocked(requireSession).mockResolvedValue({
      userId: "usr_miembro",
      organizationId: "org_a",
      role: "member",
    } as Awaited<ReturnType<typeof requireSession>>);
    expect((await pedir({ memberId: "mb_1", role: "admin" })).status).toBe(403);
    expect(filaAudit()).toBeUndefined();
  });

  it("nadie cambia su propio rol", async () => {
    st.filas = [{ id: "mb_0", userId: "usr_owner", role: "owner" }];
    expect((await pedir({ memberId: "mb_0", role: "member" })).status).toBe(422);
    expect(filaAudit()).toBeUndefined();
  });

  it("el rol de un owner no se cambia por aquí (la titularidad es otro proceso)", async () => {
    st.filas = [{ id: "mb_2", userId: "usr_cofundador", role: "owner" }];
    const res = await pedir({ memberId: "mb_2", role: "member" });
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("invalid");
    expect(filaAudit()).toBeUndefined();
  });

  it("un miembro de otra organización no existe para este PATCH (404, scoped)", async () => {
    st.filas = [];
    expect((await pedir({ memberId: "mb_otra_org", role: "admin" })).status).toBe(404);
    expect(filaAudit()).toBeUndefined();
  });

  it("el alta de equipo (POST) también audita la asignación de rol member", async () => {
    st.filas = [{ id: "mb_nuevo" }];
    vi.mocked(requireSession).mockResolvedValue({
      userId: "usr_owner",
      organizationId: "org_a",
      role: "owner",
    } as Awaited<ReturnType<typeof requireSession>>);
    const res = await POST(
      new Request("http://localhost/api/settings/team", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Equipo", email: "alguien@example.test", password: "temporal-larga-1234" }),
      })
    );
    expect(res.status).toBe(201);
    const fila = filaAudit();
    expect(fila!.action).toBe("team.member_added");
    expect(fila!.meta.rol).toBe("member");
  });
});

describe("audit desde los borrados (DELETE /api/conversations/[id])", () => {
  const viMod = vi.hoisted(() => ({
    eliminar: vi.fn(),
    avisarOlvido: vi.fn(async () => "no_aplica" as const),
  }));
  vi.mock("@/server/conversations/inbox/eliminar", () => ({
    eliminarConversacion: viMod.eliminar,
  }));
  vi.mock("@/server/agents/brains/deliver", () => ({
    avisarOlvido: viMod.avisarOlvido,
  }));
  vi.mock("@/server/agents/brains/contract", () => ({
    construirEventoOlvido: vi.fn(() => ({})),
  }));
  vi.mock("@/server/conversations/events/bus", () => ({
    publish: vi.fn(),
  }));
  vi.mock("@/server/conversations/inbox/queries", () => ({
    serializeConversation: vi.fn(),
    getConversation: vi.fn(),
    updateConversation: vi.fn(),
  }));

  const pedir = (url: string) => DELETE(new Request(url, { method: "DELETE" }), { params: Promise.resolve({ id: "cnv_1" }) });

  beforeEach(() => {
    vi.mocked(requireSession).mockResolvedValue({
      userId: "usr_borrador",
      organizationId: "org_a",
      role: "owner",
    } as Awaited<ReturnType<typeof requireSession>>);
    viMod.eliminar.mockReset();
  });

  it("borrar el hilo deja conversation.deleted con alcance y contacto", async () => {
    viMod.eliminar.mockResolvedValue({
      ok: true,
      alcance: "hilo",
      organization: { id: "org_a", slug: "principal" },
      contact: { id: "ct_1", identity: "wa:52155" },
      conversaciones: [{ id: "cnv_1", channel: "whatsapp" }],
    });
    const res = await pedir("http://localhost/api/conversations/cnv_1");
    expect(res.status).toBe(200);
    const fila = filaAudit();
    expect(fila!.action).toBe("conversation.deleted");
    expect(fila!.entity).toBe("conversation");
    expect(fila!.entityId).toBe("cnv_1");
    expect(fila!.actorId).toBe("usr_borrador");
    expect(fila!.meta).toEqual({ alcance: "hilo", contacto: "ct_1", conversaciones: ["cnv_1"] });
  });

  it("borrar el contacto deja contact.deleted (y la identidad NO viaja al meta)", async () => {
    viMod.eliminar.mockResolvedValue({
      ok: true,
      alcance: "contacto",
      organization: { id: "org_a", slug: "principal" },
      contact: { id: "ct_1", identity: "wa:52155" },
      conversaciones: [{ id: "cnv_1", channel: "whatsapp" }, { id: "cnv_2", channel: "whatsapp" }],
    });
    const res = await pedir("http://localhost/api/conversations/cnv_1?contacto=1");
    expect(res.status).toBe(200);
    const fila = filaAudit();
    expect(fila!.action).toBe("contact.deleted");
    expect(fila!.entity).toBe("contact");
    expect(fila!.entityId).toBe("ct_1");
    expect(fila!.meta.alcance).toBe("contacto");
    expect(JSON.stringify(fila)).not.toContain("wa:52155");
  });

  it("un borrado que no ocurrió (404) no escribe nada", async () => {
    viMod.eliminar.mockResolvedValue({ ok: false, motivo: "no_encontrada" });
    expect((await pedir("http://localhost/api/conversations/cnv_fantasma")).status).toBe(404);
    expect(filaAudit()).toBeUndefined();
  });
});
