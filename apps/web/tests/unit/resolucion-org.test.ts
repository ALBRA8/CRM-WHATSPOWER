import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * resolucion-org.test.ts — PENDIENTES.md §1 (D-035): estrategia intercambiable
 * de resolución de organización.
 *
 * El contrato que este archivo congela:
 *  1. `instancia` (default): EXACTAMENTE el comportamiento de siempre — la
 *     organización principal no-demo más antigua, cacheada, con su aviso si
 *     hay más de una; la petición y las opciones se IGNORAN.
 *  2. `llave`: la organización sale de la credencial (llave ya autenticada,
 *     BOT_API_KEY_<ORG>, llave global → principal, cliente OAuth). Fail-closed.
 *  3. `sesion`: la organización sale de la sesión o del consentimiento. Fail-closed.
 *  4. Un valor de ORG_RESOLUCION desconocido no activa nada: avisa y se queda
 *     en `instancia`.
 *  5. /api/bot/* en modo dinámico también acepta BOT_API_KEY_<ORG> (auth.ts).
 */

const m = vi.hoisted(() => ({
  rows: [] as { id: string; organizationId?: string }[],
  consultas: 0,
  membresias: {} as Record<string, string | null>,
  sesion: null as { user: { id: string } } | null,
}));

vi.mock("@/lib/db", () => ({
  PG_CONNECTION_OPTIONS: {},
  schema: {
    organization: { id: "id", slug: "slug", createdAt: "created_at" },
    oauthClient: { id: "id", organizationId: "organization_id" },
  },
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({ limit: async () => (m.consultas++, m.rows) }),
          limit: async () => (m.consultas++, m.rows),
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/db/instancia", () => ({ SLUG_ORG_DEMO: "demo" }));

vi.mock("@/server/identity/auth/on-signup", () => ({
  resolveActiveOrganizationId: async (userId: string) => m.membresias[userId] ?? null,
}));

vi.mock("@/lib/auth/leer-sesion", () => ({
  leerSesion: async () => m.sesion,
}));

// El estado de env que tocan estas pruebas, guardado para restaurarlo.
const CLAVES_ENV = ["ORG_RESOLUCION", "BOT_API_KEY"];

function reqCon(credencial: string): Request {
  return new Request("https://crm.local/api/bot/context", {
    method: "POST",
    headers: { "x-api-key": credencial },
  });
}

let envGuardado: Record<string, string | undefined>;

beforeEach(() => {
  envGuardado = {};
  for (const k of CLAVES_ENV) envGuardado[k] = process.env[k];
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("BOT_API_KEY_ORG_")) {
      envGuardado[k] = process.env[k];
      delete process.env[k];
    }
  }
  m.rows = [];
  m.consultas = 0;
  m.membresias = {};
  m.sesion = null;
  delete process.env.ORG_RESOLUCION;
  delete process.env.BOT_API_KEY;
});

afterEach(async () => {
  for (const [k, v] of Object.entries(envGuardado)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const { resetInstanceOrgCache, resetAvisosResolucion } = await import(
    "@/server/organizations/resolucion-org"
  );
  resetInstanceOrgCache();
  resetAvisosResolucion();
  vi.restoreAllMocks();
});

describe("modoResolucionOrg", () => {
  it("sin ORG_RESOLUCION el modo es `instancia` (default)", async () => {
    const { modoResolucionOrg } = await import("@/server/organizations/resolucion-org");
    expect(modoResolucionOrg()).toBe("instancia");
  });

  it("acepta llave y sesion, sin importar mayúsculas ni espacios", async () => {
    const { modoResolucionOrg } = await import("@/server/organizations/resolucion-org");
    process.env.ORG_RESOLUCION = "llave";
    expect(modoResolucionOrg()).toBe("llave");
    process.env.ORG_RESOLUCION = "  SESION ";
    expect(modoResolucionOrg()).toBe("sesion");
    process.env.ORG_RESOLUCION = "INSTANCIA";
    expect(modoResolucionOrg()).toBe("instancia");
  });

  it("un valor desconocido NO activa nada: avisa una vez y se queda en instancia", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { modoResolucionOrg } = await import("@/server/organizations/resolucion-org");
    process.env.ORG_RESOLUCION = "por-correo";
    expect(modoResolucionOrg()).toBe("instancia");
    expect(modoResolucionOrg()).toBe("instancia");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("por-correo");
    expect(warn.mock.calls[0]?.[0]).toContain("ORG_RESOLUCION");
  });
});

describe("modo instancia (default): regresión exacta del comportamiento de siempre", () => {
  it("devuelve la organización principal más antigua y AVISA si hay más de una", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.rows = [{ id: "org_vieja" }, { id: "org_nueva" }];
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion()).toBe("org_vieja");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("org_vieja");
  });

  it("IGNORA la petición y las opciones: una llave de otra organización no cambia nada", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.rows = [{ id: "org_vieja" }, { id: "org_nueva" }];
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    const req = reqCon("llave-de-otra-org-0123456789abcdef");
    expect(
      await resolveOrganizacion(req, { orgDeLlave: "org_otra", clientIdOAuth: "oc_1" })
    ).toBe("org_vieja");
    expect(warn).toHaveBeenCalledTimes(1); // el aviso de siempre, nada más
  });

  it("cachea como antes: la segunda llamada no consulta de nuevo", async () => {
    m.rows = [{ id: "org_vieja" }];
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion()).toBe("org_vieja");
    expect(await resolveOrganizacion(reqCon("otra-llave-0123456789abcdef"))).toBe("org_vieja");
    expect(m.consultas).toBe(1);
  });

  it("instancia virgen (solo demo o nada) → null, sin cachear el aviso", async () => {
    m.rows = [];
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion()).toBeNull();
    expect(await resolveOrganizacion()).toBeNull();
    expect(m.consultas).toBe(2); // no se cachea null
  });
});

