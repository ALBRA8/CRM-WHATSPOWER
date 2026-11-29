import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rows: [] as { id: string }[],
  total: 0,
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async () => m.rows,
          }),
        }),
      }),
    }),
  }),
  PG_CONNECTION_OPTIONS: {},
  schema: {
    organization: { id: "id", slug: "slug", createdAt: "created_at" },
  },
}));

vi.mock("@/lib/db/instancia", () => ({
  SLUG_ORG_DEMO: "demo",
  contarOrganizacionesReales: async () => m.total,
}));

describe("resolveInstanceOrg y checkOrganizacionesInstancia", () => {
  beforeEach(async () => {
    m.rows = [];
    m.total = 0;
    const { resetInstanceOrgCache } = await import("@/server/agents/bot/auth");
    resetInstanceOrgCache();
  });

  it("resolveInstanceOrg devuelve la organización más antigua y avisa si hay más de una no-demo", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.rows = [{ id: "org_oldest" }, { id: "org_newer" }];

    const { resolveInstanceOrg } = await import("@/server/agents/bot/auth");
    const orgId = await resolveInstanceOrg();
    expect(orgId).toBe("org_oldest");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("org_oldest");

    // Cacheado: segunda llamada no repite el aviso
    expect(await resolveInstanceOrg()).toBe("org_oldest");
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("checkOrganizacionesInstancia reporta ok con 1 org y warn con >1 org no-demo", async () => {
    const { checkOrganizacionesInstancia } = await import(
      "@/server/platform/doctor/checks"
    );

    m.total = 1;
    m.rows = [{ id: "org_1" }];
    const okRes = await checkOrganizacionesInstancia();
    expect(okRes.status).toBe("ok");

    const { resetInstanceOrgCache } = await import("@/server/agents/bot/auth");
    resetInstanceOrgCache();
    m.total = 2;
    m.rows = [{ id: "org_1" }, { id: "org_2" }];
    const warnRes = await checkOrganizacionesInstancia();
    expect(warnRes.status).toBe("warn");
    expect(warnRes.detail).toContain("2 organizaciones no-demo");
    expect(warnRes.detail).toContain("org_1");
  });
});
