/**
 * DNA_ENTRIES — el ADN universal de la semilla Node (fase 1).
 *
 * Espejo de `albra_seed/parity/dna.py`. Cada entrada declara un símbolo
 * RUNTIME (clase/función/const) que la semilla GARANTIZA. `parity_check`
 * verifica que todos existan: si falta uno, la semilla no es pura.
 *
 * Tipos/interfaces NO entran al ADN: se borran en runtime y no son
 * verificables dinámicamente (honestidad del alcance).
 */

export interface DnaEntry {
  id: string;
  pillar: string;
  component: string;
  symbol: string;
  kind: "class" | "function" | "const";
  module: string;
  requirement: string;
}

export const DNA_ENTRIES: DnaEntry[] = [
  // ---- NÚCLEO TÉCNICO (core + config) ----
  { id: "DNA-001", pillar: "core", component: "constants", symbol: "SEED_VERSION", kind: "const", module: "core/constants.ts", requirement: "la semilla conoce su propia versión de ADN" },
  { id: "DNA-002", pillar: "core", component: "constants", symbol: "REQUIRED_FOR_READINESS", kind: "const", module: "core/constants.ts", requirement: "readiness mínima = provider_router" },
  { id: "DNA-003", pillar: "core", component: "constants", symbol: "MEMORY_ISOLATION_KEY_ORDER", kind: "const", module: "core/constants.ts", requirement: "org_id PRIMERO en la clave de aislamiento (T9)" },
  { id: "DNA-004", pillar: "core", component: "errors", symbol: "SeedError", kind: "class", module: "core/errors.ts", requirement: "errores tipados con code estable" },
  { id: "DNA-005", pillar: "core", component: "errors", symbol: "PermissionDeniedError", kind: "class", module: "core/errors.ts", requirement: "denegación de permisos cross-org/RBAC" },
  { id: "DNA-006", pillar: "core", component: "errors", symbol: "FirewallDeniedError", kind: "class", module: "core/errors.ts", requirement: "denegación del ActionFirewall" },
  { id: "DNA-007", pillar: "core", component: "errors", symbol: "ApprovalRequiredError", kind: "class", module: "core/errors.ts", requirement: "señal HITL con approval_id" },
  { id: "DNA-008", pillar: "core", component: "identity", symbol: "create_default_identity", kind: "function", module: "core/identity.ts", requirement: "identidad semilla sin dominio" },
  { id: "DNA-009", pillar: "core", component: "config", symbol: "SeedConfig", kind: "class", module: "core/config.ts", requirement: "config CORE_ONLY desde env" },
  { id: "DNA-010", pillar: "core", component: "base", symbol: "BaseComponent", kind: "class", module: "core/base.ts", requirement: "contrato de componentes del runtime" },
  { id: "DNA-011", pillar: "config", component: "loader", symbol: "load_env_file", kind: "function", module: "config/loader.ts", requirement: "carga .env sin dependencias" },
  { id: "DNA-012", pillar: "config", component: "validator", symbol: "ConfigValidator", kind: "class", module: "config/validator.ts", requirement: "validación con warnings honestos" },
  { id: "DNA-013", pillar: "config", component: "manager", symbol: "ConfigManager", kind: "class", module: "config/manager.ts", requirement: "fachada de config redactada" },

  // ---- COGNITIVO ----
  { id: "DNA-014", pillar: "cognitive", component: "context", symbol: "CorrelationTracker", kind: "class", module: "context/correlation.ts", requirement: "correlación vía AsyncLocalStorage" },
  { id: "DNA-015", pillar: "cognitive", component: "context", symbol: "ContextManager", kind: "class", module: "context/manager.ts", requirement: "RunContext con ids de correlación" },
  { id: "DNA-016", pillar: "cognitive", component: "contracts", symbol: "Contract", kind: "class", module: "contracts/base.ts", requirement: "validación Zod en fronteras" },
  { id: "DNA-017", pillar: "cognitive", component: "contracts", symbol: "ContractRegistry", kind: "class", module: "contracts/registry.ts", requirement: "registro central de contratos" },
  { id: "DNA-018", pillar: "cognitive", component: "providers", symbol: "MockProvider", kind: "class", module: "providers/mock.ts", requirement: "provider del birth, eco determinista" },
  { id: "DNA-019", pillar: "cognitive", component: "providers", symbol: "ProviderRegistry", kind: "class", module: "providers/registry.ts", requirement: "Mock ineliminable (CORE_ONLY safe)" },
  { id: "DNA-020", pillar: "cognitive", component: "providers", symbol: "ProviderRouter", kind: "class", module: "providers/router.ts", requirement: "cadena de fallback termina en Mock" },
  { id: "DNA-021", pillar: "cognitive", component: "providers", symbol: "OpenAICompatibleProvider", kind: "class", module: "providers/openai.ts", requirement: "proveedor externo perezoso via fetch" },

  // ---- MEMORIA Y CONOCIMIENTO ----
  { id: "DNA-022", pillar: "memory", component: "isolator", symbol: "MemoryIsolator", kind: "class", module: "memory/isolator.ts", requirement: "validación D-014 en cada operación" },
  { id: "DNA-023", pillar: "memory", component: "store", symbol: "InMemoryMemoryStore", kind: "class", module: "memory/inmemory_store.ts", requirement: "store volátil del birth" },
  { id: "DNA-024", pillar: "memory", component: "store", symbol: "SQLiteMemoryStore", kind: "class", module: "memory/sqlite_store.ts", requirement: "store durable node:sqlite org-scoped" },
  { id: "DNA-025", pillar: "memory", component: "provenance", symbol: "MemoryProvenance", kind: "class", module: "memory/provenance.ts", requirement: "regla FACT unificada (BLOQ-MEM)" },
  { id: "DNA-026", pillar: "memory", component: "manager", symbol: "MemoryManager", kind: "class", module: "memory/manager.ts", requirement: "fachada de memoria aislada" },
  { id: "DNA-027", pillar: "memory", component: "retriever", symbol: "MemoryRetriever", kind: "class", module: "memory/retriever.ts", requirement: "recall con límites y redacción" },
  { id: "DNA-028", pillar: "memory", component: "lifecycle", symbol: "MemoryLifecycle", kind: "class", module: "memory/lifecycle.ts", requirement: "limpieza de memoria de trabajo org-scoped" },
  { id: "DNA-029", pillar: "memory", component: "evidence", symbol: "EvidenceManager", kind: "class", module: "evidence/manager.ts", requirement: "UNKNOWN jamás promueve a FACT" },
  { id: "DNA-030", pillar: "memory", component: "provenance", symbol: "ProvenanceTracker", kind: "class", module: "provenance/chain.ts", requirement: "linaje encadenado verificable" },

  // ---- SEGURIDAD ----
  { id: "DNA-031", pillar: "security", component: "firewall", symbol: "ActionFirewall", kind: "class", module: "firewall/firewall.ts", requirement: "DEFAULT DENY en orden invariante" },
  { id: "DNA-032", pillar: "security", component: "firewall", symbol: "KillSwitch", kind: "class", module: "firewall/kill_switch.ts", requirement: "bloqueo global de emergencia" },
  { id: "DNA-033", pillar: "security", component: "firewall", symbol: "RateLimiter", kind: "class", module: "firewall/rate_limit.ts", requirement: "ventana fija por clave" },
  { id: "DNA-034", pillar: "security", component: "firewall", symbol: "CooldownManager", kind: "class", module: "firewall/cooldown.ts", requirement: "cooldown por acción" },
  { id: "DNA-035", pillar: "security", component: "policy", symbol: "PolicyEngine", kind: "class", module: "policy/engine.ts", requirement: "deny > allow(+permiso/hitl) > default deny" },
  { id: "DNA-036", pillar: "security", component: "autonomy", symbol: "AutonomyLevel", kind: "const", module: "autonomy/levels.ts", requirement: "niveles L0..L5 congelados" },
  { id: "DNA-037", pillar: "security", component: "autonomy", symbol: "AutonomyMatrix", kind: "class", module: "autonomy/matrix.ts", requirement: "nivel requerido por acción/riesgo" },
  { id: "DNA-038", pillar: "security", component: "autonomy", symbol: "AutonomyProfile", kind: "class", module: "autonomy/profile.ts", requirement: "nivel + permisos del agente" },
  { id: "DNA-039", pillar: "security", component: "autonomy", symbol: "AutonomyManager", kind: "class", module: "autonomy/manager.ts", requirement: "autonomía Y permiso (jamás una sola)" },
  { id: "DNA-040", pillar: "security", component: "auth", symbol: "DevTokenAuthenticator", kind: "class", module: "security/auth.ts", requirement: "bearer dev con timing-safe compare" },
  { id: "DNA-041", pillar: "security", component: "auth", symbol: "NoopAuthenticator", kind: "class", module: "security/auth.ts", requirement: "jamás autentica (fail-closed honesto)" },
  { id: "DNA-042", pillar: "security", component: "roles", symbol: "has_permission", kind: "function", module: "security/roles.ts", requirement: "RBAC roles + grants directos" },
  { id: "DNA-043", pillar: "security", component: "secrets", symbol: "SecretsManager", kind: "class", module: "security/secrets.ts", requirement: "secretos de env jamás en claro" },
  { id: "DNA-044", pillar: "security", component: "audit_acl", symbol: "can_read_audit", kind: "function", module: "security/audit_acl.ts", requirement: "lectura de auditoría con audit:read" },
  { id: "DNA-045", pillar: "security", component: "approvals", symbol: "ApprovalEngine", kind: "class", module: "approvals/engine.ts", requirement: "HITL request/decide/wait" },
  { id: "DNA-046", pillar: "security", component: "approvals", symbol: "SQLiteApprovalStore", kind: "class", module: "approvals/sqlite_store.ts", requirement: "HITL durable con schema_version" },

  // ---- EJECUCIÓN ----
  { id: "DNA-047", pillar: "execution", component: "trace", symbol: "ExecutionTrace", kind: "class", module: "execution/trace.ts", requirement: "traza paso a paso" },
  { id: "DNA-048", pillar: "execution", component: "idempotency", symbol: "IdempotencyManager", kind: "class", module: "execution/idempotency.ts", requirement: "replay jamás re-ejecuta efectos" },
  { id: "DNA-049", pillar: "execution", component: "runner", symbol: "ExecutionRunner", kind: "class", module: "execution/runner.ts", requirement: "orquestación con traza + auditoría" },
  { id: "DNA-050", pillar: "execution", component: "resilience", symbol: "with_timeout", kind: "function", module: "resilience/index.ts", requirement: "timeout duro por fase" },
  { id: "DNA-051", pillar: "execution", component: "resilience", symbol: "RetryExecutor", kind: "class", module: "resilience/index.ts", requirement: "reintentos sin tocar errores de seguridad" },
  { id: "DNA-052", pillar: "execution", component: "resilience", symbol: "CircuitBreaker", kind: "class", module: "resilience/index.ts", requirement: "closed/open/half_open" },
  { id: "DNA-053", pillar: "execution", component: "resilience", symbol: "run_fallback_chain", kind: "function", module: "resilience/index.ts", requirement: "cadena de fallbacks" },
  { id: "DNA-054", pillar: "execution", component: "resilience", symbol: "GracefulDegradation", kind: "class", module: "resilience/index.ts", requirement: "degradación elegante registrada" },

  // ---- OBSERVABILIDAD ----
  { id: "DNA-055", pillar: "observability", component: "logger", symbol: "StructuredLogger", kind: "class", module: "observability/logger.ts", requirement: "JSON con redacción de secretos" },
  { id: "DNA-056", pillar: "observability", component: "metrics", symbol: "MetricsRegistry", kind: "class", module: "observability/metrics.ts", requirement: "contadores/gauges/timers" },
  { id: "DNA-057", pillar: "observability", component: "audit", symbol: "AuditLog", kind: "class", module: "audit/normal.ts", requirement: "auditoría normal append-only" },
  { id: "DNA-058", pillar: "observability", component: "audit", symbol: "TamperEvidentAuditLog", kind: "class", module: "audit/tamper_evident.ts", requirement: "cadena hash prev_hash+content_hash" },
  { id: "DNA-059", pillar: "observability", component: "audit", symbol: "ChainVerifier", kind: "class", module: "audit/verifier.ts", requirement: "detecta el primer eslabón roto" },
  { id: "DNA-060", pillar: "observability", component: "doctor", symbol: "Doctor", kind: "class", module: "doctor/doctor.ts", requirement: "NUNCA HEALTHY+IMPLEMENTED sin sondeo" },
  { id: "DNA-061", pillar: "observability", component: "recovery", symbol: "RecoveryManager", kind: "class", module: "recovery/manager.ts", requirement: "SECURITY/UNKNOWN jamás auto-recupera" },

  // ---- EXTENSIBILIDAD ----
  { id: "DNA-062", pillar: "extensibility", component: "tools", symbol: "ToolRegistry", kind: "class", module: "tools/registry.ts", requirement: "registro validado de tools" },
  { id: "DNA-063", pillar: "extensibility", component: "tools", symbol: "ToolExecutor", kind: "class", module: "tools/executor.ts", requirement: "policy + dry-run + auditoría" },
  { id: "DNA-064", pillar: "extensibility", component: "tools", symbol: "DryRunExecutor", kind: "class", module: "tools/dry_run.ts", requirement: "simulación sin efectos" },
  { id: "DNA-065", pillar: "extensibility", component: "tools", symbol: "register_infra_tools", kind: "function", module: "tools/infra_tools.ts", requirement: "echo/noop/timestamp/status/health" },
  { id: "DNA-066", pillar: "extensibility", component: "skills", symbol: "SkillRegistry", kind: "class", module: "skills/registry.ts", requirement: "skills validadas estructuralmente" },
  { id: "DNA-067", pillar: "extensibility", component: "capabilities", symbol: "CapabilityRegistry", kind: "class", module: "capabilities/registry.ts", requirement: "capacidades declaradas" },

  // ---- INTERFACES ----
  { id: "DNA-068", pillar: "interfaces", component: "api", symbol: "create_api_server", kind: "function", module: "api/server.ts", requirement: "node:http puro con envelope D-013" },
  { id: "DNA-069", pillar: "interfaces", component: "api", symbol: "start_api_server", kind: "function", module: "api/server.ts", requirement: "arranque/parada con puerto real" },
  { id: "DNA-070", pillar: "interfaces", component: "api", symbol: "read_raw_body", kind: "function", module: "api/http_utils.ts", requirement: "bytes crudos antes de parsear (HMAC fase 2)" },
  { id: "DNA-071", pillar: "interfaces", component: "api", symbol: "Router", kind: "class", module: "api/router.ts", requirement: "ruteo mínimo con :params" },
  { id: "DNA-072", pillar: "interfaces", component: "cli", symbol: "main", kind: "function", module: "cli/cli.ts", requirement: "albra-node <comando>" },

  // ---- RUNTIME ----
  { id: "DNA-073", pillar: "runtime", component: "runtime", symbol: "Runtime", kind: "class", module: "runtime/runtime.ts", requirement: "slots + startup + birth + shutdown" },
  { id: "DNA-074", pillar: "runtime", component: "runtime", symbol: "Agent", kind: "class", module: "runtime/agent.ts", requirement: "fachada del agente (primacía de provider)" },
  { id: "DNA-075", pillar: "runtime", component: "runtime", symbol: "AgentLoop", kind: "class", module: "runtime/loop.ts", requirement: "loop universal 10 fases con HITL" },
  { id: "DNA-076", pillar: "runtime", component: "runtime", symbol: "LifecycleManager", kind: "class", module: "runtime/lifecycle.ts", requirement: "transiciones validadas sin silencios" },

  // ---- PARIDAD / PUREZA ----
  { id: "DNA-077", pillar: "parity", component: "parity", symbol: "DNA_ENTRIES", kind: "const", module: "parity/dna.ts", requirement: "el ADN se conoce a sí mismo" },
  { id: "DNA-078", pillar: "parity", component: "parity", symbol: "ParityChecker", kind: "class", module: "parity/checker.ts", requirement: "verificación 1:1 del ADN" },
  { id: "DNA-079", pillar: "parity", component: "contamination", symbol: "scan_directory", kind: "function", module: "contamination/scanner.ts", requirement: "pureza de dominio de la semilla" },

  // ---- EJECUCIÓN DURABLE (fase 2.2) ----
  { id: "DNA-080", pillar: "jobs", component: "job", symbol: "Job", kind: "class", module: "jobs/job.ts", requirement: "unidad de trabajo asíncrona con ciclo de vida" },
  { id: "DNA-081", pillar: "jobs", component: "queue", symbol: "InMemoryJobQueue", kind: "class", module: "jobs/queue.ts", requirement: "cola FIFO en memoria con índice" },
  { id: "DNA-082", pillar: "jobs", component: "queue", symbol: "SQLiteJobQueue", kind: "class", module: "jobs/sqlite_queue.ts", requirement: "cola durable node:sqlite (jobs + job_queue_order)" },
  { id: "DNA-083", pillar: "jobs", component: "history", symbol: "InMemoryJobHistory", kind: "class", module: "jobs/history.ts", requirement: "historial volátil de jobs terminales" },
  { id: "DNA-084", pillar: "jobs", component: "history", symbol: "SQLiteJobHistory", kind: "class", module: "jobs/history.ts", requirement: "historial durable append-only de jobs terminales" },
  { id: "DNA-085", pillar: "jobs", component: "manager", symbol: "JobManager", kind: "class", module: "jobs/manager.ts", requirement: "submit/run/retry/cancel con timeout y history" },
  { id: "DNA-086", pillar: "scheduler", component: "trigger", symbol: "OneShotTrigger", kind: "class", module: "scheduler/trigger.ts", requirement: "dispara una vez en instante fijo" },
  { id: "DNA-087", pillar: "scheduler", component: "trigger", symbol: "IntervalTrigger", kind: "class", module: "scheduler/trigger.ts", requirement: "dispara cada N segundos desde start_at" },
  { id: "DNA-088", pillar: "scheduler", component: "trigger", symbol: "CronTrigger", kind: "class", module: "scheduler/trigger.ts", requirement: "cron 5 campos con parser mínimo sin dependencias" },
  { id: "DNA-089", pillar: "scheduler", component: "task", symbol: "ScheduledTask", kind: "class", module: "scheduler/task.ts", requirement: "trigger + target + payload con next_run" },
  { id: "DNA-090", pillar: "scheduler", component: "scheduler", symbol: "Scheduler", kind: "class", module: "scheduler/scheduler.ts", requirement: "tick universal sin dominio; loop de fondo" },
  { id: "DNA-091", pillar: "workflows", component: "graph", symbol: "WorkflowGraph", kind: "class", module: "workflows/graph.ts", requirement: "DAG con Kahn y detección de ciclos en build" },
  { id: "DNA-092", pillar: "workflows", component: "state", symbol: "WorkflowState", kind: "class", module: "workflows/state.ts", requirement: "estado de run con pausa HITL y resume" },
  { id: "DNA-093", pillar: "workflows", component: "executor", symbol: "WorkflowExecutor", kind: "class", module: "workflows/executor.ts", requirement: "retry/timeout/fallback/HITL sobre el grafo" },
  { id: "DNA-094", pillar: "workflows", component: "engine", symbol: "WorkflowEngine", kind: "class", module: "workflows/engine.ts", requirement: "fachada run/resume con traza de ejecución" },
  { id: "DNA-095", pillar: "workflows", component: "registry", symbol: "WorkflowRegistry", kind: "class", module: "workflows/registry.ts", requirement: "registro de definiciones + graphs compilados" },
  { id: "DNA-096", pillar: "security", component: "suspension", symbol: "SuspendedExecutionCoordinator", kind: "class", module: "approvals/suspension.ts", requirement: "decisión/claim atómico in-process de llamadas bound" },
  { id: "DNA-097", pillar: "security", component: "suspension", symbol: "canonical_arguments_sha256", kind: "function", module: "approvals/suspension.ts", requirement: "digest determinista de argumentos (JSON estricto)" },
  { id: "DNA-098", pillar: "security", component: "suspension", symbol: "SQLiteSuspendedExecutionCoordinator", kind: "class", module: "approvals/suspended_sqlite_store.ts", requirement: "HITL durable multi-proceso; claim at-most-once" },
  // ---- FASE 2.3: SKILLS FORMAL + PLUGINS ----
  { id: "DNA-099", pillar: "extensibility", component: "skills", symbol: "SkillContract", kind: "class", module: "skills/contract.ts", requirement: "modelo formal de skill con schemas, permisos, tests y timeout" },
  { id: "DNA-100", pillar: "extensibility", component: "skills", symbol: "SkillLifecycle", kind: "class", module: "skills/lifecycle.ts", requirement: "estados pending/active/inactive/deprecated/removed con historial reproducible" },
  { id: "DNA-101", pillar: "extensibility", component: "skills", symbol: "SkillValidator", kind: "class", module: "skills/validator.ts", requirement: "validación de contratos + validación runtime de input por schema" },
  { id: "DNA-102", pillar: "extensibility", component: "skills", symbol: "SkillExecutor", kind: "class", module: "skills/executor.ts", requirement: "ejecución con estado, permisos, validación, timeout y traza" },
  { id: "DNA-103", pillar: "extensibility", component: "skills", symbol: "SkillEvolutionManager", kind: "class", module: "skills/evolution.ts", requirement: "métricas + propuestas de mejora con compuerta HITL (PROPOSED->APPLIED prohibido)" },
  { id: "DNA-104", pillar: "extensibility", component: "plugins", symbol: "PluginManifest", kind: "class", module: "plugins/manifest.ts", requirement: "manifiesto formal de contribuciones sin tocar el núcleo" },
  { id: "DNA-105", pillar: "extensibility", component: "plugins", symbol: "PluginValidator", kind: "class", module: "plugins/validator.ts", requirement: "validación de manifest + dependencias de plugins y paquetes" },
  { id: "DNA-106", pillar: "extensibility", component: "plugins", symbol: "PluginLoader", kind: "class", module: "plugins/loader.ts", requirement: "descubrimiento por directorio de manifest.json/plugin.json" },
  { id: "DNA-107", pillar: "extensibility", component: "plugins", symbol: "PluginManager", kind: "class", module: "plugins/manager.ts", requirement: "ciclo register/validate/enable/disable/upgrade/health_check con dependencias" },
  // ---- FASE 2.3: REASONING ----
  { id: "DNA-108", pillar: "reasoning", component: "engine", symbol: "ReasoningEngine", kind: "class", module: "reasoning/engine.ts", requirement: "base abstracta: decompose/plan/prioritize/validate sin dominio" },
  { id: "DNA-109", pillar: "reasoning", component: "planner", symbol: "Planner", kind: "class", module: "reasoning/planner.ts", requirement: "plan canónico con orden topológico y rotura de ciclos" },
  { id: "DNA-110", pillar: "reasoning", component: "prompts", symbol: "PromptManager", kind: "class", module: "reasoning/prompts.ts", requirement: "plantillas $var con builtins protegidos (override explícito)" },
  { id: "DNA-111", pillar: "reasoning", component: "default", symbol: "DefaultReasoningEngine", kind: "class", module: "reasoning/default.ts", requirement: "LLM opcional con fallback determinista; nunca fabrica steps" },
  // ---- FASE 2.3: MEMORIA DE DECISIONES + CONSOLIDACIÓN ----
  { id: "DNA-112", pillar: "memory", component: "decisions", symbol: "new_decision_record", kind: "function", module: "memory/decisions.ts", requirement: "DecisionRecord estructurado; decision_id == record id" },
  { id: "DNA-113", pillar: "memory", component: "decision_store", symbol: "DecisionMemory", kind: "class", module: "memory/decision_store.ts", requirement: "adaptador fino sobre MemoryStore con aislamiento org (T9)" },
  { id: "DNA-114", pillar: "memory", component: "consolidation", symbol: "ConsolidationPolicy", kind: "class", module: "memory/consolidation.ts", requirement: "promoción episodic->semantic por confianza; NUNCA promueve a FACT" },
  // ---- FASE 2.3: LEARNING ----
  { id: "DNA-115", pillar: "learning", component: "types", symbol: "new_learning_proposal", kind: "function", module: "learning/types.ts", requirement: "propuesta universal prefijo learn_ con señal + target_component" },
  { id: "DNA-116", pillar: "learning", component: "store", symbol: "InMemoryLearningStore", kind: "class", module: "learning/store.ts", requirement: "tienda en memoria con upsert, query y update parcial" },
  { id: "DNA-117", pillar: "learning", component: "store", symbol: "SQLiteLearningStore", kind: "class", module: "learning/store.ts", requirement: "tienda durable node:sqlite con índices por agent/status/target" },
  { id: "DNA-118", pillar: "learning", component: "manager", symbol: "LearningManager", kind: "class", module: "learning/manager.ts", requirement: "ciclo HITL completo; apply() sólo marca, jamás auto-modifica" },
  { id: "DNA-119", pillar: "learning", component: "proposal", symbol: "ProposalGenerator", kind: "class", module: "learning/proposal.ts", requirement: "sensor: feedback>=3, outcome negativo y trazas con error" },
  // ---- FASE 2.3: FEEDBACK ----
  { id: "DNA-120", pillar: "feedback", component: "types", symbol: "new_feedback_record", kind: "function", module: "feedback/types.ts", requirement: "registro universal prefijo fb_ con 6 tipos agnósticos" },
  { id: "DNA-121", pillar: "feedback", component: "store", symbol: "InMemoryFeedbackStore", kind: "class", module: "feedback/store.ts", requirement: "tienda en memoria append-mostly con upsert" },
  { id: "DNA-122", pillar: "feedback", component: "store", symbol: "SQLiteFeedbackStore", kind: "class", module: "feedback/store.ts", requirement: "tienda durable node:sqlite con índices por agent/exec/type" },
  { id: "DNA-123", pillar: "feedback", component: "manager", symbol: "FeedbackManager", kind: "class", module: "feedback/manager.ts", requirement: "fachada con auto-correlación + provenance best-effort + summary" },

  // ---- FASE 3: HANDOFF (integración universal — espejo de handoff.py) ----
  { id: "DNA-124", pillar: "integration", component: "handoff", symbol: "HandoffManager", kind: "class", module: "handoff/manager.ts", requirement: "handoff con expiración, evidencia y auditoría" },
  { id: "DNA-125", pillar: "integration", component: "handoff", symbol: "AgentRegistry", kind: "class", module: "handoff/registry.ts", requirement: "registro de agentes handoff con disponibilidad" },
  { id: "DNA-126", pillar: "integration", component: "handoff", symbol: "HandoffTimeout", kind: "class", module: "handoff/timeout.ts", requirement: "timeout de handoff con fire() idempotente" },
  { id: "DNA-127", pillar: "integration", component: "handoff", symbol: "seal_evidence", kind: "function", module: "handoff/evidence.ts", requirement: "evidencia handoff sellada con hash sha256" },

  // ---- FASE 3: A2A (interoperabilidad universal — 8 componentes del ADN Python) ----
  { id: "DNA-128", pillar: "integration", component: "a2a", symbol: "A2AServer", kind: "class", module: "a2a/server.ts", requirement: "servidor A2A sobre handoff (traducción, sin lógica de negocio)" },
  { id: "DNA-129", pillar: "integration", component: "a2a", symbol: "A2AClient", kind: "class", module: "a2a/client.ts", requirement: "cliente A2A con send_task/get_status/cancel" },
  { id: "DNA-130", pillar: "integration", component: "a2a", symbol: "A2AAdapter", kind: "class", module: "a2a/adapter.ts", requirement: "traducción task A2A <-> handoff request/response" },
  { id: "DNA-131", pillar: "integration", component: "a2a", symbol: "A2ASecurityFilter", kind: "class", module: "a2a/security.ts", requirement: "perímetro de seguridad A2A (firewall+policy+approval)" },
  { id: "DNA-132", pillar: "integration", component: "a2a", symbol: "HTTPTransport", kind: "class", module: "a2a/transport.ts", requirement: "transporte HTTP A2A 1.0 con fetch nativo" },
  { id: "DNA-133", pillar: "integration", component: "a2a", symbol: "A2ARegistry", kind: "class", module: "a2a/registry.ts", requirement: "registro de agentes A2A validado" },
  { id: "DNA-134", pillar: "integration", component: "a2a", symbol: "agent_card_to_wire", kind: "function", module: "a2a/wire.ts", requirement: "wire-format A2A 1.0 (card/tarea/mensaje JSON-RPC)" },
  { id: "DNA-135", pillar: "integration", component: "a2a", symbol: "build_a2a_server", kind: "function", module: "a2a/exposition.ts", requirement: "exposición compuesta A2AServer + HandoffManager" },

  // ---- FASE 3: MCP ----
  { id: "DNA-136", pillar: "integration", component: "mcp", symbol: "MCPServer", kind: "class", module: "mcp/server.ts", requirement: "servidor MCP con capacidades registradas" },
  { id: "DNA-137", pillar: "integration", component: "mcp", symbol: "MCPClient", kind: "class", module: "mcp/client.ts", requirement: "cliente MCP connect/discover/call con timeout" },
  { id: "DNA-138", pillar: "integration", component: "mcp", symbol: "MCPRegistry", kind: "class", module: "mcp/registry.ts", requirement: "registro MCP con llamadas auditadas" },

  // ---- FASE 3: COMUNICACIÓN ----
  { id: "DNA-139", pillar: "integration", component: "communication", symbol: "CommunicationRouter", kind: "class", module: "communication/router.ts", requirement: "router de canales con TEXT por defecto y auditoría" },
  { id: "DNA-140", pillar: "integration", component: "communication", symbol: "ChannelRegistry", kind: "class", module: "communication/registry.ts", requirement: "registro de adapters por canal" },

  // ---- FASE 3: MULTIMODAL + FILES + AUDIO ----
  { id: "DNA-141", pillar: "integration", component: "multimodal", symbol: "ModalityAdapter", kind: "class", module: "multimodal/base.ts", requirement: "adaptador base encode/decode/validate sin simular éxito" },
  { id: "DNA-142", pillar: "integration", component: "multimodal", symbol: "DocumentAdapter", kind: "class", module: "multimodal/document.ts", requirement: "adaptador de documentos honesto (sondas de librerías)" },
  { id: "DNA-143", pillar: "integration", component: "multimodal", symbol: "MultimodalRegistry", kind: "class", module: "multimodal/registry.ts", requirement: "registro de modalidades con readiness" },
  { id: "DNA-144", pillar: "integration", component: "files", symbol: "FileHandler", kind: "class", module: "files/handler.ts", requirement: "manejo de archivos con provenance y errores tipados" },
  { id: "DNA-145", pillar: "integration", component: "files", symbol: "ContentExtractor", kind: "class", module: "files/extractor.ts", requirement: "extracción de contenido vía DocumentAdapter" },
  { id: "DNA-146", pillar: "integration", component: "files", symbol: "FileProvenance", kind: "class", module: "files/provenance.ts", requirement: "cadena de provenance de archivos verificable" },
  { id: "DNA-147", pillar: "integration", component: "audio", symbol: "MockASRProvider", kind: "class", module: "audio/provider.ts", requirement: "proveedor ASR mock determinista (CORE_ONLY)" },
  { id: "DNA-148", pillar: "integration", component: "audio", symbol: "validate_audio_bytes", kind: "function", module: "audio/validators.ts", requirement: "validación por magic bytes con límite de tamaño" },

  // ---- FASE 3: PROVEEDORES EXTERNOS DEDICADOS ----
  { id: "DNA-149", pillar: "cognitive", component: "providers", symbol: "AnthropicProvider", kind: "class", module: "providers/anthropic_provider.ts", requirement: "proveedor Anthropic /v1/messages perezoso" },
  { id: "DNA-150", pillar: "cognitive", component: "providers", symbol: "GroqProvider", kind: "class", module: "providers/groq_provider.ts", requirement: "proveedor Groq compatible OpenAI perezoso" },
  { id: "DNA-151", pillar: "cognitive", component: "providers", symbol: "ProviderFallback", kind: "class", module: "providers/fallback.ts", requirement: "cadena de fallback con transiciones registradas" },
  { id: "DNA-152", pillar: "cognitive", component: "providers", symbol: "ProviderHealth", kind: "class", module: "providers/health.ts", requirement: "salud de proveedor por tasa de éxito y racha" },
  { id: "DNA-153", pillar: "cognitive", component: "providers", symbol: "serialize_anthropic_messages", kind: "function", module: "providers/message_serialization.ts", requirement: "serialización anti-inyección con prefijo UNTRUSTED" },
  { id: "DNA-154", pillar: "cognitive", component: "providers", symbol: "ProviderMetrics", kind: "class", module: "providers/metrics.ts", requirement: "métricas por proveedor con tasas" },

  // ---- FASE 3: CAPACIDADES + POLÍTICA + MEMORIA VECTORIAL ----
  { id: "DNA-155", pillar: "extensibility", component: "capabilities", symbol: "CapabilityMatrix", kind: "class", module: "capabilities/matrix.ts", requirement: "matriz de dependencias de capacidades desde el registro" },
  { id: "DNA-156", pillar: "extensibility", component: "capabilities", symbol: "CapabilityResolver", kind: "class", module: "capabilities/resolver.ts", requirement: "resolución de capacidades con razones exactas de fallo" },
  { id: "DNA-157", pillar: "security", component: "policy", symbol: "PolicyEvaluator", kind: "class", module: "policy/evaluator.ts", requirement: "evaluador default-deny con compuerta de permiso y upgrade DRY_RUN->HITL" },
  { id: "DNA-158", pillar: "memory", component: "vector_store", symbol: "VectorMemoryStore", kind: "class", module: "memory/vector_store.ts", requirement: "store vectorial fail-closed sin simular similitudes" },
  { id: "DNA-159", pillar: "execution", component: "step", symbol: "TraceStep", kind: "class", module: "execution/step.ts", requirement: "paso de traza con tool/provider/decision/evidence" },

  // ---- FASE 3: OBSERVABILIDAD + SEGURIDAD + EVIDENCIA ----
  { id: "DNA-160", pillar: "observability", component: "readiness", symbol: "ReadinessProbe", kind: "class", module: "observability/readiness.ts", requirement: "sonda de readiness con componentes críticos y razones" },
  { id: "DNA-161", pillar: "provenance", component: "tracker", symbol: "ProvenanceTracker", kind: "class", module: "provenance/tracker.ts", requirement: "tracker de linaje con builders tipados y clamp de confianza" },
  { id: "DNA-162", pillar: "security", component: "permissions", symbol: "PermissionRegistry", kind: "class", module: "security/permissions.ts", requirement: "registro de permisos jerárquicos con grant/revoke" },
  { id: "DNA-163", pillar: "security", component: "output_redaction", symbol: "assess_suspicion", kind: "function", module: "security/output_redaction.ts", requirement: "detección de secretos en salida + redacción por patrones" },
  { id: "DNA-164", pillar: "memory", component: "evidence", symbol: "CitationGate", kind: "class", module: "evidence/citation.ts", requirement: "compuerta de citas: citar o rechazar, jamás inventar" },
  { id: "DNA-165", pillar: "memory", component: "evidence", symbol: "EvidenceContract", kind: "class", module: "evidence/contract.ts", requirement: "contrato FACT: confianza>=0.9 Y fuente verificada" },
  { id: "DNA-166", pillar: "memory", component: "evidence", symbol: "EvidenceIntegrity", kind: "class", module: "evidence/integrity.ts", requirement: "integridad de evidencia con hash canónico y detección de alteración" },
  { id: "DNA-167", pillar: "memory", component: "evidence", symbol: "SQLiteEvidenceStore", kind: "class", module: "evidence/store.ts", requirement: "tienda de evidencia durable node:sqlite" },

  // ---- FASE 3: DOCTOR + RECOVERY + SETTINGS ----
  { id: "DNA-168", pillar: "observability", component: "doctor", symbol: "CheckRegistry", kind: "class", module: "doctor/checks.ts", requirement: "registro de checks: missing->not_configured, excepción->error" },
  { id: "DNA-169", pillar: "observability", component: "doctor", symbol: "DiagnosticMatrix", kind: "class", module: "doctor/matrix.ts", requirement: "matriz de diagnóstico 47 filas verbatim del original" },
  { id: "DNA-170", pillar: "observability", component: "doctor", symbol: "DiagnosticReport", kind: "class", module: "doctor/report.ts", requirement: "reporte con rank del peor estado" },
  { id: "DNA-171", pillar: "observability", component: "recovery", symbol: "RecoveryAudit", kind: "class", module: "recovery/audit.ts", requirement: "auditoría de recuperación en AMBOS logs con verificación" },
  { id: "DNA-172", pillar: "observability", component: "recovery", symbol: "ErrorClassifier", kind: "class", module: "recovery/classifier.ts", requirement: "clasificación con prioridad security->resource->transient->..." },
  { id: "DNA-173", pillar: "observability", component: "recovery", symbol: "RetryStrategy", kind: "class", module: "recovery/strategies.ts", requirement: "estrategias de recuperación; security/unknown -> none" },
  { id: "DNA-174", pillar: "config", component: "settings_store", symbol: "save_api_key", kind: "function", module: "config/settings_store.ts", requirement: "config de proveedores cifrada en reposo (AES-256-GCM), fail-closed sin master key" },
];
/** Total de entradas — se valida en tests genéticos y en parity_check. */
export const DNA_TOTAL = DNA_ENTRIES.length;
