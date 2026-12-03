/**
 * CLI entry point — main con subcomandos.
 *
 * Espejo Node de `cli/cli.py` (argparse -> despacho manual, SIN dependencias).
 * Cada grupo de comandos vive en cli/commands/ y se registra aquí.
 *
 * Usage:
 *     albra-node health
 *     albra-node agent info
 *     albra-node doctor
 *     albra-node capabilities
 *     albra-node providers
 *     albra-node tools
 *     albra-node skills
 *     albra-node memory
 *     albra-node execution
 *     albra-node audit
 *     albra-node config
 *
 * Cada subcomando soporta `--format {table,json,yaml}`.
 * Extras Node conservados: audit:verify, birth, run, help.
 */

import { Agent } from "../runtime/agent.ts";
import { create_default_identity } from "../core/identity.ts";
import { RUNTIME_VERSION } from "../core/constants.ts";
import { ChainVerifier } from "../audit/verifier.ts";
import type { TamperEvidentAuditLog } from "../audit/tamper_evident.ts";
import {
  make_default_context,
  type CLIContext,
  type CommandArgs,
  type CommandDispatcher,
  type CommandSpec,
} from "./context.ts";
import {
  register_agent,
  register_audit,
  register_capabilities,
  register_config,
  register_doctor,
  register_execution,
  register_health,
  register_memory,
  register_providers,
  register_skills,
  register_tools,
} from "./commands/index.ts";

export interface CliResult {
  exit_code: number;
}

const PROG = "albra-node";
const EPILOG = "ALBRA AGENT SEED v1.0 — universal CLI. No domain commands. CORE_ONLY safe.";

const FORMAT_CHOICES = ["table", "json", "yaml"] as const;

// Registro de subcomandos (equivalente Node de los subparsers argparse).
const REGISTRY = new Map<string, CommandSpec>();
let registered = false;

function make_dispatcher(): CommandDispatcher {
  return {
    register(spec: CommandSpec): void {
      REGISTRY.set(spec.name, spec);
      for (const alias of spec.aliases ?? []) REGISTRY.set(alias, spec);
    },
  };
}

/** Registra todos los grupos de comandos (idempotente). */
function ensure_registered(): void {
  if (registered) return;
  registered = true;
  const d = make_dispatcher();
  // Grupos espejo del Python (mismo orden que cli.py).
  register_health(d);
  register_agent(d);
  register_doctor(d);
  register_capabilities(d);
  register_providers(d);
  register_tools(d);
  register_skills(d);
  register_memory(d);
  register_execution(d);
  register_audit(d);
  register_config(d);

  // ---- Extras Node (comportamiento previo de cli.ts conservado) ----
  d.register({
    name: "audit:verify",
    help: "verifica cadena tamper-evident",
    handler: (ctx: CLIContext) => {
      const chain = ctx.runtime.get_component<TamperEvidentAuditLog>("tamper_evident_audit");
      const result = ChainVerifier.verify_chain(chain.entries);
      console.log(JSON.stringify(result, null, 2));
      return result.valid ? 0 : 1;
    },
  });
  d.register({
    name: "birth",
    help: "ejecuta el birth contract",
    handler: async (ctx: CLIContext) => {
      const snapshot = await ctx.runtime.birth();
      console.log(JSON.stringify(snapshot, null, 2));
      const ok =
        snapshot.agent_loop_ok && snapshot.memory_ok && snapshot.audit_ok && snapshot.runtime_ready;
      return ok ? 0 : 1;
    },
  });
  d.register({
    name: "run",
    help: 'corre el agente (Mock en CORE_ONLY): albra-node run "<tarea>"',
    handler: async (ctx: CLIContext, args: CommandArgs) => {
      const task = args.positional[0];
      if (!task) {
        console.error("uso: albra-node run \"<tarea>\"");
        return 2;
      }
      const agent = new Agent(create_default_identity("cli-agent"), ctx.runtime);
      const response = await agent.run(task);
      console.log(response.content);
      return 0;
    },
  });
  d.register({
    name: "help",
    help: "muestra esta ayuda",
    handler: () => {
      print_help();
      return 0;
    },
  });
}

