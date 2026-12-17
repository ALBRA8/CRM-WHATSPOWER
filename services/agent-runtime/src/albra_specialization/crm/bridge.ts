/**
 * CRM dispatch bridge — POST /crm/dispatch (fase 2, R-AG-1, S4.4).
 *
 * Especialización anfitriona del gemelo Node: implementa la operación 1 del
 * contrato versionado del CRM (`CONVERSATION_TURN_RECEIVED`, espejo de
 * packages/contracts/src/dispatch.ts). Este módulo vive en
 * albra_specialization, NUNCA en albra_seed: la semilla universal sigue sin
 * conocimiento de dominio; el puente se instala mediante
 * `install_crm_dispatch` / `register_crm_dispatch_route` a través del hook
 * genérico `register_routes` de `create_api_server` (equivale al hook
 * `extra_extensions` del original Python).
 *
 * Postura de seguridad (fail-closed en CADA paso — orden invariante):
 *
 *  1. 503 sin `ALBRA_CRM_HMAC_SECRET`, sin perímetro de seguridad o sin
 *     memoria tenant; en production también 503 sin API del bot (el agente
 *     NUNCA responde por la respuesta HTTP).
 *  2. 401 autenticación Bearer (mismo authenticator que todo endpoint).
 *  3. 401 HMAC-SHA256(rawBody + X-Timestamp) con ventana ±300 s
 *     (HMAC_TIMESTAMP_TOLERANCE_SECONDS congelada) y comparación timing-safe
 *     sobre los BYTES CRUDOS capturados por `read_raw_body`.
 *  4. 422 `validation_failed` — contrato Zod congelado + errores saneados
 *     (máx. 25, jamás eco de los valores enviados).
 *  5. 403 `tenant_mismatch` — `X-Org-Id` DEBE igualar `organization.id` y el
 *     D-014 `organization.agentId` DEBE pertenecer a esa misma organización.
 *  6. 429 `rate_limited` — ventana fija POR ORGANIZACIÓN (+ Retry-After).
 *  6b. HITL en vuelo para ESTE event_id (202 estable / aprobada continúa /
 *     rechazada -> no-op limpio).
 *  6c. Replay del ledger de idempotencia — la MISMA clave canónica de la
 *     semilla (org, conversation, event_id); el ACK registrado se devuelve
 *     SIN re-ejecutar efectos ni crear nuevas aprobaciones.
 *  7. 403 `unauthorized_scope` sin grant explícito `crm:dispatch`
 *     (default-deny) + firewall (DENY 403 / REQUIRE_HITL 202).
 *  9. Persistencia del turno en memoria ORG-SCOPED (T9) ANTES del ACK.
 * 10. Auditoría best-effort + ACK 200 (con execution_id) + ejecución
 *     asíncrona del turno vía TurnExecutor (entrega por la API del bot).
 *
 * HITL roundtrip: un 202 crea una solicitud en el ApprovalEngine; el replay
 * del MISMO event_id tras aprobarla continúa el pipeline (la aprobación
 * cubre la retención del firewall); tras rechazarla el replay devuelve un
 * no-op limpio `dropped` con `reason: approval_rejected`.
 */

import { createHmac } from "node:crypto";
import type http from "node:http";

import type { Runtime } from "../../albra_seed/runtime/runtime.ts";
import type { Principal, RunContext } from "../../albra_seed/core/types.ts";
import { SeedError, ValidationError } from "../../albra_seed/core/errors.ts";
import {
  DEFAULT_DISPATCH_RATE_PER_MINUTE,
  HMAC_TIMESTAMP_TOLERANCE_SECONDS,
} from "../../albra_seed/core/constants.ts";
import type { Router } from "../../albra_seed/api/router.ts";
import { read_raw_body, json_response, parse_bearer, send_error } from "../../albra_seed/api/http_utils.ts";
import { start_api_server } from "../../albra_seed/api/server.ts";
import { timing_safe_equal_str } from "../../albra_seed/security/auth.ts";
import { RateLimiter } from "../../albra_seed/firewall/rate_limit.ts";
import type { ActionFirewall } from "../../albra_seed/firewall/firewall.ts";
import type { PolicyEngine } from "../../albra_seed/policy/engine.ts";
import { MemoryIsolator } from "../../albra_seed/memory/isolator.ts";
import type { MemoryManager } from "../../albra_seed/memory/manager.ts";
import type { AuditLog } from "../../albra_seed/audit/normal.ts";
import type { ApprovalEngine } from "../../albra_seed/approvals/engine.ts";
import type { ContextManager } from "../../albra_seed/context/manager.ts";
import { idempotency_key } from "../../albra_seed/execution/idempotency.ts";

