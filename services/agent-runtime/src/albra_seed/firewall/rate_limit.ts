/**
 * RateLimiter — ventana fija por clave (p. ej. por organización).
 */

export interface RateLimitState {
  allowed: boolean;
  remaining: number;
  reset_at: string;
}

export class RateLimiter {
  private readonly limit: number;
  private readonly window_ms: number;
  private windows = new Map<string, { window_start: number; count: number }>();

  constructor(limit: number, window_ms = 60000) {
    this.limit = Math.max(1, limit);
    this.window_ms = window_ms;
  }

  /** Consume un cupo si existe; devuelve el estado de la ventana. */
  consume(key: string): RateLimitState {
    const now = Date.now();
    const current = this.windows.get(key);
    if (!current || now - current.window_start >= this.window_ms) {
      this.windows.set(key, { window_start: now, count: 1 });
      return {
        allowed: true,
        remaining: this.limit - 1,
        reset_at: new Date(now + this.window_ms).toISOString(),
      };
    }
    current.count += 1;
    const allowed = current.count <= this.limit;
    return {
      allowed,
      remaining: Math.max(0, this.limit - current.count),
      reset_at: new Date(current.window_start + this.window_ms).toISOString(),
    };
  }

  /** Consulta sin consumir. */
  peek(key: string): RateLimitState {
    const now = Date.now();
    const current = this.windows.get(key);
    if (!current || now - current.window_start >= this.window_ms) {
      return {
        allowed: true,
        remaining: this.limit,
        reset_at: new Date(now + this.window_ms).toISOString(),
      };
    }
    const used = current.count;
    return {
      allowed: used < this.limit,
      remaining: Math.max(0, this.limit - used),
      reset_at: new Date(current.window_start + this.window_ms).toISOString(),
    };
  }

  reset(key?: string): void {
    if (key) this.windows.delete(key);
    else this.windows.clear();
  }
}
