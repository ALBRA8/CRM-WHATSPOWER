/**
 * Runtime — el corazón de la semilla: registro de componentes, ciclo de
 * vida, bootstrap CORE_ONLY y birth contract.
 *
 * Invariantes (BIRTH_CONTRACT.md):
 * 1. Nace sin credenciales externas (Mock es el default).
 * 2. El registro EXPLÍCITO del llamador SIEMPRE gana sobre el bootstrap.
 * 3. Fallo de SQLite configurable => startup falla (sin fallback silencioso).
 * 4. readiness() sólo exige provider_router (REQUIRED_FOR_READINESS).
 */

import { create_default_identity, type AgentIdentity } from "../core/identity.ts";
import { SeedConfig } from "../core/config.ts";
import { NotFoundError } from "../core/errors.ts";
import { REQUIRED_FOR_READINESS } from "../core/constants.ts";
import type { PhaseHook } from "../core/types.ts";

import { StructuredLogger } from "../observability/logger.ts";
import { MetricsRegistry } from "../observability/metrics.ts";
import { HealthMonitor, ReadinessProbe } from "../observability/health.ts";
import { Tracer } from "../observability/tracer.ts";
import { ContextManager } from "../context/manager.ts";
import { EvidenceManager } from "../evidence/manager.ts";
import { ProvenanceTracker } from "../provenance/chain.ts";
import { InMemoryMemoryStore } from "../memory/inmemory_store.ts";
import { SQLiteMemoryStore } from "../memory/sqlite_store.ts";
import { MemoryManager } from "../memory/manager.ts";
import { MemoryRetriever } from "../memory/retriever.ts";
import { MemoryLifecycle } from "../memory/lifecycle.ts";
import { AuditLog } from "../audit/normal.ts";
import { TamperEvidentAuditLog } from "../audit/tamper_evident.ts";
import { ChainVerifier } from "../audit/verifier.ts";
import { ApprovalEngine } from "../approvals/engine.ts";
import { InMemoryApprovalStore } from "../approvals/memory_store.ts";
import { SQLiteApprovalStore } from "../approvals/sqlite_store.ts";
import { DevTokenAuthenticator } from "../security/auth.ts";
import { ActionFirewall } from "../firewall/firewall.ts";
import { PolicyEngine } from "../policy/engine.ts";
import { AutonomyManager } from "../autonomy/manager.ts";
import { ProviderRouter } from "../providers/router.ts";
import { OpenAICompatibleProvider } from "../providers/openai.ts";
import { ZAIProvider, NVIDIAProvider, OllamaProvider } from "../providers/zai.ts";
import { AnthropicProvider } from "../providers/anthropic_provider.ts";
import { GroqProvider } from "../providers/groq_provider.ts";
import { ToolRegistry } from "../tools/registry.ts";
import { ToolExecutor } from "../tools/executor.ts";
import { register_infra_tools } from "../tools/infra_tools.ts";
import { SkillRegistry } from "../skills/registry.ts";
import {
  CapabilityRegistry,
  CapabilityResolver,
  register_seed_capabilities,
} from "../capabilities/registry.ts";
import { ExecutionRunner } from "../execution/runner.ts";
import { AgentLoop } from "./loop.ts";
import { Agent } from "./agent.ts";
import { LifecycleManager } from "./lifecycle.ts";
import { AgentState } from "./state.ts";
import { RecoveryManager, create_retry_strategy } from "../recovery/manager.ts";
import { Doctor } from "../doctor/doctor.ts";
import { ContractRegistry } from "../contracts/registry.ts";
import {
  execution_request_contract,
  approval_decision_contract,
  birth_snapshot_contract,
} from "../contracts/schemas.ts";

export interface BirthSnapshot {
  identity: AgentIdentity;
  seed_version: string;
  runtime_ready: boolean;
  phase: string;
  mock_available: boolean;
  agent_loop_ok: boolean;
  memory_ok: boolean;
  audit_ok: boolean;
  external_providers: string[];
  bootstrap_source: "auto" | "caller" | null;
  born_at: string;
}

