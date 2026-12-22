# Plan de corrección completo por punto

**Versión:** 2  
**Base:** `harness-sdd-cli` 1.55.1  
**Objetivo:** cerrar de raíz los 18 hallazgos del dossier original, los 12 del reporte CRM y los residuales detectados durante la implementación.  
**Alcance:** solo CLI. No se toca matriz, specs, documentos ni contenido del proyecto CRM.  
**Este documento no implementa código.**

---

## 0. Cómo usar este plan

Cada punto tiene:

- estado actual;
- verificación de cierre;
- remediación si la verificación falla;
- contrato de datos/función;
- archivos;
- migración/compatibilidad;
- pruebas;
- aceptación;
- dependencias;
- riesgo/rollback.

Un punto no se cierra porque el schema lo acepte. Se cierra cuando el comportamiento es verificable y tiene evidencia.

---

## 1. Taxonomía de estado

| Estado | Significado |
|---|---|
| **Cerrado** | Comportamiento implementado y probado; no requiere trabajo. |
| **Cerrado con verificación** | Implementado, pero falta prueba de regresión o end-to-end. |
| **Parcial** | Hay implementación, pero no cubre el contrato raíz o tiene un palliativo. |
| **Contrato-only** | Schema/prompt/documentación sin enforcement real. |
| **Pendiente** | No implementado. |
| **Fuera de alcance por diseño** | Decisión explícita; no es un pendiente. |

---

## 2. Alcance y fuera de alcance

### Incluido

- Ejecución QA/Gate2.
- Presupuesto y timeouts.
- Decisiones aplicables.
- Evidencia de gates.
- Review scope.
- Preguntas y handoffs.
- Supervisor/lease.
- Migración de prompts.
- Version targets.
- Adaptadores OpenCode/Claude.
- Pruebas y documentación.

### Fuera de alcance por diseño

- El CLI no ejecuta targets de versión no-release sin un executor explícito.
- El CLI no captura eventos de plataforma si la plataforma no los expone; el plugin es la vía.
- El CLI no reescribe contenido del proyecto CRM.
- El CLI no agrega comandos de sesión.

---

## 3. Matriz de trazabilidad

| Punto | WP | Estado actual | Trabajo |
|---|---|---|---|
| CLI-01 | WP0 | Cerrado con verificación | Regresión |
| CLI-02 | WP1 | Cerrado con verificación | Contrato review-only |
| CLI-03 | WP2 | Cerrado con verificación | End-to-end |
| CLI-04 | WP4 | Implementado (Fase 1) | Plan único |
| CLI-05 | WP5 | Implementado (Fase 1) | Unificar reuso |
| CLI-06 | WP3 | Cerrado con verificación | Hashes |
| CLI-07 | WP8 | Cerrado con verificación | Graphify |
| CLI-08 | WP9 | Cerrado con verificación | Capabilities |
| CLI-09 | WP14/WP17 | Cerrado con verificación | Auth |
| CLI-10 | WP2 | Cerrado con verificación | Locks |
| CLI-11 | WP0/WP6 | Cerrado con verificación | Prompts |
| CLI-12 | WP2 | Cerrado con verificación | Defectos |
| CLI-13 | WP7 | Cerrado con verificación | Cobertura |
| CLI-14 | WP10 | Cerrado con verificación | Doctor |
| CLI-15 | WP11/WP16 | Cerrado con verificación | Docs |
| CLI-16 | WP15 | Cerrado con verificación | Ledger |
| CLI-17 | WP12 | Cerrado con verificación | Guardrails |
| CLI-18 | WP13 | Cerrado con verificación | Merge |
| CRM-01 | WP4/WP18 | Implementado (Fase 1) | Plan único |
| CRM-02 | WP18 | Implementado (Fase 2) | Contratos/invariantes |
| CRM-03 | WP18 | Implementado (Fase 2) | Decisiones |
| CRM-04 | WP18 | Implementado (Fase 2) | Gates |
| CRM-05 | WP18 | Implementado | Review scope |
| CRM-06 | WP18 | Implementado (Fase 1) | Budget |
| CRM-07 | WP18 | Implementado | Gate 1 |
| CRM-08 | WP18 | Implementado | Checkpoint |
| CRM-09 | WP19 | Implementado (Fase 5) | Version targets |
| CRM-10 | WP18 | Implementado | Fecha |
| CRM-11 | WP19 | Implementado (Fase 3) | Preguntas |
| CRM-12 | WP19 | Implementado (Fase 4) | Supervisor |