import {
  CrmDispatchError,
  CRM_DISPATCH_ERROR_STATUS,
  conversation_turn_received_contract,
  register_crm_contracts,
  sanitize_issues,
  type ConversationTurnReceived,
  type CrmDispatchErrorCode,
} from "./contracts.ts";
import { TurnExecutor, build_turn_task, type BotApiConfig, type TurnSideEffects } from "./turn_executor.ts";
import { register_crm_execution_result_route } from "./execution_result.ts";

// ------------------------------------------------------------------ HMAC

/**
 * Firma esperada del contrato: HMAC-SHA256(secret, rawBody + X-Timestamp)
 * en hex minúscula — byte a byte igual que el original Python
 * (`hmac.new(secret, raw_body + str(ts), sha256)`).
 */
export function compute_dispatch_signature(
  secret: string,
  raw_body: Buffer,
  timestamp: string,
): string {
  return createHmac("sha256", secret)
    .update(Buffer.concat([raw_body, Buffer.from(timestamp, "utf8")]))
    .digest("hex");
}

export interface SignatureCheckResult {
  ok: boolean;
  code: "missing_headers" | "invalid_timestamp" | "expired" | "invalid_signature";
  message: string;
}

/** Verificación timing-safe con ventana de replay ±300 s. */
export function verify_dispatch_signature(
  secret: string,
  raw_body: Buffer,
  signature: string | null,
  timestamp: string | null,
): SignatureCheckResult {
  if (!signature || !timestamp) {
    return {
      ok: false,
      code: "missing_headers",
      message: "X-Signature y X-Timestamp son obligatorios para el dispatch",
    };
  }
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) {
    return { ok: false, code: "invalid_timestamp", message: "X-Timestamp inválido" };
  }
  if (Math.abs(Date.now() / 1000 - ts) > HMAC_TIMESTAMP_TOLERANCE_SECONDS) {
    return {
      ok: false,
      code: "expired",
      message: `X-Timestamp fuera de la ventana tolerada (±${HMAC_TIMESTAMP_TOLERANCE_SECONDS} s)`,
    };
  }
  const expected = compute_dispatch_signature(secret, raw_body, timestamp);
  const provided = signature.trim().toLowerCase();
  if (!timing_safe_equal_str(expected, provided)) {
    return { ok: false, code: "invalid_signature", message: "firma inválida" };
  }
  return { ok: true, code: "missing_headers", message: "" };
}

// ----------------------------------------------------------------- ledger

/**
 * DispatchLedger — idempotencia acotada (FIFO) con la MISMA clave canónica
 * de la semilla (org_id, conversation_id, event_id) vía `idempotency_key`.
 * Igual que `_DispatchLedger` del original Python: un replay devuelve el ACK
 * registrado sin re-ejecutar efectos; el tamaño queda acotado (8192).
 */
export class DispatchLedger {
  private entries = new Map<string, Record<string, unknown>>();
  private readonly max_entries: number;

  constructor(max_entries = 8192) {
    this.max_entries = Math.max(16, max_entries);
  }

  get(org_id: string, conversation_id: string, event_id: string): Record<string, unknown> | null {
    const key = idempotency_key({ org_id, conversation_id, event_id });
    return this.entries.get(key) ?? null;
  }

  put(
    org_id: string,
    conversation_id: string,
    event_id: string,
    ack: Record<string, unknown>,
  ): void {
    const key = idempotency_key({ org_id, conversation_id, event_id });
    if (!this.entries.has(key)) {
      this.entries.set(key, ack);
      while (this.entries.size > this.max_entries) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
      }
    } else {
      this.entries.set(key, ack);
    }
  }

  size(): number {
    return this.entries.size;
  }
}

// ------------------------------------------------------------- bridge state

