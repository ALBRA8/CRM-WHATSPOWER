/**
 * Tests unitarios del subpaquete capabilities (espejo de
 * tests/unit/test_capabilities.py del repo Python).
 *
 * Cubre CapabilityMatrix + CapabilityResolver + un registro de capabilities.
 * El fixture `Registry` replica la API de capabilities/registry.py
 * (register/get/is_enabled/disable/list/snapshot) porque capabilities/registry.ts
 * del gemelo es la variante compacta de fase 1 y no se puede tocar.
 */

import { describe, expect, it } from "vitest";

import {
  CapabilityMatrix,
  type CapabilityRegistrySnapshotEntry,
  type RiskLevel,
} from "../../src/albra_seed/capabilities/matrix.ts";
import {
  CapabilityNotFoundError,
  CapabilityResolver,
  type CapabilityRegistryContract,
  type RegisteredCapability,
} from "../../src/albra_seed/capabilities/resolver.ts";

// -------------------------------------------------------------------
// Fixtures (espejo de core/base.py Capability + capabilities/registry.py)
// -------------------------------------------------------------------

interface FixtureCapability extends RegisteredCapability {
  capability_id: string;
  description: string;
  version: string;
  risk_level: RiskLevel;
  is_external: boolean;
}

function make_capability(
  name = "respond",
  opts: {
    tools?: string[];
    providers?: string[];
    permissions?: string[];
    risk?: RiskLevel;
  } = {},
): FixtureCapability {
  return {
    capability_id: `cap_${name}`,
    name,
    description: `capability ${name}`,
    version: "1.0.0",
    requires_tools: opts.tools ?? [],
    requires_providers: opts.providers ?? [],
    requires_permissions: opts.permissions ?? [],
    risk_level: opts.risk ?? "low",
    is_external: false,
  };
}

interface RegistryRecord {
  capability: FixtureCapability;
  enabled: boolean;
}

class Registry implements CapabilityRegistryContract {
  private _caps = new Map<string, RegistryRecord>();

  register(capability: FixtureCapability, enabled = true): FixtureCapability {
    if (this._caps.has(capability.name)) {
      throw new Error(`capability '${capability.name}' ya registrada`);
    }
    this._caps.set(capability.name, { capability, enabled });
    return capability;
  }

  unregister(name: string): boolean {
    return this._caps.delete(name);
  }

  get(name: string): FixtureCapability {
    const rec = this._caps.get(name);
    if (!rec) throw new CapabilityNotFoundError(name);
    return rec.capability;
  }

  list(): string[] {
    return [...this._caps.keys()];
  }

  list_enabled(): string[] {
    return [...this._caps.entries()].filter(([, r]) => r.enabled).map(([n]) => n);
  }

  is_enabled(name: string): boolean {
    return this._caps.get(name)?.enabled ?? false;
  }

  enable(name: string): void {
    const rec = this._caps.get(name);
    if (!rec) throw new CapabilityNotFoundError(name);
    rec.enabled = true;
  }

  disable(name: string): void {
    const rec = this._caps.get(name);
    if (!rec) throw new CapabilityNotFoundError(name);
    rec.enabled = false;
  }

  snapshot(): CapabilityRegistrySnapshotEntry[] {
    return [...this._caps.entries()].map(([name, rec]) => ({
      name,
      version: rec.capability.version,
      enabled: rec.enabled,
      requires_tools: [...rec.capability.requires_tools],
      requires_providers: [...rec.capability.requires_providers],
      requires_permissions: [...rec.capability.requires_permissions],
      risk_level: rec.capability.risk_level,
      is_external: rec.capability.is_external,
    }));
  }
}

// -------------------------------------------------------------------
// 1. Registry register + get
// -------------------------------------------------------------------

describe("CapabilityRegistry (fixture espejo de registry.py)", () => {
  it("register + get + is_enabled", () => {
    const reg = new Registry();
    const cap = make_capability("respond", { tools: ["echo"], providers: ["mock"] });
    reg.register(cap);
    expect(reg.list()).toContain("respond");
    const out = reg.get("respond");
    expect(out.name).toBe("respond");
    expect(out.requires_tools).toEqual(["echo"]);
    expect(reg.is_enabled("respond")).toBe(true);
  });
});

// -------------------------------------------------------------------
// 2. Resolver detecta tools faltantes
// -------------------------------------------------------------------

