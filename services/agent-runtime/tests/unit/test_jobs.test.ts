import { describe, expect, it } from "vitest";
import path from "node:path";

import { Job } from "../../src/albra_seed/jobs/job.ts";
import { InMemoryJobQueue } from "../../src/albra_seed/jobs/queue.ts";
import { SQLiteJobQueue } from "../../src/albra_seed/jobs/sqlite_queue.ts";
import { InMemoryJobHistory, SQLiteJobHistory } from "../../src/albra_seed/jobs/history.ts";
import { JobManager } from "../../src/albra_seed/jobs/manager.ts";
import { make_temp_dir } from "../helpers.ts";

describe("Job (ciclo de vida)", () => {
  it("transiciones felices: pending → running → succeeded", () => {
    const job = new Job({ type: "correo", payload: { a: 1 } });
    expect(job.status).toBe("pending");
    expect(job.id.startsWith("job_")).toBe(true);
    job.mark_running();
    expect(job.status).toBe("running");
    expect(job.started_at).not.toBeNull();
    job.mark_succeeded({ ok: true });
    expect(job.status).toBe("succeeded");
    expect(job.is_terminal).toBe(true);
    expect(job.finished_at).not.toBeNull();
    expect(job.result).toEqual({ ok: true });
  });

  it("fallo / cancelación / timeout sellan finished_at", () => {
    const failed = new Job();
    failed.mark_failed("boom");
    expect(failed.status).toBe("failed");
    expect(failed.error).toBe("boom");
    expect(failed.is_terminal).toBe(true);

    const cancelled = new Job();
    cancelled.mark_cancelled();
    expect(cancelled.is_terminal).toBe(true);

    const timed_out = new Job();
    timed_out.mark_timeout();
    expect(timed_out.is_terminal).toBe(true);
  });

  it("can_retry sólo con fallo/timeout y reintentos disponibles", () => {
    const job = new Job({ max_retries: 2 });
    job.mark_failed("x");
    expect(job.can_retry).toBe(true);
    job.increment_retry();
    job.increment_retry();
    expect(job.can_retry).toBe(false);
    const ok = new Job({ max_retries: 3 });
    ok.mark_succeeded();
    expect(ok.can_retry).toBe(false);
  });

  it("to_dict / from_dict conservan el estado (persistencia)", () => {
    const job = new Job({ type: "t", payload: { k: "v" }, max_retries: 1 });
    job.mark_running();
    const data = job.to_dict();
    const clone = Job.from_dict(data);
    expect(clone.id).toBe(job.id);
    expect(clone.status).toBe("running");
    expect(clone.payload).toEqual({ k: "v" });
    expect(clone.max_retries).toBe(1);
  });
});

describe("InMemoryJobQueue (FIFO)", () => {
  it("dequeue respeta el orden FIFO y count_pending descuenta lo dequeued", () => {
    const queue = new InMemoryJobQueue();
    const a = new Job({ type: "a" });
    const b = new Job({ type: "b" });
    queue.enqueue(a);
    queue.enqueue(b);
    expect(queue.count_pending()).toBe(2);
    expect(queue.peek()?.id).toBe(a.id);
    expect(queue.dequeue()?.id).toBe(a.id);
    expect(queue.count_pending()).toBe(1);
    expect(queue.dequeue()?.id).toBe(b.id);
    expect(queue.dequeue()).toBeNull();
  });

  it("update marca terminal y dequeue lo ignora; remove borra", () => {
    const queue = new InMemoryJobQueue();
    const a = new Job({ type: "a" });
    queue.enqueue(a);
    a.mark_succeeded();
    queue.update(a);
    expect(queue.count_pending()).toBe(0);
    expect(queue.dequeue()).toBeNull();
    const b = new Job({ type: "b" });
    queue.enqueue(b);
    expect(queue.remove(b.id)).toBe(true);
    expect(queue.remove(b.id)).toBe(false);
    expect(queue.get(b.id)).toBeNull();
  });

  it("list filtra por status", () => {
    const queue = new InMemoryJobQueue();
    const a = new Job({ type: "a" });
    const b = new Job({ type: "b" });
    queue.enqueue(a);
    queue.enqueue(b);
    b.mark_cancelled();
    queue.update(b);
    expect(queue.list().length).toBe(2);
    expect(queue.list("pending").length).toBe(1);
    expect(queue.list("pending")[0].id).toBe(a.id);
  });
});

