import { describe, expect, it } from "vitest";

import { ParityChecker } from "../../src/albra_seed/parity/checker.ts";
import { DNA_ENTRIES, DNA_TOTAL } from "../../src/albra_seed/parity/dna.ts";

describe("Paridad genética del ADN", () => {
  it("todas las entradas del ADN verifican (is_pure_seed)", () => {
    const report = new ParityChecker().verify_all(DNA_ENTRIES);
    expect(report.total).toBe(DNA_TOTAL);
    expect(report.missing).toEqual([]);
    expect(report.is_pure_seed).toBe(true);
  });

  it("el ADN cubre los 8 pilares + runtime", () => {
    const pillars = new Set(DNA_ENTRIES.map((e) => e.pillar));
    for (const expected of ["core", "cognitive", "memory", "security", "execution", "observability", "extensibility", "interfaces", "runtime", "parity", "config"]) {
      expect(pillars.has(expected), `pilar ausente: ${expected}`).toBe(true);
    }
  });

  it("ids de ADN únicos", () => {
    const ids = DNA_ENTRIES.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