describe("CapabilityResolver", () => {
  it("detecta tools faltantes", () => {
    const reg = new Registry();
    reg.register(
      make_capability("respond", { tools: ["echo", "search"], providers: ["mock"] }),
    );
    const resolver = new CapabilityResolver(reg, {
      available_tools: new Set(["echo"]),
      available_providers: new Set(["mock"]),
    });
    const res = resolver.resolve("respond");
    expect(res.satisfied).toBe(false);
    expect(res.missing_tools).toContain("search");
    expect(res.missing_providers).toEqual([]);
    expect(res.reasons.some((r) => r.includes("search"))).toBe(true);
  });

  // -----------------------------------------------------------------
  // 3. Resolver detecta providers y permissions faltantes
  // -----------------------------------------------------------------

  it("detecta providers y permissions faltantes", () => {
    const reg = new Registry();
    reg.register(
      make_capability("external_lookup", {
        tools: ["search"],
        providers: ["openai"],
        permissions: ["data.read"],
        risk: "medium",
      }),
    );
    const resolver = new CapabilityResolver(reg, {
      available_tools: new Set(["search"]),
      available_providers: new Set<string>(),
      available_permissions: new Set<string>(),
    });
    const res = resolver.resolve("external_lookup");
    expect(res.satisfied).toBe(false);
    expect(res.missing_providers).toContain("openai");
    expect(res.missing_permissions).toContain("data.read");
  });

  // -----------------------------------------------------------------
  // 5. Resolver maneja capabilities no registradas
  // -----------------------------------------------------------------

  it("maneja capabilities no registradas", () => {
    const reg = new Registry();
    const resolver = new CapabilityResolver(reg);
    const res = resolver.resolve("nonexistent");
    expect(res.satisfied).toBe(false);
    expect(res.reasons.some((r) => r.includes("not registered"))).toBe(true);
  });

  // -----------------------------------------------------------------
  // 6. Una capability deshabilitada no puede resolverse como satisfecha
  // -----------------------------------------------------------------

  it("capability deshabilitada => insatisfecha", () => {
    const reg = new Registry();
    reg.register(make_capability("respond", { tools: ["echo"] }));
    reg.disable("respond");
    const resolver = new CapabilityResolver(reg, { available_tools: new Set(["echo"]) });
    const res = resolver.resolve("respond");
    expect(res.satisfied).toBe(false);
    expect(res.reasons.some((r) => r.includes("disabled"))).toBe(true);
  });
});

// -------------------------------------------------------------------
// 4. CapabilityMatrix mapea a requisitos
// -------------------------------------------------------------------

describe("CapabilityMatrix", () => {
  it("mapea capabilities a requisitos + riesgo", () => {
    const reg = new Registry();
    reg.register(
      make_capability("respond", { tools: ["echo"], permissions: ["basic.use"], risk: "low" }),
    );
    reg.register(
      make_capability("external_lookup", { tools: ["search"], providers: ["openai"], risk: "high" }),
    );
    const matrix = new CapabilityMatrix(reg);

    expect(matrix.requires_tools("respond")).toEqual(["echo"]);
    expect(matrix.requires_providers("respond")).toEqual([]);
    expect(matrix.requires_permissions("respond")).toEqual(["basic.use"]);
    expect(matrix.risk_level("respond")).toBe("low");

    expect(matrix.requires_tools("external_lookup")).toEqual(["search"]);
    expect(matrix.requires_providers("external_lookup")).toEqual(["openai"]);
    expect(matrix.risk_level("external_lookup")).toBe("high");
    expect(matrix.is_external("external_lookup")).toBe(false);

    // Alta manual de entrada
    matrix.add("manual_cap", { requires_tools: ["x"], risk_level: "critical" });
    expect(matrix.risk_level("manual_cap")).toBe("critical");

    // Capability desconocida devuelve riesgo unknown
    expect(matrix.risk_level("does_not_exist")).toBe("unknown");
  });

  it("snapshot serializa las entradas", () => {
    const reg = new Registry();
    reg.register(make_capability("respond", { tools: ["echo"] }));
    const matrix = new CapabilityMatrix(reg);
    const snap = matrix.snapshot();
    expect(snap).toHaveLength(1);
    const entry = snap[0] as Record<string, unknown>;
    expect(entry.capability).toBe("respond");
    expect(entry.requires_tools).toEqual(["echo"]);
    expect(entry.risk_level).toBe("low");
    expect(entry.is_external).toBe(false);
    expect(matrix.get("respond")?.to_dict().capability).toBe("respond");
  });

  it("load_from_registry valida risk_level desconocido (fail-closed)", () => {
    const broken: CapabilityRegistrySnapshotEntry[] = [
      {
        name: "bad",
        requires_tools: [],
        requires_providers: [],
        requires_permissions: [],
        risk_level: "catastrophic",
        is_external: false,
      },
    ];
    const matrix = new CapabilityMatrix();
    expect(() => matrix.load_from_registry({ snapshot: () => broken })).toThrow();
  });
});
