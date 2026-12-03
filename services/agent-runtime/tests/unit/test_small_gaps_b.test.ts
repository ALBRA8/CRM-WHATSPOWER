/**
 * Tests unitarios del lote "small gaps B" (W2-C).
 *
 * Espeja las aserciones aplicables de los tests Python:
 *   - tests/unit/test_security.py (PermissionRegistry DEFAULT-DENY)
 *   - tests/security/test_output_redaction.py + test_short_credential_redaction.py
 *   - tests/unit/test_evidence.py (contract / integrity / citation / store)
 *   - tests/unit/test_recovery.py (classifier / strategies / audit)
 *   - tests/security/test_provider_settings.py (settings_store)
 */

import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  Permission,
  PermissionRegistry,
  RbacRole,
  RbacRoleRegistry,
} from "../../src/albra_seed/security/permissions.ts";
import {
  RedactionError,
  assess_suspicion,
  redact_secrets,
} from "../../src/albra_seed/security/output_redaction.ts";
import { CitationGate } from "../../src/albra_seed/evidence/citation.ts";
import {
  EvidenceContract,
  EvidenceValidationError,
  create_evidence,
  type Evidence,
} from "../../src/albra_seed/evidence/contract.ts";
import { EvidenceIntegrity } from "../../src/albra_seed/evidence/integrity.ts";
import {
  InMemoryEvidenceStore,
  SQLiteEvidenceStore,
} from "../../src/albra_seed/evidence/store.ts";
import { ErrorClassifier } from "../../src/albra_seed/recovery/classifier.ts";
import {
  DEFAULT_STRATEGY_BY_CLASS,
  FallbackStrategy,
  GracefulDegradationStrategy,
  RecoveryResult,
  RestartComponentStrategy,
  RetryStrategy,
} from "../../src/albra_seed/recovery/strategies.ts";
import { RecoveryAudit } from "../../src/albra_seed/recovery/audit.ts";
import * as settings from "../../src/albra_seed/config/settings_store.ts";

// =====================================================================
// Helper: Error con nombre de tipo específico (espejo de los tipos Python)
// =====================================================================

function named_error(name: string, message: string): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}

// =====================================================================
// security/permissions — DEFAULT-DENY (test_role_grant_revoke_permission)
// =====================================================================

describe("PermissionRegistry (DEFAULT-DENY)", () => {
  it("grant/revoke/has con semántica DEFAULT-DENY y jerarquía", () => {
    const roles = new RbacRoleRegistry();
    const analyst = new RbacRole({
      role_id: "analyst",
      name: "Data Analyst",
      description: "Read-only data access",
    });
    roles.register(analyst);

    const perms = new PermissionRegistry(roles);
    const read_perm = new Permission({
      id: "tool.read.dataset",
      description: "Read dataset",
    });
    perms.register(read_perm);

    // DEFAULT-DENY: analyst no tiene nada aún.
    expect(perms.has("analyst", "tool.read.dataset")).toBe(false);

    // Conceder y verificar.
    perms.grant("analyst", read_perm);
    expect(perms.has("analyst", "tool.read.dataset")).toBe(true);

    // Jerárquico: conceder "tool.read" implica "tool.read.dataset".
    roles.register(new RbacRole({ role_id: "admin", name: "Admin" }));
    perms.register(new Permission({ id: "tool.read", description: "read anything" }));
    perms.grant("admin", "tool.read");
    expect(perms.has("admin", "tool.read.dataset")).toBe(true);
    expect(perms.has("admin", "tool.read.dataset.special")).toBe(true);

    // Revocar y verificar que vuelve el DEFAULT-DENY.
    expect(perms.revoke("analyst", "tool.read.dataset")).toBe(true);
    expect(perms.has("analyst", "tool.read.dataset")).toBe(false);

    // Revocar una concesión inexistente devuelve false.
    expect(perms.revoke("analyst", "tool.read.dataset")).toBe(false);

    // No se puede sobreescribir un rol de sistema.
    expect(() => roles.register(new RbacRole({ role_id: "anonymous", name: "x" }))).toThrow();
  });

  it("has_any: true si ALGUNO de los roles tiene el permiso", () => {
    const roles = new RbacRoleRegistry();
    roles.register(new RbacRole({ role_id: "a", name: "A" }));
    roles.register(new RbacRole({ role_id: "b", name: "B" }));
    const perms = new PermissionRegistry(roles);
    perms.grant("b", new Permission({ id: "tool.execute.http" }));
    expect(perms.has_any(["a", "b"], "tool.execute.http")).toBe(true);
    expect(perms.has_any(["a"], "tool.execute.http")).toBe(false);
  });

  it("no se puede conceder a un rol desconocido (explícito > implícito)", () => {
    const perms = new PermissionRegistry();
    expect(() => perms.grant("ghost", "tool.execute.http")).toThrow(
      "cannot grant to unknown role",
    );
  });

  it("un permiso peligros lleva is_dangerous y matches es jerárquico", () => {
    const dangerous = new Permission({
      id: "tool.execute.shell",
      is_dangerous: true,
      requires_audit: true,
    });
    expect(dangerous.matches("tool.execute.shell")).toBe(true);
    expect(dangerous.matches("tool.execute.shell.deep")).toBe(true);
    expect(dangerous.matches("tool.execute")).toBe(false);
    expect(dangerous.is_dangerous).toBe(true);
  });
});

