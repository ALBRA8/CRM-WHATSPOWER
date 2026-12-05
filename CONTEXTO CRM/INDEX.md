# CONTEXTO CRM — INDEX

**Estado:** FASE 4 COMPLETADA (S4.1-S4.4) / F5 ENTREGADA / CIERRE OPERATIVO POST-F5 ENTREGADO (sin activación pública) / **PARTE B: B1 (D-040) y B2 (D-041) EJECUTADAS Y FUSIONADAS EN `main` · agent-runtime incorporado (2026-12-04) · ciclo worker 2B + guards + guarda E-10 (T1-T4, D-049) EJECUTADO y en PRs abiertas a la espera de la confirmación de fusión del propietario**
**Última actualización:** 2026-12-05 (sesión worker 2B / guards / E-10 — ver `08_SESSIONS/SESSION_2026-12-05_WORKER_2B_GUARDAS_T1_T4.md`)

| Área | Archivo | Estado | Propósito |
|---|---|---|---|
| Master | `00_MASTER/INSTRUCCION_MAESTRA.md` | VIGENTE | instrucción de construcción de la Fase 4 y reglas del proyecto (mandato del propietario) |
| Master | `00_MASTER/PROJECT_STATE.md` | EN_CURSO | estado actual, hitos, bloqueadores y próximo paso |
| Master | `00_MASTER/ARQUITECTURA_MAESTRA_CRM.md` | APROBADO (F3) | arquitectura de 14 dominios, C4, stack, decisión de marca |
| Master | `00_MASTER/MODELO_MULTI_TENANT.md` | APROBADO (F3) | RLS, contexto de tenant, memoria por org, batería T1-T15 |
| Master | `00_MASTER/ROADMAP_CONSTRUCCION.md` | APROBADO (F3) | fases F0-F12 con sprints y criterios de aceptación |
| Master | `00_MASTER/MATRIZ_PARIDAD_VOCERO.md` | VIVA | 156 capacidades: conservadas / adaptadas / pendientes |
| Master | `00_MASTER/GLOSSARY.md` | V1 | términos del proyecto |
| Decisions | `01_DECISIONS/DECISION_LOG.md` | POPULATED (D-001..D-049) | decisiones arquitectónicas, de integración y de proceso |
| Decisions | `01_DECISIONS/ADR-001_PROPIEDAD_UNICA.md` | **APROBADO CON ENMIENDAS (2026-12-01, D-039) · B1/B2 EJECUTADAS; B3/B4 SIN EJECUTAR** | propiedad única por capacidad en el producto de 3 niveles; enmiendas E-1..E-8 de la revisión A-012 incorporadas (§7 del ADR); B1 (D-040) y B2 (D-041) ejecutadas, B3/B4 esperan orden expresa fase a fase |
| Processes | `02_PROCESSES/PROCESS_INDEX.md` | POPULATED | procesos de trabajo: aceptación, reversión, paridad, licencias |
| Findings | `03_FINDINGS/FINDINGS_INDEX.md` | POPULATED (F-001..F-010) | hallazgos de auditoría y construcción con evidencia |
| Audits | `04_AUDITS/AUDIT_INDEX.md` | POPULATED | auditorías de los 6 repos + auditoría del monorepo |
| Tests | `05_TESTS/TEST_INDEX.md` | POPULATED | inventario de pruebas: ejecutadas con resultado real vs reportadas |
| Integrations | `06_INTEGRATIONS/INTEGRATION_INDEX.md` | POPULATED | AGENTE-GENERAL, flujos, campañas, canales oficiales |
| Integrations | `06_INTEGRATIONS/CHECKLIST_PRODUCCION_PUENTE.md` | VIGENTE (F5) | puerta de salida de producción del puente CRM↔cerebro con evidencia por ítem |
| Failures | `07_FAILURES/FAILURE_INDEX.md` | POPULATED | riesgos top, incidentes y prohibiciones |
| Sessions | `08_SESSIONS/SESSION_INDEX.md` | POPULATED | continuidad entre sesiones de trabajo |
| Knowledge | `09_KNOWLEDGE/KNOWLEDGE_INDEX.md` | POPULATED | licencias, stack, patrones y reglas técnicas |
| Knowledge | `09_KNOWLEDGE/OBSERVABILIDAD.md` | VIGENTE (F5) | probes, señales y convención de logs del CRM y del cerebro |
| Knowledge | `09_KNOWLEDGE/GUIA_EXTENSION.md` | VIGENTE (PARTE A) | cómo añadir módulos por organización sin tocar el núcleo: tablas con prefijo, migraciones por adaptación con journal propio, rutas/pantallas propias, RLS dinámica heredada |
| Knowledge | `09_KNOWLEDGE/REGLA_ANTI_BAN_HORARIO_Y_RITMO.md` | VIGENTE (2026-12-05) | ventana horaria y ritmo del 2B: `BUSINESS_HOURS_*` (8-18 Bogotá) y `THROTTLE_*`; fuera de la ventana la campaña queda `PAUSED_OFF_HOURS` y el ítem `PENDING` |

