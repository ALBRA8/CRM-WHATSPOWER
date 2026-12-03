import { describe, expect, it } from "vitest";

import { ApprovalEngine } from "../../src/albra_seed/approvals/engine.ts";
import { InMemoryApprovalStore } from "../../src/albra_seed/approvals/memory_store.ts";
import { SQLiteApprovalStore, APPROVAL_SCHEMA_VERSION } from "../../src/albra_seed/approvals/sqlite_store.ts";
import { create_approval_request } from "../../src/albra_seed/approvals/request.ts";
import { EscalationPolicy } from "../../src/albra_seed/approvals/escalation.ts";
import { build_approval_evidence } from "../../src/albra_seed/approvals/evidence.ts";
import { NotFoundError, ValidationError } from "../../src/albra_seed/core/errors.ts";
import { make_temp_dir } from "../helpers.ts";
import path from "node:path";

function sqlite_store(): SQLiteApprovalStore {
  return new SQLiteApprovalStore(path.join(make_temp_dir(), "approvals.sqlite3"));
}

describe("ApprovalEngine (HITL)", () => {
  it("request crea pendiente persistida", async () => {
    const engine = new ApprovalEngine(new InMemoryApprovalStore());
    const request = await engine.request({ action: "a.b", actor: "x", reason: "prueba" });
    expect(request.status).toBe("pending");
    const back = await engine.get(request.id);
    expect(back?.id).toBe(request.id);
  });

  it("decide aprueba/rechaza y wait() resuelve", async () => {
    const engine = new ApprovalEngine(new InMemoryApprovalStore());
    const request = await engine.request({ action: "a.b", actor: "x", reason: "prueba" });
    const wait_promise = engine.wait(request.id, 2000);
    await engine.decide(request.id, { decision: "approved", decided_by: "humano", reason: "ok" });
    const decided = await wait_promise;
    expect(decided.status).toBe("approved");
    expect(decided.decided_by).toBe("humano");
  });

  it("re-decidir lanza ValidationError (409 en la API)", async () => {
    const engine = new ApprovalEngine(new InMemoryApprovalStore());
    const request = await engine.request({ action: "a.b", actor: "x", reason: "r" });
    await engine.decide(request.id, { decision: "rejected", decided_by: "h" });
    await expect(engine.decide(request.id, { decision: "approved", decided_by: "h" })).rejects.toThrow(ValidationError);
  });

  it("decide sobre id desconocido => NotFoundError", async () => {
    const engine = new ApprovalEngine(new InMemoryApprovalStore());
    await expect(engine.decide("no-existe", { decision: "approved", decided_by: "h" })).rejects.toThrow(NotFoundError);
  });

  it("wait() con timeout lanza approval_wait_timeout", async () => {
    const engine = new ApprovalEngine(new InMemoryApprovalStore());
    const request = await engine.request({ action: "a.b", actor: "x", reason: "r" });
    await expect(engine.wait(request.id, 30)).rejects.toMatchObject({ code: "approval_wait_timeout" });
  });

  it("expiración: pending vencida se marca expired", async () => {
    const engine = new ApprovalEngine(new InMemoryApprovalStore());
    const request = await engine.request({ action: "a.b", actor: "x", reason: "r", ttl_ms: 1 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const back = await engine.get(request.id);
    expect(back?.status).toBe("expired");
  });

  it("pending()/list() filtran por org y estado", async () => {
    const engine = new ApprovalEngine(new InMemoryApprovalStore());
    await engine.request({ action: "a", actor: "x", reason: "r", org_id: "org_a" });
    await engine.request({ action: "b", actor: "x", reason: "r", org_id: "org_b" });
    expect((await engine.pending("org_a")).length).toBe(1);
    expect((await engine.pending()).length).toBe(2);
  });

  it("health sondea request->decide de verdad", async () => {
    const engine = new ApprovalEngine(new InMemoryApprovalStore());
    const health = await engine.health();
    expect(health.healthy).toBe(true);
  });
});

describe("SQLiteApprovalStore (durable)", () => {
  it("save/get/list roundtrip + schema_version", async () => {
    const store = sqlite_store();
    const request = create_approval_request({ action: "a", actor: "x", reason: "r", org_id: "org_a" });
    await store.save(request);
    const back = await store.get(request.id);
    expect(back?.action).toBe("a");
    expect(back?.org_id).toBe("org_a");
    const pending = await store.list_by_status("pending", "org_a");
    expect(pending.length).toBe(1);
    request.status = "approved";
    await store.update(request);
    expect((await store.list_by_status("pending")).length).toBe(0);
    expect((await store.list_by_status("approved")).length).toBe(1);
  });

  it("segunda instancia sobre el mismo archivo lee lo persistido", async () => {
    const dir = make_temp_dir();
    const db_path = path.join(dir, "approvals.sqlite3");
    const store1 = new SQLiteApprovalStore(db_path);
    const request = create_approval_request({ action: "a", actor: "x", reason: "r" });
    await store1.save(request);
    const store2 = new SQLiteApprovalStore(db_path);
    expect(await store2.get(request.id)).not.toBeNull();
  });

  it("rechaza schema_version futura (invariante de versión)", async () => {
    const dir = make_temp_dir();
    const db_path = path.join(dir, "approvals.sqlite3");
    const store = new SQLiteApprovalStore(db_path);
    await store.close();
    // Simula una base escrita por una versión futura.
    const sqlite = (process as unknown as { getBuiltinModule?: (id: string) => any }).getBuiltinModule!("node:sqlite");
    const raw = new sqlite.DatabaseSync(db_path);
    raw.prepare("UPDATE approvals_meta SET value = ? WHERE key = 'schema_version'").run(String(APPROVAL_SCHEMA_VERSION + 1));
    raw.close();
    expect(() => new SQLiteApprovalStore(db_path)).toThrow(ValidationError);
  });

  it("evidence y escalación helpers", () => {
    const evidence = build_approval_evidence("input", { k: 1 });
    expect(evidence.kind).toBe("input");
    const policy = new EscalationPolicy({ escalate_to: "humano-oncall" });
    expect(policy.on_expire().escalated).toBe(true);
    expect(new EscalationPolicy().on_expire().escalated).toBe(false);
  });
});
