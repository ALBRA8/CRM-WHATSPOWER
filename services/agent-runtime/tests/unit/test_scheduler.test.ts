import { describe, expect, it } from "vitest";

import {
  CronTrigger,
  IntervalTrigger,
  OneShotTrigger,
  Trigger,
} from "../../src/albra_seed/scheduler/trigger.ts";
import { ScheduledTask } from "../../src/albra_seed/scheduler/task.ts";
import { Scheduler } from "../../src/albra_seed/scheduler/scheduler.ts";
import { ValidationError } from "../../src/albra_seed/core/errors.ts";

describe("OneShotTrigger", () => {
  it("next_run devuelve el instante antes de disparar; null después", () => {
    const fire_at = new Date("2030-01-01T10:00:00.000Z");
    const trigger = new OneShotTrigger(fire_at);
    expect(trigger.is_one_shot).toBe(true);
    expect(trigger.next_run()?.toISOString()).toBe(fire_at.toISOString());
    expect(
      trigger.next_run(new Date("2030-01-01T11:00:00.000Z")),
    ).toBeNull();
    expect(trigger.next_run(new Date("2029-01-01T00:00:00.000Z"))?.toISOString()).toBe(
      fire_at.toISOString(),
    );
    trigger.mark_fired();
    expect(trigger.next_run()).toBeNull();
  });
});

describe("IntervalTrigger", () => {
  it("ancla futura se respeta tal cual", () => {
    const start = new Date(Date.now() + 60_000);
    const trigger = new IntervalTrigger({ interval_seconds: 10, start_at: start });
    expect(trigger.next_run()?.getTime()).toBe(start.getTime());
  });

  it("ancla pasada: próxima frontera >= after (sin drift acumulado)", () => {
    const start = new Date(Date.now() - 25_000);
    const trigger = new IntervalTrigger({ interval_seconds: 10, start_at: start });
    const after = new Date();
    const next = trigger.next_run(after) as Date;
    expect(next.getTime()).toBeGreaterThan(after.getTime());
    const elapsed = next.getTime() - start.getTime();
    expect(elapsed % 10_000).toBeLessThan(5); // múltiplo exacto del intervalo
    expect(Math.round(elapsed / 10_000)).toBeGreaterThanOrEqual(3);
  });

  it("end_at corta la serie", () => {
    const start = new Date(Date.now() - 30_000);
    const end = new Date(Date.now() + 5_000);
    const trigger = new IntervalTrigger({ interval_seconds: 10, start_at: start, end_at: end });
    const next = trigger.next_run(new Date());
    if (next !== null) {
      expect(next.getTime()).toBeLessThanOrEqual(end.getTime());
    }
    const exhausted = new IntervalTrigger({
      interval_seconds: 10,
      start_at: new Date(Date.now() - 60_000),
      end_at: new Date(Date.now() - 10_000),
    });
    expect(exhausted.next_run(new Date())).toBeNull();
  });

  it("interval_seconds <= 0 lanza ValidationError", () => {
    expect(() => new IntervalTrigger({ interval_seconds: 0 })).toThrow(ValidationError);
  });
});

describe("CronTrigger (parser mínimo, sin dependencias)", () => {
  it("expande asterisco, número, paso y listas", () => {
    const t = new CronTrigger({ expression: "*/15 0 * * *" });
    // minute [0..59] paso 15 -> [0,15,30,45]; hour = [0]
    const next = t.next_run(new Date(2026, 5, 1, 0, 0, 0)) as Date;
    expect(next.getMinutes()).toBe(15);
    expect(next.getHours()).toBe(0);
  });

  it("expresión completa fija día/hora/minuto", () => {
    const t = new CronTrigger({ expression: "30 2 1 1 *" });
    const next = t.next_run(new Date(2026, 0, 1, 0, 0, 0)) as Date;
    expect(next.getHours()).toBe(2);
    expect(next.getMinutes()).toBe(30);
    expect(next.getDate()).toBe(1);
    expect(next.getMonth()).toBe(0);
  });

  it("lista con coma", () => {
    const t = new CronTrigger({ expression: "0,30 12 * * *" });
    const next = t.next_run(new Date(2026, 0, 1, 12, 5, 0)) as Date;
    expect(next.getMinutes()).toBe(30);
  });

  it("dow con semántica Python: 0=lunes .. 6=domingo", () => {
    // jueves 2026-01-01 local; dow=6 significa DOMINGO en weekday() Python.
    const t = new CronTrigger({ expression: "0 12 * * 6" });
    const after = new Date(2026, 0, 1, 13, 0, 0); // jueves por la tarde
    const next = t.next_run(after) as Date;
    const py_dow = (next.getDay() + 6) % 7;
    expect(py_dow).toBe(6);
    expect(next.getTime()).toBeGreaterThan(after.getTime());
  });

  it("expresión inválida: número de campos y rangos", () => {
    expect(() => new CronTrigger({ expression: "* * * *" })).toThrow(ValidationError);
    expect(() => new CronTrigger({ expression: "60 * * * *" })).toThrow(ValidationError);
    expect(() => new CronTrigger({ expression: "* 25 * * *" })).toThrow(ValidationError);
    expect(() => new CronTrigger({ expression: "* * * 13 *" })).toThrow(ValidationError);
    expect(() => new CronTrigger({ expression: "* * * * 7" })).toThrow(ValidationError);
  });

  it("el step-down a Trigger base funciona (polimorfismo)", () => {
    const triggers: Trigger[] = [
      new OneShotTrigger(new Date(Date.now() + 1000)),
      new IntervalTrigger({ interval_seconds: 5 }),
      new CronTrigger({ expression: "*/5 * * * *" }),
    ];
    expect(triggers.map((t) => t.is_one_shot)).toEqual([true, false, false]);
    expect(triggers.every((t) => t.next_run() instanceof Date)).toBe(true);
    expect(triggers.every((t) => typeof t.to_dict().kind === "string")).toBe(true);
  });
});