export class Runtime {
  readonly config: SeedConfig;
  readonly lifecycle = new LifecycleManager();
  readonly state = new AgentState();
  readonly phase_hooks: PhaseHook[] = [];
  private components = new Map<string, unknown>();
  private direct_providers: import("../providers/base.ts").LLMProvider[] = [];
  private pending_memory_store: import("../memory/types.ts").MemoryStore | null = null;
  private bootstrap_source: "auto" | "caller" | null = null;
  readonly logger: StructuredLogger;

  constructor(config?: SeedConfig) {
    this.config = config ?? new SeedConfig();
    this.logger = new StructuredLogger({ level: this.config.log_level });
  }

  // ------------------------------------------------------------------ slots

  /** Registra/sobreescribe un componente (el slot siempre se sobreescribe). */
  register<T>(name: string, component: T): void {
    this.components.set(name, component);
  }

  has_component(name: string): boolean {
    return this.components.has(name);
  }

  get_component<T>(name: string): T {
    const component = this.components.get(name);
    if (component === undefined) {
      throw new NotFoundError(`componente no registrado: ${name}`, { name });
    }
    return component as T;
  }

  try_get_component<T>(name: string): T | null {
    const component = this.components.get(name);
    return component === undefined ? null : (component as T);
  }

  /** Primacía del registro explícito (birth contract §5). */
  register_provider(provider: import("../providers/base.ts").LLMProvider): void {
    this.direct_providers.push(provider);
    const router = this.try_get_component<ProviderRouter>("provider_router");
    router?.registry.register(provider);
  }

  direct_registered_providers(): import("../providers/base.ts").LLMProvider[] {
    return [...this.direct_providers];
  }

  /** Registra un memory store (usado en el bootstrap si no hay "memory"). */
  register_memory_store(store: import("../memory/types.ts").MemoryStore): void {
    this.pending_memory_store = store;
  }

  add_phase_hook(hook: PhaseHook): void {
    this.phase_hooks.push(hook);
  }

  component_names(): string[] {
    return [...this.components.keys()].sort();
  }

  // --------------------------------------------------------------- readiness

  /** readiness: fase ready/running Y REQUIRED_FOR_READINESS presente. */
  readiness(): boolean {
    if (!this.lifecycle.is_ready_or_running()) return false;
    return REQUIRED_FOR_READINESS.every((name) => this.components.has(name));
  }

  // ----------------------------------------------------------------- startup

