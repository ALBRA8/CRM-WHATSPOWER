/**
 * CLIContext — estado compartido de los comandos CLI.
 *
 * Espejo Node de `cli/context.py`: guarda Runtime + ConfigManager +
 * Formatter y se construye perezosamente para que `--help` no arranque el
 * runtime. Define además el contrato mínimo de registro/despacho que en
 * Python resuelve argparse (CommandSpec/CommandDispatcher/CommandArgs).
 */

import { load_env_file } from "../config/loader.ts";
import { ConfigManager } from "../config/manager.ts";
import { Runtime } from "../runtime/runtime.ts";
import type { Agent } from "../runtime/agent.ts";

/** Argumentos que recibe el handler de un comando (equivalente de argparse.Namespace). */
export interface CommandArgs {
  /** Flags `--nombre`: string/número/boolean según cómo se parsearon. */
  flags: Record<string, string | number | boolean | undefined>;
  /** Tokens posicionales restantes tras el comando. */
  positional: string[];
}

/** Firma de un handler de comando (equivale a `func(ctx, args)` en Python). */
export type CommandHandler = (ctx: CLIContext, args: CommandArgs) => number | Promise<number>;

/** Descriptor de un subcomando (equivale a add_parser + set_defaults(func=...)). */
export interface CommandSpec {
  name: string;
  aliases?: string[];
  help: string;
  description?: string;
  handler: CommandHandler;
}

/** Receptor mínimo donde cada módulo registra sus subcomandos. */
export interface CommandDispatcher {
  register(spec: CommandSpec): void;
}

export interface CliContextInit {
  runtime: Runtime;
  config: ConfigManager;
  formatter_name?: string;
  extra?: Record<string, unknown>;
}

export interface CliContextBuildOptions {
  runtime?: Runtime;
  config?: ConfigManager;
  formatter?: string;
}

export class CLIContext {
  runtime: Runtime;
  config: ConfigManager;
  formatter_name: string;
  extra: Record<string, unknown>;

  constructor(init: CliContextInit) {
    this.runtime = init.runtime;
    this.config = init.config;
    this.formatter_name = init.formatter_name ?? "table";
    this.extra = init.extra ?? {};
  }

  /**
   * Construye el contexto (espejo de CLIContext.build de Python):
   * - config explícita: el llamador es dueño de su ciclo de vida (no se
   *   recarga env).
   * - runtime explícito sin config: se envuelve la config DEL runtime
   *   (objeto compartido) y se intenta cargar .env de forma no fatal.
   * - nada explícito: se carga env, se construye ConfigManager desde
   *   ALBRA_* y el runtime comparte ESA MISMA instancia de config.
   */
  static build(opts: CliContextBuildOptions = {}): CLIContext {
    const formatter_name = opts.formatter ?? "table";
    if (opts.config) {
      const runtime = opts.runtime ?? new Runtime();
      return new CLIContext({ runtime, config: opts.config, formatter_name });
    }
    if (opts.runtime) {
      try {
        load_env_file();
      } catch {
        // Un fallo de carga de env no debe tumbar la CLI.
      }
      return new CLIContext({
        runtime: opts.runtime,
        config: new ConfigManager(opts.runtime.config),
        formatter_name,
      });
    }
    try {
      load_env_file();
    } catch {
      // Un fallo de carga de env no debe tumbar la CLI.
    }
    const config = new ConfigManager();
    const runtime = new Runtime(config.config);
    return new CLIContext({ runtime, config, formatter_name });
  }

  /** Agente por defecto registrado en `extra["agents"]` (o null). */
  get default_agent(): Agent | null {
    const agents = this.extra["agents"];
    if (agents instanceof Map) {
      const first = agents.values().next();
      return first.done ? null : (first.value as Agent);
    }
    if (agents && typeof agents === "object") {
      const first = Object.values(agents as Record<string, Agent>)[0];
      return first ?? null;
    }
    return null;
  }
}

/** Construye un CLIContext desde los valores por defecto (CORE_ONLY friendly). */
export function make_default_context(formatter = "table"): CLIContext {
  return CLIContext.build({ formatter });
}