describe("SQLiteJobQueue (durable)", () => {
  it("dequeue FIFO + count_pending con join de las dos tablas", () => {
    const queue = new SQLiteJobQueue(":memory:");
    const a = new Job({ type: "a" });
    const b = new Job({ type: "b" });
    queue.enqueue(a);
    queue.enqueue(b);
    expect(queue.count_pending()).toBe(2);
    expect(queue.dequeue()?.id).toBe(a.id);
    expect(queue.count_pending()).toBe(1);
    expect(queue.peek()?.id).toBe(b.id);
    expect(queue.dequeue()?.id).toBe(b.id);
    expect(queue.dequeue()).toBeNull();
    queue.close();
  });

  it("sobrevive a la reapertura del archivo (durable entre procesos)", () => {
    const db_path = path.join(make_temp_dir(), "jobs.sqlite3");
    const first = new SQLiteJobQueue(db_path);
    const job = new Job({ type: "persistente", payload: { n: 7 } });
    first.enqueue(job);
    first.close();

    const second = new SQLiteJobQueue(db_path);
    const seen = second.list("pending");
    expect(seen.length).toBe(1);
    expect(seen[0].id).toBe(job.id);
    expect(seen[0].payload).toEqual({ n: 7 });
    expect(second.dequeue()?.id).toBe(job.id);
    second.close();
  });
});

describe("JobHistory", () => {
  it("InMemory: record/get/list/count/clear", () => {
    const history = new InMemoryJobHistory();
    const ok = new Job({ type: "t" });
    ok.mark_succeeded();
    const bad = new Job({ type: "t" });
    bad.mark_failed("x");
    history.record(ok);
    history.record(bad);
    expect(history.count()).toBe(2);
    expect(history.count({ status: "failed" })).toBe(1);
    expect(history.get(ok.id)?.status).toBe("succeeded");
    // append-only: la copia devuelta es independiente del original
    ok.mark_cancelled();
    expect(history.get(ok.id)?.status).toBe("succeeded");
    expect(history.list({ limit: 1 }).length).toBe(1);
    history.clear();
    expect(history.count()).toBe(0);
  });

  it("SQLite: persiste terminales y filtra por status", () => {
    const history = new SQLiteJobHistory(":memory:");
    const ok = new Job({ type: "t" });
    ok.mark_succeeded({ v: 1 });
    const bad = new Job({ type: "t" });
    bad.mark_failed("x");
    history.record(ok);
    history.record(bad);
    expect(history.count()).toBe(2);
    expect(history.get(ok.id)?.result).toEqual({ v: 1 });
    expect(history.list({ status: "failed" }).length).toBe(1);
    expect(history.count({ status: "succeeded" })).toBe(1);
  });
});

