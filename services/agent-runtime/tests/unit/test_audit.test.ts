import { describe, expect, it } from "vitest";

import { AuditLog } from "../../src/albra_seed/audit/normal.ts";
import { TamperEvidentAuditLog, compute_content_hash } from "../../src/albra_seed/audit/tamper_evident.ts";
import { ChainVerifier } from "../../src/albra_seed/audit/verifier.ts";

describe("AuditLog (normal, append-only)", () => {
  it("append + list con filtros", () => {
    const audit = new AuditLog();
    audit.append({ actor: "a", action: "x", resource: "r", outcome: "allow", org_id: "org_a" });
    audit.append({ actor: "b", action: "y", resource: "r", outcome: "deny", org_id: "org_b" });
    expect(audit.entries.length).toBe(2);
    expect(audit.list({ org_id: "org_a" }).length).toBe(1);
    expect(audit.list({ outcome: "deny" })[0]?.action).toBe("y");
    expect(audit.list({ limit: 1 }).length).toBe(1); // más recientes primero
  });

  it("cada entrada tiene id y timestamp", () => {
    const audit = new AuditLog();
    const entry = audit.append({ actor: "a", action: "x", resource: "r" });
    expect(entry.id).toBeTruthy();
    expect(new Date(entry.ts).toString()).not.toBe("Invalid Date");
  });
});

describe("TamperEvidentAuditLog (cadena hash)", () => {
  it("encadena prev_hash + content_hash", () => {
    const chain = new TamperEvidentAuditLog();
    const e1 = chain.append({ event: "uno" });
    const e2 = chain.append({ event: "dos" });
    expect(e1.seq).toBe(1);
    expect(e1.prev_hash).toBe("0".repeat(64));
    expect(e2.prev_hash).toBe(e1.content_hash);
    expect(e2.content_hash).toEqual(
      compute_content_hash({ seq: 2, ts: e2.ts, content: { event: "dos" }, prev_hash: e1.content_hash }),
    );
  });

  it("ChainVerifier: cadena válida", () => {
    const chain = new TamperEvidentAuditLog();
    chain.append({ event: "uno" });
    chain.append({ event: "dos" });
    chain.append({ event: "tres" });
    expect(ChainVerifier.verify_chain(chain.entries)).toEqual({ valid: true, broken_at: null });
  });

  it("mutación retroactiva ROMPE la cadena en el eslabón correcto", () => {
    const chain = new TamperEvidentAuditLog();
    chain.append({ event: "uno" });
    chain.append({ event: "dos" });
    chain.append({ event: "tres" });
    // Atacante edita el contenido del primer eslabón.
    (chain.entries[0]!.content as Record<string, unknown>)["event"] = "FALSIFICADO";
    const result = ChainVerifier.verify_chain(chain.entries);
    expect(result.valid).toBe(false);
    expect(result.broken_at).toBe(1);
    expect(result.expected_hash).toBeTruthy();
    expect(result.actual_hash).toBeTruthy();
  });

  it("prev_hash alterado también se detecta", () => {
    const chain = new TamperEvidentAuditLog();
    chain.append({ a: 1 });
    chain.append({ a: 2 });
    chain.entries[1]!.prev_hash = "f".repeat(64);
    const result = ChainVerifier.verify_chain(chain.entries);
    expect(result.valid).toBe(false);
    expect(result.broken_at).toBe(2);
  });
});