---

# 4. Plan por WP

## WP0 — CLI-01: comandos de sesión y regresión

### Estado

Cerrado con verificación.

### Verificación

- `getSessionCommands()` no contiene `/harness-qa-validate`.
- `RETIRED_SESSION_COMMANDS` contiene solo el mapa de retiro.
- `findRetiredSessionCommands()` detecta artefactos viejos.
- `regenerate-agents --check` reporta comandos retirados.
- `resolveMatrixApproval` cubre valid/changed/missing.

### Si falla

1. Eliminar la entrada activa.
2. Añadir al mapa de retiro.
3. Añadir limpieza en `generateSessionCommands`.
4. Añadir test de regresión.

### Archivos

`src/scaffold/sessionCommands.js`, `src/scaffold/generator.js`, `src/commands/regenerate-agents.js`, tests.

### Aceptación

- No existe comando activo.
- Proyecto viejo limpia el comando al regenerar.
- `--check` lo reporta.

---

## WP1 — CLI-02: dead code y review-only

### Estado

Cerrado con verificación.

### Verificación

- No hay referencias a `validateImplReuse`.
- Reviewer no bloquea por contabilidad faltante.
- Test produce `risk`, no `blocking`.

### Si falla

1. Eliminar referencias restantes.
2. Alinear prompt del reviewer.
3. Añadir test de finding `risk`.
4. Verificar que un defecto funcional sí bloquea.

### Archivos

`src/qa/reviewFindings.js`, `src/gates/checkpoint.js`, `src/scaffold/agentRoles.js`, tests.

### Aceptación

- `grep validateImplReuse` vacío.
- Contabilidad faltante = risk.
- Duplicación funcional = blocking.

---

## WP2 — CLI-03/10/12: defectos y locks

### Estado

Cerrado con verificación.

### Verificación

- Sondeo de `programador` no crea defecto falso.
- Defecto apunta a `impl.json`.
- Lock consulta PID vivo.
- Lock ocupado = `environment_blocked`/`human`.
- Gate resuelve sus defectos.
- Merge no lee `defects.json`.

### Si falla

1. Corregir `artifact`/path.
2. Corregir clasificación del lock.
3. Corregir resolución en Gate1/Gate2.
4. Añadir integración lock → retry → no agente.

### Archivos

`src/state/defects.js`, `src/qa/resourceLock.js`, `src/gates/retryLoop.js`, `src/commands/approve.js`, tests.

### Aceptación

- Lock ocupado no lanza producto.
- Defecto correcto y resuelto.
- Merge no importa defects.

---

## WP3 — CLI-06: `code_hash` e inputs

### Estado

Cerrado con verificación.

### Verificación

- `code_hash` = contenido + paths de `impl.files_modified`.
- No incluye matriz/specs/tests_run/reused/new_symbols/refactors.
- `resolveTestInputs`: inputs → artifact → fallback.
- Live/mutates sin inputs no reutilizan.

### Si falla

1. Corregir `codeHash`.
2. Corregir `resolveTestInputs`.
3. Corregir `executionReusable`.
4. Añadir tests de mutación de cada campo.

### Archivos

`src/qa/codeHash.js`, `src/qa/checkInputHash.js`, `src/qa/executionLedger.js`, tests.

### Aceptación

- Cambiar código no reutiliza.
- Cambiar solo tests_run reutiliza.
- Test modificado invalida solo ese test.

---

## WP4 — CLI-04: planificador de ejecución

### Estado

Implementado (Fase 1).

Evidencia: `src/qa/executionPlan.js` (`checkId`, `buildExecutionPlan`, `executionPlanOptions`), `src/qa/matrixChecks.js` (el plan decide run/derived, Gate 2 consume evidencia del mismo `gate_run_id`, `test_result` sin suite se difiere en QA y el retry usa `failed ∩ changed`), `src/qa/retryScope.js`, `tests/qa/executionPlan.test.js`, `tests/qa/matrixChecks.test.js`, `tests/qa/qaValidation.test.js`, `tests/qa/executionFlow.test.js`, `tests/qa/retryScope.test.js`.

### Contrato raíz

