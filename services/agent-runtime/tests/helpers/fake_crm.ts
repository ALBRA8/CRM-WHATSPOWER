/**
 * Fake CRM — servidor HTTP que simula la API bot del CRM (§5 de
 * CONTRATOS_INTEGRACION) para las pruebas del puente: profile, context,
 * typing, proxy LLM (`/api/bot/llm/chat/completions`), messages y las
 * herramientas (ficha/stage/handoff/availability/bookings).
 *
 * Guarda TODAS las peticiones (método, ruta, cabeceras, cuerpo) para que los
 * tests afirmen quién fue llamado, con qué llave y con qué organización.
 */

import http from "node:http";

export interface FakeCrmRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  org_header: string | string[] | undefined;
  body: Record<string, unknown>;
}

export type DeliveryMode = "ok" | "superseded" | "ai_paused" | "server_error" | "client_error";

export interface LlmScriptedResponse {
  content?: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
}

export interface FakeCrmOptions {
  delivery_mode?: DeliveryMode;
  /** Respuestas del proxy LLM consumidas EN ORDEN; al agotarse, texto final. */
  llm_script?: LlmScriptedResponse[];
  /** perfil.profile.tools del CRM (claves del catálogo). */
  tools?: string[];
  /** lead.nextStages del contexto. */
  next_stages?: string[];
  /** conversation.aiEnabled del contexto. */
  ai_enabled?: boolean;
  human_active?: boolean;
  contact_ai_paused?: boolean;
  /** llm: null en el perfil (instancia sin llave de IA). */
  llm_null?: boolean;
  /** El proxy LLM responde 500 (turno que se aborta a mitad de camino). */
  llm_fail?: boolean;
  /** Las PRIMERAS N llamadas al proxy LLM responden 500 y luego ya va bien. */
  llm_fail_veces?: number;
}

export function fake_profile(opts?: FakeCrmOptions): Record<string, unknown> {
  return {
    profile: {
      name: "Sofía",
      tone: "cercano y concreto",
      instructions: "Responde corto; nunca prometas precios que no están en el conocimiento.",
      escalationRules: "Pasa a humano ante hostilidad o dudas de precio no cubiertas.",
      greeting: "¡Hola! ¿En qué te ayudo?",
      role: "calificador",
      tools: opts?.tools ?? ["ficha", "etapa", "agendar", "escalar"],
    },
    kb: "P: ¿Cuánto cuesta?\nR: El plan básico es 99 USD al mes.\n\nHorario: lunes a viernes 8-18.",
    resources: [],
    llm: opts?.llm_null ? null : { path: "/api/bot/llm", model: "crm-test-model" },
  };
}

export function fake_context(conversation_id: string, opts?: FakeCrmOptions): Record<string, unknown> {
  return {
    contact: {
      id: "contact-1",
      name: "Camila",
      identity: "573001112233",
      channel: "whatsapp",
      phone: "+573001112233",
      ficha: { interes: "plan básico" },
      ...(opts?.contact_ai_paused ? { aiPaused: true } : {}),
    },
    conversation: {
      id: conversation_id,
      aiEnabled: opts?.ai_enabled === false ? false : true,
      handoffAt: opts?.ai_enabled === false ? new Date().toISOString() : null,
      windowOpen: true,
      windowRemainingMs: 3_600_000,
    },
    ...(opts?.human_active ? { humanActive: true } : {}),
    lead: { id: "lead-1", stageName: "nuevo", nextStages: opts?.next_stages ?? ["agendado"] },
    adOrigen: null,
    booking: { appointments: [{ id: "cita-1", startsAt: "2026-12-10T15:00:00Z" }] },
  };
}

export async function start_fake_crm(opts: FakeCrmOptions = {}): Promise<{
  base_url: string;
  requests: FakeCrmRequest[];
  set_llm_fail: (falla: boolean) => void;
  set_llm_fail_veces: (veces: number) => void;
  set_llm_script: (script: LlmScriptedResponse[]) => void;
  set_profile: (profile: Record<string, unknown>) => void;
  set_context: (context: Record<string, unknown>) => void;
  set_delivery_mode: (mode: DeliveryMode) => void;
  stop: () => Promise<void>;
}> {
  const requests: FakeCrmRequest[] = [];
  let llm_script: LlmScriptedResponse[] = opts.llm_script ? [...opts.llm_script] : [];
  let profile_payload: Record<string, unknown> = fake_profile(opts);
  let context_payload: Record<string, unknown> | null = null;
  let delivery_mode: DeliveryMode = opts.delivery_mode ?? "ok";
  let llm_fail = opts.llm_fail ?? false;
  let llm_fail_veces = opts.llm_fail_veces ?? 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = raw ? { raw } : {};
      }
      const recorded: FakeCrmRequest = {
        method: req.method ?? "",
        path: req.url ?? "",
        authorization: req.headers.authorization,
        org_header: req.headers["x-org-id"],
        body,
      };
      requests.push(recorded);
      const path = recorded.path.split("?")[0] ?? "";

      if (req.method === "GET" && path === "/api/bot/profile") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(profile_payload));
        return;
      }
      if (req.method === "GET" && path === "/api/bot/context") {
        const conversation_id =
          new URL(recorded.path, "http://x").searchParams.get("conversationId") ?? "conv";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(context_payload ?? fake_context(conversation_id, opts)));
        return;
      }
      if (req.method === "POST" && path === "/api/bot/typing") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && path === "/api/bot/llm/chat/completions") {
        if (llm_fail || llm_fail_veces > 0) {
          if (llm_fail_veces > 0) llm_fail_veces -= 1;
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "proveedor caído (fake)" } }));
          return;
        }
        const scripted = llm_script.shift();
        const message = scripted ?? { content: "Listo, te paso con un asesor si lo necesitas." };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: message.content ?? "", tool_calls: message.tool_calls } }],
            usage: { total_tokens: 42 },
          }),
        );
        return;
      }
      if (req.method === "POST" && path === "/api/bot/messages") {
        if (delivery_mode === "ok") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ accepted: true, messageId: "bot-msg-1" }));
          return;
        }
        if (delivery_mode === "superseded" || delivery_mode === "ai_paused") {
          const code = delivery_mode === "superseded" ? "dispatch_superado" : "ai_paused";
          res.writeHead(409, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code, message: "no-op limpio" } }));
          return;
        }
        if (delivery_mode === "server_error") {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end("boom");
          return;
        }
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "bad_request", message: "mal" } }));
        return;
      }
      // Herramientas (guardar_ficha / mover_etapa / escalar_humano /
      // consultar_disponibilidad / agendar_cita): respuesta genérica ok.
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    base_url: `http://127.0.0.1:${port}`,
    requests,
    set_llm_fail: (falla: boolean) => {
      llm_fail = falla;
    },
    set_llm_fail_veces: (veces: number) => {
      llm_fail_veces = veces;
    },
    set_llm_script: (script: LlmScriptedResponse[]) => {
      llm_script = [...script];
    },
    set_profile: (profile: Record<string, unknown>) => {
      profile_payload = profile;
    },
    set_context: (context: Record<string, unknown>) => {
      context_payload = context;
    },
    set_delivery_mode: (mode: DeliveryMode) => {
      delivery_mode = mode;
    },
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Mensajes entregados (POST /api/bot/messages) — la entrega al cliente. */
export function delivered_messages(fake: { requests: FakeCrmRequest[] }): FakeCrmRequest[] {
  return fake.requests.filter(
    (r) => r.method === "POST" && r.path.split("?")[0] === "/api/bot/messages",
  );
}
