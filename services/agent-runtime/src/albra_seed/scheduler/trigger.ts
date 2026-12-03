/**
 * Tipos de Trigger para el Scheduler universal.
 *
 * Espejo Node de `albra_seed/scheduler/trigger.py`. Tres tipos concretos:
 *
 *   * OneShotTrigger   — dispara una vez en un instante fijo.
 *   * IntervalTrigger  — dispara cada `interval_seconds` desde `start_at`.
 *   * CronTrigger      — dispara según una expresión cron de 5 campos.
 *
 * Nota honesta: el original Python usa `croniter` si está instalado y
 * conserva un parser mínimo como fallback. El gemelo Node NO depende de
 * dependencias externas: el parser mínimo es el único parser, y soporta
 * el asterisco, un número, el asterisco CON PASO (asterisco + /N) y
 * listas con coma para los campos
 * minuto/hora/día-de-mes/mes/día-de-semana (igual que el fallback Python).
 * Rangos tipo `1-5` NO están soportados (documentado).
 *
 * Todos los triggers exponen:
 *   - next_run(after?: Date | null) -> Date | null
 *   - is_one_shot -> boolean
 *
 * Semántica temporal: los campos cron se evalúan contra los componentes
 * LOCALES del Date dado (igual que el fallback Python, que hereda la
 * zona horaria del datetime recibido). El campo `timezone` queda como
 * metadato declarativo del trigger.
 */

import { ValidationError } from "../core/errors.ts";

export abstract class Trigger {
  abstract next_run(after?: Date | null): Date | null;

  get is_one_shot(): boolean {
    return false;
  }

  abstract to_dict(): Record<string, unknown>;
}

// =====================================================================
// OneShotTrigger
// =====================================================================

export class OneShotTrigger extends Trigger {
  readonly kind = "one_shot" as const;
  fire_at: Date;
  fired: boolean;

  constructor(fire_at: Date, fired = false) {
    super();
    this.fire_at = fire_at;
    this.fired = fired;
  }

  get is_one_shot(): boolean {
    return true;
  }

  next_run(after?: Date | null): Date | null {
    if (this.fired) return null;
    if (after !== undefined && after !== null && after.getTime() > this.fire_at.getTime()) {
      return null;
    }
    return new Date(this.fire_at.getTime());
  }

  mark_fired(): void {
    this.fired = true;
  }

  to_dict(): Record<string, unknown> {
    return { kind: this.kind, fire_at: this.fire_at.toISOString(), fired: this.fired };
  }
}

// =====================================================================
// IntervalTrigger
// =====================================================================

export class IntervalTrigger extends Trigger {
  readonly kind = "interval" as const;
  interval_seconds: number;
  start_at: Date;
  end_at: Date | null;

  constructor(opts: {
    interval_seconds: number;
    start_at?: Date | null;
    end_at?: Date | null;
  }) {
    super();
    if (!(opts.interval_seconds > 0)) {
      throw new ValidationError("interval_seconds debe ser > 0");
    }
    this.interval_seconds = opts.interval_seconds;
    this.start_at = opts.start_at ?? new Date();
    this.end_at = opts.end_at ?? null;
  }

  next_run(after?: Date | null): Date | null {
    const anchor = this.start_at.getTime();
    const after_ms = (after ?? new Date()).getTime();
    // Primer ancla >= after
    let candidate_ms: number;
    if (anchor >= after_ms) {
      candidate_ms = anchor;
    } else {
      const interval_ms = this.interval_seconds * 1000;
      const steps = Math.floor((after_ms - anchor) / interval_ms) + 1;
      candidate_ms = anchor + steps * interval_ms;
    }
    if (this.end_at !== null && candidate_ms > this.end_at.getTime()) return null;
    return new Date(candidate_ms);
  }

  to_dict(): Record<string, unknown> {
    return {
      kind: this.kind,
      interval_seconds: this.interval_seconds,
      start_at: this.start_at.toISOString(),
      end_at: this.end_at ? this.end_at.toISOString() : null,
    };
  }
}