```text
CheckId = (test, checkIndex, normalizedCommand)

Step =
  SuiteRun
  CheckRun(CheckId)
  Derived(CheckId, fromSuite)

ExecutionPlan = {
  gate_run_id,
  steps,
  evidence,
  budget
}
```

### Plan de corrección

1. Definir `ExecutionPlan` puro.
2. Construir plan desde matriz + suite + impacto.
3. Dedupe por `CheckId`.
4. Derivar cobertura de suite.
5. QA validation ejecuta checks no cubiertos una vez.
6. Gate 2 consume evidencia del mismo `gate_run_id`.
7. Retry ejecuta `failed ∩ changed`.
8. Eliminar `preexecutedResults` como puente cuando el plan lo reemplace.

### Si falla

1. Revisar cobertura de suite.
2. Revisar dedupe.
3. Revisar evidencia.
4. Añadir test de cardinalidad.

### Pruebas

- Verde: 1 suite + N no cubiertos.
- Suite cubre todo: 1 suite, 0 checks.
- Fallo: retry solo fallido.
- Test de no doble ejecución QA/Gate2.

### Aceptación

- No hay check ejecutado dos veces en el mismo gate.
- Evidencia compartida.
- Retry scoped.

---

## WP5 — CLI-05: reuso en `qa-validate`

### Estado

Implementado (Fase 1).

Evidencia: `src/qa/reusePolicy.js`, `src/commands/qa-validate.js`, `src/commands/approve.js`, `tests/qa/reusePolicy.test.js`, `tests/qa/qaValidation.test.js` (Gate 2 produce evidencia fresca; `qa-validate` posterior reutiliza y no agrega ejecuciones).

### Plan de corrección

1. Unificar semántica `qa-validate`/Gate2.
2. `qa-validate` standalone reutiliza certificados.
3. Gate2 inicia `gate_run_id` nuevo y consume QA.
4. Añadir `--full/--force` coherentes.
5. Probar Gate2 → qa-validate → 0 ejecuciones.
6. Probar cambio de código → no reutiliza.

### Aceptación

- Misma semántica.
- No se duplica QA.
- Reuso solo con hashes.

---

## WP6 — CLI-11: canal de prompts

### Estado

Cerrado con verificación.

### Verificación

- `hasInteractiveTTY`.
- Agente → checkpoint/exit 3 sin inquirer.
- Timeout clamped 30–300 s; 0 no desactiva.
- Pseudo-TTY sin input → timeout/checkpoint.

### Si falla

1. Corregir detección de canal.
2. Corregir cierre/cleanup.
3. Añadir test de pseudo-TTY.

### Aceptación

- No inquirer en agente.
- Checkpoint correcto.
- Timeout no bloquea.

---

## WP7 — CLI-13: cobertura conductual

### Estado

Cerrado con verificación.

### Verificación

- Strict/legacy.
- Security/invariant static válido.
- Waiver con static_reason.
- Gap solo para comportamiento static sin justificar.
- Migración legacy.

### Si falla

1. Corregir regla de gap.
2. Corregir waiver.
3. Añadir test legacy.

### Aceptación

- Strict no rompe seguridad.
- Legacy funciona.
- Gap bloquea; waiver reporta.

---

## WP8 — CLI-07: Graphify

### Estado

Cerrado con verificación.

### Verificación

- target resolver.
- graphify_id → jira_project → name.
- mismatch/reindex.
- core global.
- prune.

### Si falla

1. Corregir target.
2. Corregir health/context.
3. Añadir test de generación.

### Aceptación

- Lectura/escritura coinciden.
- Mismatch exige reindex.
- Core no por proyecto.

---

## WP9 — CLI-08: capabilities

### Estado

Cerrado con verificación.

### Verificación

- write_discovery/write_review.
- QA broker.
- prompts/perms coherentes.

### Si falla

1. Corregir capability.
2. Corregir wrapper.
3. Añadir drift test.

### Aceptación

- Cada rol escribe su artefacto.
- QA no corre suite directa.

---

## WP10 — CLI-14: doctor

### Estado

Cerrado con verificación.

### Verificación

- config ausente.
- capabilities inválidas.
- doc_maintenance inválido.
- docs sin contrato.
- doctor --json.

### Si falla

1. Corregir check.
2. Añadir warning/error.
3. Añadir test JSON.

### Aceptación

- Avisos visibles.
- JSON incluye errores.

---

## WP11 — CLI-15: contratos documentales

