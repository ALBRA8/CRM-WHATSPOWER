/**
 * TurnExecutor — consume un turno aceptado por el puente (fase 2 + hidratación).
 *
 * Ejecuta el agente de la organización (identidad D-014 `org:<org_id>`) y
 * entrega la respuesta POR LA API DEL BOT DEL CRM — nunca por la respuesta
 * HTTP del dispatch:
 *
 *   POST {ALBRA_CRM_BOT_API_URL}/api/bot/messages
 *   Authorization: Bearer <ALBRA_CRM_BOT_API_KEY>
 *   X-Org-Id: <organization.id>
 *   { conversationId, text, dispatchId: event_id, dropIfSuperseded: true }
 *
 * Ciclo del turno (todo por la API del CRM; sin fallbacks locales):
 *   RECEIVE -> HYDRATE (profile TTL 30 s + context?conversationId) -> REASON
 *   (bucle de tool-calling acotado, máx. 6 iteraciones, model = profile.llm.model,
 *   vía provider_router = CrmLlmProvider registrado en serve_main.ts) -> RESPOND
 *   (entrega). Gates limpios ANTES de pensar: humano activo (`humanActive`,
 *   `aiEnabled=false`, handoff) o IA en pausa (`aiPaused`) => no-op seco;
 *   `llm: null` => aborta sin llaves locales.
 *
 * Reglas del contrato de entrega:
 * - `dispatchId` = `event.event_id` y `dropIfSuperseded: true` SIEMPRE.
 * - 409 `dispatch_superado` / `409 ai_paused` son NO-OPS LIMPIOS (dropped),
 *   no errores: un mensaje más nuevo superó el dispatch o la IA está en
 *   pausa para el contacto.
 * - 5xx / fallo de red: reintento corto con backoff; si agota, el outcome
 *   queda registrado en memoria + auditoría (honesto, sin fingir entrega).
 * - Sin bot API configurada en development: modo `dry` (el turno corre,
 *   la entrega se registra como no-op seco). En PRODUCTION el puente
 *   responde 503 antes de aceptar nada (fail-closed, ver bridge.ts).
 */

import type { Runtime } from "../../albra_seed/runtime/runtime.ts";
import { Agent } from "../../albra_seed/runtime/agent.ts";
import type { RunContext, AgentResponse } from "../../albra_seed/core/types.ts";
import { create_specialized_identity } from "../../albra_seed/core/identity.ts";
import type { ExecutionRunner } from "../../albra_seed/execution/runner.ts";
import type { ExecutionTrace } from "../../albra_seed/execution/trace.ts";
import type { AuditLog } from "../../albra_seed/audit/normal.ts";
import type { MemoryManager } from "../../albra_seed/memory/manager.ts";
import type { ProviderRouter } from "../../albra_seed/providers/router.ts";
import type { ProviderChatMessage, ProviderToolCall } from "../../albra_seed/providers/base.ts";

import type { ConversationTurnReceived } from "./contracts.ts";
import { SUPERSEDED_NOOP_CODES } from "./contracts.ts";
import { crm_timeout_ms } from "./timeouts.ts";
import {
  CrmBotClient,
  MAX_TOOL_ITERATIONS,
  build_system_prompt,
  build_tool_specs,
  type CrmContext,
  type CrmProfile,
  type ToolOutcome,
} from "./bot_client.ts";

export interface BotApiConfig {
  base_url: string;
  api_key: string;
  timeout_ms?: number;
}

export interface DeliveryOutcome {
  delivered: boolean;
  /** true cuando el turno NO debe procesarse (superado / pausado / dry). */
  dropped: boolean;
  /** true cuando el drop es un no-op LIMPIO (409 del contrato o dry). */
  no_op: boolean;
  dry: boolean;
  status: number | null;
  reason: string | null;
  attempts: number;
}

export interface TurnExecutionResult {
  execution_id: string;
  org_id: string;
  content: string;
  delivery: DeliveryOutcome;
  memory_record_id: string | null;
}