// =====================================================================
// security/output_redaction (test_output_redaction + short credentials)
// =====================================================================

describe("output_redaction", () => {
  it.each([
    "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
    "sk-ant-abcdefghijklmnopqrstuvwxyz123456",
    "gsk_abcdefghijklmnopqrstuvwxyz1234567890",
    "password=super-secret-value-123",
    '"api_key":"json-secret-value-123456"',
    "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
    "xoxb-abcdefghijklmnopqrstuvwxyz012345",
    "AKIAIOSFODNN7EXAMPLE",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----",
  ])("elimina cada secreto detectado: %s", (secret) => {
    expect(assess_suspicion(secret).length).toBeGreaterThan(0);
    const redacted = redact_secrets(secret);
    expect(redacted).not.toContain("super-secret-value-123");
    expect(redacted).not.toBe(secret);
    expect(assess_suspicion(redacted)).toEqual([]);
  });

  it("asignaciones genéricas token=/secret= quedan redactadas", () => {
    for (const [raw, value] of [
      ["token=opaque-secret-value-123456", "opaque-secret-value-123456"],
      ['"secret":"opaque-secret-value-123456"', "opaque-secret-value-123456"],
    ] as const) {
      const redacted = redact_secrets(raw);
      expect(redacted).not.toContain(value);
      expect(redacted).toContain("[REDACTED_SECRET]");
      expect(assess_suspicion(redacted)).toEqual([]);
    }
  });

  it("credenciales JSON entrecomilladas: idempotente", () => {
    const raw = '{"api_key":"json-secret-value-123456"}';
    const redacted = redact_secrets(raw);
    expect(redacted).not.toContain("json-secret-value-123456");
    expect(redacted).toContain("[REDACTED_SECRET]");
    expect(redact_secrets(redacted)).toBe(redacted);
    expect(assess_suspicion(redacted)).toEqual([]);
  });

  it("asignaciones de credenciales CORTAS también se redactan", () => {
    for (const [raw, secret] of [
      ["token=x", "x"],
      ["password=abc", "abc"],
      ['{"api_key":"k1"}', "k1"],
      ["Authorization: abc", "abc"],
      ['{"nested":{"client_secret":"dev"}}', "dev"],
    ] as const) {
      expect(assess_suspicion(raw)).toContain("credential_assignment");
      const result = redact_secrets(raw);
      expect(result).not.toContain(secret);
      expect(result).toContain("[REDACTED_SECRET]");
      expect(assess_suspicion(result)).toEqual([]);
      expect(redact_secrets(result)).toBe(result);
    }
  });

  it("preserva texto seguro sin etiquetas de credencial", () => {
    const text = "The token count is 3 and password reset is available.";
    expect(redact_secrets(text)).toBe(text);
    expect(assess_suspicion("ordinary words")).toEqual([]);
    expect(redact_secrets("Hello, this is safe output.")).toBe(
      "Hello, this is safe output.",
    );
  });

  it("fail-closed con entrada no textual", () => {
    expect(() => redact_secrets(null as unknown as string)).toThrow(RedactionError);
    expect(() => redact_secrets(undefined as unknown as string)).toThrow(RedactionError);
    expect(() => redact_secrets(42 as unknown as string)).toThrow(RedactionError);
    expect(() => assess_suspicion(undefined as unknown as string)).toThrow(TypeError);
  });
});

// =====================================================================
// evidence/citation (test_citation_gate_refuses_without_evidence)
// =====================================================================

