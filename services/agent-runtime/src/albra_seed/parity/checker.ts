/**
 * ParityChecker — verificación genética 1:1 del ADN.
 *
 * Cada entrada del ADN se verifica contra el símbolo REAL exportado por su
 * módulo (imports estáticos: deterministas tanto en Node como en Vitest).
 * is_pure_seed = true sólo si TODAS las entradas verifican.
 */

import * as core_constants from "../core/constants.ts";
import * as core_errors from "../core/errors.ts";
import * as core_identity from "../core/identity.ts";
import * as core_config from "../core/config.ts";
import * as core_base from "../core/base.ts";
import * as config_loader from "../config/loader.ts";
import * as config_validator from "../config/validator.ts";
import * as config_manager from "../config/manager.ts";
import * as context_correlation from "../context/correlation.ts";
import * as context_manager from "../context/manager.ts";
import * as contracts_base from "../contracts/base.ts";
import * as contracts_registry from "../contracts/registry.ts";
import * as providers_mock from "../providers/mock.ts";
import * as providers_registry from "../providers/registry.ts";
import * as providers_router from "../providers/router.ts";
import * as providers_openai from "../providers/openai.ts";
import * as evidence_manager from "../evidence/manager.ts";
import * as provenance_chain from "../provenance/chain.ts";
import * as memory_isolator from "../memory/isolator.ts";
import * as memory_inmemory from "../memory/inmemory_store.ts";
import * as memory_sqlite from "../memory/sqlite_store.ts";
import * as memory_provenance from "../memory/provenance.ts";
import * as memory_manager from "../memory/manager.ts";
import * as memory_retriever from "../memory/retriever.ts";
import * as memory_lifecycle from "../memory/lifecycle.ts";
import * as audit_normal from "../audit/normal.ts";
import * as audit_tamper from "../audit/tamper_evident.ts";
import * as audit_verifier from "../audit/verifier.ts";
import * as firewall_firewall from "../firewall/firewall.ts";
import * as firewall_kill_switch from "../firewall/kill_switch.ts";
import * as firewall_rate_limit from "../firewall/rate_limit.ts";
import * as firewall_cooldown from "../firewall/cooldown.ts";
import * as policy_engine from "../policy/engine.ts";
import * as policy_rules from "../policy/rules.ts";
import * as autonomy_levels from "../autonomy/levels.ts";
import * as autonomy_matrix from "../autonomy/matrix.ts";
import * as autonomy_profile from "../autonomy/profile.ts";
import * as autonomy_manager from "../autonomy/manager.ts";
import * as approvals_engine from "../approvals/engine.ts";
import * as approvals_sqlite from "../approvals/sqlite_store.ts";
import * as approvals_request from "../approvals/request.ts";
import * as approvals_escalation from "../approvals/escalation.ts";
import * as approvals_evidence from "../approvals/evidence.ts";
import * as approvals_memory_store from "../approvals/memory_store.ts";
import * as approvals_suspension from "../approvals/suspension.ts";
import * as approvals_suspended_sqlite from "../approvals/suspended_sqlite_store.ts";
import * as jobs_job from "../jobs/job.ts";
import * as jobs_queue from "../jobs/queue.ts";
import * as jobs_sqlite_queue from "../jobs/sqlite_queue.ts";
import * as jobs_history from "../jobs/history.ts";
import * as jobs_manager from "../jobs/manager.ts";
import * as scheduler_trigger from "../scheduler/trigger.ts";
import * as scheduler_task from "../scheduler/task.ts";
import * as scheduler_scheduler from "../scheduler/scheduler.ts";
import * as workflows_graph from "../workflows/graph.ts";
import * as workflows_state from "../workflows/state.ts";
import * as workflows_executor from "../workflows/executor.ts";
import * as workflows_engine from "../workflows/engine.ts";
import * as workflows_registry from "../workflows/registry.ts";
import * as security_auth from "../security/auth.ts";
import * as security_roles from "../security/roles.ts";
import * as security_secrets from "../security/secrets.ts";
import * as security_audit_acl from "../security/audit_acl.ts";
import * as execution_trace from "../execution/trace.ts";
import * as execution_idempotency from "../execution/idempotency.ts";
import * as execution_runner from "../execution/runner.ts";
import * as execution_replay from "../execution/replay.ts";
import * as resilience from "../resilience/index.ts";
import * as tools_registry from "../tools/registry.ts";
import * as tools_executor from "../tools/executor.ts";
import * as tools_dry_run from "../tools/dry_run.ts";
import * as tools_infra from "../tools/infra_tools.ts";
import * as skills_registry from "../skills/registry.ts";
import * as capabilities_registry from "../capabilities/registry.ts";
import * as observability_logger from "../observability/logger.ts";
import * as observability_metrics from "../observability/metrics.ts";
import * as observability_health from "../observability/health.ts";
import * as observability_tracer from "../observability/tracer.ts";
import * as recovery_manager from "../recovery/manager.ts";
import * as doctor_doctor from "../doctor/doctor.ts";
import * as api_http_utils from "../api/http_utils.ts";
import * as api_router from "../api/router.ts";
import * as api_server from "../api/server.ts";
import * as cli_cli from "../cli/cli.ts";
import * as cli_formatter from "../cli/formatter.ts";
import * as runtime_runtime from "../runtime/runtime.ts";
import * as runtime_agent from "../runtime/agent.ts";
import * as runtime_loop from "../runtime/loop.ts";
import * as runtime_lifecycle from "../runtime/lifecycle.ts";
import * as contamination_scanner from "../contamination/scanner.ts";
import * as skills_contract from "../skills/contract.ts";
import * as skills_lifecycle from "../skills/lifecycle.ts";
import * as skills_validator from "../skills/validator.ts";
import * as skills_executor from "../skills/executor.ts";
import * as skills_evolution from "../skills/evolution.ts";
import * as plugins_manifest from "../plugins/manifest.ts";
import * as plugins_validator from "../plugins/validator.ts";
import * as plugins_loader from "../plugins/loader.ts";
import * as plugins_manager from "../plugins/manager.ts";
import * as reasoning_engine from "../reasoning/engine.ts";
import * as reasoning_planner from "../reasoning/planner.ts";
import * as reasoning_prompts from "../reasoning/prompts.ts";
import * as reasoning_default from "../reasoning/default.ts";
import * as memory_decisions from "../memory/decisions.ts";
import * as memory_decision_store from "../memory/decision_store.ts";
import * as memory_consolidation from "../memory/consolidation.ts";
import * as learning_types from "../learning/types.ts";
import * as learning_store from "../learning/store.ts";
import * as learning_manager from "../learning/manager.ts";
import * as learning_proposal from "../learning/proposal.ts";
import * as feedback_types from "../feedback/types.ts";
import * as feedback_store from "../feedback/store.ts";
import * as feedback_manager from "../feedback/manager.ts";
// Fase 3 — integración universal (espejo completo del original Python).
import * as handoff_contract from "../handoff/contract.ts";
import * as handoff_evidence from "../handoff/evidence.ts";
import * as handoff_manager from "../handoff/manager.ts";
import * as handoff_registry from "../handoff/registry.ts";
import * as handoff_timeout from "../handoff/timeout.ts";
import * as a2a_card from "../a2a/card.ts";
import * as a2a_contract from "../a2a/contract.ts";
import * as a2a_adapter from "../a2a/adapter.ts";
import * as a2a_security from "../a2a/security.ts";
import * as a2a_transport from "../a2a/transport.ts";
import * as a2a_server from "../a2a/server.ts";
import * as a2a_client from "../a2a/client.ts";
import * as a2a_registry from "../a2a/registry.ts";
import * as a2a_wire from "../a2a/wire.ts";
import * as a2a_exposition from "../a2a/exposition.ts";
import * as mcp_server from "../mcp/server.ts";
import * as mcp_client from "../mcp/client.ts";
import * as mcp_registry from "../mcp/registry.ts";
import * as communication_router from "../communication/router.ts";
import * as communication_registry from "../communication/registry.ts";
import * as multimodal_base from "../multimodal/base.ts";
import * as multimodal_document from "../multimodal/document.ts";
import * as multimodal_registry from "../multimodal/registry.ts";
import * as files_handler from "../files/handler.ts";
import * as files_extractor from "../files/extractor.ts";
import * as files_provenance from "../files/provenance.ts";
import * as audio_provider from "../audio/provider.ts";
import * as audio_validators from "../audio/validators.ts";
import * as providers_anthropic from "../providers/anthropic_provider.ts";
import * as providers_groq from "../providers/groq_provider.ts";
import * as providers_fallback from "../providers/fallback.ts";
import * as providers_health from "../providers/health.ts";
import * as providers_message_serialization from "../providers/message_serialization.ts";
import * as providers_metrics from "../providers/metrics.ts";
import * as capabilities_matrix from "../capabilities/matrix.ts";
import * as capabilities_resolver from "../capabilities/resolver.ts";
import * as policy_evaluator from "../policy/evaluator.ts";
import * as memory_vector_store from "../memory/vector_store.ts";
import * as execution_step from "../execution/step.ts";
import * as provenance_tracker from "../provenance/tracker.ts";
import * as observability_readiness from "../observability/readiness.ts";
import * as security_permissions from "../security/permissions.ts";
import * as security_output_redaction from "../security/output_redaction.ts";
import * as evidence_citation from "../evidence/citation.ts";
import * as evidence_contract from "../evidence/contract.ts";
import * as evidence_integrity from "../evidence/integrity.ts";
import * as evidence_store from "../evidence/store.ts";
import * as doctor_checks from "../doctor/checks.ts";
import * as doctor_matrix from "../doctor/matrix.ts";
import * as doctor_report from "../doctor/report.ts";
import * as recovery_audit from "../recovery/audit.ts";
import * as recovery_classifier from "../recovery/classifier.ts";
import * as recovery_strategies from "../recovery/strategies.ts";
import * as config_settings_store from "../config/settings_store.ts";
import * as api_context from "../api/context.ts";
import * as parity_dna from "./dna.ts";