export interface TurnExecutorOptions {
  bot_api?: BotApiConfig | null;
  max_attempts?: number;
  backoff_ms?: number;
}

/**
 * Efectos externos observables producidos durante un intento de turno.
 * Si cualquiera es true, `bridge.ts` NO debe reintentar el turno aunque
 * falle después (evita duplicar `/api/bot/messages` o repetir efectos de
 * herramientas en el CRM).
 */
export interface TurnSideEffects {
  delivered: boolean;
  /** true antes del primer fetch a `/api/bot/messages` (cubre entrega ambigua por timeout). */
  delivery_attempted: boolean;
  tool_effects: boolean;
}

const DELIVERY_PATH = "/api/bot/messages";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function delivery_noop(reason: string): DeliveryOutcome {
  return { delivered: false, dropped: true, no_op: true, dry: false, status: null, reason, attempts: 0 };
}

function delivery_dry(): DeliveryOutcome {
  return { delivered: false, dropped: true, no_op: true, dry: true, status: null, reason: "bot_api_not_configured", attempts: 0 };
}

/** Construye la tarea del agente a partir del evento firmado. */
export function build_turn_task(event: ConversationTurnReceived): string {
  const contact_label = event.contact.name ?? event.contact.identity;
  const test_tag = event.conversation.test ? " [test]" : "";
  const text = event.turn.text.length > 0 ? event.turn.text : "(mensaje sin texto)";
  const stage = event.contact.stage ? ` · etapa ${event.contact.stage}` : "";
  return `[${event.conversation.channel}${test_tag}] ${contact_label}${stage} escribe: ${text}`;
}

interface HydratedTurn {
  profile: CrmProfile;
  context: CrmContext;
}

export class TurnExecutor {
  private readonly runtime: Runtime;
  private readonly bot_api: BotApiConfig | null;
  private readonly client: CrmBotClient | null;
  private readonly max_attempts: number;
  private readonly backoff_ms: number;
  private agents = new Map<string, Agent>();

  constructor(runtime: Runtime, opts?: TurnExecutorOptions) {
    this.runtime = runtime;
    this.bot_api = opts?.bot_api ?? null;
    this.client = this.bot_api ? new CrmBotClient(this.bot_api, runtime.logger) : null;
    this.max_attempts = Math.max(1, opts?.max_attempts ?? 3);
    this.backoff_ms = opts?.backoff_ms ?? 150;
  }

  get bot_configured(): boolean {
    return this.bot_api !== null;
  }

  /** Agente por organización (identidad ligada D-014 `org:<org_id>`). */
  private agent_for(org_id: string): Agent {
    let agent = this.agents.get(org_id);
    if (!agent) {
      const identity = create_specialized_identity(`org:${org_id}`, "crm-dispatch", {
        description: "agente de organización instanciado por el puente de dispatch",
      });
      agent = new Agent(identity, this.runtime);
      this.agents.set(org_id, agent);
    }
    return agent;
  }