describe("CitationGate", () => {
  it("rechaza sin evidencia; cita al tenerla; marca no-verificado", () => {
    const gate = new CitationGate();
    gate.require_evidence("the sky is blue");
    gate.refuse("the sky is blue", "no supporting evidence");
    expect(gate.refused("the sky is blue")).toBe(true);
    expect(gate.has_citation_for("the sky is blue")).toBe(false);

    gate.cite("the sky is blue", "ev-1");
    expect(gate.has_citation_for("the sky is blue")).toBe(true);

    gate.mark_unverified("the earth is flat", "unsupported");
    expect(gate.unverified("the earth is flat")).toBe(true);

    gate.request_evidence("query: latest measurements");
    expect(gate.last()).not.toBeNull();
    expect(gate.last()?.action).toBe("request_evidence");
  });

  it("cite exige evidence_id no vacío; reset limpia el historial", () => {
    const gate = new CitationGate();
    expect(() => gate.cite("claim", "")).toThrow("cite requires a non-empty evidence_id");
    gate.cite("claim", "ev-42");
    expect(gate.history.length).toBe(1);
    gate.reset();
    expect(gate.history.length).toBe(0);
    expect(gate.has_citation_for("claim")).toBe(false);
  });

  it("refuse sin razón usa el default del Python", () => {
    const gate = new CitationGate();
    const d = gate.refuse("claim", "");
    expect(d.reason).toBe("refused without reason");
    const d2 = gate.mark_unverified("claim2");
    expect(d2.reason).toBe("no supporting evidence available");
  });
});

// =====================================================================
// evidence/contract (test_fact_requires_high_confidence +
//                     test_inference_never_promoted_to_fact)
// =====================================================================

describe("EvidenceContract", () => {
  const contract = new EvidenceContract();

  it("FACT con confidence < 0.9 falla", () => {
    const low_conf = create_evidence({
      source: "tool:x",
      source_type: "tool",
      evidence_type: "fact",
      confidence: 0.5,
    });
    expect(() => contract.validate(low_conf)).toThrow(EvidenceValidationError);
  });

  it("FACT con confidence >= 0.9 pero source_type malo falla", () => {
    const bad_source = create_evidence({
      source: "agent",
      source_type: "agent",
      evidence_type: "fact",
      confidence: 0.95,
    });
    expect(() => contract.validate(bad_source)).toThrow(/source_type/);
  });

  it("FACT con confidence >= 0.9 y source tool pasa", () => {
    const good = create_evidence({
      source: "tool:y",
      source_type: "tool",
      evidence_type: "fact",
      confidence: 0.95,
    });
    expect(contract.validate(good)).toBe(good);
  });

  it("validate JAMÁS auto-promueve; promote_to_fact sólo si cumple condiciones", () => {
    const inf = create_evidence({
      source: "agent",
      source_type: "verified_provider",
      evidence_type: "inference",
      confidence: 0.95,
    });
    expect(contract.validate(inf).evidence_type).toBe("inference");
    const promoted = contract.promote_to_fact(inf);
    expect(promoted.evidence_type).toBe("fact");

    const unk = create_evidence({
      source: "agent",
      source_type: "agent",
      evidence_type: "unknown",
      confidence: 0.99,
    });
    expect(() => contract.promote_to_fact(unk)).toThrow(
      /UNKNOWN evidence cannot be promoted/,
    );
  });

  it("confidence fuera de [0,1] falla; UNKNOWN de fábrica trae 0.0", () => {
    expect(() =>
      contract.validate(
        create_evidence({ source: "s", source_type: "tool", confidence: 1.5 }),
      ),
    ).toThrow(/confidence must be in/);
    const unk = contract.new_unknown({ source: "s" });
    expect(unk.evidence_type).toBe("unknown");
    expect(unk.confidence).toBe(0.0);
  });

  it("new_fact/new_inference con defaults del Python", () => {
    const fact = contract.new_fact({
      source: "tool:web",
      source_type: "tool",
      content: { q: 1 },
      evidence_ids: ["ev-1", "ev-2"],
    });
    expect(fact.evidence_type).toBe("fact");
    expect(fact.confidence).toBe(1.0);
    expect(fact.provenance).toEqual(["ev-1", "ev-2"]);

    const inf = contract.new_inference({ source: "agent" });
    expect(inf.evidence_type).toBe("inference");
    expect(inf.source_type).toBe("agent");
    expect(inf.confidence).toBe(0.5);
  });

  it("can_promote_to_fact no promueve en silencio nunca", () => {
    const ok = create_evidence({
      source: "tool",
      source_type: "tool",
      evidence_type: "inference",
      confidence: 0.95,
    });
    expect(contract.can_promote_to_fact(ok)).toBe(true);
    const no = create_evidence({
      source: "agent",
      source_type: "agent",
      evidence_type: "inference",
      confidence: 0.95,
    });
    expect(contract.can_promote_to_fact(no)).toBe(false);
  });
});