/** Líneas de ayuda (espejo de parser.print_help()). */
function help_lines(): string[] {
  const specs: CommandSpec[] = [];
  const seen = new Set<string>();
  for (const spec of REGISTRY.values()) {
    if (seen.has(spec.name)) continue;
    seen.add(spec.name);
    specs.push(spec);
  }
  const width = Math.max(...specs.map((s) => s.name.length)) + 2;
  const lines = [
    `usage: ${PROG} <comando> [--format {table,json,yaml}] [--version]`,
    "",
    EPILOG,
    "",
    "comandos:",
    ...specs.map((s) => {
      const aliases = s.aliases?.length ? ` [alias: ${s.aliases.join(", ")}]` : "";
      return `  ${s.name.padEnd(width)} ${s.help}${aliases}`;
    }),
    "",
    "opciones:",
    "  --format {table,json,yaml}  output format (default: table)",
    "  --version                   print version and exit",
    "  -h, --help                  muestra esta ayuda",
  ];
  return lines;
}

function print_help(out: (line: string) => void = (line) => console.log(line)): void {
  for (const line of help_lines()) out(line);
}

/**
 * Espejo de build_parser(): expone los comandos registrados y la ayuda.
 * El parseo real es manual (parseArgs propio, sin dependencias).
 */
export function build_parser(): {
  commands: string[];
  print_help(out?: (line: string) => void): void;
} {
  ensure_registered();
  return {
    commands: [...new Set(REGISTRY.keys())].filter((n) => REGISTRY.get(n)?.name === n),
    print_help(out?: (line: string) => void): void {
      print_help(out);
    },
  };
}

interface ParsedInvocation {
  format: string;
  version: boolean;
  help: boolean;
  command: string | null;
  flags: Record<string, string | number | boolean | undefined>;
  positional: string[];
  invalid_format: boolean;
}

/** Convertir a número los flags numéricos (espejo de type=int de argparse). */
function maybe_number(value: string): string | number {
  return /^[+-]?\d+$/.test(value) ? Number(value) : value;
}

/** Parseo manual de argv (equivalente mínimo de argparse). */
function parse_argv(argv: string[]): ParsedInvocation {
  const parsed: ParsedInvocation = {
    format: "table",
    version: false,
    help: false,
    command: null,
    flags: {},
    positional: [],
    invalid_format: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--format") {
      const value = argv[i + 1];
      if (value !== undefined && (FORMAT_CHOICES as readonly string[]).includes(value)) {
        parsed.format = value;
        i++;
      } else {
        parsed.invalid_format = true;
      }
    } else if (token === "--version") {
      parsed.version = true;
    } else if (token === "--help" || token === "-h") {
      parsed.help = true;
    } else if (token.startsWith("--")) {
      const name = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        parsed.flags[name] = maybe_number(next);
        i++;
      } else {
        parsed.flags[name] = true;
      }
    } else {
      parsed.positional.push(token);
    }
  }
  parsed.command = parsed.positional.shift() ?? null;
  return parsed;
}

/** CLI entry point. Devuelve el código de salida del proceso. */
export async function main(argv: string[] = process.argv.slice(2)): Promise<CliResult> {
  ensure_registered();
  const parsed = parse_argv(argv);

  if (parsed.version) {
    console.log(RUNTIME_VERSION);
    return { exit_code: 0 };
  }
  if (parsed.invalid_format) {
    console.error(`error: --format debe ser uno de ${FORMAT_CHOICES.join("|")}`);
    return { exit_code: 2 };
  }
  if (parsed.help || !parsed.command) {
    // Sin comando (o --help): ayuda y salida 0 (espejo de cli.py).
    print_help();
    return { exit_code: 0 };
  }
  const spec = REGISTRY.get(parsed.command);
  if (!spec) {
    console.error(`error: comando desconocido: ${parsed.command}`);
    console.error(`ejecuta "${PROG} --help" para ver los comandos disponibles`);
    return { exit_code: 2 };
  }

  // Contexto perezoso: sólo se construye cuando el comando corre.
  const ctx = make_default_context(parsed.format);
  let started = false;
  try {
    // El runtime Node expone sus componentes tras startup() (comportamiento
    // previo de la CLI Node conservado).
    if (ctx.runtime.lifecycle.phase === "uninitialized") {
      await ctx.runtime.startup();
      started = true;
    }
    const exit_code = await spec.handler(ctx, { flags: parsed.flags, positional: parsed.positional });
    return { exit_code: exit_code || 0 };
  } catch (error) {
    if ((error as { code?: string })?.code === "SIGINT") {
      console.error("\ninterrupted");
      return { exit_code: 130 };
    }
    const name = error instanceof Error ? error.name : typeof error;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`error: ${name}: ${message}`);
    return { exit_code: 1 };
  } finally {
    if (started) await ctx.runtime.shutdown();
  }
}

// Ejecución directa: node --experimental-strip-types src/albra_seed/cli/cli.ts
if (process.argv[1]?.includes("cli.ts")) {
  main().then((result) => process.exit(result.exit_code)).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