  /**
   * Ejecuta el turno completo: hidratación + bucle de herramientas (con traza
   * consultable por EXECUTION_RESULT) + entrega vía bot API + registro del
   * outcome en memoria org y auditoría. Lanza si el LOOP falla (la entrega
   * fallida se registra, no lanza).
   */
  async execute_turn(
    event: ConversationTurnReceived,
    ctx: RunContext,
    effects?: TurnSideEffects,
  ): Promise<TurnExecutionResult> {
    const agent = this.agent_for(ctx.org_id);
    const runner = this.runtime.get_component<ExecutionRunner>("execution_runner");
    const response = await runner.run_external(agent, ctx, (trace) =>
      this.run_turn_body(event, ctx, trace, effects),
    );
    const delivery = (response.metadata["delivery"] as DeliveryOutcome | undefined) ?? delivery_noop("no_delivery");

    // Outcome en memoria ORG-SCOPED (T9) + auditoría — nunca fingimos entrega.
    const memory = this.runtime.get_component<MemoryManager>("memory");
    const record = await memory.write({
      org_id: ctx.org_id,
      agent_id: ctx.agent_id,
      domain: "crm",
      user_id: event.contact.id,
      context_id: event.conversation.id,
      content: JSON.stringify({
        kind: "crm.delivery",
        event_id: event.event_id,
        conversation_id: event.conversation.id,
        channel: event.conversation.channel,
        delivered: delivery.delivered,
        dropped: delivery.dropped,
        no_op: delivery.no_op,
        dry: delivery.dry,
        status: delivery.status,
        reason: delivery.reason,
        response_chars: response.content.length,
      }),
      metadata: { event_id: event.event_id, delivery, phase: "dispatch_result" },
      confidence: 0.5,
    });
    const audit = this.runtime.try_get_component<AuditLog>("audit_logger");
    audit?.append({
      actor: `agent:${ctx.agent_id}`,
      action: "crm.delivery",
      resource: event.event_id,
      outcome: delivery.delivered ? "allow" : delivery.no_op ? "info" : "error",
      details: { delivery },
      correlation_id: ctx.correlation_id,
      org_id: ctx.org_id,
    });

    return {
      execution_id: ctx.execution_id,
      org_id: ctx.org_id,
      content: response.content,
      delivery,
      memory_record_id: record.id,
    };
  }

