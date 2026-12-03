/**
 * Capabilities — registry, resolver y matrix (fase 1 compacta).
 */

import type { Runtime } from "../runtime/runtime.ts";

export interface Capability {
  name: string;
  description: string;
  components: string[];
}

export class CapabilityRegistry {
  private capabilities = new Map<string, Capability>();

  declare(cap: Capability): void {
    this.capabilities.set(cap.name, cap);
  }

  list(): Capability[] {
    return [...this.capabilities.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}

/** Capacidades base de la semilla (declaradas en el startup). */
export function register_seed_capabilities(registry: CapabilityRegistry): void {
  const seed: Capability[] = [
    { name: "agent_loop", description: "Loop universal RECEIVE→…→RESPOND", components: ["runtime"] },
    { name: "memory", description: "Memoria con aislamiento por organización", components: ["memory"] },
    { name: "audit", description: "Auditoría normal + tamper-evident", components: ["audit_logger", "tamper_evident_audit"] },
    { name: "hitl", description: "Aprobaciones humanas (HITL)", components: ["approval_engine"] },
    { name: "firewall", description: "Default deny para acciones externas", components: ["firewall"] },
    { name: "providers", description: "Router de proveedores con fallback a Mock", components: ["provider_router"] },
    { name: "tools", description: "Registro y ejecución de tools con policy", components: ["tool_registry", "tool_executor"] },
  ];
  for (const cap of seed) registry.declare(cap);
}

export class CapabilityResolver {
  private readonly registry: CapabilityRegistry;

  constructor(registry: CapabilityRegistry) {
    this.registry = registry;
  }

  resolve(_runtime: Runtime): Capability[] {
    return this.registry.list();
  }
}

export class CapabilityMatrix {
  /** Resumen en filas para CLI/API. */
  static summarize(capabilities: Capability[]): { name: string; description: string; components: string }[] {
    return capabilities.map((c) => ({
      name: c.name,
      description: c.description,
      components: c.components.join(", "),
    }));
  }
}