describe("JobManager", () => {
  it("ejecuta con handler y registra en history", async () => {
    const manager = new JobManager({ default_timeout_seconds: 2 });
    manager.register_handler("doble", async (job) => (job.payload.n as number) * 2);
    const job = manager.submit({ type: "doble", payload: { n: 21 } });
    const executed = await manager.run_one();
    expect(executed?.id).toBe(job.id);
    expect(executed?.status).toBe("succeeded");
    expect(executed?.result).toBe(42);
    expect(manager.history.get(job.id)?.status).toBe("succeeded");
    expect(manager.status(job.id)).toBe("succeeded");
  });

  it("sin handler registrado falla con mensaje honesto", async () => {
    const manager = new JobManager({ default_timeout_seconds: 2 });
    const job = manager.submit({ type: "fantasma" });
    await manager.run_one();
    expect(job.status).toBe("failed");
    expect(job.error).toContain("no handler registered");
  });

  it("reintenta con backoff hasta éxito (max_retries=2)", async () => {
    const manager = new JobManager({
      default_timeout_seconds: 2,
      base_retry_delay_seconds: 0.01,
    });
    let attempts = 0;
    manager.register_handler("inestable", async () => {
      attempts++;
      if (attempts < 3) throw new Error("fallo transitorio");
      return "ok";
    });
    const job = manager.submit({ type: "inestable", max_retries: 2 });
    await manager.run_one();
    expect(job.status).toBe("succeeded");
    expect(job.retries).toBe(2);
    expect(attempts).toBe(3);
  });

  it("agota reintentos y queda terminal failed", async () => {
    const manager = new JobManager({
      default_timeout_seconds: 2,
      base_retry_delay_seconds: 0.01,
    });
    manager.register_handler("roto", async () => {
      throw new Error("siempre rompe");
    });
    const job = manager.submit({ type: "roto", max_retries: 1 });
    await manager.run_one();
    expect(job.status).toBe("failed");
    expect(job.finished_at).not.toBeNull();
    expect(job.error).toContain("siempre rompe");
  });

  it("timeout marca TIMEOUT y reintenta si hay cupo", async () => {
    const manager = new JobManager({
      default_timeout_seconds: 0.05,
      base_retry_delay_seconds: 0.01,
    });
    let attempts = 0;
    manager.register_handler("lento", async () => {
      attempts++;
      if (attempts === 1) {
        await new Promise((r) => setTimeout(r, 300));
        return "tarde";
      }
      return "rapido";
    });
    const job = manager.submit({ type: "lento", max_retries: 1 });
    await manager.run_one();
    expect(job.status).toBe("succeeded");
    expect(job.result).toBe("rapido");
    expect(attempts).toBe(2);
  });

  it("cancel antes de ejecutar → cancelled; run_until_empty drena", async () => {
    const manager = new JobManager({ default_timeout_seconds: 2 });
    manager.register_handler("eco", async (job) => job.payload);
    const a = manager.submit({ type: "eco", payload: { i: 1 } });
    const b = manager.submit({ type: "eco", payload: { i: 2 } });
    expect(manager.cancel(a.id)).toBe(true);
    expect(manager.cancel(a.id)).toBe(true); // idempotente mientras no terminal
    const executed = await manager.run_until_empty();
    expect(executed).toBe(2);
    expect(a.status).toBe("cancelled");
    expect(b.status).toBe("succeeded");
    expect(manager.pending_count()).toBe(0);
  });

  it("cancel de job inexistente o terminal devuelve false", async () => {
    const manager = new JobManager({ default_timeout_seconds: 2 });
    expect(manager.cancel("no-existe")).toBe(false);
    manager.register_handler("eco", async () => null);
    const job = manager.submit({ type: "eco" });
    await manager.run_one();
    expect(manager.cancel(job.id)).toBe(false);
  });

  it("persistence: SQLite queue + history sobreviven reinicio", async () => {
    const db_path = path.join(make_temp_dir(), "manager.sqlite3");
    const queue = new SQLiteJobQueue(db_path);
    const history = new SQLiteJobHistory(db_path);
    const manager = new JobManager({ queue, history, default_timeout_seconds: 2 });
    manager.register_handler("eco", async (job) => job.payload);
    const job = manager.submit({ type: "eco", payload: { hola: 1 } });
    await manager.run_until_empty();
    queue.close();
    history.close();

    // Reapertura: el job está en history (terminal), no en la cola pendiente.
    const reopened_history = new SQLiteJobHistory(db_path);
    const seen = reopened_history.get(job.id);
    expect(seen?.status).toBe("succeeded");
    expect(seen?.result).toEqual({ hola: 1 });
    reopened_history.close();
  });
});