  /** Arranque: bootstrap de componentes con primacía del llamador. */
  async startup(): Promise<this> {
    this.lifecycle.transition("initializing");
    this.state.phase = "initializing";
    const cfg = this.config;

    // Observability + contexto (siempre bootstrapeados si faltan).
    if (!this.has_component("logger")) this.register("logger", this.logger);
    if (!this.has_component("metrics")) this.register("metrics", new MetricsRegistry());
    if (!this.has_component("health_monitor")) this.register("health_monitor", new HealthMonitor());
    if (!this.has_component("readiness")) this.register("readiness", new ReadinessProbe());
    if (!this.has_component("tracer")) this.register("tracer", new Tracer());
    if (!this.has_component("context_manager")) this.register("context_manager", new ContextManager());
    if (!this.has_component("evidence_manager")) this.register("evidence_manager", new EvidenceManager());
    if (!this.has_component("provenance_tracker")) this.register("provenance_tracker", new ProvenanceTracker());

    // Provider router: el llamador gana; si no, bootstrap auto.
    if (!this.has_component("provider_router")) {
      const router = new ProviderRouter();
      this.bootstrap_external_providers(router, cfg);
      this.register("provider_router", router);
      this.bootstrap_source = "auto";
    } else {
      this.bootstrap_source = "caller";
    }

    // Memoria: llamador > store pendiente > config SQLite > in-memory.
    if (!this.has_component("memory")) {
      let store: import("../memory/types.ts").MemoryStore;
      if (this.pending_memory_store) {
        store = this.pending_memory_store;
      } else if (cfg.memory_db_path !== ":memory:") {
        // Fallo de SQLite => startup FALLA (sin fallback silencioso).
        store = new SQLiteMemoryStore(cfg.memory_db_path);
      } else {
        store = new InMemoryMemoryStore();
      }
      const manager = new MemoryManager(store);
      this.register("memory", manager);
      this.register("memory_retriever", new MemoryRetriever(manager));
      this.register("memory_lifecycle", new MemoryLifecycle(manager));
    }

    // Auditoría: dos logs SEPARADOS (normal + tamper-evident) + verificador.
    if (!this.has_component("audit_logger")) {
      this.register("audit_logger", new AuditLog(cfg.audit_log_path));
    }
    if (!this.has_component("tamper_evident_audit")) {
      this.register("tamper_evident_audit", new TamperEvidentAuditLog());
    }
    if (!this.has_component("chain_verifier")) {
      this.register("chain_verifier", ChainVerifier);
    }

    // HITL: llamador > SQLite config (fallo => startup falla) > in-memory.
    if (!this.has_component("approval_engine")) {
      const store = cfg.approval_db_path
        ? new SQLiteApprovalStore(cfg.approval_db_path)
        : new InMemoryApprovalStore();
      this.register("approval_engine", new ApprovalEngine(store));
    }

    // Seguridad: autenticador dev SOLO en development (producción 503 fail-closed).
    if (!this.has_component("authenticator") && cfg.environment === "development") {
      this.register("authenticator", new DevTokenAuthenticator(cfg.dev_token));
    }
    if (!this.has_component("firewall")) this.register("firewall", new ActionFirewall());
    if (!this.has_component("policy_engine")) this.register("policy_engine", new PolicyEngine());
    if (!this.has_component("autonomy_manager")) this.register("autonomy_manager", new AutonomyManager());

    // Tools + skills + capabilities.
    if (!this.has_component("tool_registry")) {
      const registry = new ToolRegistry();
      register_infra_tools(registry);
      this.register("tool_registry", registry);
    }
    if (!this.has_component("tool_executor")) {
      this.register(
        "tool_executor",
        new ToolExecutor({
          registry: this.get_component<ToolRegistry>("tool_registry"),
          policy_engine: this.get_component<PolicyEngine>("policy_engine"),
          audit: this.get_component<AuditLog>("audit_logger"),
        }),
      );
    }
    if (!this.has_component("skill_registry")) this.register("skill_registry", new SkillRegistry());
    if (!this.has_component("capabilities")) {
      const capabilities = new CapabilityRegistry();
      register_seed_capabilities(capabilities);
      this.register("capabilities", capabilities);
      this.register("capability_resolver", new CapabilityResolver(capabilities));
    }

    // Ejecución + loop + recovery + doctor + contratos.
    if (!this.has_component("execution_runner")) {
      this.register(
        "execution_runner",
        new ExecutionRunner(this.get_component<AuditLog>("audit_logger")),
      );
    }
    if (!this.has_component("agent_loop")) this.register("agent_loop", new AgentLoop(this));
    if (!this.has_component("recovery_manager")) {
      const recovery = new RecoveryManager();
      recovery.register(create_retry_strategy());
      this.register("recovery_manager", recovery);
    }
    if (!this.has_component("doctor")) this.register("doctor", new Doctor());
    if (!this.has_component("contract_registry")) {
      const contracts = new ContractRegistry();
      contracts.register(execution_request_contract);
      contracts.register(approval_decision_contract);
      contracts.register(birth_snapshot_contract);
      this.register("contract_registry", contracts);
    }

    // Arranque de componentes con start().
    for (const name of this.components.keys()) {
      const component = this.components.get(name) as { start?: () => Promise<void> };
      if (typeof component?.start === "function") {
        await component.start();
      }
    }

    this.lifecycle.transition("ready");
    this.state.phase = "ready";
    this.state.touch();
    this.get_component<ReadinessProbe>("readiness").set_ready(true);
    return this;
  }