export interface CrmBridgeOptions {
  /** Secreto HMAC; default: env ALBRA_CRM_HMAC_SECRET (null = 503 fail-closed). */
  hmac_secret?: string | null;
  /** Límite de dispatch por organización por minuto. */
  rate_per_minute?: number;
  /** API del bot para la entrega (default: env ALBRA_CRM_BOT_API_URL/KEY). */
  bot_api?: BotApiConfig | null;
  /** Regla firewall allow para la acción de dispatch (default: sólo development). */
  add_firewall_rule?: boolean;
  /** Regla de política allow con permiso crm:dispatch (default: true). */
  add_policy_rule?: boolean;
  /** Tamaño máximo del ledger de idempotencia. */
  ledger_max_entries?: number;
}

export interface CrmBridge {
  readonly ledger: DispatchLedger;
  readonly rate_limiter: RateLimiter;
  readonly executor: TurnExecutor;
  readonly hmac_configured: boolean;
  /** Espera a que TODAS las ejecuciones de turno en vuelo terminen. */
  pending_work(): Promise<void>;
}

const CRM_DISPATCH_ACTION = "crm.dispatch";
const CRM_DISPATCH_PERMISSION = "crm:dispatch";
const HITL_KEY_PREFIX = "hitl:";

interface HitlPending {
  approval_id: string;
}

export interface CrmInstallResult {
  server: http.Server;
  port: number;
  stop: () => Promise<void>;
  bridge: CrmBridge;
}

// -------------------------------------------------------------- route setup

/**
 * Registra `POST /crm/dispatch` en el router de la semilla y devuelve el
 * estado del puente. Instalación segura en app sin configurar: el endpoint
 * responde 503 y NUNCA procesa nada sin secreto/perímetro/memoria.
 */