### Estado

Cerrado con verificación; WP16 añade autoconstrucción.

### Verificación

- mergeDocContracts no degrada.
- docsForRole/maintenanceForRole.
- doctor con contratos fusionados.

### Si falla

1. Corregir merge.
2. Corregir roles.
3. Añadir test de docs propios.

### Aceptación

- Doc propio en prompts.
- Base no se degrada.

---

## WP12 — CLI-17: deny sin doble slash

### Estado

Cerrado con verificación.

### Verificación

- placeholder → wildcard.
- collapse `//` sin romper `http://`.
- wrapper QA.
- regenerate actualiza.

### Si falla

1. Corregir pattern.
2. Regenerar wrappers.
3. Añadir test de regresión.

### Aceptación

- `progress/*/playwright*`.
- `http://` intacto.

---

## WP13 — CLI-18: resumen de merge

### Estado

Cerrado con verificación.

### Verificación

- ledger autoritativo.
- solo acceptance.
- tests_run declarado.
- no bloquea/re-ejecuta.

### Si falla

1. Corregir filtro.
2. Corregir formato.
3. Añadir test ledger verde vs stale.

### Aceptación

- Ledger manda.
- tests_run no certifica.
- No nueva validación.

---

## WP14 — CLI-09: diagnóstico de token

### Estado

Cerrado con verificación; WP17 corrige matrix.

### Verificación

- analyzeToken.
- JWT exp.
- gate pre-run.
- classify auth.
- matrix auth.
- doctor/doctorJson.
- no exponer token.

### Si falla

1. Corregir detector.
2. Corregir clasificación.
3. Corregir mensaje.
4. Añadir test de auth.

### Aceptación

- Ausente/expirado/401 distintos.
- Opaco no bloquea.
- Token no se imprime.

---

## WP15 — CLI-16: `gate_run_id`

### Estado

Cerrado con verificación.

### Verificación

- entrada nueva tiene id.
- dos corridas distintas.
- metrics.gateRuns.
- sin cambio de ejecución.

### Si falla

1. Corregir generación.
2. Corregir métricas.
3. Añadir test de dos corridas.

### Aceptación

- Dos corridas se distinguen.
- Una corrida comparte id.

---

## WP16 — autoconstrucción de `doc_contracts`

### Estado

Cerrado con verificación.

### Verificación

- discover docs.
- excluir base.
- purpose/readers/maintainer/updateWhen.
- idempotencia.
- init/retrofit/setup.
- doctor limpio.

### Si falla

1. Corregir discovery.
2. Corregir defaults.
3. Corregir apply.
4. Añadir tests.

### Aceptación

- Doc propio con contrato.
- Base no se degrada.
- Existente se preserva.

---

## WP17 — auth en matrix checks

### Estado

Cerrado con verificación.

### Verificación

- failureKind auth_failed.
- label auth_failed.
- retry infra.

### Si falla

1. Corregir matrixChecks.
2. Añadir test.

### Aceptación

- 401 no se degrada.
- No producto.

---

## WP18 — Núcleo de ejecución y contratos

### 18.1 Plan único

**Estado:** Implementado (Fase 1). `buildExecutionPlan` es la única fuente; Gate 2 consume evidencia del mismo `gate_run_id` y el puente `preexecutedResults` ya no decide por sí solo.

#### Tareas

1. Implementar `ExecutionPlan` (WP4).
2. Integrar suite/checks.
3. Eliminar el puente `preexecutedResults`.
4. Añadir evidencia intra-gate.
5. Probar cardinalidad.

#### Aceptación

- Una ejecución por check/gate.
- Suite una vez.
- Retry solo fallidos.

### 18.2 Presupuesto real

**Estado:** Implementado (Fase 1). `src/qa/budget.js` resuelve `ExecutionBudget` (`gate_ms`/`block_ms`/`check_ms`), `createBudgetTracker` corta por gate/bloque, `groupIntoBlocks` separa `mutating` y fuerza serial cualquier bloque `exclusive`; `parallel_readonly` habilita concurrencia read-only opt-in. `budget_exceeded` es estado explícito en matrix, ledger, resumen, retry loop y defectos.

#### Contrato

```text
ExecutionBudget {
  gate_ms
  block_ms
  check_ms
}
```

#### Tareas