describe("modo llave: la organización sale de la credencial", () => {
  beforeEach(async () => {
    process.env.ORG_RESOLUCION = "llave";
    const { resetInstanceOrgCache } = await import("@/server/organizations/resolucion-org");
    resetInstanceOrgCache();
  });

  it("la llave ya autenticada de /api/v1 porta su organización (orgDeLlave)", async () => {
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion(reqCon("vk_x"), { orgDeLlave: "org_llave" })).toBe(
      "org_llave"
    );
    expect(m.consultas).toBe(0); // ni consulta la instancia
  });

  it("una BOT_API_KEY_<ORG> resuelve SU organización", async () => {
    const llave = "llave-org-abc-0123456789";
    process.env.BOT_API_KEY_ORG_ABC = llave;
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion(reqCon(llave))).toBe("org_abc");
  });

  it("la llave global BOT_API_KEY sigue valiendo para la organización principal (compat)", async () => {
    const global = "llave-global-0123456789abcdef";
    process.env.BOT_API_KEY = global;
    m.rows = [{ id: "org_principal" }];
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion(reqCon(global))).toBe("org_principal");
  });

  it("fail-closed: llave desconocida, ausente o corta → null (nunca la principal por defecto)", async () => {
    process.env.BOT_API_KEY = "llave-global-0123456789abcdef";
    m.rows = [{ id: "org_principal" }];
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion(reqCon("no-es-mi-llave-012345"))).toBeNull();
    expect(await resolveOrganizacion(reqCon("corta"))).toBeNull();
    expect(await resolveOrganizacion()).toBeNull();
  });

  it("el mismo valor de llave en DOS organizaciones → null y aviso (error del operador)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const repetida = "llave-repetida-0123456789";
    process.env.BOT_API_KEY_ORG_ABC = repetida;
    process.env.BOT_API_KEY_ORG_DEF = repetida;
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion(reqCon(repetida))).toBeNull();
    expect(err).toHaveBeenCalledTimes(1);
    expect(err.mock.calls[0]?.[0]).toContain("org_abc");
    expect(err.mock.calls[0]?.[0]).toContain("org_def");
  });

  it("el cliente OAuth (consentimiento firmado) porta su organización", async () => {
    m.rows = [{ id: "oc_1", organizationId: "org_grant" }];
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion(undefined, { clientIdOAuth: "oc_1" })).toBe("org_grant");
  });
});

