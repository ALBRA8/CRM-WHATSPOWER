# SESIÓN 2026-12-01 — Aprobación del ADR-001 con las enmiendas de la revisión A-012 §10

## 1. Objetivo y alcance autorizado

Orden del propietario: «aprobado el ADR-001, aprobarlo con las enmiendas de la §1» — leído sobre el cierre del informe A-012 («aprobar, aprobar con las enmiendas de la §10, o corregir el alcance») como **aprobar el ADR-001 CON LAS ENMIENDAS de la §10** del informe de revisión técnica (`04_AUDITS/AUDIT_ADR001_REVISION_TECNICA.md`), y subir los cambios al repo. Alcance ejecutado: formalizar la aprobación, incorporar las enmiendas al texto del ADR, actualizar los documentos de estado y ejecutar la higiene autorizada por la enmienda E-7. **Fuera de alcance (no ejecutado):** cualquier fase del plan §5 del ADR (B1/B3/B4) y la Parte C (`CrmPort`, que conserva su aprobación separada).

## 2. Hechos con evidencia

1. **Reconstrucción del entorno:** el sandbox se recicló entre sesiones (los clones previos desaparecieron); se re-clonó `ALBRA8/CRM-WHATSPOWER` (HEAD `a1c9ca8`, la propia revisión A-012) y se verificó el estado exacto de los 8 documentos afectados antes de editar. Ningún otro archivo fue tocado.
2. **Enmiendas E-1..E-8 incorporadas al ADR** (`01_DECISIONS/ADR-001_PROPIEDAD_UNICA.md`): estado → APROBADA con enmiendas; fila «Validación» actualizada (los tres repos verificados en A-012); §1 fail-closed reformulado como propiedad NUEVA de la Parte C (H-07) + prohibición explícita de `WHATSPOWER_ENABLED=false` (H-04); §1 desglose de topes de H-09; §2.1 y §2.3 inventarios de duplicados y listas de borrado ampliadas con H-01/H-02; §2.6 receptor de contratos huérfanos NOMBRADO (superficie `/api/bot/*` + API v1 de B1, consumida vía `CrmPort` en B2 — no se recrean endpoints de la era CRM-ALBRA); §3 idempotencia local de 2A añadida a la defensa en profundidad; §5 riesgo de transición H-05 documentado con el criterio de paridad intacto; §6 premisa legal H-08; §7 NUEVO con la traza de aprobación E-1..E-8.
3. **DECISION_LOG:** D-038 pasa a APROBADA (2026-12-01) con referencia a D-039; nueva entrada **D-039** (aprobación con enmiendas, premisa legal, superaciones definitivas de D-009/D-010, límites de la aprobación y evidencia).
4. **Auditoría:** A-012 gana fila «Resultado» y nota final de actualización (el texto histórico se conserva, no se reescribe); `AUDIT_INDEX.md` marca el resultado de A-012.
5. **Licencias (E-6/H-08):** `MATRIZ_LICENCIAS.md` actualizada — WHATSPOWER-ULTRA pasa a MIT (verificado en clon `4abc7d1` por A-012), F-003/L2 superados, la regla de solo-lectura queda vigente solo para CRM-ALBRA, matriz de reutilización y acciones legales actualizadas.
6. **Estado:** `PROJECT_STATE.md` (estado unificado, fila PARTE B en la tabla de fases, bloqueador L1/L2, próximo paso), `INDEX.md` (estado, filas del ADR y del DECISION_LOG, hito PARTE B, próximo hito) y `PENDIENTES.md` (nueva §2 con la ejecución pendiente del ADR-001 y los P-1..P-5 abiertos).
7. **Higiene E-7/H-06 ejecutada:** `pnpm-lock.yaml` sin los importers obsoletos de `services/campaigns` y `services/flows` (edición quirúrgica de los dos bloques; YAML re-parseado OK; los importers restantes coinciden 1:1 con el workspace real: `apps/web`, `packages/contracts`, `packages/presets`, `packages/tenant`, `services/agent-gateway`). Los directorios vacíos con `node_modules` huérfano no existen en este checkout (eran artefactos sin trackear del checkout anterior).

## 3. Verificación

- YAML del lockfile re-parseado (`yaml.safe_load`): válido; importers exactos del workspace; 0 referencias restantes a `services/flows`/`services/campaigns`.
- Diff revisado completo: SOLO documentación de `CONTEXTO CRM/` + `pnpm-lock.yaml`. **Cero cambios de código**, cero toques a `packages/contracts`, `services/agent-gateway`, `apps/web`, migraciones o RLS.
- Sin secretos ni tokens en ningún archivo tocado (verificado con grep del diff).

## 4. Decisiones

- **D-039** (nueva): aprobación del ADR-001 con las enmiendas de A-012 §10; límites: aprueba la decisión y su plan, no ejecuta fases; B2/Parte C mantiene aprobación separada.
- **Receptor de contratos huérfanos (E-5), decidido al aprobar:** la superficie de B1 (contrato del bot `/api/bot/*` + API v1 con `resolveOrganizacion` D-035); los endpoints heredados de CRM-ALBRA no se recrean.
- Sin cambios en: D-003 (cerebro único), D-008 (CRM-ALBRA congelado), D-013 (nivel más bajo compartido), reglas globales (`ALLOW_REAL_DISPATCH=false`, `SENT=0`, sin force push, sin tocar RLS).

## 5. Pendientes y próximo paso

- **Fase B1** lista para ordenarse de forma expresa (tablas `contact_consent`/`contact_suppression`/`conversation_lock` + superficie por contrato; detalle en `PENDIENTES.md` §2).
- **Fase B2/Parte C:** espera SU aprobación separada.
- Abiertos: P-1..P-5 de A-012 §11 (E2E tri-servicio, lado AGENTE-GENERAL, throughput para masivo, escala SQLite, historia completa de clones).

## 6. Sin secretos

Esta sesión no registra secretos ni credenciales. El token de push se usó SOLO para autenticar el envío y no quedó en ningún archivo del repo (remote sin credenciales incrustadas).