// =====================================================================
// evidence/integrity (test_evidence_integrity_detects_tampering)
// =====================================================================

describe("EvidenceIntegrity", () => {
  function make_evidence(): Evidence {
    return create_evidence({
      source: "tool:x",
      source_type: "tool",
      evidence_type: "fact",
      confidence: 0.95,
      content: "original",
    });
  }

  it("stamp/verify/detect_tampering", () => {
    const ev = make_evidence();
    EvidenceIntegrity.stamp(ev);
    expect(EvidenceIntegrity.verify(ev)).toBe(true);
    expect(EvidenceIntegrity.detect_tampering(ev)).toBe(false);

    ev.content = "tampered";
    expect(EvidenceIntegrity.verify(ev)).toBe(false);
    expect(EvidenceIntegrity.detect_tampering(ev)).toBe(true);

    expect(() => EvidenceIntegrity.assert_intact(ev)).toThrow(
      /evidence integrity violation/,
    );

    EvidenceIntegrity.stamp(ev);
    expect(EvidenceIntegrity.verify(ev)).toBe(true);
  });

  it("sin hash estampado => verify false", () => {
    const ev = make_evidence();
    expect(EvidenceIntegrity.verify(ev)).toBe(false);
    expect(EvidenceIntegrity.detect_tampering(ev)).toBe(true);
  });

  it("el hash es estable y detecta manipulación de provenance", () => {
    const ev = make_evidence();
    EvidenceIntegrity.stamp(ev);
    const h1 = ev.integrity_hash;
    EvidenceIntegrity.stamp(ev);
    expect(ev.integrity_hash).toBe(h1);
    ev.provenance = ["ev-otro"];
    expect(EvidenceIntegrity.verify(ev)).toBe(false);
    // provenance con otro ORDEN produce el mismo hash (se ordena).
    ev.provenance = ["b", "a"];
    EvidenceIntegrity.stamp(ev);
    const h2 = ev.integrity_hash;
    ev.provenance = ["a", "b"];
    EvidenceIntegrity.stamp(ev);
    expect(ev.integrity_hash).toBe(h2);
  });
});

// =====================================================================
// evidence/store (espejo del store.py: memoria + SQLite)
// =====================================================================

describe("EvidenceStore", () => {
  function make_evidence(execution_id: string | null = null): Evidence {
    return create_evidence({
      source: "tool:web_search",
      source_type: "tool",
      content: { query: "x", result: "y" },
      evidence_type: "fact",
      confidence: 0.95,
      execution_id,
    });
  }

  it("InMemoryEvidenceStore: register/get/list_all/find_by_execution/delete", async () => {
    const store = new InMemoryEvidenceStore();
    const ev = make_evidence("exec-1");
    const id = await store.register(ev);
    expect(id).toBe(ev.evidence_id);

    const fetched = await store.get(id);
    expect(fetched).not.toBeNull();
    expect(fetched?.source_type).toBe("tool");
    expect(fetched?.evidence_type).toBe("fact");

    expect((await store.list_all()).length).toBe(1);
    expect((await store.list_all({ limit: 0 })).length).toBe(0);
    expect((await store.find_by_execution("exec-1")).length).toBe(1);
    expect((await store.find_by_execution("nope")).length).toBe(0);

    expect(await store.delete(id)).toBe(true);
    expect(await store.get(id)).toBeNull();
    expect(await store.delete(id)).toBe(false);
  });

  it("SQLiteEvidenceStore: roundtrip completo en :memory:", async () => {
    const store = new SQLiteEvidenceStore(":memory:");
    const ev1 = make_evidence("exec-1");
    const ev2 = make_evidence("exec-2");
    EvidenceIntegrity.stamp(ev1);
    await store.register(ev1);
    await store.register(ev2);

    const got = await store.get(ev1.evidence_id);
    expect(got).not.toBeNull();
    expect(got?.integrity_hash).toBe(ev1.integrity_hash);
    expect(got?.evidence_type).toBe("fact");
    expect(EvidenceIntegrity.verify(got as Evidence)).toBe(true);

    expect((await store.list_all()).length).toBe(2);
    expect((await store.list_all({ limit: 1 })).length).toBe(1);
    expect((await store.find_by_execution("exec-1")).length).toBe(1);
    expect((await store.find_by_execution("exec-2")).length).toBe(1);

    expect(await store.delete(ev2.evidence_id)).toBe(true);
    expect(await store.get(ev2.evidence_id)).toBeNull();
    store.close();
  });
});

// =====================================================================
// recovery/classifier (test_recovery_manager_classifies_error)
// =====================================================================

