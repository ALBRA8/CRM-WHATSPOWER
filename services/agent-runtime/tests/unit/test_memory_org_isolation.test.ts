import { describe, expect, it } from "vitest";

import { SQLiteMemoryStore } from "../../src/albra_seed/memory/sqlite_store.ts";
import { MemoryIsolator } from "../../src/albra_seed/memory/isolator.ts";
import { MemoryRetriever } from "../../src/albra_seed/memory/retriever.ts";
import { MemoryManager } from "../../src/albra_seed/memory/manager.ts";
import { PermissionDeniedError } from "../../src/albra_seed/core/errors.ts";
import { make_temp_dir } from "../helpers.ts";
import path from "node:path";

async function fresh_store(): Promise<SQLiteMemoryStore> {
  return new SQLiteMemoryStore(path.join(make_temp_dir(), "memory.sqlite3"));
}

describe("MemoryIsolator (D-014 + clave T9)", () => {
  it("identidad org:<X> con org_id distinto => PermissionDeniedError", () => {
    expect(() => MemoryIsolator.validate_identity("org_a", "org:org_b")).toThrow(PermissionDeniedError);
    expect(() => MemoryIsolator.validate_identity("org_a", "org:org_a")).not.toThrow();
    expect(() => MemoryIsolator.validate_identity("org_a", "agente-libre")).not.toThrow();
  });

  it("la clave de aislamiento pone org_id PRIMERO", () => {
    const key = MemoryIsolator.isolation_key({
      org_id: "org_a", agent_id: "agent", domain: "dominio", user_id: "u", context_id: "c",
    });
    expect(JSON.parse(key)[0]).toBe("org_a");
    expect(JSON.parse(key)).toEqual(["org_a", "agent", "dominio", "u", "c"]);
  });
});

describe("SQLiteMemoryStore — aislamiento org (T9)", () => {
  it("cross-org recall devuelve 0 filas", async () => {
    const store = await fresh_store();
    await store.write({
      id: "r1", org_id: "org_a", agent_id: "agent", domain: "dominio", user_id: "u",
      context_id: "c", content: "secreto de org_a", metadata: {}, is_fact: false,
      confidence: 0.5, provenance: [], created_at: new Date().toISOString(),
    });
    const seen_by_b = await store.recall({ org_id: "org_b", text: "secreto" });
    expect(seen_by_b).toEqual([]);
    const seen_by_a = await store.recall({ org_id: "org_a", text: "secreto" });
    expect(seen_by_a.length).toBe(1);
  });

  it("cross-org read/delete por id => PermissionDeniedError", async () => {
    const store = await fresh_store();
    await store.write({
      id: "r1", org_id: "org_a", agent_id: "agent", domain: "dominio", user_id: "u",
      context_id: "c", content: "dato", metadata: {}, is_fact: false,
      confidence: 0.5, provenance: [], created_at: new Date().toISOString(),
    });
    await expect(store.read("r1", "org_b")).rejects.toThrow(PermissionDeniedError);
    await expect(store.delete("r1", "org_b")).rejects.toThrow(PermissionDeniedError);
    // La org dueña sí puede leer y borrar.
    expect(await store.read("r1", "org_a")).not.toBeNull();
    expect(await store.delete("r1", "org_a")).toBe(true);
  });

  it("invariante D-014: agent_id org:<X> rechaza org distinta vía MemoryManager", async () => {
    const store = await fresh_store();
    const manager = new MemoryManager(store);
    await expect(
      manager.write({
        org_id: "org_b",
        agent_id: "org:org_a",
        domain: "dominio",
        user_id: "u",
        context_id: "c",
        content: "intento de fuga",
      }),
    ).rejects.toThrow(PermissionDeniedError);
  });

  it("write/read idéntico con store durable", async () => {
    const store = await fresh_store();
    const manager = new MemoryManager(store);
    const record = await manager.write({
      org_id: "org_a",
      agent_id: "agent",
      domain: "dominio",
      user_id: "u",
      context_id: "c",
      content: "contenido",
      metadata: { k: "v" },
    });
    const back = await manager.read(record.id, "org_a");
    expect(back?.content).toBe("contenido");
    expect(back?.metadata).toEqual({ k: "v" });
  });

  it("clear_domain es org-scoped", async () => {
    const store = await fresh_store();
    const manager = new MemoryManager(store);
    for (const org of ["org_a", "org_b"]) {
      await manager.write({ org_id: org, agent_id: "a", domain: "session", user_id: "u", context_id: "c", content: `x-${org}` });
    }
    const removed = await manager.clear_context("org_a", "session");
    expect(removed).toBe(1);
    expect(await manager.count("org_a")).toBe(0);
    expect(await manager.count("org_b")).toBe(1);
  });
});

describe("SQLiteMemoryStore — migración aditiva legacy", () => {
  it("tabla legacy sin org_id recibe la columna y no pierde datos", async () => {
    const dir = make_temp_dir();
    const db_path = path.join(dir, "legacy.sqlite3");
    const sqlite = (process as unknown as { getBuiltinModule?: (id: string) => any }).getBuiltinModule!("node:sqlite");
    const legacy = new sqlite.DatabaseSync(db_path);
    legacy.exec(`CREATE TABLE memory_records (
      id TEXT PRIMARY KEY, agent_id TEXT, domain TEXT, user_id TEXT, context_id TEXT,
      content TEXT, metadata TEXT, is_fact INTEGER, confidence REAL, provenance TEXT, created_at TEXT
    );`);
    legacy.prepare(`INSERT INTO memory_records (id, agent_id, domain, user_id, context_id, content, metadata, is_fact, confidence, provenance, created_at)
      VALUES ('legacy1', 'old-agent', 'd', 'u', 'c', 'dato-legacy', '{}', 0, 0.5, '[]', '2020-01-01')`).run();
    legacy.close();

    // Abrir el store moderno debe migrar sin perder el registro legacy.
    const store = new SQLiteMemoryStore(db_path);
    const legacy_record = await store.read("legacy1", "");
    expect(legacy_record?.content).toBe("dato-legacy");
    expect(legacy_record?.org_id).toBe("");
    // El registro legacy vive en el bucket "", nunca mezclado con orgs.
    expect(await store.recall({ org_id: "org_a" })).toEqual([]);
    await store.close();
  });
});

describe("MemoryRetriever — límites y redacción", () => {
  it("cap de resultados y redacción de metadata sensible", async () => {
    const store = new SQLiteMemoryStore(path.join(make_temp_dir(), "memory.sqlite3"));
    const manager = new MemoryManager(store);
    for (let i = 0; i < 60; i++) {
      await manager.write({ org_id: "org_a", agent_id: "a", domain: "d", user_id: "u", context_id: "c", content: `item ${i}` });
    }
    const retriever = new MemoryRetriever(manager);
    const results = await retriever.retrieve({ org_id: "org_a", limit: 100 });
    expect(results.length).toBeLessThanOrEqual(50);
    // Escribe un registro con metadata con api_key y verifica redacción.
    await manager.write({ org_id: "org_a", agent_id: "a", domain: "d", user_id: "u", context_id: "c", content: "con secreto", metadata: { api_key: "secreto-123" } });
    const with_secret = await retriever.retrieve({ org_id: "org_a", text: "con secreto" });
    expect((with_secret[0]?.metadata as Record<string, unknown>)["api_key"]).toBe("[REDACTED]");
  });
});