  /**
   * 2026-12-14 — Qué pasa cuando un turno se ABORTA (proveedor LLM caído,
   * timeout, error inesperado): la conversación pasa a una persona con el
   * motivo `error` del catálogo del CRM.
   *
   * Decisión del dueño (2026-12-16): si un turno falla, el cliente queda en
   * silencio hasta que responda un humano; la bandeja saca la conversación de
   * la IA y la deja «para humano», igual que hace el despacho del CRM cuando
   * el cerebro no contesta. El aviso automático por nicho queda como ampliación
   * futura (no implementado). Idempotente en el CRM (solo escribe en la transición).
   */
  async handoff_por_fallo(
    event: ConversationTurnReceived,
    error: unknown,
  ): Promise<{ ok: boolean; detail: string | null }> {
    if (!this.client) return { ok: false, detail: "sin_bot_api" };
    const org_id = event.organization.id;
    const conversation_id = event.conversation.id;
    try {
      const outcome = await this.client.escalar_humano(org_id, conversation_id, "error");
      this.runtime.logger.warn("crm.turn_abort_handoff", {
        event_id: event.event_id,
        conversation_id,
        org_id,
        ok: outcome.ok,
        reason: "error",
        detail: outcome.ok ? null : outcome.error,
        error: error instanceof Error ? error.message : String(error),
      });
      return { ok: outcome.ok, detail: outcome.ok ? null : outcome.error };
    } catch (e) {
      this.runtime.logger.error("crm.turn_abort_handoff_failed", {
        event_id: event.event_id,
        conversation_id,
        org_id,
        error: e instanceof Error ? e.message : String(e),
      });
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Cuerpo del turno bajo la traza: RECEIVE -> HYDRATE -> REASON -> RESPOND. */
  private async run_turn_body(
    event: ConversationTurnReceived,
    ctx: RunContext,
    trace: ExecutionTrace,
    effects?: TurnSideEffects,
  ): Promise<AgentResponse> {
    const respond = (content: string, delivery: DeliveryOutcome, extra?: Record<string, unknown>): AgentResponse => ({
      content,
      execution_id: ctx.execution_id,
      correlation_id: ctx.correlation_id,
      metadata: { provider: this.bot_api ? "crm_proxy" : "noop", delivery, ...extra },
    });

    // ---- RECEIVE ---------------------------------------------------------
    await trace.step("RECEIVE", { event_id: event.event_id }, async () => build_turn_task(event));

    // ---- HYDRATE (perfil + contexto; gates ANTES de pensar) ---------------
    const hydrated = await trace.step(
      "HYDRATE",
      { conversation_id: event.conversation.id, conversationId_query: true },
      () => this.hydrate(event),
    );
    if (!hydrated.ok) {
      // Aborto LIMPIO: sin perfil/contexto/llave no hay turno — jamás un
      // fallback local. Sin bot API (development) es el no-op seco de siempre.
      const delivery = hydrated.reason === "bot_api_not_configured" ? delivery_dry() : delivery_noop(hydrated.reason);
      return respond("", delivery, { dropped_reason: hydrated.reason });
    }
    const gates = turn_gates(event, hydrated.value.context);
    if (gates) {
      return respond("", delivery_noop(gates), { dropped_reason: gates });
    }

    // "Escribiendo…" (best-effort: el resultado jamás bloquea el turno).
    const client = this.client;
    if (client) await trace.step("TYPING", undefined, () => client.typing(ctx.org_id, event.conversation.id));

    // ---- REASON: bucle de tool-calling acotado ----------------------------
    const text = await trace.step(
      "REASON",
      { provider: "crm_proxy", model: hydrated.value.profile.llm?.model ?? null, max_iterations: MAX_TOOL_ITERATIONS },
      () => this.run_tool_loop(event, ctx, hydrated.value, effects),
    );

    // ---- RESPOND: entrega por la API del bot ------------------------------
    const delivery = await trace.step("RESPOND", { chars: text.length }, () =>
      this.deliver(text, event, ctx.correlation_id, effects),
    );
    return respond(text, delivery);
  }

  /** Hidratación: perfil (TTL 30 s por org) + contexto por conversationId. */
  private async hydrate(event: ConversationTurnReceived): Promise<
    { ok: true; value: HydratedTurn } | { ok: false; reason: string }
  > {
    if (!this.client) {
      // Dry honesto (development sin bot API): production 503 antes de aquí.
      return { ok: false, reason: "bot_api_not_configured" };
    }
    const profile = await this.client.hydrated_profile(event.organization.id);
    if (!profile) return { ok: false, reason: "profile_unavailable" };
    if (!profile.llm) {
      // Sin llave de IA el negocio no quiere que el agente piense: aborta.
      return { ok: false, reason: "llm_not_configured" };
    }
    const context = await this.client.hydrated_context(event.organization.id, event.conversation.id);
    if (!context) return { ok: false, reason: "context_unavailable" };
    return { ok: true, value: { profile, context } };
  }

  /**
   * Bucle de tool-calling acotado (máx. 6 iteraciones) con el proveedor del
   * CRM (provider_router -> CrmLlmProvider) y el model del perfil.
   */
  private async run_tool_loop(
    event: ConversationTurnReceived,
    ctx: RunContext,
    hydrated: HydratedTurn,
    effects?: TurnSideEffects,
  ): Promise<string> {
    const router = this.runtime.get_component<ProviderRouter>("provider_router");
    const model = hydrated.profile.llm!.model;
    const tools = build_tool_specs(hydrated.profile.profile.tools);
    const messages: ProviderChatMessage[] = [
      { role: "system", content: build_system_prompt(hydrated.profile, hydrated.context) },
      { role: "user", content: build_turn_task(event) },
    ];

    for (let iteration = 1; iteration <= MAX_TOOL_ITERATIONS; iteration++) {
      const completion = await router.complete({
        model,
        messages,
        tools: tools.length > 0 ? tools : undefined,
        tool_choice: "auto",
        metadata: { org_id: ctx.org_id, event_id: event.event_id },
      });
      const calls = completion.tool_calls ?? [];
      if (calls.length === 0) {
        // Respuesta final del modelo.
        return completion.content;
      }
      messages.push({
        role: "assistant",
        content: completion.content,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      });
      for (const call of calls) {
        const outcome = await this.execute_tool(call, event, ctx, hydrated, effects);
        messages.push({
          role: "tool",
          content: JSON.stringify(outcome),
          tool_call_id: call.id,
        });
      }
    }
    // Límite alcanzado: cierre SIN herramientas para que el turno no se cuelgue.
    const closing = await router.complete({
      model,
      messages,
      tool_choice: "none",
      metadata: { org_id: ctx.org_id, event_id: event.event_id, closing: true },
    });
    return closing.content;
  }

  /** Ejecuta UNA llamada de herramienta contra los endpoints del CRM. */
  private async execute_tool(
    call: ProviderToolCall,
    event: ConversationTurnReceived,
    ctx: RunContext,
    hydrated: HydratedTurn,
    effects?: TurnSideEffects,
  ): Promise<ToolOutcome> {
    const client = this.client!;
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(call.function.arguments || "{}");
      if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
    } catch {
      return { ok: false, error: `${call.function.name}: argumentos JSON inválidos` };
    }
    const org_id = event.organization.id;
    switch (call.function.name) {
      case "guardar_ficha": {
        const ficha = args["ficha"];
        if (!ficha || typeof ficha !== "object") {
          return { ok: false, error: "guardar_ficha: falta el objeto ficha" };
        }
        if (effects) effects.tool_effects = true;
        return client.guardar_ficha(org_id, event.conversation.id, ficha as Record<string, unknown>);
      }
      case "mover_etapa": {
        const stage = typeof args["stage"] === "string" ? (args["stage"] as string).trim() : null;
        const stage_id = stage ?? (typeof args["stageId"] === "string" ? (args["stageId"] as string).trim() : null);
        if (!stage_id) return { ok: false, error: "mover_etapa: falta stage (el nombre o id de la etapa)" };
        // Validación local ANTES de llamar al CRM: sólo etapas permitidas
        // (lead.nextStages del contexto — adelante y abiertas; por id o nombre).
        const allowed = hydrated.context.lead?.nextStages ?? [];
        if (!hydrated.context.lead) {
          return { ok: false, error: "mover_etapa: la persona no tiene lead en el pipeline" };
        }
        const pedido = stage_id.trim().toLowerCase();
        const permitida = allowed.find(
          (s) => s.id.toLowerCase() === pedido || s.name.toLowerCase() === pedido,
        );
        if (!permitida) {
          return {
            ok: false,
            error: `mover_etapa: etapa "${stage_id}" no permitida (permitidas: ${allowed.map((s) => s.name).join(", ") || "ninguna"})`,
          };
        }
        if (effects) effects.tool_effects = true;
        return client.mover_etapa(org_id, event.conversation.id, permitida.name);
      }
      case "escalar_humano": {
        const reason = typeof args["reason"] === "string" ? (args["reason"] as string) : null;
        if (!reason) return { ok: false, error: "escalar_humano: falta reason" };
        if (effects) effects.tool_effects = true;
        return client.escalar_humano(org_id, event.conversation.id, reason);
      }
      case "consultar_disponibilidad": {
        const date = typeof args["date"] === "string" ? (args["date"] as string) : null;
        if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return { ok: false, error: "consultar_disponibilidad: date debe ser YYYY-MM-DD" };
        }
        return client.consultar_disponibilidad(org_id, date);
      }
      case "agendar_cita": {
        const slot = typeof args["slot"] === "string" ? (args["slot"] as string) : null;
        if (!slot) return { ok: false, error: "agendar_cita: falta slot" };
        const connector = typeof args["connector"] === "string" ? (args["connector"] as string) : undefined;
        if (effects) effects.tool_effects = true;
        return client.agendar_cita(org_id, event.conversation.id, slot, connector);
      }
      default:
        return { ok: false, error: `herramienta desconocida: ${call.function.name}` };
    }
  }

