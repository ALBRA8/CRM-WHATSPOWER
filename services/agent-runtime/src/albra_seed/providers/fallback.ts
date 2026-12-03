/**
 * ProviderFallback — cadena ordenada de proveedores con fallback a Mock.
 *
 * Espejo Node de `albra_seed/providers/fallback.py`. En `complete()` prueba
 * cada proveedor en orden; ante un fallo (completion con errores explícitos
 * o excepción) registra la transición y pasa al siguiente. La cadena SIEMPRE
 * termina en el proveedor Mock si ningún nombre resuelve a uno operativo.
 *
 * Notas de traducción respecto al Python:
 *  - AgentResponse.errors no existe en la completion de Node: un resultado
 *    fallido se marca en `metadata.errors` (ver completion_errors()).
 *  - El registry de Node no lleva ProviderHealth (el Python define estas
 *    abstracciones aparte), así que la cadena crea los suyos al vuelo vía
 *    health_for().
 */

import type { ProviderCompletion, ProviderRequest } from "./base.ts";
import type { ProviderRegistry } from "./registry.ts";
import { ProviderHealth } from "./health.ts";
import { ValidationError } from "../core/errors.ts";
import { StructuredLogger } from "../observability/logger.ts";

const log = new StructuredLogger({ bindings: { component: "albra.providers.fallback" } });

/** Contexto opcional de ejecución — espejo del RunContext Python (providers_used). */
export interface FallbackRunContext {
  providers_used?: string[];
}

/** Transición registrada de la cadena (espejo del dict de Python). */
export interface FallbackTransition {
  provider: string;
  kind: string;
  latency_ms: number;
  error: string;
  chain_index: number;
}

function _round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Errores explícitos de una completion (Python: AgentResponse.errors). */
export function completion_errors(completion: ProviderCompletion): string[] {
  const raw = completion.metadata?.["errors"];
  return Array.isArray(raw) ? raw.map((item) => String(item)) : [];
}

export class ProviderFallback {
  readonly chain: string[];
  readonly registry: ProviderRegistry;
  readonly name: string;
  readonly transitions: FallbackTransition[];
  private healths = new Map<string, ProviderHealth>();

  constructor(chain: string[], registry: ProviderRegistry, name = "fallback") {
    if (chain.length === 0) {
      throw new ValidationError("fallback chain must have at least one provider");
    }
    // Mock se añade implícitamente si falta.
    this.chain = chain.includes("mock") ? [...chain] : [...chain, "mock"];
    this.registry = registry;
    this.name = name;
    this.transitions = [];
  }

  /** Prueba cada proveedor en orden de cadena; cae al siguiente en fallo. */
  async complete(req: ProviderRequest, context?: FallbackRunContext): Promise<ProviderCompletion> {
    let last_error: string | null = null;
    for (let idx = 0; idx < this.chain.length; idx += 1) {
      const name = this.chain[idx];
      const provider = this.registry.get(name);
      if (provider === null) continue;
      const started = performance.now();
      try {
        const completion = await provider.complete(req);
        const latency = performance.now() - started;
        // Si la respuesta trae errores explícitos, se trata como fallo.
        const errors = completion_errors(completion);
        if (errors.length > 0) {
          last_error = errors.join("; ");
          this._record_transition(name, "error", latency, last_error, idx);
          const health = this.health_for(name);
          if (health !== null) health.record_error(latency, last_error);
          continue;
        }
        const health = this.health_for(name);
        if (health !== null) health.record_success(latency);
        if (context !== undefined) context.providers_used?.push(name);
        if (idx > 0) {
          log.info("provider.fallback.succeeded_after_failures", {
            provider: name,
            attempted: this.chain.slice(0, idx + 1),
          });
        }
        return completion;
      } catch (error) {
        const latency = performance.now() - started;
        last_error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        this._record_transition(name, "exception", latency, last_error, idx);
        const health = this.health_for(name);
        if (health !== null) health.record_error(latency, last_error);
        continue;
      }
    }
    // Inalcanzable en la práctica: Mock está siempre en la cadena.
    throw new Error(`all providers failed; last_error=${last_error}`);
  }

  /** Espejo de ProviderRegistry.health_for: salud por proveedor, creada al vuelo. */
  health_for(name: string): ProviderHealth | null {
    let health = this.healths.get(name) ?? null;
    if (health === null) {
      const provider = this.registry.get(name);
      if (provider === null) return null;
      health = new ProviderHealth({ name });
      // Igual que el registry Python: Mock nace siempre sano ("always-on").
      if (provider.is_mock) health.mark_healthy("always-on");
      this.healths.set(name, health);
    }
    return health;
  }

  private _record_transition(
    provider: string,
    kind: string,
    latency_ms: number,
    error: string,
    index: number,
  ): void {
    const entry: FallbackTransition = {
      provider,
      kind,
      latency_ms: _round2(latency_ms),
      error,
      chain_index: index,
    };
    this.transitions.push(entry);
    log.warn("provider.fallback.transition", { ...entry });
  }

  describe(): Record<string, unknown> {
    return {
      name: this.name,
      chain: [...this.chain],
      transitions: [...this.transitions],
    };
  }
}
