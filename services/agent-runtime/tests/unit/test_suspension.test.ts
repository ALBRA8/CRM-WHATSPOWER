import { describe, expect, it } from "vitest";
import path from "node:path";

import {
  SuspendedExecutionCoordinator,
  SuspendedExecutionError,
  canonical_arguments_sha256,
} from "../../src/albra_seed/approvals/suspension.ts";
import {
  SQLiteSuspendedExecutionCoordinator,
  HITL_SUSPENDED_SCHEMA_VERSION,
} from "../../src/albra_seed/approvals/suspended_sqlite_store.ts";
import { ValidationError } from "../../src/albra_seed/core/errors.ts";
import { make_temp_dir } from "../helpers.ts";

const BINDING = {
  execution_id: "exec-1",
  correlation_id: "corr-1",
  tool_call_id: "call-1",
  tool_name: "t.enviar",
  principal_id: "agente",
};

function register_args() {
  return { destinatario: "x", asunto: "hola" };
}

describe("canonical_arguments_sha256", () => {
  it("independiente del orden de claves", () => {
    const a = canonical_arguments_sha256({ a: 1, b: { c: 2, d: 3 } });
    const b = canonical_arguments_sha256({ b: { d: 3, c: 2 }, a: 1 });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("JSON estricto: rechaza NaN / Infinity", () => {
    expect(() => canonical_arguments_sha256({ x: Number.NaN })).toThrow(ValidationError);
    expect(() => canonical_arguments_sha256({ x: Number.POSITIVE_INFINITY })).toThrow(ValidationError);
  });

  it("argumentos distintos -> digests distintos", () => {
    expect(canonical_arguments_sha256({ a: 1 })).not.toBe(canonical_arguments_sha256({ a: 2 }));
  });
});

describe("SuspendedExecutionCoordinator (process-local)", () => {
  it("register/get + duplicado rechazado", () => {
    const coordinator = new SuspendedExecutionCoordinator();
    const record = coordinator.register({
      ...BINDING,
      approval_id: "appr-1",
      arguments: register_args(),
      deadline: new Date(Date.now() + 60_000),
    });
    expect(record.state).toBe("awaiting_approval");
    expect(record.arguments_sha256).toBe(canonical_arguments_sha256(register_args()));
    expect(coordinator.get("appr-1")?.approval_id).toBe("appr-1");
    expect(() =>
      coordinator.register({
        ...BINDING,
        approval_id: "appr-1",
        arguments: register_args(),
        deadline: new Date(Date.now() + 60_000),
      }),
    ).toThrow(SuspendedExecutionError);
  });

  it("register rechaza bindings vacíos y deadlines inválidos", () => {
    const coordinator = new SuspendedExecutionCoordinator();
    expect(() =>
      coordinator.register({
        ...BINDING,
        tool_name: "",
        approval_id: "a",
        arguments: {},
        deadline: new Date(),
      }),
    ).toThrow(SuspendedExecutionError);
    expect(() =>
      coordinator.register({
        ...BINDING,
        approval_id: "a",
        arguments: {},
        deadline: new Date("fecha-invalida"),
      }),
    ).toThrow(SuspendedExecutionError);
  });

  it("decide exige principal autenticado + autorización", () => {
    const coordinator = new SuspendedExecutionCoordinator();
    coordinator.register({
      ...BINDING,
      approval_id: "appr-2",
      arguments: register_args(),
      deadline: new Date(Date.now() + 60_000),
    });
    expect(() =>
      coordinator.decide("appr-2", { decision: "approve", authenticated_principal_id: "h", authorized: false }),
    ).toThrow(SuspendedExecutionError);
    expect(() =>
      coordinator.decide("appr-2", { decision: "approve", authenticated_principal_id: null, authorized: true }),
    ).toThrow(SuspendedExecutionError);
    expect(() =>
      coordinator.decide("appr-2", { decision: "quizas", authenticated_principal_id: "h", authorized: true }),
    ).toThrow(SuspendedExecutionError);
  });

  it("decide approve/reject con idempotencia; decisión tardía no re-decide", () => {
    const coordinator = new SuspendedExecutionCoordinator();
    coordinator.register({
      ...BINDING,
      approval_id: "appr-3",
      arguments: register_args(),
      deadline: new Date(Date.now() + 60_000),
    });
    const approved = coordinator.decide("appr-3", {
      decision: "approve",
      authenticated_principal_id: "humano-1",
      authorized: true,
    });
    expect(approved.state).toBe("approved");
    expect(approved.decided_by).toBe("humano-1");
    expect(approved.decision_reason).toBe("");
    // ya terminal: re-decidir devuelve el registro sin cambiarlo
    const again = coordinator.decide("appr-3", {
      decision: "reject",
      authenticated_principal_id: "humano-2",
      authorized: true,
      reason: "cambio de opinión",
    });
    expect(again.state).toBe("approved");
    expect(again.decided_by).toBe("humano-1");
  });

  it("decide con deadline vencido -> expired", () => {
    const coordinator = new SuspendedExecutionCoordinator();
    coordinator.register({
      ...BINDING,
      approval_id: "appr-4",
      arguments: register_args(),
      deadline: new Date(Date.now() - 1_000),
    });
    const expired = coordinator.decide("appr-4", {
      decision: "approve",
      authenticated_principal_id: "h",
      authorized: true,
    });
    expect(expired.state).toBe("expired");
  });

  it("claim_resume: binding estricto, claim único y deadline", () => {
    const coordinator = new SuspendedExecutionCoordinator();
    coordinator.register({
      ...BINDING,
      approval_id: "appr-5",
      arguments: register_args(),
      deadline: new Date(Date.now() + 60_000),
    });
    // no aprobado aún
    expect(() =>
      coordinator.claim_resume("appr-5", { ...BINDING, arguments: register_args() }),
    ).toThrow(SuspendedExecutionError);
    coordinator.decide("appr-5", { decision: "approve", authenticated_principal_id: "h", authorized: true });
    // binding distinto -> rechazado
    expect(() =>
      coordinator.claim_resume("appr-5", { ...BINDING, arguments: { otros: "args" } }),
    ).toThrow(SuspendedExecutionError);
    expect(() =>
      coordinator.claim_resume("appr-5", { ...BINDING, tool_call_id: "call-otro", arguments: register_args() }),
    ).toThrow(SuspendedExecutionError);
    // claim correcto una vez
    const claimed = coordinator.claim_resume("appr-5", { ...BINDING, arguments: register_args() });
    expect(claimed.state).toBe("claimed");
    // segundo claim imposible
    expect(() =>
      coordinator.claim_resume("appr-5", { ...BINDING, arguments: register_args() }),
    ).toThrow(SuspendedExecutionError);
  });

  it("claim_resume con deadline vencido marca expired y falla", () => {
    const coordinator = new SuspendedExecutionCoordinator();
    coordinator.register({
      ...BINDING,
      approval_id: "appr-6",
      arguments: register_args(),
      deadline: new Date(Date.now() + 60_000),
    });
    coordinator.decide("appr-6", { decision: "approve", authenticated_principal_id: "h", authorized: true });
    expect(() =>
      coordinator.claim_resume("appr-6", {
        ...BINDING,
        arguments: register_args(),
        now: new Date(Date.now() + 120_000),
      }),
    ).toThrow(SuspendedExecutionError);
    expect(coordinator.get("appr-6")?.state).toBe("expired");
  });
});

describe("SQLiteSuspendedExecutionCoordinator (durable multi-instancia)", () => {
  function new_coordinator(file?: string): SQLiteSuspendedExecutionCoordinator {
    return new SQLiteSuspendedExecutionCoordinator(
      file ?? path.join(make_temp_dir(), "hitl-suspended.sqlite3"),
    );
  }

  it(":memory: está prohibido (durable requiere archivo)", () => {
    expect(() => new SQLiteSuspendedExecutionCoordinator(":memory:")).toThrow(
      SuspendedExecutionError,
    );
  });

  it("register/decide/list_pending/claim roundtrip completo", () => {
    const store = new_coordinator();
    store.register({
      ...BINDING,
      approval_id: "appr-s1",
      arguments: register_args(),
      deadline: new Date(Date.now() + 60_000),
    });
    expect(store.list_pending().length).toBe(1);
    const decided = store.decide("appr-s1", {
      decision: "approve",
      authenticated_principal_id: "humano",
      authorized: true,
      reason: "",
    });
    expect(decided.state).toBe("approved");
    expect(store.list_pending().length).toBe(0);
    const claimed = store.claim_resume("appr-s1", { ...BINDING, arguments: register_args() });
    expect(claimed.state).toBe("claimed");
    store.close();
  });

  it("decide desconocido / autorización fallan cerrados", () => {
    const store = new_coordinator();
    expect(() =>
      store.decide("nadie", { decision: "approve", authenticated_principal_id: "h", authorized: true }),
    ).toThrow(SuspendedExecutionError);
    expect(() =>
      store.decide("nadie", { decision: "approve", authenticated_principal_id: "h", authorized: false }),
    ).toThrow(SuspendedExecutionError);
  });

  it("schema_version: la meta se crea y bloquea versiones futuras", () => {
    const file = path.join(make_temp_dir(), "hitl-version.sqlite3");
    const store = new SQLiteSuspendedExecutionCoordinator(file);
    expect(HITL_SUSPENDED_SCHEMA_VERSION).toBe(1);
    store.close();
    // Simular una base "del futuro" — el store debe fallar cerrado.
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as {
      DatabaseSync: new (p: string) => {
        exec(sql: string): void;
        prepare(sql: string): { run(...p: unknown[]): void; get(...p: unknown[]): unknown };
        close(): void;
      };
    };
    const future = new DatabaseSync(file);
    future.prepare("UPDATE hitl_meta SET value = ? WHERE key = 'schema_version'").run("99");
    future.close();
    expect(() => new SQLiteSuspendedExecutionCoordinator(file)).toThrow(
      SuspendedExecutionError,
    );
  });

  it("dos instancias sobre el mismo archivo: decisión de B la observa A (wait_for_decision)", async () => {
    const file = path.join(make_temp_dir(), "hitl-dos-instancias.sqlite3");
    const a = new_coordinator(file);
    const b = new_coordinator(file);
    a.register({
      ...BINDING,
      approval_id: "appr-x",
      arguments: register_args(),
      deadline: new Date(Date.now() + 60_000),
    });
    const wait_promise = a.wait_for_decision("appr-x", { timeout_ms: 3000, poll_interval_ms: 20 });
    // "otro worker" decide por la segunda conexión
    const decided = await b.decide("appr-x", {
      decision: "approve",
      authenticated_principal_id: "humano-remoto",
      authorized: true,
    });
    expect(decided.state).toBe("approved");
    const observed = await wait_promise;
    expect(observed.state).toBe("approved");
    expect(observed.decided_by).toBe("humano-remoto");
    a.close();
    b.close();
  });

  it("wait_for_decision expira con timeout honesto", async () => {
    const store = new_coordinator();
    store.register({
      ...BINDING,
      approval_id: "appr-y",
      arguments: register_args(),
      deadline: new Date(Date.now() + 60_000),
    });
    await expect(
      store.wait_for_decision("appr-y", { timeout_ms: 80, poll_interval_ms: 20 }),
    ).rejects.toThrow(SuspendedExecutionError);
  });

  it("record_dispatch_outcome: requiere claim, es idempotente si coincide y ciego a reintentos", () => {
    const store = new_coordinator();
    store.register({
      ...BINDING,
      approval_id: "appr-z",
      arguments: register_args(),
      deadline: new Date(Date.now() + 60_000),
    });
    // sin claim -> rechazado
    expect(() =>
      store.record_dispatch_outcome("appr-z", { outcome: "succeeded" }),
    ).toThrow(SuspendedExecutionError);
    store.decide("appr-z", { decision: "approve", authenticated_principal_id: "h", authorized: true });
    store.claim_resume("appr-z", { ...BINDING, arguments: register_args() });
    const outcome = store.record_dispatch_outcome("appr-z", {
      outcome: "unknown",
      detail: "el worker murió tras el dispatch",
    });
    expect(outcome.outcome).toBe("unknown");
    // mismo outcome + mismo detail -> idempotente
    const repeat = store.record_dispatch_outcome("appr-z", {
      outcome: "unknown",
      detail: "el worker murió tras el dispatch",
    });
    expect(repeat.observed_at).toBe(outcome.observed_at);
    // distinto outcome/detail -> rechazado (ya fue observado)
    expect(() =>
      store.record_dispatch_outcome("appr-z", { outcome: "succeeded" }),
    ).toThrow(SuspendedExecutionError);
    expect(store.get_dispatch_outcome("appr-z")?.outcome).toBe("unknown");
    // el estado sigue 'claimed': el claim jamás se re-clama ni se libera
    expect(() =>
      store.claim_resume("appr-z", { ...BINDING, arguments: register_args() }),
    ).toThrow(SuspendedExecutionError);
  });
});