describe("modo sesion: la organización sale de la sesión o del consentimiento", () => {
  beforeEach(async () => {
    process.env.ORG_RESOLUCION = "sesion";
    const { resetInstanceOrgCache } = await import("@/server/organizations/resolucion-org");
    resetInstanceOrgCache();
  });

  it("la sesión Better Auth resuelve su membresía", async () => {
    m.membresias["user_1"] = "org_miembro";
    m.sesion = { user: { id: "user_1" } };
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion(new Request("https://crm.local/api/oauth/authorize"))).toBe(
      "org_miembro"
    );
  });

  it("el consentimiento ya firmado (cliente OAuth) porta su organización", async () => {
    m.rows = [{ id: "oc_9", organizationId: "org_grant" }];
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion(undefined, { clientIdOAuth: "oc_9" })).toBe("org_grant");
  });

  it("fail-closed: sin sesión ni consentimiento → null (también para una llave de bot)", async () => {
    process.env.BOT_API_KEY = "llave-global-0123456789abcdef";
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(
      await resolveOrganizacion(reqCon("llave-global-0123456789abcdef"))
    ).toBeNull();
    expect(await resolveOrganizacion()).toBeNull();
  });

  it("una sesión sin membresía → null", async () => {
    m.sesion = { user: { id: "user_sin_org" } };
    const { resolveOrganizacion } = await import("@/server/organizations/resolucion-org");
    expect(await resolveOrganizacion(new Request("https://crm.local/"))).toBeNull();
  });
});

describe("autenticación de /api/bot/* consciente del modo", () => {
  it("modo instancia: una BOT_API_KEY_<ORG> NO abre la superficie (como siempre)", async () => {
    const { requireBotKey, isBotKeyConfigured } = await import("@/server/agents/bot/auth");
    delete process.env.BOT_API_KEY;
    process.env.BOT_API_KEY_ORG_ABC = "llave-org-abc-0123456789";
    expect(isBotKeyConfigured()).toBe(false);
    expect(requireBotKey(reqCon("llave-org-abc-0123456789"))?.status).toBe(401);
  });

  it("modo instancia: la llave global sigue siendo la única válida", async () => {
    const { requireBotKey, isBotKeyConfigured } = await import("@/server/agents/bot/auth");
    process.env.BOT_API_KEY = "llave-global-0123456789abcdef";
    expect(isBotKeyConfigured()).toBe(true);
    expect(requireBotKey(reqCon("llave-global-0123456789abcdef"))).toBeNull();
    expect(requireBotKey(reqCon("llave-org-abc-0123456789"))?.status).toBe(401);
  });

  it("modo llave: la BOT_API_KEY_<ORG> autentica (y la global también)", async () => {
    process.env.ORG_RESOLUCION = "llave";
    const { requireBotKey, isBotKeyConfigured } = await import("@/server/agents/bot/auth");
    process.env.BOT_API_KEY_ORG_ABC = "llave-org-abc-0123456789";
    expect(isBotKeyConfigured()).toBe(true);
    expect(requireBotKey(reqCon("llave-org-abc-0123456789"))).toBeNull();
    process.env.BOT_API_KEY = "llave-global-0123456789abcdef";
    expect(requireBotKey(reqCon("llave-global-0123456789abcdef"))).toBeNull();
    expect(requireBotKey(reqCon("no-es-mi-llave-00000000"))?.status).toBe(401);
  });

  it("modo llave sin BOT_API_KEY global: la superficie abre SOLO con llaves por organización", async () => {
    process.env.ORG_RESOLUCION = "llave";
    const { isBotKeyConfigured } = await import("@/server/agents/bot/auth");
    delete process.env.BOT_API_KEY;
    process.env.BOT_API_KEY_ORG_ABC = "llave-org-abc-0123456789";
    expect(isBotKeyConfigured()).toBe(true);
  });
});