## Hitos vigentes

- **F0-F3 COMPLETADOS (2026-11-26):** 8 documentos rectores producidos y aprobados; auditoría real de los 6 repositorios; matriz de paridad de 156 capacidades; arquitectura maestra; modelo multi-tenant con batería T1-T15; contratos de integración; roadmap F0-F12; registro de 40+ riesgos.
- **FASE 4 — etapa 1 (2026-11-27):** monorepo pnpm creado en este repositorio; VOCERO 2.12.0 migrado íntegro a `apps/web` (commit `aa90a81`, sin cambios de código); `packages/contracts` (contratos versionados + catálogo de errores con prueba de vigía), `packages/tenant` (contexto fail-closed), `services/agent-gateway` (cliente firmado del despacho HITL), `services/flows` y `services/campaigns` (esqueletos de contrato), `infra/` (PG16 + RLS + audit_log); verificación real de typecheck/lint/test/build — resultados en `05_TESTS/TEST_INDEX.md` y `08_SESSIONS/SESSION_2026-11-27_FASE4_ETAPA1.md`.
- **F5 (2026-11-28):** preparación y validación de producción entregada sin exposición pública: rol runtime `whatspower_runtime` verificado 24/24 (D-025), backplane SSE LISTEN/NOTIFY 6/6 (D-024), backups con restauración verificada 5/5 y persistencia/crash PASS (D-026), checklist del puente (D-028), secretos y observabilidad — `ENTREGA_F5.md`, commits `52372f6`/`ff691d9`.
- **CIERRE POST-F5 (2026-11-28):** validación ampliada conservando los estados publicados (`ff691d9` CRM / `7f6e908` cerebro): R11 primera ejecución real 11/11 (ráfaga 700 sin OOM), controles del puente frescos (runtime 24/24, SSE 6/6, respaldo→restauración 5/5, persistencia/crash PASS, adaptador↔cerebro real 19/19), contabilidad honesta 281 checks con evidencia individual / 0 FAIL — `ENTREGA_CIERRE_POSTF5.md`, commit `dc7d153`.
- **REBRAND (2026-11-28):** identidad de marca única **CRM WhatsPower** (D-030): renombrado completo en 383 archivos + 4 rutas (`git mv`; paquetes `@whatspower/*`, env `CRM_WHATSPOWER_VERSION`/`WHATSPOWER_API_KEY`, cabeceras `x-whatspower-*`, MCP `configurar_whatspower`, imagen `ghcr.io/albra8/crm-whatspower`, specs `001-whatspower-core`, plugin `plugin/whatspower`); sin reescritura de historial; cerebro `7f6e908` intacto.
- **PARTE B — ADR-001 (2026-12-01):** entregado como PROPUESTA (D-038, commit `ebad987`, con cancelación de `services/flows` y `services/campaigns`); revisión técnica A-012 con 2A/2B clonados y suites en verde (commit `a1c9ca8`); **APROBADO por el propietario con las enmiendas §10** (D-039): E-1..E-8 incorporadas al ADR, lockfile higienizado (H-06), licencias H-08 registradas. **B1 EJECUTADA (D-040)** y **B2/Parte C EJECUTADA (D-041)**; B3/B4 sin ejecutar. Lo posterior a D-041 (corrección de la caché, S7, auditorías A-013/A-014) queda en **D-042**.
- **WORKER 2B + GUARDS + E-10 (2026-12-05, D-049):** ciclo T1-T4 del propietario tras el fallo «1 solo tick» del worker 2B: PR #4 ULTRA (bucle con cola vacía + pacing fuera del tick + esperas acotadas) y PR #8 CRM (smoke ineludible con BD de prueba obligatoria) — revisadas y correctas, congeladas; T1 bucle real (TB-01), T2 auditoría del guard de reentrada en los **tres** repos (worker y audio-player corregidos; backplane y planificador de 2A justificados por prueba), T3 espaciado por org por el ENGINE (H9-07 + tabla H9-05a/05b/06), T4 guarda E-10 en **2B y 2A** (matriz fail-fast, `/api/health` con `crm_port_mode`/`mode_verified`); suite 2B **456/456** en la pila integrada, CI verde en las **9 PR**; fusión a la espera del propietario — `SESSION_2026-12-05_WORKER_2B_GUARDAS_T1_T4.md`.

## Próximo hito

Aprobación expresa del propietario del informe de cierre post-F5 (`ENTREGA_CIERRE_POSTF5.md`). Con ella y con host de despliegue ≥8 GB: corrida E2E continua completa (302) y checklist del puente (D-028) ejecutados en el despliegue real, con secretos gestionados en el entorno. La activación para clientes y cualquier exposición pública requieren autorización expresa (mandato F5 §7). En paralelo: las fases **B3 (2A) y B4 (2B)** del ADR-001 aprobado esperan orden expresa, una por una; antes de los borrados de espejos falta la superficie CRM de export/erasure (Ley 1581).