  /** Entrega con reintento corto y no-ops limpios del contrato. */
  async deliver(
    text: string,
    event: ConversationTurnReceived,
    correlation_id: string,
    effects?: TurnSideEffects,
  ): Promise<DeliveryOutcome> {
    if (!this.bot_api) {
      // Development: no-op seco honesto (production 503 antes de llegar aquí).
      return delivery_dry();
    }
    const url = new URL(DELIVERY_PATH, this.bot_api.base_url).toString();
    const body = JSON.stringify({
      conversationId: event.conversation.id,
      text,
      dispatchId: event.event_id,
      dropIfSuperseded: true,
    });
    const timeout_ms = crm_timeout_ms(this.bot_api.timeout_ms);
    let last_error = "unknown_error";
    // Marcar ANTES del primer fetch a `/api/bot/messages`: si se aborta por
    // timeout tras haberlo procesado el CRM, la entrega es ambigua y no debe
    // reintentarse el turno (evita duplicar el mensaje al cliente).
    if (effects) effects.delivery_attempted = true;

    for (let attempt = 1; attempt <= this.max_attempts; attempt++) {
      const controller = new AbortController();
      const iniciado = Date.now();
      const timer = setTimeout(() => controller.abort(), timeout_ms);
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.bot_api.api_key}`,
            "x-org-id": event.organization.id,
            "x-correlation-id": correlation_id,
          },
          body,
          signal: controller.signal,
        });
        if (response.ok) {
          if (effects) effects.delivered = true;
          return {
            delivered: true,
            dropped: false,
            no_op: false,
            dry: false,
            status: response.status,
            reason: null,
            attempts: attempt,
          };
        }
        if (response.status === 409) {
          const code = await superseded_code_of(response);
          if (code) {
            // No-op limpio del contrato: no es un error.
            return {
              delivered: false,
              dropped: true,
              no_op: true,
              dry: false,
              status: 409,
              reason: code,
              attempts: attempt,
            };
          }
          return {
            delivered: false,
            dropped: false,
            no_op: false,
            dry: false,
            status: 409,
            reason: "bot_api_conflict",
            attempts: attempt,
          };
        }
        if (response.status >= 500) {
          last_error = `bot_api_server_error_${response.status}`;
          // reintenta (backoff)
        } else {
          // 4xx permanente: sin reintento, registrado honestamente.
          return {
            delivered: false,
            dropped: false,
            no_op: false,
            dry: false,
            status: response.status,
            reason: `bot_api_client_error_${response.status}`,
            attempts: attempt,
          };
        }
      } catch (error) {
        last_error =
          error instanceof Error && error.name === "AbortError"
            ? "bot_api_timeout"
            : `bot_api_network_error: ${error instanceof Error ? error.message : String(error)}`;
        // 2026-12-14 — El intento abortado deja rastro con URL, número de
        // intento y ms transcurridos (antes solo se veía «bot_api_timeout»).
        if ((error as { name?: string } | null)?.name === "AbortError") {
          this.runtime.logger.warn("crm.delivery_abort", {
            url,
            attempt,
            max_attempts: this.max_attempts,
            elapsed_ms: Date.now() - iniciado,
            timeout_ms,
          });
          // Entrega ambigua: el CRM pudo haber procesado el POST antes del
          // timeout; no reintentar el envío ni el turno, abortar hacia handoff.
          throw new Error("bot_api_timeout");
        }
        // reintenta
      } finally {
        clearTimeout(timer);
      }
      if (attempt < this.max_attempts) await sleep(this.backoff_ms * attempt);
    }
    return {
      delivered: false,
      dropped: false,
      no_op: false,
      dry: false,
      status: null,
      reason: last_error,
      attempts: this.max_attempts,
    };
  }
}

/**
 * Gates LIMPIOS antes de pensar: humano al control o IA en pausa => no-op.
 * `humanActive` es campo defensivo; el CRM real publica `conversation.aiEnabled`
 * (false con handoff o pausa) y `contact.aiPaused` llega también en el evento.
 */
function turn_gates(event: ConversationTurnReceived, context: CrmContext): string | null {
  if (event.contact.aiPaused === true || context.contact.aiPaused === true) return "ai_paused";
  if (context.humanActive === true) return "human_active";
  if (context.conversation.aiEnabled === false || context.conversation.handoffAt) return "human_active";
  return null;
}

/** Lee el código de error del envelope 409 del gateway (D-013). */
async function superseded_code_of(response: Response): Promise<string | null> {
  try {
    const text = await response.text();
    const parsed = JSON.parse(text) as { error?: { code?: unknown }; code?: unknown };
    const code = parsed?.error?.code ?? parsed?.code;
    if (typeof code === "string" && (SUPERSEDED_NOOP_CODES as readonly string[]).includes(code)) {
      return code;
    }
    return null;
  } catch {
    return null;
  }
}
