/**
 * Commands subpackage — un archivo por grupo de comandos CLI.
 *
 * Espejo Node de `cli/commands/__init__.py`. Cada módulo expone:
 *     register(dispatcher) -> void
 *
 * `dispatcher` es el registro de subcomandos (equivalente Node de los
 * subparsers argparse); el contexto se construye perezosamente al invocar
 * para que `--help` no arranque el runtime.
 */

export { register as register_agent } from "./agent.ts";
export { register as register_audit } from "./audit.ts";
export { register as register_capabilities } from "./capabilities.ts";
export { register as register_config } from "./config.ts";
export { register as register_doctor } from "./doctor.ts";
export { register as register_execution } from "./execution.ts";
export { register as register_health } from "./health.ts";
export { register as register_memory } from "./memory.ts";
export { register as register_providers } from "./providers.ts";
export { register as register_skills } from "./skills.ts";
export { register as register_tools } from "./tools.ts";