1. Resolver presupuesto: check → test → tipo → p95 → fallback.
2. Scheduler por bloques: static/live-db/live-api/live-ui/mutating.
3. Read-only en paralelo; mutating serial.
4. `budget_exceeded` explícito.
5. Tests de bloque timeout.
6. `require_timeout_for_live` configurable y documentado.

#### Aceptación

- Un check largo no mata el bloque entero.
- Bloque con presupuesto.
- Historial estima.
- No 180 s arbitrario.

### 18.3 Decisiones aplicables

**Estado:** Implementado (Fase 2). `src/specs/decisions.js` normaliza registros, valida estado/vigencia/alcance/supersedes/fuente (incluye `sourceTexts` para docs no-architecture) y devuelve `applicable | ignored | invalid`; una decisión que no aplica no puede superseder a otra. `generateSpecs` abre open question solo para decisiones citadas no verificables.

#### Contrato

```text
DecisionRecord {
  id
  status
  scope
  applies_when
  supersedes
  valid_from
  valid_to
  source
}
```

#### Tareas

1. Registro máquina de decisiones.
2. Resolver lee `status/scope/validity`.
3. `applicable | not_applicable(reason)`.
4. Sin candidate persistente.
5. Open question solo si citada.
6. Validación de fuente.
7. Migración de decisiones existentes.

#### Aceptación

- Prosa no aplica.
- Vencida/superseded no aplica.
- Desconocida no aplica.
- Fuente inválida se reporta.

### 18.4 Evidencia de gates

**Estado:** Implementado (Fase 2). `src/qa/gateEvidence.js` valida `impl.gates[]` (run_id, estado terminal, evidencia y existencia/no-vacío del archivo de evidencia); Gate 2 y Gate 3 bloquean gates sin evidencia; el merge muestra cada gate con run_id/evidence.

#### Contrato

```text
GateRun {
  name
  command
  status
  exit_code
  duration_ms
  run_id
  evidence
}
```

#### Tareas

1. Programador escribe gates.
2. Gate2/3 exigen evidencia terminal.
3. Reviewer valida gates.
4. Merge muestra gates.
5. Tests de evidencia faltante.

#### Aceptación

- Gate declarado tiene evidencia.
- Sin run terminal no certifica.
- tests_run solo TCs.

### 18.5 Review scope

**Estado:** Implementado (Fase 2). `reviewScopeEntries` excluye evidencia y solo incluye `docs/architecture.md` cuando `discovery.arch_impact !== false`; test de regresión agregado.

#### Tareas

1. Excluir tests_run/gates/artifacts/open_questions.
2. Arquitectura solo con arch_impact.
3. Test arch_impact false.
4. Revisar consumidores.

#### Aceptación

- Evidencia no invalida.
- Producto sí invalida.

### 18.6 Preguntas

**Estado:** Implementado (Fase 3). `state.questions` + `open_questions[]` se deduplican por identidad (pregunta + dueño), no por fingerprint de canal. Nuevo `harness questions list|ask|answer|consume` para el leader; CLI y plugin comparten `questionContract.js` (identidad/fingerprint/estados), y el plugin usa `questions.mjs` con lock/historial; Claude captura respuestas por `PostToolUse`. `consume --all-answered` cierra el ciclo. Sin archivo por ticket.

#### Tareas

1. API de preguntas compartida.
2. Leader consume por código/CLI.
3. ask/answer/consume cableados.
4. Plugin usa helper compartido.
5. Dedupe contra open_questions.
6. History desde plugin.
7. Ticket ID sin heurística frágil.

#### Aceptación

- Pregunta una vez.
- Respuesta consumida.
- Sin archivo nuevo.
- Sin duplicados.

### 18.7 UX/specs

**Estado:** Implementado (Fase 2). El checkpoint de QA muestra costo estimado con p95 histórico y checks sin historial; requirements incluye invariantes del contrato; la fecha local ya estaba en `CHECKPOINTS.md`.

#### Tareas

1. Checkpoint con costo.
2. Requirements con invariantes.
3. Fecha local.
4. Tests de formato.

#### Aceptación

- Humano ve costo/tipo.
- Contratos en requirements.
- Fecha correcta.

---

## WP19 — Supervisión, versiones y plataforma

### 19.1 Supervisor/lease

