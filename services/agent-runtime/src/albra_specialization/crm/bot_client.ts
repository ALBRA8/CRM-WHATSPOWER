/**
 * Cliente de la API bot del CRM (§5 de CONTRATOS_INTEGRACION) para el
 * TurnExecutor — hidratación y herramientas.
 *
 * - `GET /api/bot/profile` con caché en memoria TTL 30 s POR ORGANIZACIÓN:
 *   lo que el dueño editó en la UI no necesita re-leerse en cada turno, pero
 *   sí reflejar cambios en segundos. `llm: null` => el turno aborta limpio
 *   (sin llave de IA el runtime NO tiene fallbacks locales).
 * - `GET /api/bot/context?conversationId=...` — OBLIGATORIO por
 *   `conversationId` y NUNCA por `identity`: la ruta del CRM excluye las
 *   conversaciones `isTest` del Laboratorio cuando se consulta por identidad,
 *   y el dispatch siempre trae la conversación concreta.
 * - Herramientas del agente mapeadas 1:1 a los endpoints del CRM
 *   (`guardar_ficha`, `mover_etapa`, `escalar_humano`, `consultar_disponibilidad`,
 *   `agendar_cita`), filtradas por `profile.profile.tools` con `escalar_humano`
 *   SIEMPRE activa (red de seguridad, spec 034 D2).
 *
 * Todo vive en albra_specialization/crm: la semilla no conoce este dominio.
 */

import type { ProviderToolSpec } from "../../albra_seed/providers/base.ts";
import type { BotApiConfig } from "./turn_executor.ts";
import { crm_timeout_ms, type AbortLogger } from "./timeouts.ts";

/** Perfil publicado por GET /api/bot/profile (serializeBotProfile del CRM). */
export interface CrmProfile {
  profile: {
    name: string;
    tone: string | null;
    instructions: string | null;
    escalationRules: string | null;
    greeting: string | null;
    role: string;
    tools: string[];
  };
  kb: string;
  resources: { label: string; url: string }[];
  llm: { path: string; model: string } | null;
}

/** Contexto publicado por GET /api/bot/context?conversationId=... */
export interface CrmContext {
  contact: {
    id: string;
    name: string | null;
    identity: string;
    channel?: string | null;
    phone?: string | null;
    ficha?: Record<string, unknown>;
    aiPaused?: boolean | null;
  };
  conversation: {
    id: string;
    aiEnabled: boolean;
    handoffAt: string | null;
    windowOpen: boolean;
    windowRemainingMs?: number;
  };
  /** Campo defensivo: algunos despliegues lo exponen; el CRM real usa aiEnabled. */
  humanActive?: boolean;
  /**
   * `nextStages` tal como lo publica el CRM: objetos `{ id, name }` (el nombre
   * es lo que el modelo lee; el id lo acepta la ruta). Un CRM que publicara
   * strings puros se normaliza a `{ id, name }`.
   */
  lead: { id: string; stageName: string; nextStages: { id: string; name: string }[] } | null;
  adOrigen?: Record<string, unknown> | null;
  booking?: Record<string, unknown> | null;
}

export const PROFILE_CACHE_TTL_MS = 30_000;
/**
 * TTL CORTO para el estado «sin llave de IA» (`llm: null`): el negocio pone la
 * llave en Ajustes → IA y espera que el agente la use en segundos, no tras
 * medio minuto; y una instalación que arranca ANTES de configurar la llave
 * (el arranque unificado despacha su turno de cableado antes de que el smoke
 * ponga la credencial) no debe quedar envenenada media lectura. El perfil
 * EDITABLE se cachea 30 s; la AUSENCIA de llave, solo unos segundos.
 */
export const PROFILE_SIN_LLM_TTL_MS = 5_000;
/** Máximo de iteraciones del bucle de tool-calling por turno. */
export const MAX_TOOL_ITERATIONS = 6;

interface CachedProfile {
  at: number;
  profile: CrmProfile;
}

export type ToolOutcome = { ok: true; data: unknown } | { ok: false; error: string };