/** Registro de namespaces por módulo (clave = campo `module` del ADN). */
export const MODULES: Record<string, Record<string, unknown>> = {
  "core/constants.ts": core_constants,
  "core/errors.ts": core_errors,
  "core/identity.ts": core_identity,
  "core/config.ts": core_config,
  "core/base.ts": core_base,
  "config/loader.ts": config_loader,
  "config/validator.ts": config_validator,
  "config/manager.ts": config_manager,
  "context/correlation.ts": context_correlation,
  "context/manager.ts": context_manager,
  "contracts/base.ts": contracts_base,
  "contracts/registry.ts": contracts_registry,
  "providers/mock.ts": providers_mock,
  "providers/registry.ts": providers_registry,
  "providers/router.ts": providers_router,
  "providers/openai.ts": providers_openai,
  "evidence/manager.ts": evidence_manager,
  "provenance/chain.ts": provenance_chain,
  "memory/isolator.ts": memory_isolator,
  "memory/inmemory_store.ts": memory_inmemory,
  "memory/sqlite_store.ts": memory_sqlite,
  "memory/provenance.ts": memory_provenance,
  "memory/manager.ts": memory_manager,
  "memory/retriever.ts": memory_retriever,
  "memory/lifecycle.ts": memory_lifecycle,
  "audit/normal.ts": audit_normal,
  "audit/tamper_evident.ts": audit_tamper,
  "audit/verifier.ts": audit_verifier,
  "firewall/firewall.ts": firewall_firewall,
  "firewall/kill_switch.ts": firewall_kill_switch,
  "firewall/rate_limit.ts": firewall_rate_limit,
  "firewall/cooldown.ts": firewall_cooldown,
  "policy/engine.ts": policy_engine,
  "policy/rules.ts": policy_rules,
  "autonomy/levels.ts": autonomy_levels,
  "autonomy/matrix.ts": autonomy_matrix,
  "autonomy/profile.ts": autonomy_profile,
  "autonomy/manager.ts": autonomy_manager,
  "approvals/engine.ts": approvals_engine,
  "approvals/sqlite_store.ts": approvals_sqlite,
  "approvals/request.ts": approvals_request,
  "approvals/escalation.ts": approvals_escalation,
  "approvals/evidence.ts": approvals_evidence,
  "approvals/memory_store.ts": approvals_memory_store,
  "approvals/suspension.ts": approvals_suspension,
  "approvals/suspended_sqlite_store.ts": approvals_suspended_sqlite,
  "jobs/job.ts": jobs_job,
  "jobs/queue.ts": jobs_queue,
  "jobs/sqlite_queue.ts": jobs_sqlite_queue,
  "jobs/history.ts": jobs_history,
  "jobs/manager.ts": jobs_manager,
  "scheduler/trigger.ts": scheduler_trigger,
  "scheduler/task.ts": scheduler_task,
  "scheduler/scheduler.ts": scheduler_scheduler,
  "workflows/graph.ts": workflows_graph,
  "workflows/state.ts": workflows_state,
  "workflows/executor.ts": workflows_executor,
  "workflows/engine.ts": workflows_engine,
  "workflows/registry.ts": workflows_registry,
  "security/auth.ts": security_auth,
  "security/roles.ts": security_roles,
  "security/secrets.ts": security_secrets,
  "security/audit_acl.ts": security_audit_acl,
  "execution/trace.ts": execution_trace,
  "execution/idempotency.ts": execution_idempotency,
  "execution/runner.ts": execution_runner,
  "execution/replay.ts": execution_replay,
  "resilience/index.ts": resilience,
  "tools/registry.ts": tools_registry,
  "tools/executor.ts": tools_executor,
  "tools/dry_run.ts": tools_dry_run,
  "tools/infra_tools.ts": tools_infra,
  "skills/registry.ts": skills_registry,
  "capabilities/registry.ts": capabilities_registry,
  "observability/logger.ts": observability_logger,
  "observability/metrics.ts": observability_metrics,
  "observability/health.ts": observability_health,
  "observability/tracer.ts": observability_tracer,
  "recovery/manager.ts": recovery_manager,
  "doctor/doctor.ts": doctor_doctor,
  "api/http_utils.ts": api_http_utils,
  "api/router.ts": api_router,
  "api/server.ts": api_server,
  "cli/cli.ts": cli_cli,
  "cli/formatter.ts": cli_formatter,
  "runtime/runtime.ts": runtime_runtime,
  "runtime/agent.ts": runtime_agent,
  "runtime/loop.ts": runtime_loop,
  "runtime/lifecycle.ts": runtime_lifecycle,
  "contamination/scanner.ts": contamination_scanner,
  "skills/contract.ts": skills_contract,
  "skills/lifecycle.ts": skills_lifecycle,
  "skills/validator.ts": skills_validator,
  "skills/executor.ts": skills_executor,
  "skills/evolution.ts": skills_evolution,
  "plugins/manifest.ts": plugins_manifest,
  "plugins/validator.ts": plugins_validator,
  "plugins/loader.ts": plugins_loader,
  "plugins/manager.ts": plugins_manager,
  "reasoning/engine.ts": reasoning_engine,
  "reasoning/planner.ts": reasoning_planner,
  "reasoning/prompts.ts": reasoning_prompts,
  "reasoning/default.ts": reasoning_default,
  "memory/decisions.ts": memory_decisions,
  "memory/decision_store.ts": memory_decision_store,
  "memory/consolidation.ts": memory_consolidation,
  "learning/types.ts": learning_types,
  "learning/store.ts": learning_store,
  "learning/manager.ts": learning_manager,
  "learning/proposal.ts": learning_proposal,
  "feedback/types.ts": feedback_types,
  "feedback/store.ts": feedback_store,
  "feedback/manager.ts": feedback_manager,
  // Fase 3 — integración universal (espejo completo del original Python).
  "handoff/contract.ts": handoff_contract,
  "handoff/evidence.ts": handoff_evidence,
  "handoff/manager.ts": handoff_manager,
  "handoff/registry.ts": handoff_registry,
  "handoff/timeout.ts": handoff_timeout,
  "a2a/card.ts": a2a_card,
  "a2a/contract.ts": a2a_contract,
  "a2a/adapter.ts": a2a_adapter,
  "a2a/security.ts": a2a_security,
  "a2a/transport.ts": a2a_transport,
  "a2a/server.ts": a2a_server,
  "a2a/client.ts": a2a_client,
  "a2a/registry.ts": a2a_registry,
  "a2a/wire.ts": a2a_wire,
  "a2a/exposition.ts": a2a_exposition,
  "mcp/server.ts": mcp_server,
  "mcp/client.ts": mcp_client,
  "mcp/registry.ts": mcp_registry,
  "communication/router.ts": communication_router,
  "communication/registry.ts": communication_registry,
  "multimodal/base.ts": multimodal_base,
  "multimodal/document.ts": multimodal_document,
  "multimodal/registry.ts": multimodal_registry,
  "files/handler.ts": files_handler,
  "files/extractor.ts": files_extractor,
  "files/provenance.ts": files_provenance,
  "audio/provider.ts": audio_provider,
  "audio/validators.ts": audio_validators,
  "providers/anthropic_provider.ts": providers_anthropic,
  "providers/groq_provider.ts": providers_groq,
  "providers/fallback.ts": providers_fallback,
  "providers/health.ts": providers_health,
  "providers/message_serialization.ts": providers_message_serialization,
  "providers/metrics.ts": providers_metrics,
  "capabilities/matrix.ts": capabilities_matrix,
  "capabilities/resolver.ts": capabilities_resolver,
  "policy/evaluator.ts": policy_evaluator,
  "memory/vector_store.ts": memory_vector_store,
  "execution/step.ts": execution_step,
  "provenance/tracker.ts": provenance_tracker,
  "observability/readiness.ts": observability_readiness,
  "security/permissions.ts": security_permissions,
  "security/output_redaction.ts": security_output_redaction,
  "evidence/citation.ts": evidence_citation,
  "evidence/contract.ts": evidence_contract,
  "evidence/integrity.ts": evidence_integrity,
  "evidence/store.ts": evidence_store,
  "doctor/checks.ts": doctor_checks,
  "doctor/matrix.ts": doctor_matrix,
  "doctor/report.ts": doctor_report,
  "recovery/audit.ts": recovery_audit,
  "recovery/classifier.ts": recovery_classifier,
  "recovery/strategies.ts": recovery_strategies,
  "config/settings_store.ts": config_settings_store,
  "api/context.ts": api_context,
  "parity/dna.ts": parity_dna,
};