**Estado:** Implementado (Fase 4). Hay dos leases: **proyecto** (`.harness/writer_lease.json`) y **ticket** (`state.writer_lease`). El proyecto serializa todo writer, incluso tooling sin ticket; el ticket protege su estado. Se excluyen acciones read-only (`questions list`, `setup --check`, `core show`, `stash list`, `graphify-index --check`, etc.). El owner/run_id se propaga por env a stages/agentes, se renueva por heartbeat y se libera en `postAction` o por TTL/PID. `harness lease status|acquire|release` toma ambos leases para TUI; los agentes lanzados sin padre también adquieren lease de proyecto. Registro global de hijos vivos, reaping en señales/exit y cierre de runs huérfanos.

#### Tareas

1. Lease global para todo escritor.
2. Resolver ticket activo si falta.
3. Lease para agentes/TUI.
4. Process tree/cancelación/reaping.
5. No cerrar turno con hijos vivos.
6. Evidencia por run_id.
7. Tests de concurrencia y background.

#### Aceptación

- Dos writers no escriben a la vez.
- Background no queda huérfano.
- Evidencia terminal.

### 19.2 Migración de prompts

**Estado:** Implementado en el CLI (Fase 5). Detección legacy por config y por archivos personalizados aunque el config no los liste, extracción robusta (base al inicio, project-only, base editada, CRLF), ambigüedad preservada sin duplicar base, actualización de `prompt_overrides`/`source_paths`, reporte en `regenerate-agents` y `--check`. La ejecución sobre el proyecto CRM real queda fuera de este repo.

#### Tareas

1. Detección legacy.
2. Extracción robusta de reglas.
3. Casos ambiguos: no duplicar; conservar y reportar.
4. Actualizar config/source paths.
5. Ejecutar en CRM real.
6. Regenerar y validar prompts.

#### Aceptación

- Prompts reales actualizados.
- Sin pérdida de reglas.
- Sin duplicar base.

### 19.3 Version decisions

**Estado:** Implementado (Fase 5). `normalizeVersionDecisions` valida target/operación, duplicados, executor/source y conflicto `release` vs `repo-release`. `approve merge` ejecuta repo-release (`no_change`, `increment`, `set`, `pin`, `tag_current`), bloquea cambios de versión sin decisión y no ejecuta targets project/external. `doctor` reporta targets, decisiones e issues.

#### Tareas

1. Resolver target/operación.
2. Validar cambio real vs decisión.
3. Release repo por CLI.
4. App/componente/externo por tarea o executor explícito.
5. Doctor reporta estado.
6. Tests de cambio no autorizado.

#### Aceptación

- Release correcto.
- No cambio no autorizado.
- No executor inventado.

### 19.4 Plataforma

**Estado:** Implementado (Fase 3) con verificación Node. OpenCode V1 (`permission.question`) y V2 (`permissions` action/resource/effect) se emiten juntos; subagentes también tienen `harness questions*` denegado. Claude hook deniega `AskUserQuestion`/`harness questions` a subagentes y captura respuestas del leader con `PostToolUse` usando el helper compartido. Plugin, lib y contrato se generan/verifican. El runtime real de OpenCode/Claude no se ejecutó en este entorno; los hooks y la lib sí corren en Node.

#### Tareas

1. OpenCode `question: deny` subagentes.
2. Claude hook `AskUserQuestion`.
3. Plugin OpenCode `form.*`.
4. Pruebas runtime reales.
5. Documentar fallback.

#### Aceptación

- Subagente no pregunta.
- Leader sí.
- Pregunta/respuesta queda en state.
- Sin archivo nuevo.

---

# 5. Plan por hallazgo CRM-01..12

## CRM-01 — Gate2 ejecuta checks 3 veces

- **WP:** 4/5/18.1.
- **Corrección:** plan único y evidencia intra-gate.
- **Aceptación:** 1 ejecución por check; suite 1 vez; retry fallidos.

## CRM-02 — requirements pierde contratos

- **WP:** 18.7.
- **Corrección:** contractText en requirements; invariantes estructurados.
- **Aceptación:** description/request/response/errors/invariantes trazables.

## CRM-03 — decisiones desde prosa

- **WP:** 18.3.
- **Corrección:** registro máquina y resolver aplicable.
- **Aceptación:** prosa no aplica; vencida no aplica; fuente inválida se reporta.

## CRM-04 — sin evidencia de gates

- **WP:** 18.4.
- **Corrección:** `impl.gates[]` real y enforcement.
- **Aceptación:** gates con run_id/evidence; tests_run solo TCs.

