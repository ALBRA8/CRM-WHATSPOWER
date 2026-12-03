import { describe, expect, it } from "vitest";
import path from "node:path";

import {
  SQLiteApprovalStore,
  APPROVAL_SCHEMA_VERSION,
} from "../../src/albra_seed/approvals/sqlite_store.ts";
import { ValidationError } from "../../src/albra_seed/core/errors.ts";
import type { ApprovalRequest } from "../../src/albra_seed/core/types.ts";
import { make_temp_dir } from "../helpers.ts";

function new_store(): SQLiteApprovalStore {
  return new SQLiteApprovalStore(path.join(make_temp_dir(), "ledger.sqlite3"));
}

function make_request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  const now = new Date();
  return {
    id: overrides.id ?? `appr_${Math.random().toString(36).slice(2, 10)}`,
    action: "t.enviar_documento",
    actor: "agente",
    org_id: "org-1",
    reason: "prueba del ledger",
    risk: "medium",
    status: "pending",
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 60_000).toISOString(),
    call_id: null,
    ...overrides,
  };
}

async function approved_with_call(
  store: SQLiteApprovalStore,
  call_id: string,
): Promise<ApprovalRequest> {
  const request = make_request({ call_id });
  await store.save(request);
  await store.update({ ...request, status: "approved", decided_by: "humano", decided_at: new Date().toISOString() });
  return request;
}

describe("Dispatch ledger durable (approval_dispatch)", () => {
  it("prepare exige aprobación aprobada: pending -> false", async () => {
    const store = new_store();
    const request = make_request({ call_id: "call-1" });
    await store.save(request);
    expect(store.prepare_dispatch(request.id, "call-1")).toBe(false);
  });

  it("prepare con aprobación aprobada crea slot 'ready' una sola vez", async () => {
    const store = new_store();
    const request = await approved_with_call(store, "call-1");
    expect(store.prepare_dispatch(request.id, "call-1")).toBe(true);
    // slot único: segundo prepare jamás duplica
    expect(store.prepare_dispatch(request.id, "call-1")).toBe(false);
    const row = store.get_dispatch("call-1");
    expect(row?.state).toBe("ready");
    expect(row?.approval_id).toBe(request.id);
  });

  it("binding: aprobación atada a otro call_id lanza ValidationError", async () => {
    const store = new_store();
    const request = await approved_with_call(store, "call-1");
    expect(() => store.prepare_dispatch(request.id, "call-2")).toThrow(ValidationError);
    // el slot de call-1 quedó libre (el intento con call-2 se rechazó)
    expect(store.prepare_dispatch(request.id, "call-1")).toBe(true);
  });

  it("claim es one-shot: segundo worker no reclama", async () => {
    const store = new_store();
    const request = await approved_with_call(store, "call-a");
    expect(store.prepare_dispatch(request.id, "call-a")).toBe(true);
    expect(store.claim_dispatch("call-a", "token-A")).toBe(true);
    expect(store.claim_dispatch("call-a", "token-B")).toBe(false);
    expect(store.get_dispatch("call-a")?.state).toBe("claimed");
    expect(store.get_dispatch("call-a")?.claim_token).toBe("token-A");
  });

  it("complete sólo con el token del claim vigente", async () => {
    const store = new_store();
    const request = await approved_with_call(store, "call-b");
    await store.prepare_dispatch(request.id, "call-b");
    store.claim_dispatch("call-b", "token-1");
    expect(store.complete_dispatch("call-b", "token-equivocado", { ok: true })).toBe(false);
    expect(store.complete_dispatch("call-b", "token-1", { ok: true })).toBe(true);
    const row = store.get_dispatch("call-b");
    expect(row?.state).toBe("completed");
    expect(JSON.parse(row?.result_json ?? "{}")).toEqual({ ok: true });
    // terminal: un claim tardío ya no es posible
    expect(store.claim_dispatch("call-b", "token-2")).toBe(false);
    expect(store.complete_dispatch("call-b", "token-1", { otra: true })).toBe(false);
  });

  it("outcome incierto ('uncertain') JAMÁS es reintentable", async () => {
    const store = new_store();
    const request = await approved_with_call(store, "call-c");
    await store.prepare_dispatch(request.id, "call-c");
    store.claim_dispatch("call-c", "token-1");
    expect(store.fail_dispatch("call-c", "token-1", "el worker murió; outcome incierto")).toBe(true);
    const row = store.get_dispatch("call-c");
    expect(row?.state).toBe("uncertain");
    expect(row?.error).toContain("incierto");
    // ni re-claim ni re-prepare: el slot se perdió para siempre (at-most-once)
    expect(store.claim_dispatch("call-c", "token-2")).toBe(false);
    expect(store.prepare_dispatch(request.id, "call-c")).toBe(false);
    expect(store.fail_dispatch("call-c", "token-2", "otro")).toBe(false);
  });

  it("validación de entradas: call_id / claim_token vacíos", async () => {
    const store = new_store();
    expect(() => store.prepare_dispatch("appr", "")).toThrow(ValidationError);
    expect(() => store.claim_dispatch("call", "")).toThrow(ValidationError);
  });

  it("migración aditiva: una base legacy sin call_id se actualiza sin perder datos", async () => {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as {
      DatabaseSync: new (p: string) => {
        exec(sql: string): void;
        prepare(sql: string): { run(...p: unknown[]): void; get(...p: unknown[]): unknown };
        close(): void;
      };
    };
    const db_path = path.join(make_temp_dir(), "legacy.sqlite3");
    const legacy = new DatabaseSync(db_path);
    legacy.exec(`
      CREATE TABLE approvals_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO approvals_meta VALUES ('schema_version', '${APPROVAL_SCHEMA_VERSION}');
      CREATE TABLE approvals (
        id TEXT PRIMARY KEY,
        org_id TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        risk TEXT NOT NULL DEFAULT 'medium',
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        evidence TEXT,
        decided_by TEXT,
        decided_at TEXT,
        decision_reason TEXT
      );
    `);
    const insert = legacy.prepare(
      "INSERT INTO approvals (id, org_id, action, actor, risk, reason, status, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)",
    );
    insert.run(
      "appr-legacy",
      "org-1",
      "t.viejo",
      "agente",
      "low",
      "aprobación previa al ledger",
      "approved",
      new Date().toISOString(),
      new Date(Date.now() + 60_000).toISOString(),
    );
    legacy.exec("CREATE INDEX idx_approvals_status ON approvals (status, org_id)");
    legacy.close();

    // Abrir con el store nuevo: la migración añade call_id + approval_dispatch.
    const store = new SQLiteApprovalStore(db_path);
    const seen = await store.get("appr-legacy");
    expect(seen?.status).toBe("approved");
    expect(seen?.call_id).toBeNull(); // la columna existe tras la migración aditiva
    // el ledger funciona sobre la base migrada
    expect(store.prepare_dispatch("appr-legacy", "call-legacy")).toBe(true);
    expect(store.claim_dispatch("call-legacy", "tok")).toBe(true);
    expect(store.complete_dispatch("call-legacy", "tok", { listo: true })).toBe(true);
  });
});