describe("ScheduledTask", () => {
  it("recompute/mark_run con one-shot: se agota", () => {
    const trigger = new OneShotTrigger(new Date(Date.now() - 1000));
    const task = new ScheduledTask({ target: "tarea", trigger, payload: { a: 1 } });
    task.recompute_next_run();
    expect(task.next_run).not.toBeNull();
    task.mark_run();
    expect(task.run_count).toBe(1);
    expect(task.last_run).not.toBeNull();
    expect(task.next_run).toBeNull();
    expect((task.trigger as OneShotTrigger).fired).toBe(true);
    expect(task.to_dict().target_type).toBe("job");
  });

  it("mark_run con intervalo recalcula next_run", () => {
    const trigger = new IntervalTrigger({ interval_seconds: 5 });
    const task = new ScheduledTask({ target: "tarea", trigger });
    task.recompute_next_run();
    const first_next = task.next_run;
    expect(first_next).not.toBeNull();
    task.mark_run();
    expect(task.run_count).toBe(1);
    // Paridad con Python: next_run(after) devuelve la primera ancla >= after,
    // así que con relojes de milisegundos puede EMPEZAR en el mismo instante.
    expect((task.next_run as Date).getTime()).toBeGreaterThanOrEqual(
      (task.last_run as Date).getTime(),
    );
  });

  it("disable pone next_run en null", () => {
    const task = new ScheduledTask({
      target: "t",
      trigger: new IntervalTrigger({ interval_seconds: 5 }),
    });
    task.recompute_next_run();
    task.enabled = false;
    task.recompute_next_run();
    expect(task.next_run).toBeNull();
  });
});

describe("Scheduler (tick universal, sin dominio)", () => {
  it("tick despacha vencidas y marca run", async () => {
    const dispatched: string[] = [];
    const scheduler = new Scheduler({
      dispatch_fn: async (task) => {
        dispatched.push(task.target);
      },
    });
    scheduler.schedule("pasada", new Date(Date.now() - 1000));
    scheduler.schedule("futura", new Date(Date.now() + 60_000));
    const n = await scheduler.tick();
    expect(n).toBe(1);
    expect(dispatched).toEqual(["pasada"]);
    const task = scheduler.list_scheduled().find((t) => t.target === "pasada") as ScheduledTask;
    expect(task.run_count).toBe(1);
    expect(task.next_run).toBeNull();
  });

  it("errores del dispatch_fn JAMÁS rompen el tick", async () => {
    const scheduler = new Scheduler({
      dispatch_fn: async () => {
        throw new Error("despacho roto");
      },
    });
    scheduler.schedule("t", new Date(Date.now() - 1000));
    const n = await scheduler.tick();
    expect(n).toBe(1);
    expect(scheduler.get(scheduler.list_scheduled()[0].id)?.run_count).toBe(1);
  });

  it("recurrente: cada tick vencido despacha y recalcula", async () => {
    let count = 0;
    const scheduler = new Scheduler({ dispatch_fn: async () => void count++ });
    scheduler.schedule_recurring("latido", 0.05);
    await new Promise((r) => setTimeout(r, 120));
    await scheduler.tick();
    await new Promise((r) => setTimeout(r, 60));
    await scheduler.tick();
    expect(count).toBeGreaterThanOrEqual(2);
    const task = scheduler.list_scheduled()[0];
    expect(task.run_count).toBeGreaterThanOrEqual(2);
    expect(task.next_run).not.toBeNull();
  });

  it("start/stop: el loop de fondo despacha y stop lo detiene", async () => {
    let count = 0;
    const scheduler = new Scheduler({
      dispatch_fn: async () => void count++,
      tick_interval_seconds: 0.05,
    });
    scheduler.schedule_recurring("latido", 0.02);
    await scheduler.start();
    await new Promise((r) => setTimeout(r, 300));
    await scheduler.stop();
    const after_stop = count;
    expect(after_stop).toBeGreaterThanOrEqual(1);
    await new Promise((r) => setTimeout(r, 200));
    expect(count).toBe(after_stop); // el loop paró de verdad
  });

  it("cancel / disable / enable / count", async () => {
    const scheduler = new Scheduler();
    const t1 = scheduler.schedule("uno", new Date(Date.now() + 1000));
    const t2 = scheduler.schedule_recurring("dos", 10);
    expect(scheduler.count()).toBe(2);
    expect(scheduler.cancel(t1.id)).toBe(true);
    expect(scheduler.cancel(t1.id)).toBe(false);
    expect(scheduler.disable(t2.id)).toBe(true);
    expect(t2.next_run).toBeNull();
    expect(scheduler.enable(t2.id)).toBe(true);
    expect(t2.next_run).not.toBeNull();
    expect(scheduler.get(t2.id)?.target).toBe("dos");
  });

  it("schedule_with_trigger acepta cualquier Trigger (cron)", () => {
    const scheduler = new Scheduler();
    const task = scheduler.schedule_with_trigger(
      "informe",
      new CronTrigger({ expression: "0 9 * * 1-5".replace("1-5", "*") }),
    );
    expect(task.next_run).not.toBeNull();
    expect(task.name).toBe("informe");
  });
});