export interface DnaVerification {
  id: string;
  symbol: string;
  verified: boolean;
  reason?: string;
}

export interface ParityReport {
  total: number;
  verified: number;
  missing: DnaVerification[];
  verifications: DnaVerification[];
  is_pure_seed: boolean;
}

const EXPECTED_TYPES: Record<DnaEntryKind, string> = {
  class: "function",
  function: "function",
  const: "object_or_primitive",
};

type DnaEntryKind = "class" | "function" | "const";

function symbol_matches(kind: DnaEntryKind, value: unknown): boolean {
  const t = typeof value;
  if (kind === "class" || kind === "function") return t === "function";
  // const: cualquier valor no-undefined (clases/objetos/primitivos).
  return value !== undefined;
}

export class ParityChecker {
  /** Verifica TODAS las entradas del ADN contra los módulos reales. */
  verify_all(entries: import("./dna.ts").DnaEntry[] = parity_dna.DNA_ENTRIES): ParityReport {
    const verifications: DnaVerification[] = [];
    for (const entry of entries) {
      const namespace = MODULES[entry.module];
      if (!namespace) {
        verifications.push({ id: entry.id, symbol: entry.symbol, verified: false, reason: `módulo no registrado: ${entry.module}` });
        continue;
      }
      const value = namespace[entry.symbol];
      const present = value !== undefined;
      const type_ok = present ? symbol_matches(entry.kind, value) : false;
      verifications.push(
        present && type_ok
          ? { id: entry.id, symbol: entry.symbol, verified: true }
          : {
              id: entry.id,
              symbol: entry.symbol,
              verified: false,
              reason: !present
                ? `símbolo ausente en ${entry.module}`
                : `tipo incorrecto para ${entry.kind} (esperado ${EXPECTED_TYPES[entry.kind]})`,
            },
      );
    }
    const missing = verifications.filter((v) => !v.verified);
    return {
      total: entries.length,
      verified: verifications.length - missing.length,
      missing,
      verifications,
      is_pure_seed: missing.length === 0,
    };
  }
}

// El checker se registra a sí mismo: el ADN también lo cubre.
MODULES["parity/checker.ts"] = { ParityChecker };
