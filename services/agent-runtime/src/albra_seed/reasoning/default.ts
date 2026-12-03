/**
 * Default reasoning engine (espejo de reasoning/default.py).
 *
 * Usa el LLMProvider (via el router de proveedores) cuando está disponible
 * para descomponer. Cae a una descomposición determinista basada en reglas
 * cuando no hay proveedor configurado (modo CORE_ONLY) — la ruta basada en
 * reglas delega en el Planner, que usa el esqueleto canónico.
 *
 * El motor NO contiene conocimiento de dominio.
 */

import type { LLMProvider } from "../providers/base.ts";
import {
  new_decomposed_step,
  new_decomposition,
  ReasoningEngine,
  type Decomposition,
  type DecomposedStep,
  type Plan,
  type Prioritization,
  type PriorityItem,
  type ValidationResult,
} from "./engine.ts";
import { Planner } from "./planner.ts";
import { PromptManager } from "./prompts.ts";

export class DefaultReasoningEngine extends ReasoningEngine {
  readonly name = "default";

  private readonly provider: LLMProvider | null;
  private readonly planner: Planner;
  private readonly prompts: PromptManager;

  constructor(deps: {
    provider?: LLMProvider | null;
    planner?: Planner;
    prompts?: PromptManager;
  } = {}) {
    super();
    this.provider = deps.provider ?? null;
    this.planner = deps.planner ?? new Planner();
    this.prompts = deps.prompts ?? new PromptManager();
  }

  // -------------------------------------------------------------- //
  // decompose                                                       //
  // -------------------------------------------------------------- //

  async decompose(task: string): Promise<Decomposition> {
    /** Descompone una tarea. Usa LLM si hay; si no, reglas. */
    if (this.provider === null) {
      return this.planner.decompose(task);
    }
    try {
      const decomp = await this.llm_decompose(task);
      if (decomp !== null) return decomp;
    } catch {
      // Un error del proveedor jamás mata el razonamiento — cae al fallback.
    }
    return this.planner.decompose(task);
  }

  private async llm_decompose(task: string): Promise<Decomposition | null> {
    if (this.provider === null) return null;
    const prompt = this.prompts.render("task_decomposition", { task });
    const response = await this.provider.complete({
      messages: [
        { role: "system", content: "You decompose tasks into steps." },
        { role: "user", content: prompt },
      ],
    });
    if (!response.content) return null;
    const steps = parse_steps(response.content);
    if (steps.length === 0) return null;
    return new_decomposition(task, steps, { source: "llm" });
  }

  // -------------------------------------------------------------- //
  // plan                                                            //
  // -------------------------------------------------------------- //

  async plan(decomposition: Decomposition): Promise<Plan> {
    /** Convierte una descomposición en un plan via el Planner. */
    return this.planner.plan(decomposition.task, null, { decomposition });
  }

  // -------------------------------------------------------------- //
  // prioritize                                                      //
  // -------------------------------------------------------------- //

  async prioritize(items: PriorityItem[]): Promise<Prioritization> {
    /** Ordena ítems por peso descendente (tiebreak determinista por id). */
    const ordered = [...items].sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      return a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0;
    });
    return {
      ordering: ordered.map((it) => it.item_id),
      rationale: "descending weight; id tiebreak",
      created_at: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------- //
  // validate                                                        //
  // -------------------------------------------------------------- //

  async validate(result: unknown): Promise<ValidationResult> {
    /** Validación estructural genérica de un resultado.
     *
     * Reglas (sin conocimiento de dominio):
     * - strings no vacíos pasan.
     * - objetos con claves pasan; objetos vacíos fallan.
     * - arrays pasan si no están vacíos.
     * - null / vacío falla con error claro.
     */
    const errors: string[] = [];
    const warnings: string[] = [];
    if (result === null || result === undefined) {
      return { is_valid: false, confidence: 0, errors: ["result is None"], warnings, metadata: {} };
    }
    if (typeof result === "string" && result.trim().length === 0) {
      return {
        is_valid: false,
        confidence: 0,
        errors: ["result is empty string"],
        warnings,
        metadata: {},
      };
    }
    if (
      (Array.isArray(result) && result.length === 0) ||
      (typeof result === "object" && !Array.isArray(result) && Object.keys(result).length === 0)
    ) {
      return {
        is_valid: false,
        confidence: 0,
        errors: [`result of type ${typeof result} is empty`],
        warnings,
        metadata: {},
      };
    }
    if (typeof result === "string") {
      warnings.push("result is a plain string; consider a structured model");
    }
    const kind = Array.isArray(result) ? "array" : typeof result;
    return {
      is_valid: true,
      confidence: warnings.length === 0 ? 0.9 : 0.7,
      errors,
      warnings,
      metadata: { type: kind },
    };
  }
}

/** Parseo best-effort de salida LLM a DecomposedStep. */
export function parse_steps(content: string): DecomposedStep[] {
  // Quita fences de código si están presentes.
  let text = content.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^`+/, "").replace(/`+$/, "").trim();
    if (text.toLowerCase().startsWith("json")) text = text.slice(4);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const steps: DecomposedStep[] = [];
  const raw_steps =
    data !== null && typeof data === "object" && Array.isArray((data as Record<string, unknown>)["steps"])
      ? ((data as Record<string, unknown>)["steps"] as unknown[])
      : [];
  for (let idx = 0; idx < raw_steps.length; idx++) {
    const item = raw_steps[idx];
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    steps.push(
      new_decomposed_step({
        title: typeof rec["title"] === "string" ? rec["title"] : `step-${idx}`,
        description: typeof rec["description"] === "string" ? rec["description"] : "",
        depends_on: Array.isArray(rec["depends_on"])
          ? (rec["depends_on"] as unknown[]).filter((d): d is string => typeof d === "string")
          : [],
        order: idx,
      }),
    );
  }
  return steps;
}