## CRM-05 — review scope incluye impl/tests_run

- **WP:** 18.5.
- **Corrección:** excluir evidencia.
- **Aceptación:** cambiar tests_run/gates no invalida.

## CRM-06 — qa-validate timeout

- **WP:** 18.2.
- **Corrección:** presupuesto por bloque/check y p95.
- **Aceptación:** live largo no muere por 180 s; timeout declarado.

## CRM-07 — Gate1 archivo nuevo

- **WP:** 18.7.
- **Corrección:** mensaje “Crear <path>”.
- **Aceptación:** error accionable; crear+modificar pasa.

## CRM-08 — checkpoint sin granularidad

- **WP:** 18.7.
- **Corrección:** tipos/granularidad/costo.
- **Aceptación:** humano ve riesgo/costo.

## CRM-09 — versiones app/release

- **WP:** 19.3.
- **Corrección:** version targets y decisions.
- **Aceptación:** solo target explícito; no-release por proyecto.

## CRM-10 — fecha CHECKPOINTS

- **WP:** 18.7.
- **Corrección:** fecha local.
- **Aceptación:** documento humano local; state UTC.

## CRM-11 — preguntas sesión hija

- **WP:** 18.6/19.4.
- **Corrección:** leader-only + state + plugin.
- **Aceptación:** pregunta/respuesta una vez; sin archivo nuevo.

## CRM-12 — background/sesiones solapadas

- **WP:** 19.1.
- **Corrección:** supervisor/lease.
- **Aceptación:** sin background huérfano; un writer.

---

# 6. Contratos de datos

## Estado de preguntas

```text
state.questions[] {
  id, fingerprint, question, impact, owner, status,
  source, artifact, form_id, asked_by, session_id,
  answer, answered_by, answered_at,
  consumed_by, consumed_at, created_at
}
```

## Runs/lease

```text
state.runs[] { run_id, role, status, started_at, finished_at, exit_code, evidence }
state.writer_lease { owner, pid, run_id, acquired_at, expires_at }
```

## Gates

```text
impl.gates[] { name, command, status, exit_code, duration_ms, run_id, evidence, target }
```

## Decisiones

```text
discovery.decisions[] { id, source, relationship, rationale, evidence, status, applies_when, valid_until }
```

## Versiones

```text
VersionTarget { id, source, owner, policy, executor? }
VersionDecision { target, operation, value?, part?, reason, source, approved_by? }
```

---

# 7. Migración y compatibilidad

- `state.json` viejo: `questions`, `runs`, `writer_lease` se completan con defaults.
- `execution.jsonl` viejo: `gate_run_id` nullable; no se reescribe.
- `impl.json` viejo: `gates` default [].
- `discovery.json` viejo: `decisions`/`version_decisions` default [].
- `prompt_overrides` array legacy: migración automática.
- Matrices legacy: `qa.acceptance_contract=legacy`.
- No se borran datos; no se fuerza reindex salvo Graphify.

---

# 8. Matriz de pruebas

| Área | Unitario | Integración | Runtime |
|---|---|---|---|
| Ejecución única | executionPlan | approve tests | Gate2 real |
| Presupuesto | timeouts/budget | matrix+suite | checks largos |
| Decisiones | resolver | generator | ticket real |
| Gates | schema | approve/merge | build/apply |
| Review scope | hash | review invalidation | ticket real |
| Preguntas | state/questions | status/handoff | OpenCode/Claude |
| Lease | supervisor | dos procesos | CLI real |
| Version targets | resolver | approve merge | proyecto |
| Docs propios | discovery | init/setup | proyecto |
| Auth | token/classify | matrix/retry | provider |

---

# 9. Fases, dependencias y paralelismo

## Fase 1 — Ejecución

- WP4, WP5, 18.1, 18.2.
- Bloquea gates/evidencia.
- **Estado:** completada y endurecida. Evidencia: 158 suites / 1006 tests unitarios y 140 de integración en verde; `tests/qa/budget.test.js`, `tests/qa/executionPlan.test.js`, `tests/qa/reusePolicy.test.js`, `tests/qa/qaValidation.test.js`, `tests/qa/matrixChecks.test.js`, `tests/qa/executionFlow.test.js`, `tests/qa/retryScope.test.js`, `tests/qa/timeouts.test.js`, `tests/gates/retryLoop.test.js`.