  /** Registra proveedores externos según la config (perezoso y honesto). */
  private bootstrap_external_providers(router: ProviderRouter, cfg: SeedConfig): void {
    const attempts: { name: string; make: () => import("../providers/base.ts").LLMProvider }[] = [];
    if (cfg.openai_api_key) {
      attempts.push({ name: "openai", make: () => new OpenAICompatibleProvider({ name: "openai", base_url: "https://api.openai.com/v1", api_key: cfg.openai_api_key }) });
    }
    if (cfg.anthropic_api_key) {
      // Clase dedicada (espejo de providers/anthropic_provider.py): formato
      // propio /v1/messages con x-api-key + anthropic-version.
      attempts.push({ name: "anthropic", make: () => new AnthropicProvider({ api_key: cfg.anthropic_api_key }) });
    }
    if (cfg.groq_api_key) {
      // Clase dedicada (espejo de providers/groq_provider.py).
      attempts.push({ name: "groq", make: () => new GroqProvider({ api_key: cfg.groq_api_key }) });
    }
    if (cfg.zai_api_key) {
      attempts.push({ name: "zai", make: () => new ZAIProvider({ api_key: cfg.zai_api_key }) });
    }
    if (cfg.nvidia_api_key) {
      attempts.push({ name: "nvidia", make: () => new NVIDIAProvider({ api_key: cfg.nvidia_api_key }) });
    }
    if (cfg.ollama_base_url) {
      attempts.push({ name: "ollama", make: () => new OllamaProvider({ base_url: cfg.ollama_base_url }) });
    }
    for (const attempt of attempts) {
      try {
        router.registry.register(attempt.make());
      } catch (error) {
        // Un proveedor mal configurado NO bloquea el birth: se registra el
        // fallo y el router sigue con Mock.
        this.logger.warn("provider.bootstrap_failed", {
          provider: attempt.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  // ------------------------------------------------------------------- birth

  /**
   * Birth contract: snapshot del nacimiento de la semilla en CORE_ONLY.
   * No contacta NINGÚN servicio externo. Nace al terminar startup().
   */
  async birth(): Promise<BirthSnapshot> {
    if (this.lifecycle.phase === "uninitialized") {
      await this.startup();
    }
    const identity = create_default_identity();
    const agent = new Agent(identity, this);

    // 1. Loop end-to-end contra Mock.
    const response = await agent.run("birth");
    const agent_loop_ok =
      typeof response.content === "string" && response.content.length > 0;

    // 2. Memoria: escribir y leer idéntico.
    const memory = this.get_component<MemoryManager>("memory");
    const probe = await memory.write({
      org_id: "",
      agent_id: "runtime.birth",
      domain: "birth",
      user_id: "runtime",
      context_id: "birth",
      content: "birth-memory-probe",
    });
    const read_back = await memory.read(probe.id, "");
    const memory_ok = read_back !== null && read_back.content === "birth-memory-probe";

    // 3. Auditoría: anexar entrada.
    const audit = this.get_component<AuditLog>("audit_logger");
    const entry = audit.append({
      actor: "runtime.birth",
      action: "birth",
      resource: "audit",
      outcome: "info",
    });
    const audit_ok = Boolean(entry.id);

    // 4. Mock disponible vía router.
    const router = this.get_component<ProviderRouter>("provider_router");
    const routed = await router.route();
    const mock_available = routed.is_mock || routed.name === "mock";

    const snapshot: BirthSnapshot = {
      identity,
      seed_version: identity.seed_version,
      runtime_ready: this.readiness(),
      phase: this.lifecycle.phase,
      mock_available,
      agent_loop_ok,
      memory_ok,
      audit_ok,
      external_providers: router.registry.external_names(),
      bootstrap_source: this.bootstrap_source,
      born_at: new Date().toISOString(),
    };
    this.get_component<TamperEvidentAuditLog>("tamper_evident_audit").append({
      kind: "birth",
      ok: snapshot.agent_loop_ok && snapshot.memory_ok && snapshot.audit_ok,
      core_only: this.config.is_core_only(),
    });
    return snapshot;
  }

  // ---------------------------------------------------------------- shutdown

  /** Apagado ordenado: stopping -> stop() de componentes -> stopped. */
  async shutdown(): Promise<void> {
    if (this.lifecycle.phase === "stopped") return;
    this.lifecycle.transition("stopping");
    this.state.phase = "stopping";
    for (const name of [...this.components.keys()].reverse()) {
      const component = this.components.get(name) as { stop?: () => Promise<void> };
      if (typeof component?.stop === "function") {
        try {
          await component.stop();
        } catch (error) {
          this.logger.warn("component.stop_failed", { name, error: String(error) });
        }
      }
    }
    this.lifecycle.transition("stopped");
    this.state.phase = "stopped";
    this.get_component<ReadinessProbe>("readiness").set_ready(false);
  }
}