describe("ErrorClassifier", () => {
  const clf = new ErrorClassifier();

  it("transient: timeout / connection", () => {
    expect(clf.classify(named_error("TimeoutError", "operation timed out"))).toBe("transient");
    expect(clf.classify(named_error("ConnectionError", "connection refused"))).toBe("transient");
  });

  it("security: permission denied / unauthorized", () => {
    expect(clf.classify(named_error("PermissionError", "permission denied"))).toBe("security");
    expect(clf.classify(named_error("RuntimeError", "unauthorized access"))).toBe("security");
  });

  it("resource: out of memory", () => {
    expect(clf.classify(named_error("MemoryError", "out of memory"))).toBe("resource");
  });

  it("unknown: sin patrón reconocible", () => {
    expect(clf.classify(named_error("RuntimeError", "something weird"))).toBe("unknown");
  });

  it("el contexto sólo ESTRECHA hacia security/resource", () => {
    // UNKNOWN se estrecha a SECURITY con contexto de acceso denegado.
    expect(
      clf.classify_with_context(named_error("RuntimeError", "something weird"), {
        component: "access_denied_handler",
      }),
    ).toBe("security");
    // UNKNOWN se estrecha a RESOURCE con contexto de disco lleno.
    expect(
      clf.classify_with_context(named_error("RuntimeError", "something weird"), {
        action: "no space left on device",
      }),
    ).toBe("resource");
    // TRANSIENT no se estrecha a nada más si no hay patrón de contexto.
    expect(
      clf.classify_with_context(named_error("TimeoutError", "timed out"), {
        component: "normal_component",
      }),
    ).toBe("transient");
  });
});

// =====================================================================
// recovery/strategies (test_retry_strategy_* / fallback / restart / degrade)
// =====================================================================

describe("Recovery strategies", () => {
  it("RetryStrategy re-invoca el callable hasta max_attempts", async () => {
    const calls = { n: 0 };
    const flaky = async (): Promise<string> => {
      calls.n += 1;
      if (calls.n < 3) throw named_error("ConnectionError", "connection reset");
      return "ok";
    };
    const strategy = new RetryStrategy({ max_attempts: 5, base_delay_seconds: 0.001 });
    const result = (await strategy.execute(flaky, named_error("ConnectionError", "initial"))) as string;
    expect(result).toBe("ok");
    expect(calls.n).toBe(3);
  });

  it("RetryStrategy lanza la última excepción al agotar max_attempts", async () => {
    const calls = { n: 0 };
    const always_fail = async (): Promise<string> => {
      calls.n += 1;
      throw named_error("ConnectionError", "always fails");
    };
    const strategy = new RetryStrategy({ max_attempts: 2, base_delay_seconds: 0.001 });
    await expect(
      strategy.execute(always_fail, named_error("ConnectionError", "initial")),
    ).rejects.toThrow("always fails");
    // Dos intentos dentro de la estrategia (la llamada inicial ya falló antes).
    expect(calls.n).toBe(2);
  });

  it("max_attempts < 1 se rechaza", () => {
    expect(() => new RetryStrategy({ max_attempts: 0 })).toThrow(/max_attempts/);
  });

  it("FallbackStrategy invoca el fallback y devuelve su resultado", async () => {
    const fallback = async (): Promise<string> => "fallback_value";
    const primary = async (): Promise<string> => {
      throw named_error("ValueError", "nope");
    };
    const strategy = new FallbackStrategy(fallback);
    const result = (await strategy.execute(primary, named_error("ValueError", "nope"))) as string;
    expect(result).toBe("fallback_value");
    expect(strategy.name).toBe("fallback");
  });

  it("RestartComponentStrategy llama el hook y reintenta la fn", async () => {
    const restarted = { called: false, component: "" };
    const restart_hook = async (component: string): Promise<void> => {
      restarted.called = true;
      restarted.component = component;
    };
    const fn = async (): Promise<string> => "recovered";
    const strategy = new RestartComponentStrategy(restart_hook);
    const result = (await strategy.execute(fn, named_error("RuntimeError", "init"), {
      component: "my_component",
    })) as string;
    expect(result).toBe("recovered");
    expect(restarted.called).toBe(true);
    expect(restarted.component).toBe("my_component");
    expect(strategy.name).toBe("restart_component");
  });

  it("RestartComponentStrategy exige nombre de componente", async () => {
    const strategy = new RestartComponentStrategy(async () => undefined);
    await expect(strategy.execute(async () => "x", new Error("e"))).rejects.toThrow(
      /requires a component name/,
    );
  });

  it("GracefulDegradationStrategy devuelve el default sin re-invocar fn", async () => {
    const fn = async (): Promise<string> => {
      throw new Error("should not be called");
    };
    const strategy = new GracefulDegradationStrategy("degraded_default");
    const result = (await strategy.execute(fn, named_error("RuntimeError", "x"))) as string;
    expect(result).toBe("degraded_default");
    expect(strategy.name).toBe("graceful_degradation");
  });

  it("DEFAULT_STRATEGY_BY_CLASS: security/unknown JAMÁS auto-recuperan", () => {
    expect(DEFAULT_STRATEGY_BY_CLASS.transient).toBe("retry");
    expect(DEFAULT_STRATEGY_BY_CLASS.external).toBe("retry");
    expect(DEFAULT_STRATEGY_BY_CLASS.persistent).toBe("fallback");
    expect(DEFAULT_STRATEGY_BY_CLASS.resource).toBe("restart_component");
    expect(DEFAULT_STRATEGY_BY_CLASS.security).toBe("none");
    expect(DEFAULT_STRATEGY_BY_CLASS.unknown).toBe("none");
  });

  it("RecoveryResult.to_dict expone introspección", () => {
    const r = new RecoveryResult();
    expect(r.to_dict()).toEqual({
      applied_strategy: "",
      success: true,
      attempts: 0,
      error: null,
    });
    const r2 = new RecoveryResult({
      applied_strategy: "retry",
      success: false,
      attempts: 3,
      error: "boom",
    });
    expect(r2.to_dict()).toEqual({
      applied_strategy: "retry",
      success: false,
      attempts: 3,
      error: "boom",
    });
  });
});

