/**
 * CooldownManager — períodos de enfriamiento por acción.
 * Si una acción está en cooldown, el firewall la DENIEGA.
 */

export class CooldownManager {
  private until = new Map<string, number>();

  /** Activa cooldown para la clave durante `seconds`. */
  trigger(key: string, seconds: number): void {
    this.until.set(key, Date.now() + Math.max(0, seconds) * 1000);
  }

  is_cooling(key: string): boolean {
    const ts = this.until.get(key);
    if (ts === undefined) return false;
    if (Date.now() >= ts) {
      this.until.delete(key);
      return false;
    }
    return true;
  }

  remaining_seconds(key: string): number {
    const ts = this.until.get(key);
    if (ts === undefined) return 0;
    return Math.max(0, Math.ceil((ts - Date.now()) / 1000));
  }

  clear(key?: string): void {
    if (key) this.until.delete(key);
    else this.until.clear();
  }
}