export class CrmBotClient {
  readonly bot_api: BotApiConfig;
  private profiles = new Map<string, CachedProfile>();
  private readonly log: AbortLogger | null;

  constructor(bot_api: BotApiConfig, log?: AbortLogger | null) {
    if (!bot_api.base_url || !bot_api.api_key) {
      throw new Error("CrmBotClient exige ALBRA_CRM_BOT_API_URL y ALBRA_CRM_BOT_API_KEY");
    }
    this.bot_api = bot_api;
    this.log = log ?? null;
  }

  get bot_configured(): boolean {
    return true;
  }

  /** Invalida la caché de perfiles (solo pruebas). */
  reset_profile_cache(): void {
    this.profiles.clear();
  }

  private async request(
    method: "GET" | "POST" | "PUT",
    path: string,
    org_id: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    const controller = new AbortController();
    const url = new URL(path, this.bot_api.base_url);
    const timeout_ms = crm_timeout_ms(this.bot_api.timeout_ms);
    const iniciado = Date.now();
    const timer = setTimeout(() => controller.abort(), timeout_ms);
    try {
      const response = await fetch(url, {
        method,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.bot_api.api_key}`,
          "x-org-id": org_id,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      const text = await response.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text.slice(0, 200) };
      }
      return { status: response.status, json };
    } catch (error) {
      // 2026-12-14 — Un aborto deja rastro: antes solo se veía «This operation
      // was aborted» sin URL ni tiempo. Se registra la URL, el intento (este
      // cliente no reintenta: siempre 1) y los ms transcurridos.
      if ((error as { name?: string } | null)?.name === "AbortError") {
        this.log?.warn("crm.bot_client_abort", {
          url: url.toString(),
          method,
          attempt: 1,
          elapsed_ms: Date.now() - iniciado,
          timeout_ms,
        });
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Perfil por organización con TTL 30 s. `null` si el CRM no lo publica
   * (404 no_profile / 409 no_org) o si la instancia no tiene proveedor de IA
   * (`llm: null`): el turno se aborta limpio, sin fallbacks locales.
   */
  async hydrated_profile(org_id: string): Promise<CrmProfile | null> {
    const cached = this.profiles.get(org_id);
    // El estado «sin llave de IA» caduca EN SECONDS (ver PROFILE_SIN_LLM_TTL_MS):
    // el dueño configura la llave y el agente la usa sin esperar el TTL largo.
    if (cached && Date.now() - cached.at < (cached.profile.llm ? PROFILE_CACHE_TTL_MS : PROFILE_SIN_LLM_TTL_MS)) {
      return cached.profile;
    }
    const { status, json } = await this.request("GET", "/api/bot/profile", org_id);
    if (status !== 200 || json === null || typeof json !== "object") return null;
    const parsed = json as Record<string, unknown>;
    const profile = parsed["profile"];
    if (!profile || typeof profile !== "object") return null;
    const hydrated: CrmProfile = {
      profile: {
        name: String(profile_record(profile)["name"] ?? ""),
        tone: as_nullable_string(profile_record(profile)["tone"]),
        instructions: as_nullable_string(profile_record(profile)["instructions"]),
        escalationRules: as_nullable_string(profile_record(profile)["escalationRules"]),
        greeting: as_nullable_string(profile_record(profile)["greeting"]),
        role: String(profile_record(profile)["role"] ?? "calificador"),
        tools: Array.isArray(profile_record(profile)["tools"])
          ? (profile_record(profile)["tools"] as string[]).filter((t) => typeof t === "string")
          : [],
      },
      kb: typeof parsed["kb"] === "string" ? (parsed["kb"] as string) : "",
      resources: Array.isArray(parsed["resources"]) ? (parsed["resources"] as { label: string; url: string }[]) : [],
      llm:
        parsed["llm"] && typeof parsed["llm"] === "object" && profile_record(parsed["llm"])["model"]
          ? {
              path: String(profile_record(parsed["llm"])["path"] ?? "/api/bot/llm"),
              model: String(profile_record(parsed["llm"])["model"]),
            }
          : null,
    };
    this.profiles.set(org_id, { at: Date.now(), profile: hydrated });
    return hydrated;
  }

  /**
   * Contexto del turno por `conversationId` (NUNCA por `identity`: el
   * Laboratorio quedaría excluido). `null` si el CRM no lo publica.
   */
  async hydrated_context(org_id: string, conversation_id: string): Promise<CrmContext | null> {
    const { status, json } = await this.request(
      "GET",
      `/api/bot/context?conversationId=${encodeURIComponent(conversation_id)}`,
      org_id,
    );
    if (status !== 200 || json === null || typeof json !== "object") return null;
    const parsed = json as Record<string, unknown>;
    const contact = parsed["contact"];
    const conversation = parsed["conversation"];
    if (!contact || !conversation || typeof contact !== "object" || typeof conversation !== "object") {
      return null;
    }
    const lead_raw = parsed["lead"];
    return {
      contact: {
        id: String(profile_record(contact)["id"] ?? ""),
        name: as_nullable_string(profile_record(contact)["name"]),
        identity: String(profile_record(contact)["identity"] ?? ""),
        channel: as_nullable_string(profile_record(contact)["channel"]),
        phone: as_nullable_string(profile_record(contact)["phone"]),
        ficha:
          profile_record(contact)["ficha"] && typeof profile_record(contact)["ficha"] === "object"
            ? (profile_record(contact)["ficha"] as Record<string, unknown>)
            : {},
        aiPaused: typeof profile_record(contact)["aiPaused"] === "boolean"
          ? (profile_record(contact)["aiPaused"] as boolean)
          : null,
      },
      conversation: {
        id: String(profile_record(conversation)["id"] ?? conversation_id),
        aiEnabled: profile_record(conversation)["aiEnabled"] !== false,
        handoffAt: as_nullable_string(profile_record(conversation)["handoffAt"]),
        windowOpen: profile_record(conversation)["windowOpen"] === true,
        windowRemainingMs: typeof profile_record(conversation)["windowRemainingMs"] === "number"
          ? (profile_record(conversation)["windowRemainingMs"] as number)
          : undefined,
      },
      humanActive: parsed["humanActive"] === true,
      lead:
        lead_raw && typeof lead_raw === "object"
          ? {
              id: String(profile_record(lead_raw)["id"] ?? ""),
              stageName: String(profile_record(lead_raw)["stageName"] ?? ""),
              // El CRM publica objetos `{ id, name }` (el nombre va al prompt,
              // el id lo acepta `POST /api/bot/stage`); un string puro se
              // normaliza a los dos.
              nextStages: Array.isArray(profile_record(lead_raw)["nextStages"])
                ? (profile_record(lead_raw)["nextStages"] as unknown[])
                    .map((s) => {
                      if (typeof s === "string") return { id: s, name: s };
                      if (s && typeof s === "object") {
                        const r = s as Record<string, unknown>;
                        const id = typeof r["id"] === "string" ? r["id"] : null;
                        const name = typeof r["name"] === "string" ? r["name"] : null;
                        if (id && name) return { id, name };
                        if (id) return { id, name: id };
                        if (name) return { id: name, name };
                      }
                      return null;
                    })
                    .filter((s): s is { id: string; name: string } => s !== null)
                : [],
            }
          : null,
      adOrigen:
        parsed["adOrigen"] && typeof parsed["adOrigen"] === "object"
          ? (parsed["adOrigen"] as Record<string, unknown>)
          : null,
      booking:
        parsed["booking"] && typeof parsed["booking"] === "object"
          ? (parsed["booking"] as Record<string, unknown>)
          : null,
    };
  }

  /** POST /api/bot/typing — best-effort: el resultado jamás bloquea el turno. */
  async typing(org_id: string, conversation_id: string): Promise<void> {
    try {
      await this.request("POST", "/api/bot/typing", org_id, { conversationId: conversation_id });
    } catch {
      /* best-effort */
    }
  }

  /** PUT /api/bot/ficha — lo descubierto del lead (merge por claves). */
  async guardar_ficha(org_id: string, conversation_id: string, ficha: Record<string, unknown>): Promise<ToolOutcome> {
    const { status, json } = await this.request("PUT", "/api/bot/ficha", org_id, {
      conversationId: conversation_id,
      ficha,
    });
    return outcome_of(status, json, "guardar_ficha");
  }

  /**
   * POST /api/bot/stage — avanzar el lead (solo adelante; 422 etapa
   * desconocida, 409 si no permitido). El contrato del CRM pide
   * `{ conversationId, stage }` — la etapa POR SU NOMBRE (como viene en
   * `lead.nextStages` del contexto) o su id.
   */
  async mover_etapa(org_id: string, conversation_id: string, stage: string): Promise<ToolOutcome> {
    const { status, json } = await this.request("POST", "/api/bot/stage", org_id, {
      conversationId: conversation_id,
      stage,
    });
    return outcome_of(status, json, "mover_etapa");
  }

  /** POST /api/bot/handoff — devolver la conversación a una persona. */
  async escalar_humano(org_id: string, conversation_id: string, reason: string): Promise<ToolOutcome> {
    const { status, json } = await this.request("POST", "/api/bot/handoff", org_id, {
      conversationId: conversation_id,
      reason,
    });
    return outcome_of(status, json, "escalar_humano");
  }

  /** GET /api/bot/availability?date=YYYY-MM-DD — horarios para ofrecer. */
  async consultar_disponibilidad(org_id: string, date: string): Promise<ToolOutcome> {
    const { status, json } = await this.request("GET", `/api/bot/availability?date=${encodeURIComponent(date)}`, org_id);
    return outcome_of(status, json, "consultar_disponibilidad");
  }

  /** POST /api/bot/bookings — reservar un horario OFRECIDO (409 not_offered). */
  async agendar_cita(
    org_id: string,
    conversation_id: string,
    slot: string,
    connector?: string,
  ): Promise<ToolOutcome> {
    const { status, json } = await this.request("POST", "/api/bot/bookings", org_id, {
      conversationId: conversation_id,
      slot,
      ...(connector ? { connector } : {}),
    });
    return outcome_of(status, json, "agendar_cita");
  }
}

/**
 * Herramientas expuestas al modelo, filtradas por `profile.tools` del CRM
 * (claves del catálogo: ficha | etapa | agendar | reprogramar | salida |
 * escalar). `escalar_humano` SIEMPRE va (red de seguridad fija).
 */
export function build_tool_specs(tools: readonly string[]): ProviderToolSpec[] {
  const enabled = new Set(tools.filter((t) => typeof t === "string"));
  const specs: ProviderToolSpec[] = [];
  if (enabled.has("ficha")) {
    specs.push({
      type: "function",
      function: {
        name: "guardar_ficha",
        description:
          "Anota en la ficha del CRM lo que descubres del cliente (qué busca, plazos, presupuesto, notas). Fusiona por claves.",
        parameters: {
          type: "object",
          properties: {
            ficha: {
              type: "object",
              description: "Campos descubiertos, p. ej. {\"interes\": \"...\", \"presupuesto\": \"...\"}",
            },
          },
          required: ["ficha"],
        },
      },
    });
  }
  if (enabled.has("etapa")) {
    specs.push({
      type: "function",
      function: {
        name: "mover_etapa",
        description:
          "Avanza el lead a una etapa posterior permitida (solo hacia adelante, etapas abiertas). Nunca lo marca ganado ni perdido.",
        parameters: {
          type: "object",
          properties: {
            stage: { type: "string", description: "Etapa destino: el nombre (o el id) tal como viene en lead.nextStages del contexto" },
          },
          required: ["stage"],
        },
      },
    });
  }
  if (enabled.has("agendar") || enabled.has("reprogramar")) {
    specs.push({
      type: "function",
      function: {
        name: "consultar_disponibilidad",
        description: "Consulta los horarios libres de la agenda del negocio para una fecha (YYYY-MM-DD).",
        parameters: {
          type: "object",
          properties: {
            date: { type: "string", description: "Fecha en formato YYYY-MM-DD" },
          },
          required: ["date"],
        },
      },
    });
    specs.push({
      type: "function",
      function: {
        name: "agendar_cita",
        description:
          "Reserva UNO de los horarios que YA ofreciste y el cliente aceptó (slot ISO con offset).",
        parameters: {
          type: "object",
          properties: {
            slot: { type: "string", description: "Horario exacto ofrecido (ISO 8601 con offset)" },
            connector: { type: "string", description: "Conector opcional de videollamada" },
          },
          required: ["slot"],
        },
      },
    });
  }
  specs.push({
    type: "function",
    function: {
      name: "escalar_humano",
      description:
        "Pasa la conversación a una persona del negocio: si el cliente lo pide, ante hostilidad, quejas o dudas que el conocimiento no cubre.",
      parameters: {
        type: "object",
        properties: {
          reason: { type: "string", description: "Motivo breve del escalamiento" },
        },
        required: ["reason"],
      },
    },
  });
  return specs;
}

/** Prompt de sistema del turno: perfil + conocimiento + lo que solo el CRM sabe. */
export function build_system_prompt(profile: CrmProfile, context: CrmContext): string {
  const partes: string[] = [];
  const p = profile.profile;
  partes.push(
    `Eres "${p.name || "el agente"}", el agente de WhatsApp de este negocio (rol: ${p.role}).` +
      (p.tone ? ` Tono: ${p.tone}.` : "") +
      (p.greeting ? ` Saludo inicial: "${p.greeting}".` : ""),
  );
  if (p.instructions) partes.push(`Instrucciones del negocio:\n${p.instructions}`);
  if (p.escalationRules) partes.push(`Reglas de escalado a humano:\n${p.escalationRules}`);
  if (profile.kb) partes.push(`Conocimiento del negocio (NO inventes lo que no esté aquí):\n${profile.kb}`);
  const ficha =
    context.contact.ficha && Object.keys(context.contact.ficha).length > 0
      ? `\nFicha conocida: ${JSON.stringify(context.contact.ficha)}`
      : "";
  partes.push(
    `Persona actual: ${context.contact.name ?? context.contact.identity} (identidad ${context.contact.identity})` +
      (context.contact.channel ? `, canal ${context.contact.channel}` : "") +
      `.${ficha}`,
  );
  if (context.lead) {
    partes.push(
      `Lead en etapa "${context.lead.stageName}". Etapas a las que puedes avanzarlo con mover_etapa (stage = el nombre o el id): ` +
        (context.lead.nextStages.length > 0
          ? context.lead.nextStages.map((s) => `${s.name} (${s.id})`).join(", ")
          : "(ninguna)"),
    );
  } else {
    partes.push("Sin lead asociado todavía.");
  }
  const citas = context.booking;
  if (citas && Array.isArray(citas["appointments"]) && (citas["appointments"] as unknown[]).length > 0) {
    partes.push(`Citas vigentes: ${JSON.stringify(citas["appointments"])}`);
  }
  partes.push(
    context.conversation.windowOpen
      ? "La ventana de 24 h del canal está abierta: puedes responder."
      : "La ventana de 24 h del canal está CERRADA: no prometas respuestas inmediatas.",
  );
  partes.push(
    "Responde SIEMPRE en el idioma del cliente, corto y concreto. Usa las herramientas cuando aporten datos reales " +
      "(ficha, etapas, agenda) y escalaria a una persona ante hostilidad, quejas o lo que el conocimiento no cubre. " +
      "La respuesta final que entregues es la que llega al cliente: sin notas internas.",
  );
  return partes.join("\n\n");
}

function profile_record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function as_nullable_string(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function outcome_of(status: number, json: unknown, tool: string): ToolOutcome {
  if (status >= 200 && status < 300) return { ok: true, data: json };
  const code =
    json !== null && typeof json === "object"
      ? ((json as Record<string, unknown>)["error"] as Record<string, unknown> | undefined)?.["code"] ??
        (json as Record<string, unknown>)["code"]
      : undefined;
  return {
    ok: false,
    error: `${tool}: HTTP ${status}${typeof code === "string" ? ` (${code})` : ""}`,
  };
}