## Fase 2 — Contratos

- 18.3, 18.4, 18.5, 18.7.
- Depende de Fase 1 para evidencia.
- **Estado:** completada y endurecida. Evidencia: 158 suites / 1006 tests unitarios y 140 de integración en verde; `tests/specs/decisions.test.js`, `tests/specs/generator.test.js`, `tests/qa/gateEvidence.test.js`, `tests/commands/reviewInvalidation.test.js`, `tests/qa/matrixChecks.test.js`.

## Fase 3 — Preguntas

- 18.6, 19.4.
- Puede ir en paralelo con Fase 2.
- **Estado:** completada con verificación Node. Evidencia: 160 suites / 1025 tests unitarios y 140 de integración en verde; `tests/state/questions.test.js`, `tests/commands/questions.test.js`, `tests/scaffold/questionsPlugin.test.js`, `tests/agents/capabilities.test.js`. Runtime real de OpenCode/Claude pendiente de entorno.

## Fase 4 — Supervisor

- 19.1.
- Depende de runs/evidencia.
- **Estado:** completada. Evidencia: 163 suites / 1036 tests unitarios y 140 de integración en verde; `tests/runtime/supervisor.test.js`, `tests/runtime/projectLease.test.js`, `tests/runtime/childRegistry.test.js`, `tests/commands/lease.test.js`.

## Fase 5 — Versiones/prompts

- 19.2, 19.3.
- Depende de documentos y config.
- **Estado:** completada. Evidencia: 164 suites / 1048 tests unitarios y 140 de integración en verde; `tests/scaffold/promptMigration.test.js`, `tests/project/versioning.test.js`, `tests/release/versioning.test.js`, `tests/commands/doctorVersioning.test.js`. Migración real del proyecto CRM fuera de este repo.

## Fase 6 — Verificación WP0–WP17

- Regresión de todo lo ya implementado.
- No bloquea fases, pero cierra el plan.
- **Estado:** completada. Evidencia: `node scripts/test-all.js` → Jest **164 suites / 1048 tests** + integración **140/140**; sin palliativos de código conocidos (se retiró el generador de scaffold TODO).

---

# 10. Riesgos y rollback

| Riesgo | Mitigación | Rollback |
|---|---|---|
| Doble ejecución | evidencia intra-gate | desactivar plan único |
| Budget demasiado bajo | p95 + override | restaurar timeout anterior |
| Decisión mal aplicada | fail-closed + source | ignorar decisiones no válidas |
| Gate sin evidencia | bloquear | mantener schema sin enforcement |
| Pregunta duplicada | fingerprint | consumir/archivar |
| Lease zombi | PID/expiración | liberar por PID |
| Prompt duplicado | diff/abort | conservar legacy |
| Version target erróneo | target explícito | no ejecutar |
| Plugin rompe UI | feature flag/disable | desactivar plugin |

---

# 11. Criterios de cierre

- [x] WP4/WP5: plan único y reuso unificado.
- [x] 18.2: scheduler/presupuesto real.
- [x] 18.3: registro máquina de decisiones.
- [x] 18.4: gates con evidencia enforceable.
- [x] 18.5: review scope sin evidencia.
- [x] 18.6: preguntas end-to-end (state + CLI + plugin + historial).
- [x] 18.7: specs/checkpoint/fecha.
- [x] 19.1: supervisor/lease global (CLI/stages/agentes/TUI, reaping, run evidence).
- [x] 19.2: migración de prompts implementada y reportada (CRM real fuera del repo).
- [x] 19.3: version targets y cambios no autorizados validados.
- [x] 19.4: adaptadores implementados; OpenCode V1/V2, hook Claude y lib probados en Node.
- [ ] Runtime real de OpenCode/Claude (requiere entorno de plataforma).
- [x] WP0–WP17: verificación de regresión (164 suites / 1048 tests + 140 integración).
- [x] Sin palliativos de código conocidos; residuales de plataforma/proyecto documentados.
- [x] Sin archivos nuevos por ticket.

---

# 12. Decisiones fuera de alcance

- No ejecutar targets de versión no-release sin executor explícito.
- No capturar eventos de plataforma que no expone la plataforma.
- No tocar contenido del proyecto CRM.
- No agregar comandos de sesión.
- No usar la palabra release como operación de versión.
- No inferir bumps desde prosa.
