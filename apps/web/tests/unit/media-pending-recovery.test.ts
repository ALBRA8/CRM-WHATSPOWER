import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  selectRows: [] as Array<Record<string, unknown>>,
  updatedRow: null as Record<string, unknown> | null,
  credentials: {
    token: "tok-test",
    phoneNumberId: "PN-1",
    wabaId: "WABA-1",
    appSecret: "sec",
    verifyToken: "vt",
  },
  guardarMedia: vi.fn(async () => "org_1/ma_pending_1.jpg"),
  leerMedia: vi.fn(async () => Buffer.from("img-bytes")),
  fetchMock: vi.fn(),
}));

vi.mock("@/lib/db", () => {
  const selectChain = {
    from: vi.fn(() => selectChain),
    where: vi.fn(() => selectChain),
    limit: vi.fn(async () => mocks.selectRows),
  };
  const updateChain = {
    set: vi.fn(() => updateChain),
    where: vi.fn(() => updateChain),
    returning: vi.fn(async () => (mocks.updatedRow ? [mocks.updatedRow] : [])),
  };
  return {
    getDb: vi.fn(() => ({
      select: vi.fn(() => selectChain),
      update: vi.fn(() => updateChain),
    })),
    schema: {
      mediaAsset: {
        id: "id",
        organizationId: "organization_id",
        fetchStatus: "fetch_status",
      },
    },
  };
});

vi.mock("@/lib/env", () => ({
  getEnv: vi.fn(() => ({
    META_GRAPH_BASE_URL: "https://graph.test",
    META_GRAPH_API_VERSION: "v25.0",
  })),
}));

vi.mock("@/lib/storage/medios", () => ({
  borrarMedia: vi.fn(async () => {}),
  guardarMedia: mocks.guardarMedia,
  leerMedia: mocks.leerMedia,
  rutaEnDisco: vi.fn(() => "/tmp/ma_pending_1.jpg"),
}));

vi.mock("@/server/channels/whatsapp/credentials", () => ({
  getCredentialsByOrg: vi.fn(async () => mocks.credentials),
}));

vi.mock("@/lib/api", () => ({
  apiError: vi.fn((status: number, code: string, message: string) =>
    Response.json({ error: { code, message } }, { status })
  ),
  withAuth: vi.fn((handler: unknown) => handler),
}));

vi.mock("@/lib/db/tenant", () => ({
  scoped: vi.fn((_col: unknown, _org: unknown, expr: unknown) => expr),
}));

import { resumePendingMedia } from "@/server/channels/whatsapp/media";
import { GET as getMediaRoute } from "@/app/api/media/[assetId]/route";

describe("recuperación de media entrante en fetchStatus=pending tras reinicio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", mocks.fetchMock);
  });

  it("resumePendingMedia descarga en el arranque los adjuntos que quedaron en pending", async () => {
    const pendingAsset = {
      id: "ma_pending_1",
      organizationId: "org_1",
      kind: "image",
      waMediaId: "wa-media-123",
      mimeType: "image/jpeg",
      fileName: null,
      caption: null,
      payload: null,
      storagePath: null,
      fileSize: null,
      fetchStatus: "pending",
      fetchError: null,
    };
    mocks.selectRows = [pendingAsset];
    mocks.updatedRow = {
      ...pendingAsset,
      storagePath: "org_1/ma_pending_1.jpg",
      fileSize: 9,
      fetchStatus: "available",
    };

    mocks.fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ url: "https://lookaside.test/media-123", mime_type: "image/jpeg" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from("img-bytes"), {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        })
      );

    const recovered = await resumePendingMedia();

    expect(recovered).toBe(1);
    expect(mocks.guardarMedia).toHaveBeenCalledWith(
      "org_1",
      "ma_pending_1",
      expect.any(Buffer),
      "image/jpeg"
    );
  });

  it("GET /api/media/[assetId] también recupera on-demand un adjunto que quedó pending", async () => {
    const pendingAsset = {
      id: "ma_pending_1",
      organizationId: "org_1",
      kind: "image",
      waMediaId: "wa-media-123",
      mimeType: "image/jpeg",
      fileName: null,
      caption: null,
      payload: null,
      storagePath: null,
      fileSize: null,
      fetchStatus: "pending",
      fetchError: null,
    };
    mocks.selectRows = [pendingAsset];
    mocks.updatedRow = {
      ...pendingAsset,
      storagePath: "org_1/ma_pending_1.jpg",
      fileSize: 9,
      fetchStatus: "available",
    };

    mocks.fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ url: "https://lookaside.test/media-123", mime_type: "image/jpeg" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(Buffer.from("img-bytes"), {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        })
      );

    const handler = getMediaRoute as unknown as (
      session: { organizationId: string },
      req: Request,
      ctx: { params: Promise<{ assetId: string }> }
    ) => Promise<Response>;

    const res = await handler(
      { organizationId: "org_1" },
      new Request("http://localhost/api/media/ma_pending_1"),
      { params: Promise.resolve({ assetId: "ma_pending_1" }) }
    );

    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("img-bytes");
  });
});