export function register_crm_dispatch_route(
  router: Router,
  runtime: Runtime,
  opts?: CrmBridgeOptions,
): CrmBridge {
  const environment = runtime.config.environment;
  const hmac_secret = opts?.hmac_secret ?? process.env["ALBRA_CRM_HMAC_SECRET"] ?? null;
  const rate_env = process.env["ALBRA_CRM_DISPATCH_RATE_PER_MINUTE"];
  const rate_per_minute =
    opts?.rate_per_minute ??
    (rate_env ? Number(rate_env) : DEFAULT_DISPATCH_RATE_PER_MINUTE);
  const bot_api =
    opts?.bot_api ??
    (process.env["ALBRA_CRM_BOT_API_URL"] && process.env["ALBRA_CRM_BOT_API_KEY"]
      ? {
          base_url: process.env["ALBRA_CRM_BOT_API_URL"]!,
          api_key: process.env["ALBRA_CRM_BOT_API_KEY"]!,
        }
      : null);

  // Reglas propias del puente (la especialización instala SUS reglas; la
  // semilla no conoce la acción crm.dispatch).
  if (opts?.add_policy_rule ?? true) {
    const policy = runtime.get_component<PolicyEngine>("policy_engine");
    policy.add_rule({
      id: "crm.dispatch.allow",
      action: CRM_DISPATCH_ACTION,
      effect: "allow",
      permission: CRM_DISPATCH_PERMISSION,
      description: "grant explícito de dispatch (default-deny sin él)",
    });
  }
  if (opts?.add_firewall_rule ?? environment === "development") {
    const firewall = runtime.get_component<ActionFirewall>("firewall");
    firewall.add_rule({
      id: "crm.dispatch.allow",
      action: CRM_DISPATCH_ACTION,
      verdict: "allow",
      priority: 50,
      description: "permite el dispatch firmado del gateway (puente de especialización)",
    });
  }
  register_crm_contracts(runtime);

  const rate_limiter = new RateLimiter(
    Number.isFinite(rate_per_minute) && rate_per_minute > 0
      ? rate_per_minute
      : DEFAULT_DISPATCH_RATE_PER_MINUTE,
  );
  const ledger = new DispatchLedger(opts?.ledger_max_entries);
  const executor = new TurnExecutor(runtime, { bot_api });
  const hitl_pending = new Map<string, HitlPending>();
  const work = new Set<Promise<unknown>>();

  const bridge: CrmBridge = {
    ledger,
    rate_limiter,
    executor,
    hmac_configured: Boolean(hmac_secret),
    pending_work: () => Promise.allSettled([...work]).then(() => undefined),
  };

  router.post("/crm/dispatch", (req, res) => {
    handle_dispatch(req, res).catch((error) => {
      if (!res.headersSent) {
        render_error(res, error);
      } else {
        res.destroy();
      }
    });
  });

  /** Pipeline completo — cada paso puede cortar con error tipado. */
  async function handle_dispatch(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader("Cache-Control", "no-store");

    // ---- 1. Fail-closed de configuración --------------------------------
    if (!hmac_secret) {
      send_error(
        res,
        503,
        "service_unavailable",
        "el puente de dispatch no está configurado (falta ALBRA_CRM_HMAC_SECRET)",
      );
      return;
    }
    const firewall = runtime.try_get_component<ActionFirewall>("firewall");
    const policy = runtime.try_get_component<PolicyEngine>("policy_engine");
    if (!firewall && !policy) {
      send_error(
        res,
        503,
        "service_unavailable",
        "el dispatch exige un perímetro de seguridad (firewall o política)",
      );
      return;
    }
    const memory = runtime.try_get_component<MemoryManager>("memory");
    if (!memory) {
      send_error(
        res,
        503,
        "service_unavailable",
        "memoria tenant no configurada (aislamiento T9 obligatorio)",
      );
      return;
    }
    if (environment === "production" && !executor.bot_configured) {
      send_error(
        res,
        503,
        "service_unavailable",
        "en producción el puente exige la API del bot (el agente nunca responde por la HTTP)",
      );
      return;
    }

    // ---- 2. Autenticación Bearer -----------------------------------------
    // Fail-closed ANTES de mirar el token: sin autenticador (p. ej. production
    // sin AGENT_API_KEY) el dispatch responde 503, no un 401 adivinable.
    const authenticator = runtime.try_get_component<{
      verify(token: string | null): Promise<Principal | null>;
    }>("authenticator");
    if (!authenticator) {
      send_error(res, 503, "service_unavailable", "autenticación no configurada");
      return;
    }
    const token = parse_bearer(req);
    if (!token) {
      send_error(res, 401, "unauthorized", "autenticación Bearer obligatoria");
      return;
    }
    const principal = await authenticator.verify(token);
    if (!principal) {
      send_error(res, 401, "invalid_token", "credencial Bearer inválida");
      return;
    }

    // ---- 3. HMAC sobre el cuerpo CRUDO ------------------------------------
    const raw_body = await read_raw_body(req);
    const signature = header_of(req, "x-signature");
    const timestamp = header_of(req, "x-timestamp");
    const signature_check = verify_dispatch_signature(hmac_secret, raw_body, signature, timestamp);
    if (!signature_check.ok) {
      send_error(res, 401, "unauthorized", signature_check.message);
      return;
    }

    // ---- 4. Validación del contrato (422 tipado) ---------------------------
    let payload: unknown;
    try {
      payload = JSON.parse(raw_body.toString("utf8"));
    } catch {
      throw new CrmDispatchError("validation_failed", "el cuerpo no es JSON válido");
    }
    let event: ConversationTurnReceived;
    try {
      event = conversation_turn_received_contract.parse(payload);
    } catch (error) {
      const raw_details = (error as { details?: { path: string; message: string }[] }).details;
      const details = Array.isArray(raw_details) ? sanitize_issues(raw_details) : undefined;
      throw new CrmDispatchError(
        "validation_failed",
        "el payload conversation.turn.received no cumple el contrato",
        details,
      );
    }

    // ---- 5. Identidad tenant (403 tenant_mismatch) -------------------------
    const org_id = event.organization.id;
    if (!header_of(req, "x-org-id") || header_of(req, "x-org-id")!.trim() !== org_id) {
      throw new CrmDispatchError(
        "tenant_mismatch",
        "X-Org-Id no coincide con organization.id del cuerpo firmado",
      );
    }
    // D-014: el agentId debe pertenecer a ESA organización. El formato wire
    // del CRM admite sufijo `org:<id>#[rol]` (igual que el original Python,
    // que valida ValueError -> validation_failed); el aislador Node exige
    // `org:<id>` exacto, así que el sufijo se recorta y la memoria usa la
    // identidad normalizada (el agentId crudo queda en el contenido).
    const agent_id_raw = event.organization.agentId;
    const hash_index = agent_id_raw.indexOf("#");
    const agent_id = hash_index >= 0 ? agent_id_raw.slice(0, hash_index) : agent_id_raw;
    if (!agent_id.startsWith("org:")) {
      throw new CrmDispatchError(
        "validation_failed",
        "organization.agentId debe usar el formato D-014 'org:<organizationId>'",
      );
    }
    try {
      MemoryIsolator.validate_identity(org_id, agent_id);
    } catch (error) {
      if (error instanceof SeedError && error.code === "permission_denied") {
        throw new CrmDispatchError(
          "tenant_mismatch",
          "organization.agentId pertenece a otra organización (D-014)",
        );
      }
      throw error;
    }

    // ---- 6. Rate limit POR ORGANIZACIÓN ------------------------------------
    const rate_state = rate_limiter.consume(org_id);
    if (!rate_state.allowed) {
      const retry_after = Math.max(
        1,
        Math.ceil((new Date(rate_state.reset_at).getTime() - Date.now()) / 1000),
      );
      res.setHeader("Retry-After", String(retry_after));
      throw new CrmDispatchError(
        "rate_limited",
        "límite de tasa de dispatch alcanzado para esta organización",
        { org_id, reset_at: rate_state.reset_at },
      );
    }

    // ---- 6.5 HITL pendiente de ESTE evento (roundtrip) ---------------------
    const ledger_key_hitl = idempotency_key({
      org_id,
      conversation_id: event.conversation.id,
      event_id: event.event_id,
    });
    const hitl = hitl_pending.get(ledger_key_hitl);
    let hitl_approved_skip_firewall = false;
    if (hitl) {
      const approval_engine = runtime.get_component<ApprovalEngine>("approval_engine");
      const approval = await approval_engine.get(hitl.approval_id);
      if (!approval || approval.status === "pending") {
        throw new CrmDispatchError(
          "approval_required",
          "el dispatch exige aprobación humana (retención HITL)",
          {
            event_id: event.event_id,
            approval_id: hitl.approval_id,
            replay: true,
            stage: "dispatch_firewall",
          },
        );
      }
      hitl_pending.delete(ledger_key_hitl);
      if (approval.status === "approved") {
        hitl_approved_skip_firewall = true;
      } else {
        // Rechazada / expirada / cancelada: no-op limpio y terminal.
        const dropped_ack: Record<string, unknown> = {
          accepted: false,
          event_id: event.event_id,
          approvalRequired: false,
          dropped: true,
          reason: `approval_${approval.status}`,
        };
        ledger.put(org_id, event.conversation.id, event.event_id, dropped_ack);
        json_response(res, 200, dropped_ack);
        return;
      }
    }

    // ---- 6.6 Replay del ledger (ANTES de RBAC/firewall) ----------------------
    // Un replay ya pasó bearer+HMAC+contrato+tenant+rate (pasos 1-6): el ACK
    // registrado es terminal y estable — un replay NO re-ejecuta efectos NI
    // crea nuevas aprobaciones, aunque las reglas hayan cambiado desde el
    // despacho original.
    const replayed = ledger.get(org_id, event.conversation.id, event.event_id);
    if (replayed !== null) {
      json_response(res, 200, { ...replayed, replay: true });
      return;
    }

    // ---- 7. RBAC + firewall (políticas de ejecución) ------------------------
    require_dispatch_permission(policy, principal);
    if (!hitl_approved_skip_firewall) {
      const fw_verdict = firewall!.evaluate({
        action: CRM_DISPATCH_ACTION,
        actor: principal.subject,
        org_id,
      });
      if (fw_verdict.verdict === "REQUIRE_HITL") {
        const approval_engine = runtime.get_component<ApprovalEngine>("approval_engine");
        const approval = await approval_engine.request({
          action: CRM_DISPATCH_ACTION,
          actor: principal.subject,
          org_id,
          reason: `dispatch ${event.event_id} requiere aprobación humana (retención del firewall)`,
          risk: "medium",
          evidence: {
            kind: "input",
            payload: {
              event_id: event.event_id,
              conversation_id: event.conversation.id,
              stage: "dispatch_firewall",
            },
            created_at: new Date().toISOString(),
          },
        });
        hitl_pending.set(ledger_key_hitl, { approval_id: approval.id });
        throw new CrmDispatchError(
          "approval_required",
          "el dispatch exige aprobación humana (retención HITL)",
          {
            event_id: event.event_id,
            approval_id: approval.id,
            storage_scope: approval_engine.store.storage_scope,
            stage: "dispatch_firewall",
          },
        );
      }
      if (fw_verdict.verdict === "DENY") {
        if (fw_verdict.reason.includes("no_matching_rule")) {
          throw new CrmDispatchError(
            "no_matching_rule",
            "ninguna regla del firewall cubre el dispatch (default-deny)",
            { reason: fw_verdict.reason },
          );
        }
        throw new CrmDispatchError(
          "firewall_denied",
          "dispatch bloqueado por el ActionFirewall",
          { reason: fw_verdict.reason },
        );
      }
      // ALLOW y DRY_RUN continúan (DRY_RUN del firewall = permitir sin
      // efectos de firewall, igual que el original Python).
    }

    // ---- 9. Memoria ORG-SCOPED (T9) ANTES del ACK ----------------------------
    const correlation_id = header_of(req, "x-request-id");
    let memory_record_id: string;
    try {
      const record = await memory.write({
        org_id,
        agent_id,
        domain: "crm",
        user_id: event.contact.id,
        context_id: event.conversation.id,
        content: JSON.stringify({
          kind: "crm.turn.received",
          event_id: event.event_id,
          conversation: {
            id: event.conversation.id,
            channel: event.conversation.channel,
            test: event.conversation.test,
          },
          contact: {
            id: event.contact.id,
            identity: event.contact.identity,
            name: event.contact.name ?? null,
            stage: event.contact.stage ?? null,
            aiPaused: event.contact.aiPaused ?? null,
          },
          message_ids: [...event.messageIds],
          turn: {
            text: event.turn.text,
            media: [...event.turn.media],
            since_last_reply_ms: event.turn.sinceLastReplyMs,
          },
          capabilities: {
            booking: event.capabilities.booking,
            stage_moves: [...event.capabilities.stageMoves],
            window_open_until: event.capabilities.windowOpenUntil,
          },
          agent_id_wire: agent_id_raw,
        }),
        metadata: {
          event_id: event.event_id,
          conversation_id: event.conversation.id,
          channel: event.conversation.channel,
          test: event.conversation.test,
          phase: "dispatch_received",
          source_type: "external",
        },
        confidence: 0.3,
      });
      memory_record_id = record.id;
    } catch (error) {
      if (error instanceof SeedError && error.code === "permission_denied") {
        throw new CrmDispatchError(
          "tenant_mismatch",
          "el aislamiento de memoria rechazó el contexto tenant (org/agent)",
        );
      }
      send_error(
        res,
        503,
        "service_unavailable",
        `la memoria tenant rechazó el evento: ${error instanceof Error ? error.name : "error"}`,
      );
      return;
    }

    // ---- 10. Auditoría best-effort + ACK + ejecución ASÍNCRONA --------------
    audit_best_effort(runtime, org_id, principal.subject, event, correlation_id ?? null);
    const context_manager = runtime.get_component<ContextManager>("context_manager");
    const opcionesContexto = {
      org_id,
      agent_id,
      inputs: {
        event_id: event.event_id,
        conversation_id: event.conversation.id,
        channel: event.conversation.channel,
        test: event.conversation.test,
        contact_id: event.contact.id,
        message_ids: [...event.messageIds],
        memory_record_id,
        dispatch_source: "crm_bridge",
      },
    };
    const ctx: RunContext = context_manager.create_context(build_turn_task(event), opcionesContexto);

    /*
     * 2026-12-15 — Turno abortado: 1 reintento antes de traspasar, SOLO si no
     * hubo entrega, intento de entrega ni efectos en el CRM.
     *
     * Diferencia con FR-022 (pedir un humano):
     *   · FR-022 = el cerebro PIDE el traspaso (motivo `cliente`) y antes manda
     *     su acuse al cliente; lo verifica el grupo `fr022` del selftest.
     *   · Aquí el turno FALLA por un error TRANSITORIO (timeout/red/5xx/429 del
     *     proveedor o del CRM): se reintenta UNA vez con contexto nuevo ÚNICAMENTE
     *     si el primer intento NO entregó ni intentó entregar un mensaje por
     *     `/api/bot/messages` (`delivered` / `delivery_attempted`) ni ejecutó
     *     herramientas con efecto (`guardar_ficha`, `mover_etapa`,
     *     `escalar_humano`, `agendar_cita`). Si el reintento sale bien, el
     *     traspaso NO ocurre.
     *   · Si ya hubo entrega, intento de entrega (entrega ambigua por timeout)
     *     o efectos en el primer intento (o si el segundo intento vuelve a
     *     fallar), NO se reintenta (evita duplicar la respuesta al cliente o
     *     repetir efectos): se traspasa directamente a humano con motivo
     *     `error`, sin generar otra respuesta.
     *   · Decisión del dueño (2026-12-16): si un turno falla, el cliente queda
     *     en silencio hasta que responda un humano; el aviso automático por
     *     nicho queda como ampliación futura (no implementado). Tampoco es la
     *     red de seguridad del CRM (`sin_respuesta`), que actúa cuando el
     *     cerebro no contesta despachos.
     */
    const ejecutarTurno = (intento: number): Promise<unknown> => {
      const ctxTurno =
        intento === 1 ? ctx : context_manager.create_context(build_turn_task(event), opcionesContexto);
      const efectos: TurnSideEffects = {
        delivered: false,
        delivery_attempted: false,
        tool_effects: false,
      };
      return executor.execute_turn(event, ctxTurno, efectos).catch(async (error) => {
        const conEfectos =
          efectos.delivered || efectos.delivery_attempted || efectos.tool_effects;
        if (intento < 2 && !conEfectos && error_transitorio(error)) {
          runtime.logger.warn("crm.turn_retry", {
            event_id: event.event_id,
            execution_id: ctxTurno.execution_id,
            org_id,
            intento,
            max: 2,
            error: error instanceof Error ? error.message : String(error),
          });
          await new Promise((r) => setTimeout(r, 400));
          return ejecutarTurno(intento + 1);
        }
        runtime.logger.error("crm.turn_executor_failed", {
          event_id: event.event_id,
          execution_id: ctxTurno.execution_id,
          org_id,
          error: error instanceof Error ? error.message : String(error),
        });
        // Política del turno abortado: traspaso a humano con motivo `error` (el
        // cliente no recibe un mensaje inventado). Mismo bookkeeping que el
        // turno para que pending_work() lo espere.
        const handoff_promise = executor
          .handoff_por_fallo(event, error)
          .finally(() => work.delete(handoff_promise));
        work.add(handoff_promise);
        return null;
      });
    };
    const turn_promise = ejecutarTurno(1).finally(() => work.delete(turn_promise));
    work.add(turn_promise);

    const ack: Record<string, unknown> = {
      accepted: true,
      event_id: event.event_id,
      approvalRequired: false,
      execution_id: ctx.execution_id,
    };
    ledger.put(org_id, event.conversation.id, event.event_id, ack);
    json_response(res, 200, ack);
  }

  return bridge;
}

