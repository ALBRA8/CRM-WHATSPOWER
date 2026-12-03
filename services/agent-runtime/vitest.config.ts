import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 20000,
    hookTimeout: 20000,
    // Cada archivo de test corre en su propio fork: bases SQLite temporales
    // y el AsyncLocalStorage quedan aislados entre suites.
    pool: "forks",
    reporters: ["default"],
  },
});
