/** `albra agent info` — muestra el manifest del agente (espejo de commands/agent.py). */

import { RUNTIME_VERSION } from "../../core/constants.ts";
import { create_default_identity, type AgentIdentity } from "../../core/identity.ts";
import type { CLIContext, CommandArgs, CommandDispatcher } from "../context.ts";
import { Formatter } from "../render.ts";

/** Registra el grupo `agent` en el despachador (equivale a register(subparsers)). */
export function register(dispatcher: CommandDispatcher): void {
  dispatcher.register({
    name: "agent",
    help: "agent manifest commands",
    description: "Inspect the registered agent's manifest.",
    handler: run,
  });
}

/** Resumen plano de la identidad (equivalente Node de manifest.summary()). */
function identity_summary(identity: AgentIdentity): Record<string, unknown> {
  return {
    name: identity.name,
    version: identity.version,
    seed_version: identity.seed_version,
    specialization: identity.specialization ?? "none",
    providers: identity.providers,
    ...(identity.description ? { description: identity.description } : {}),
  };
}

export function run(ctx: CLIContext, args: CommandArgs): number {
  const fmt = new Formatter(ctx.formatter_name);
  // Espejo argparse: `albra agent` sin subcomando equivale a `agent info`.
  const sub = args.positional[0] ?? "info";
  if (sub !== "info") {
    console.error(`error: subcomando agent desconocido: ${sub} (esperado: info)`);
    return 2;
  }
  const agent = ctx.default_agent;
  if (!agent) {
    // Fallback: identidad a nivel de runtime.
    const identity = create_default_identity();
    const snap = {
      agent_id: "seed",
      name: identity.name,
      version: RUNTIME_VERSION,
      seed_version: identity.seed_version,
      runtime_version: RUNTIME_VERSION,
      note: "no agent registered; showing seed identity",
    };
    fmt.render_kv(snap, "agent info (seed)");
    return 0;
  }
  fmt.render_kv(identity_summary(agent.identity), "agent info");
  return 0;
}