// =====================================================================
// recovery/audit (test_recovery_audit_*)
// =====================================================================

describe("RecoveryAudit", () => {
  it("record escribe en AMBOS logs (normal + tamper-evident)", () => {
    const audit = new RecoveryAudit();
    audit.record({
      component: "my_component",
      action: "component.invoke.recovered",
      error_class: "transient",
      strategy: "retry",
      success: true,
      attempts: 3,
    });
    const counts = audit.count();
    expect(counts.normal).toBe(1);
    expect(counts.tamper_evident).toBe(1);
    // La cadena tamper-evident verifica intacta.
    expect(audit.verify_integrity()).toBe(true);

    // La entrada normal contiene los metadatos de recuperación.
    const entries = audit.normal_log.entries;
    expect(entries.length).toBe(1);
    const e = entries[0]!;
    const details = e.details ?? {};
    expect(e.action).toBe("component.invoke.recovered");
    expect(details["component"]).toBe("my_component");
    expect(details["strategy"]).toBe("retry");
    expect(details["success"]).toBe(true);
    expect(details["attempts"]).toBe(3);
    expect(details["error_class"]).toBe("transient");
  });

  it("la manipulación de un registro rompe la cadena", () => {
    const audit = new RecoveryAudit();
    audit.record({
      component: "c1",
      action: "a1",
      error_class: "transient",
      strategy: "retry",
      success: true,
    });
    audit.record({
      component: "c2",
      action: "a2",
      error_class: "external",
      strategy: "retry",
      success: true,
    });
    expect(audit.verify_integrity()).toBe(true);

    // Manipular el primer registro TE.
    const te_entries = audit.tamper_evident_log.entries;
    (te_entries[0]!.content as Record<string, unknown>)["action"] = "TAMPERED";
    expect(audit.verify_integrity()).toBe(false);
  });
});

// =====================================================================
// config/settings_store (tests/security/test_provider_settings.py)
// =====================================================================