/**
 * Instala el puente sobre un servidor API COMPLETO de la semilla: levanta
 * `create_api_server` con el hook `register_routes` y expone tanto el
 * dispatch como los endpoints públicos/HITL/EXECUTION_RESULT en el MISMO
 * puerto (3005 en el ecosistema local). Fail-closed: sin secreto el endpoint
 * responde 503 (la instalación nunca lanza por configuración ausente).
 */
export async function install_crm_dispatch(
  runtime: Runtime,
  opts?: CrmBridgeOptions & {
    port?: number;
    host?: string;
    install_dev_rules?: boolean;
  },
): Promise<CrmInstallResult> {
  let bridge: CrmBridge | null = null;
  const listening = await start_api_server(runtime, {
    install_dev_rules: opts?.install_dev_rules ?? runtime.config.environment === "development",
    port: opts?.port,
    host: opts?.host,
    register_routes: (router) => {
      // EXECUTION_RESULT en la forma del CRM (v1-api) con precedencia sobre
      // el resumen genérico de la semilla: es lo que parsea
      // services/agent-gateway/src/client.ts.
      register_crm_execution_result_route(router, runtime);
      bridge = register_crm_dispatch_route(router, runtime, opts);
    },
  });
  if (!bridge) {
    throw new ValidationError("el puente de dispatch no llegó a registrarse");
  }
  return { ...listening, bridge: bridge! };
}

