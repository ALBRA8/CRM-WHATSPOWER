import { describe, expect, it } from "vitest";

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { scan_directory, seed_source_dir } from "../../src/albra_seed/contamination/scanner.ts";
import { CONTAMINATION_DOMAIN_MARKERS } from "../../src/albra_seed/core/constants.ts";

describe("Contaminación genética (pureza de dominio)", () => {
  it("src/albra_seed está LIMPIO de dominio (is_clean=true)", () => {
    const report = scan_directory(seed_source_dir());
    expect(report.findings, JSON.stringify(report.findings)).toEqual([]);
    expect(report.is_clean).toBe(true);
    expect(report.files_scanned).toBeGreaterThan(80);
  });

  it("el scanner DETECTA dominio si se infiltrara (control positivo)", () => {
    // Verificación del verificador: un dir con contenido de dominio falla.
    const dir = mkdtempSync(path.join(tmpdir(), "albra-contam-"));
    writeFileSync(path.join(dir, "infiltrado.ts"), "const canal = 'whatsapp';\n", "utf8");
    const report = scan_directory(dir);
    expect(report.is_clean).toBe(false);
    expect(report.findings[0]?.marker).toBe("whatsapp");
  });

  it("los marcadores declarados están congelados", () => {
    expect(CONTAMINATION_DOMAIN_MARKERS.length).toBeGreaterThanOrEqual(11);
    expect(CONTAMINATION_DOMAIN_MARKERS).toContain("whatspower");
    expect(CONTAMINATION_DOMAIN_MARKERS).toContain("vestro");
  });
});