// =====================================================================
// CronTrigger
// =====================================================================

const CRON_BOUNDS: Record<string, [number, number]> = {
  minute: [0, 59],
  hour: [0, 23],
  dom: [1, 31],
  month: [1, 12],
  dow: [0, 6],
};

type CronFields = {
  minute: number[];
  hour: number[];
  dom: number[];
  month: number[];
  dow: number[];
};

export class CronTrigger extends Trigger {
  readonly kind = "cron" as const;
  expression: string;
  timezone: string;
  private parsed: CronFields;

  constructor(opts: { expression: string; timezone?: string }) {
    super();
    this.expression = opts.expression;
    this.timezone = opts.timezone ?? "UTC";
    this.parsed = CronTrigger.parse_fallback(this.expression);
  }

  next_run(after?: Date | null): Date | null {
    return this.next_fallback(after ?? new Date());
  }

  // ------------------------------------------------------------------
  // Parser mínimo: minute, hour, dom, month, dow.
  // ------------------------------------------------------------------
  static parse_fallback(expr: string): CronFields {
    const parts = expr.trim().split(/\s+/);
    if (parts.length !== 5) {
      throw new ValidationError(
        `la expresión cron debe tener 5 campos, hay ${parts.length}: '${expr}'`,
      );
    }
    const out: Record<string, number[]> = {};
    const fields = Object.keys(CRON_BOUNDS);
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      const [lo, hi] = CRON_BOUNDS[field];
      out[field] = CronTrigger.expand_field(parts[i], lo, hi);
    }
    return out as unknown as CronFields;
  }

  static expand_field(raw: string, lo: number, hi: number): number[] {
    if (raw === "*") {
      const vals: number[] = [];
      for (let v = lo; v <= hi; v++) vals.push(v);
      return vals;
    }
    if (raw.startsWith("*/")) {
      const step = Number(raw.slice(2));
      if (!Number.isInteger(step) || step <= 0) {
        throw new ValidationError(`paso cron inválido: '${raw}'`);
      }
      const vals: number[] = [];
      for (let v = lo; v <= hi; v += step) vals.push(v);
      return vals;
    }
    if (raw.includes(",")) {
      const vals: number[] = [];
      for (const part of raw.split(",")) {
        vals.push(...CronTrigger.expand_field(part, lo, hi));
      }
      return [...new Set(vals)].sort((a, b) => a - b);
    }
    const val = Number(raw);
    if (!Number.isInteger(val) || !(lo <= val && val <= hi)) {
      throw new ValidationError(`valor ${raw} fuera de rango [${lo}, ${hi}]`);
    }
    return [val];
  }

  private next_fallback(after: Date): Date {
    const p = this.parsed;
    const candidate = new Date(after.getTime());
    candidate.setSeconds(0, 0);
    candidate.setMinutes(candidate.getMinutes() + 1);
    // Barrido por minuto para el próximo matching (acotado a un año).
    const max_iterations = 60 * 24 * 366;
    for (let i = 0; i < max_iterations; i++) {
      // Python weekday(): lunes=0..domingo=6. JS getDay(): domingo=0..sábado=6.
      const py_dow = (candidate.getDay() + 6) % 7;
      if (
        p.minute.includes(candidate.getMinutes()) &&
        p.hour.includes(candidate.getHours()) &&
        p.dom.includes(candidate.getDate()) &&
        p.month.includes(candidate.getMonth() + 1) &&
        p.dow.includes(py_dow)
      ) {
        return candidate;
      }
      candidate.setMinutes(candidate.getMinutes() + 1);
    }
    throw new ValidationError("no se encontró hora cron coincidente dentro de un año");
  }

  to_dict(): Record<string, unknown> {
    return {
      kind: this.kind,
      expression: this.expression,
      timezone: this.timezone,
    };
  }
}