/**
 * 2026-12-15 — ¿El fallo del turno es TRANSITORIO? Solo entonces se reintenta
 * una vez antes de traspasar: red caída/tiempo agotado o 5xx/429 del proveedor.
 * Un 4xx del proveedor, contrato o permisos es definitivo.
 */
function error_transitorio(error: unknown): boolean {
  const e = error as
    | { name?: string; code?: string; message?: string; details?: { status?: number } }
    | null;
  const nombre = String(e?.name ?? "");
  const codigo = String(e?.code ?? "");
  const mensaje = String(e?.message ?? "");
  if (
    nombre === "AbortError" ||
    /aborted|timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|network/i.test(mensaje)
  ) {
    return true;
  }
  if (codigo === "provider_network_error" || codigo === "provider_timeout") return true;
  if (codigo === "provider_http_error") {
    const status = Number(e?.details?.status ?? 0);
    return status >= 500 || status === 429;
  }
  return false;
}

function header_of(req: http.IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/**
 * RBAC del dispatch (default-deny, errores tipados): sin regla allow para la
 * acción -> unauthorized_scope; con regla pero sin el permiso -> también
 * unauthorized_scope; deny explícito -> firewall_denied (igual que el
 * `require_dispatch_permission` del original Python).
 */
function require_dispatch_permission(policy: PolicyEngine | null, principal: Principal): void {
  if (!policy) {
    throw new CrmDispatchError(
      "unauthorized_scope",
      `${CRM_DISPATCH_PERMISSION} exige un grant de política explícito (default-deny)`,
    );
  }
  const verdict = policy.evaluate({ action: CRM_DISPATCH_ACTION, principal });
  if (verdict.verdict === "ALLOW") {
    return;
  }
  const without_grant =
    verdict.reason.includes("sin regla de política") || verdict.reason.includes("sin permiso");
  if (without_grant) {
    throw new CrmDispatchError(
      "unauthorized_scope",
      `${CRM_DISPATCH_PERMISSION} denegado para el principal autenticado (default-deny)`,
    );
  }
  throw new CrmDispatchError(
    "firewall_denied",
    `${CRM_DISPATCH_PERMISSION} bloqueado por el PolicyEngine`,
    { reason: verdict.reason },
  );
}

/** Auditoría best-effort — un fallo NUNCA bloquea el ACK. */
function audit_best_effort(
  runtime: Runtime,
  org_id: string,
  actor: string,
  event: ConversationTurnReceived,
  correlation_id: string | null,
): void {
  try {
    const audit = runtime.try_get_component<AuditLog>("audit_logger");
    audit?.append({
      actor,
      action: "crm.dispatch",
      resource: event.event_id,
      outcome: "allow",
      details: { event_id: event.event_id, conversation_id: event.conversation.id },
      correlation_id,
      org_id,
    });
  } catch {
    /* best-effort */
  }
}

/** Render del envelope congelado para CrmDispatchError y errores de semilla. */
function render_error(res: http.ServerResponse, error: unknown): void {
  if (error instanceof CrmDispatchError) {
    const status = CRM_DISPATCH_ERROR_STATUS[error.code as CrmDispatchErrorCode] ?? 500;
    json_response(res, status, {
      error: {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    });
    return;
  }
  if (error instanceof SeedError) {
    const status = error.code === "payload_too_large" ? 422 : 500;
    send_error(res, status, error.code, error.message, error.details);
    return;
  }
  const code = (error as { code?: string }).code;
  if (typeof code === "string" && code === "payload_too_large") {
    send_error(res, 422, code, error instanceof Error ? error.message : String(error));
    return;
  }
  send_error(
    res,
    500,
    "internal_error",
    error instanceof Error ? error.message : String(error),
  );
}