describe("SettingsStore (config de proveedores, cifrado en reposo)", () => {
  let tmp_dir: string;
  let db_path: string;
  let prev_key: string | undefined;
  let prev_db: string | undefined;

  /** Clave en el formato Fernet: 32 bytes en base64 URL-safe. */
  const generate_key = () => randomBytes(32).toString("base64url");

  beforeEach(() => {
    tmp_dir = mkdtempSync(path.join(os.tmpdir(), "settings-test-"));
    db_path = path.join(tmp_dir, "test_provider_config.db");
    prev_key = process.env.SETTINGS_ENCRYPTION_KEY;
    prev_db = process.env.ALBRA_PROVIDER_CONFIG_DB;
    process.env.SETTINGS_ENCRYPTION_KEY = generate_key();
    process.env.ALBRA_PROVIDER_CONFIG_DB = db_path;
  });

  afterEach(() => {
    // Restaurar el entorno exactamente como estaba.
    if (prev_key === undefined) delete process.env.SETTINGS_ENCRYPTION_KEY;
    else process.env.SETTINGS_ENCRYPTION_KEY = prev_key;
    if (prev_db === undefined) delete process.env.ALBRA_PROVIDER_CONFIG_DB;
    else process.env.ALBRA_PROVIDER_CONFIG_DB = prev_db;
    rmSync(tmp_dir, { recursive: true, force: true });
  });

  it("config por defecto: mock sin api_key", () => {
    const cfg = settings.get_config();
    expect(cfg["provider"]).toBe("mock");
    expect(cfg["api_key_set"]).toBe(false);
    expect(cfg["last_test_at"]).toBeNull();
  });

  it("save + load de la config no sensible", () => {
    settings.save_config({
      provider: "nvidia",
      base_url: "https://integrate.api.nvidia.com/v1",
      model: "z-ai/glm-5.3",
      temperature: 0.7,
      top_p: 0.9,
      max_tokens: 2048,
      timeout: 30.0,
      stream: true,
    });
    const cfg = settings.get_config();
    expect(cfg["provider"]).toBe("nvidia");
    expect(cfg["base_url"]).toBe("https://integrate.api.nvidia.com/v1");
    expect(cfg["model"]).toBe("z-ai/glm-5.3");
    expect(cfg["temperature"]).toBe(0.7);
    expect(cfg["top_p"]).toBe(0.9);
    expect(cfg["max_tokens"]).toBe(2048);
    expect(cfg["timeout"]).toBe(30.0);
    expect(cfg["stream"]).toBe(true);
    expect(cfg["api_key_set"]).toBe(false);
  });

  it("save_api_key + read_back (cifrada en reposo, en claro jamás)", () => {
    settings.save_api_key("nvapi-test-secret-key-1234567890");
    expect(settings.get_api_key()).toBe("nvapi-test-secret-key-1234567890");

    // En reposo: el token cifrado NO contiene el plaintext.
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const conn = new DatabaseSync(db_path);
    const row = conn
      .prepare("SELECT api_key_encrypted FROM provider_config WHERE id = 1")
      .get() as { api_key_encrypted: string | null };
    conn.close();
    expect(row.api_key_encrypted).not.toBeNull();
    expect(row.api_key_encrypted!).not.toContain("nvapi-test-secret-key");
    expect(row.api_key_encrypted!.startsWith("v1:")).toBe(true);
  });

  it("get_config JAMÁS devuelve la API key — sólo api_key_set", () => {
    settings.save_api_key("nvapi-test-secret-key-1234567890");
    const cfg = settings.get_config();
    expect("api_key" in cfg).toBe(false);
    expect(cfg["api_key_set"]).toBe(true);
  });

  it("la API key se preserva al actualizar la config sin nueva clave", () => {
    settings.save_config({
      provider: "nvidia",
      base_url: "https://integrate.api.nvidia.com/v1",
      model: "z-ai/glm-5.3",
    });
    settings.save_api_key("nvapi-original-key-1234567890");

    settings.save_config({
      provider: "nvidia",
      base_url: "https://integrate.api.nvidia.com/v1",
      model: "z-ai/glm-5.4",
    });
    const cfg = settings.get_config();
    expect(cfg["model"]).toBe("z-ai/glm-5.4");
    expect(cfg["api_key_set"]).toBe(true);
    expect(settings.get_api_key()).toBe("nvapi-original-key-1234567890");
  });

  it("clear_api_key elimina la clave y preserva la config", () => {
    settings.save_config({
      provider: "nvidia",
      base_url: "https://integrate.api.nvidia.com/v1",
      model: "z-ai/glm-5.3",
    });
    settings.save_api_key("nvapi-test-key");
    settings.clear_api_key();
    expect(settings.get_api_key()).toBeNull();
    const cfg = settings.get_config();
    expect(cfg["api_key_set"]).toBe(false);
    expect(cfg["provider"]).toBe("nvidia");
  });

  it("reset_to_defaults vuelve a mock y limpia la clave", () => {
    settings.save_config({
      provider: "nvidia",
      base_url: "https://integrate.api.nvidia.com/v1",
      model: "y",
    });
    settings.save_api_key("nvapi-test-key");
    settings.reset_to_defaults();
    const cfg = settings.get_config();
    expect(cfg["provider"]).toBe("mock");
    expect(cfg["api_key_set"]).toBe(false);
  });

  it("record_test_result registra ok/fail", () => {
    settings.record_test_result(true);
    let cfg = settings.get_config();
    expect(cfg["last_test_ok"]).toBe(true);
    expect(cfg["last_test_at"]).not.toBeNull();

    settings.record_test_result(false);
    cfg = settings.get_config();
    expect(cfg["last_test_ok"]).toBe(false);
  });

  it("sin SETTINGS_ENCRYPTION_KEY => fail-closed (save lanza, get devuelve null)", () => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    expect(() => settings.save_api_key("nvapi-test-key")).toThrow(
      settings.SettingsEncryptionError,
    );
    expect(settings.get_api_key()).toBeNull();
  });

  it("clave con formato inválido => SettingsEncryptionError", () => {
    process.env.SETTINGS_ENCRYPTION_KEY = "do-not-reflect-this-encryption-key";
    expect(() => settings.save_api_key("nvapi-test-key")).toThrow(
      /Invalid SETTINGS_ENCRYPTION_KEY/,
    );
  });

  it("una clave equivocada NO descifra tokens de otra clave", () => {
    settings.save_api_key("secreto-original");
    process.env.SETTINGS_ENCRYPTION_KEY = generate_key();
    expect(settings.get_api_key()).toBeNull();
  });

  it("proveedor inválido se rechaza", () => {
    expect(() => settings.save_config({ provider: "invalid", base_url: "x", model: "y" })).toThrow(
      /Unknown provider/,
    );
  });

  it("temperature fuera de rango se rechaza", () => {
    expect(() =>
      settings.save_config({
        provider: "nvidia",
        base_url: "https://integrate.api.nvidia.com/v1",
        model: "y",
        temperature: 5.0,
      }),
    ).toThrow(/temperature/);
  });

  it.each([
    "http://integrate.api.nvidia.com/v1",
    "https://127.0.0.1/v1",
    "https://localhost/v1",
    "https://169.254.169.254/latest-meta-data",
    "https://example.com/v1",
    "https://integrate.api.nvidia.com.evil.example/v1",
    "https://user:pass@integrate.api.nvidia.com/v1",
    "https://integrate.api.nvidia.com:8443/v1",
    "https://integrate.api.nvidia.com/v1?next=http://127.0.0.1",
  ])("base_url no confiable se rechaza (SSRF): %s", (base_url) => {
    expect(() =>
      settings.save_config({ provider: "nvidia", base_url, model: "test-model" }),
    ).toThrow(/base_url/);
  });

  it("el archivo de base queda con modo 0600 en POSIX", () => {
    settings.save_config({ provider: "mock", base_url: "", model: "" });
    if (process.platform !== "win32") {
      const mode = statSync(db_path).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it("ruta symlink de la base se rechaza ANTES de abrir SQLite", () => {
    const real_db = path.join(tmp_dir, "real.db");
    const link_db = path.join(tmp_dir, "symlink.db");
    try {
      symlinkSync(real_db, link_db);
    } catch (err) {
      // Windows sin privilegio de symlink (EPERM): el guard de producción no
      // se debilita, la validación de symlinks se ejercita donde es nativa.
      if (process.platform === "win32" && (err as NodeJS.ErrnoException).code === "EPERM") {
        return;
      }
      throw err;
    }
    process.env.ALBRA_PROVIDER_CONFIG_DB = link_db;
    // save_api_key no traga errores (a diferencia de get_config).
    expect(() => settings.save_api_key("nvapi-test-key")).toThrow(
      /must not be a symlink/,
    );
  });

  it("get_config degrada a defaults si la base es ilegible", () => {
    // El "directorio padre" es en realidad un archivo => _ensure_db falla y
    // get_config debe devolver los defaults sin lanzar (espejo del Python).
    const file = path.join(tmp_dir, "file.txt");
    writeFileSync(file, "not a dir");
    process.env.ALBRA_PROVIDER_CONFIG_DB = path.join(file, "config.db");
    const cfg = settings.get_config();
    expect(cfg["provider"]).toBe("mock");
    expect(cfg["api_key_set"]).toBe(false);
    expect(cfg["last_test_at"]).toBeNull();
  });

  it("defaults exportados idénticos al Python", () => {
    expect(settings.DEFAULT_CONFIG["provider"]).toBe("mock");
    expect(settings.DEFAULT_CONFIG["temperature"]).toBe(0.5);
    expect(settings.DEFAULT_CONFIG["max_tokens"]).toBe(1024);
    expect(settings.NVIDIA_DEFAULTS["provider"]).toBe("nvidia");
    expect(settings.NVIDIA_DEFAULTS["base_url"]).toBe("https://integrate.api.nvidia.com/v1");
    expect(settings.NVIDIA_DEFAULTS["model"]).toBe("z-ai/glm-5.3");
  });
});
