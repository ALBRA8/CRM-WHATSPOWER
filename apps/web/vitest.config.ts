import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  // El tsconfig dice `jsx: "preserve"` porque de JSX se encarga Next. Vitest
  // no es Next: sin esto compila el JSX al runtime clásico (`React.
  // createElement` sin importar React) y un componente no se puede dibujar
  // en una prueba (ver tests/unit/switch.test.ts).
  esbuild: { jsx: "automatic" },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
    // 2026-12-08 — La suite se corre también en la máquina del propietario y en
    // CI, y varias pruebas importan MÓDULOS de Next en caliente
    // (`await import("@/server/...")`): en frío eso tarda segundos, y con la
    // máquina cargada (menos de 1 GB libre) el límite de 5 s por defecto se
    // queda corto. Fallaban por tiempo `qr-ingest` (mediaInputQr) y
    // `secreto-zernio` (Instagram), y un hook de `instance-org` a los 10 s;
    // las tres pasan solas. 20 s sigue siendo un tope: un cuelgue real se
    // detecta, solo tarda más en delatarse.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
});
