# Plan de diseño — Fixes de hallazgos CRM con enfoque agnóstico

> Fecha: 2026-12-29
> Repo: `D:\github\harness-sdd-cli-v1.2\harness-sdd-cli`
> Base: `harness-sdd-cli` 1.56.0 (commit `7768eef`) + cambio local QA MCP write si está presente en el working tree.
> Objetivo: convertir los hallazgos validados del CRM en fixes genéricos de contrato, validador y prompts del CLI, sin hardcodear proyecto, stack, plataforma de agentes, Jira, base de datos ni tickets concretos.

---

## 0. Principios de diseño

1. **El CLI no conoce el dominio del CRM.** No puede mencionar `TwentyCRM`, PostgreSQL, `docs.cjs`, `PRYE9Q2-20`, `/harness-run` de OpenCode, subagentes de Claude, etc. Todo fix se expresa como concepto de contrato:
   - requisito activo / diferido / condicional / fuera de alcance;
   - tarea con owner;
   - frontera source/no-source;
   - evidencia de gate;
   - artefacto contractual vs bookkeeping/evidencia;
   - impacto documental y reconciliación;
   - evento de telemetría de agente/adaptador.
2. **Aditivo y backcompat.** Campos nuevos con default preservan tickets existentes. No se reabren tickets cerrados ni se invalidan reviews/aprobaciones legacy por el solo cambio de versión del contrato.
3. **Un solo lugar de verdad por regla.** Validador + prompt + tests deben decir lo mismo. Evitar arreglar solo el prompt si el validador sigue aceptando el patrón incorrecto, y viceversa.
4. **Fallar temprano y con acción.** El error debe indicar campo/archivo/regla y el comando o acción siguiente; nunca un checkpoint opaco.
5. **Cada fase deja la suite verde.** No avanzar si queda un test rojo no relacionado.

---

## 1. Mapa de hallazgos → causas raíz

| Grupo | Hallazgos agrupados | Causa raíz |
|---|---|---|
| A. Ciclo de vida de requisitos | CLI-1, PR-3, PR-4 | `discovery.behavior[]` no expresa diferido/condicional/no aplica; todo se convierte en `R3.x`; QA exige `covers` para todo `R*`. |
| B. Ownership y boundary | CLI-2, CLI-6, PR-9 | `discovery.tasks[]` no tiene owner; el generador mezcla tareas de implementación/QA/docs; la frontera `source_paths` se valida recién en Gate 2 sobre `files_modified`. |
| C. Evidencia de gates | CLI-5, PR-7, 4.4 | `impl.gates[]` acepta evidencia vacía/binaria y se valida recién en Gate 2; el prompt no exige salida/exit code y queda un aviso legado no accionable. |
| D. Checkpoint, doc_review y review bookkeeping | CLI-3, CLI-4, PR-6, PR-10, PR-11 | Checkpoint `contracts_pending` sin detalle; `doc_review.impacts` acumula; hashes de review/aprobación incluyen bookkeeping y prosa de artefactos; reviewer reporta higiene como finding; leader no cierra handoffs propios ni re-dispara impacto al cambiar requisitos. |
| E. Prompts de agentes | PR-1 residual, PR-2, PR-5, PR-8 | Falta umbral de preguntas humanas, exclusión de validación documental inferida, análisis de fallos batch y refuerzo de uso de capacidad permitida antes de abrir OQ. |
| F. Mensajería QA | CLI-9 | `probeSuspectCommands` lee probes pre-impl históricos y Gate 2 anuncia “se tratarán como defecto de instrumento” aunque la validación actual tenga 0 check defects. |
| G. Observabilidad de agentes | CLI-7, CLI-8, 4.1, 4.2 | `timeline.jsonl`/`state.runs` solo registran workers/CLI; subagentes interactivos no emiten lifecycle; no hay contrato de evento de sesión hija/fallo. |

Los puntos 4.2/4.3 de logs son mayormente **síntoma de plataforma/agente**; el CLI puede aportar contrato de telemetría y prompts, pero no debe hardcodear OpenCode/Claude.

---

## 2. Decisiones de diseño

### D1 — Ciclo de vida de requisitos (Grupo A)

Agregar estado opcional a `discovery.behavior[]`:

```jsonc
{
  "id": "B5",
  "statement": "El objeto relacionado existe y se valida",
  "status": "active | deferred | conditional | out_of_scope",
  "reason": "motivo obligatorio si no es active",
  "applies_when": "condición observable si status=conditional",
  "source": "...",
  "measured_at": "YYYY-MM-DD"
}
```

- Default `active` (compatible con discovery legacy).
- Solo `active` se convierte a `R3.{n}` verificable.
- `deferred`, `conditional` y `out_of_scope` no generan requerimiento obligatorio:
  - se listan en una sección separada de `requirements.md` como **no activos** (sin `R3.x`),
  - `requirements.md`/specs conservan su ID original para trazabilidad,
  - QA no está obligado a cubrirlos con tests; si el ticket pide explícitamente verificarlos, debe hacerlo desde un R activo/acción explícita.
- `validator` de discovery:
  - exige `reason` para no-active y `applies_when` para `conditional`;
  - no exige `source`/`measured_at` para métricas de comportamientos no activos;
  - rechaza `status` desconocido.
- `specs/generator.js`:
  - `buildRequirements` emite solo `R3` para activos;
  - `behaviorMap` mapea IDs no activos a un estado explícito (`deferred`, `conditional`, `out_of_scope`);
  - `buildTasks` separa/marca tareas que referencian solo comportamientos no activos como `## Tareas no activas` o las excluye de la checklist implementable; no las traza a un `R` inventado.
- `validateQaMatrix` / `§4.5`:
  - la cobertura obligatoria se calcula solo sobre `R*` activos;
  - un test no puede usar `covers` a IDs no activos;
  - los tests de “ausencia/diferido/condicional” solo son admisibles si existe un requisito activo que los pida explícitamente; no se inventan para completar cobertura.
- Prompt discovery y QA documentan el nuevo lifecycle y el filtro de admisibilidad.

**Backcompat:** discovery legacy sin `status` se comporta exactamente igual (todo active).

### D2 — Ownership de tareas y frontera (Grupo B)

#### Tareas con owner

Agregar a `discovery.tasks[]` campos opcionales:

```jsonc
{
  "title": "Actualizar runbook",
  "owner": "programador | qa | arquitecto | spec_author | reviewer | leader | human",
  "files": ["docs/runbook.md"],
  "requirements": ["R1.2"]
}
```

- Default `programador` para tareas legacy sin owner (compatibilidad).
- `buildTasks` genera:
  - `## Checklist de implementación` solo con tareas `owner: programador` (o default);
  - `## Tareas de otros owners` con tareas de QA/docs/arquitecto/etc., indicando owner y que no debe ejecutarlas el programador.
- Validación en discovery/specs:
  - owner desconocido → error;
  - si una tarea tiene `owner` no-programador y queda en la checklist de implementación → error de generación/validación;
  - tareas de QA/docs no se presentan como obligación del programador.
- Prompt programador: si una task pertenece a otro owner o toca un artefacto de otro rol (p. ej. `qa_matrix.json`/checks), **no editarla**: registrarla como handoff/bloqueo y notificar al leader; nunca ampliar `source_exceptions` para poder tocarla.

#### Boundary de paths

Centralizar en `src/project/scope.js` una función de validación de path declarado/genérico y usarla en:
- `validateSpecs`/`checkDocsGate` (specs y tasks generadas);
- `discovery/validator` (cuando se validan `tasks[].files`/rubric paths);
- `checkTestsGate` (ya valida `files_modified`; ampliar mensajes);
- artefactos de matriz/check que referencien paths de trabajo.

Reglas:
- Un path bajo `progress/<otro-ticket>/` **nunca** es trabajo de este ticket; se rechaza como path de producto/check/task de implementación (no se permite “arreglarlo” editando `source_exceptions`).
- Toda ruta de trabajo debe caer en `source_paths`, `source_exceptions` o documentación con contrato declarado; si no, error temprano con acción (`harness setup`/`base commit`/handoff).
- Cambios de `project.source_paths`/`source_exceptions`/`non_source_paths` se consideran configuración de proyecto/base, no parche de ticket: si un ticket los modifica debe justificarse como decisión de proyecto y no usarse para sortear el boundary.
- Los checks/`artifact` de QA pueden leer paths de otros tickets solo como referencia? No: si el check escribe o depende de un artefacto de otro ticket, es de otro owner/ticket → handoff, no edición.

### D3 — Contrato de evidencia de gates (Grupo C)

#### Schema y validación

`GateRunSchema`:
- mantener `exit_code` opcional por compatibilidad, pero para `status: passed|failed` exigir `exit_code` entero en `gateEvidenceIssues` (o permitir `exit_code: null` solo si `reason`/`summary` explícito? Decisión: `passed` exige `exit_code === 0`).
- Agregar `summary: z.string().optional()` y `evidence_type: z.enum(['text','json','binary']).optional()`? No hardcodear formato; alternativa mínima:
  - `evidence` debe ser path/URL/string verificable;
  - `gateEvidenceIssues` valida:
    1. evidencia declarada no vacía para `passed`;
    2. si es archivo, existe, `size > 0`, y es legible como texto UTF-8/JSON/XML/Markdown o, si es binario/no legible, exige `summary` no vacío con resultado/exit code;
    3. `passed` exige `exit_code === 0`;
    4. `skipped` exige `reason` o evidencia;
    5. `failed`/`blocked`/`not_run` no son verdes.
- Extraer una función pura reutilizable `gateEvidenceIssues` y llamarla también en `validateAgentOutput('programador'|'implementer')`/carga temprana de `impl.json` (Gate 1 handoff con impl existente, `approve tests` preflight), para fallar al escribir/validar y no recién en Gate 2.
- `approve.js`: eliminar o condicionar el aviso “actualiza impl.json con IDs de qa_matrix.json”:
  - en modo post-impl `tests_run` se deriva de QA → no mostrar;
  - en legacy, solo mostrar si realmente falta reconciliación de TCs/IDs, con comando concreto.
- Prompts programador/implementer/QA: exigir `gates[]` con `exit_code`, `run_id`, `evidence` legible/no vacío y `summary` cuando el log sea binario; guardar salida real en archivo textual o JSON o resumen verificable.

### D4 — Checkpoint, doc_review y reconciliación documental (Grupo D)

#### Checkpoint tipado y accionable

`enforceContracts` devuelve `blockers` estructurados:
```jsonc
{
  "kind": "core_review | doc_review | lessons | open_questions",
  "decision": "core_review | doc_review",
  "summary": "texto breve",
  "details": [{"path": "...", "role": "...", "reason": "...", "action": "..."}],
  "options": ["revisar", "resolver/waiver", "re-correr Gate"]
}
```
- `approve.js` usa `printPendingCheckpoint` con `decision` real (no siempre `core_review`), `summary` de 10 líneas, `details` y `options`.
- Si el bloqueo es `doc_review`, escribe `progress/current.md` con `# Current Task: Doc Review Pending` y los paths/findings/owner/acción; no un mensaje genérico `contracts_pending`.
- `gates.review`/`doc_review` pendientes deben tener un comando/resolución explícito `harness review-resolve`/waiver o corrección del doc/owner.

#### Reconciliación de `doc_review`

- `consolidateDocReview` deja de acumular `impacts` históricos abiertos:
  - reconstruye el conjunto vigente desde artefactos actuales (`discovery`, `impl`, `qa`, `arch_diff`, `review.json` findings `object: docs` no resueltos);
  - conserva `resolutions` por clave/id;
  - elimina `open` obsoletos cuando el finding ya no existe o el artefacto vigente está `updated/none/closed`;
  - estado `complete` solo si no hay impacts vigentes abiertos ni errores.
- `doc_impact` puede usar `closed_at`/`closed_by`; si el owner actualizó el doc y declara `updated`, el impacto deja de ser open.
- Al consumir respuestas/open questions:
  - distinguir `answered/consumed` de `open` en `state.questions` y `open_questions` de artefactos;
  - el cierre QA debe verificar que sus propias `open_questions[]` estén resueltas/retiradas si ya fueron respondidas;
  - no bloquear por preguntas `consumed`/informacionales ya resueltas.

#### Ownership y re-disparo documental

- Leader prompt:
  - cerrar `doc_impact` de owner `leader` **antes de avanzar Gate 1/Gate 2**, no recién en merge;
  - si cambia un requisito/spec aprobado a mitad de implementación (p. ej. requisito agregado por humano), re-evaluar `doc_impact` y `arch_impact` antes de continuar; actualizar docs/mapa/DA y registrarlo.
- Reviewer prompt:
  - separar finding material (producto/spec/DA/seguridad) de higiene de bookkeeping/notas;
  - higiene de `qa_matrix.md`, `arch_diff.md`, notas/descripciones → no bloqueante, no `object: docs` abierto salvo que un doc contractual sea requerido;
  - reportar como `object: process`/`tooling` o `informational`/`risk`, no como finding bloqueante de producto.
- `reviewFindings.js`: agregar `docs` a `FINDING_OBJECTS` (hoy schema lo acepta pero normalize lo convierte a `product`); `docReview` solo recolecta findings `object: docs` con acción documental material (no bookkeeping).
- Prompt QA: checklist de cierre obligatorio:
  - barrer `doc_impact`/`open_questions` propias y reconciliar con el estado actual;
  - si un handoff fue actualizado por owner, marcar `updated/closed` o retirar la OQ;
  - no dejar `handoff`/OQ obsoletas que obliguen a re-aprobación.

### D5 — Hashes de review/matriz y bookkeeping (Grupo D/CLI-4)

#### Clasificación de artefactos

En `src/state/progress.js`:
- `progress/<ticket>/arch_diff.md` no es contrato de producto: clasificarlo como `artifact`/handoff (el contrato arquitectónico real es `docs/architecture.md` + specs). Debe seguir leyéndose por roles, pero no entrar en `reviewScope`/`files_modified` como contrato de producto.
- `qa_matrix.json` mantiene hash especializado de cobertura; no hashear comandos/evidencia/notas.
- `specs/*.md` sigue siendo contrato; `state/evidence/derived` no entran al review hash.

#### Hash de criterios de matriz

`matrixDelta.canonicalCriteria` separa:
- **criterios que exigen re-aprobación:** `name`, `covers`, `basis`, `type`, `result`, `result_kind`, `result_threshold`, `source`, `artifact`, `ui`, `granularity`, `expected` (cuando es aserción), `static_reason`, `mutates/requires_clean`, lifecycle de requisito;
- **anotaciones que no:** `description`, `notes`/explicaciones, texto libre de pasos si es narrativo no semántico (para manuales mantener `steps` como criterio si forma parte de la aceptación; documentar la lista exacta).
- Añadir campo opcional `notes`/`annotations` para texto obsoleto/higiene y excluirlo de hashes.
- Evitar que editar una nota de `qa_matrix.json` o `arch_diff.md` invalide review/aprobación.

#### Compatibilidad de hashes

- Agregar versión de contrato en snapshot/review (p. ej. `review_scope_version: 2`) y en `qa_approval` si cambia el canonical hash.
- `reviewIsCurrent`/Gate 2:
  - si el review/snapshot existente es legacy (sin versión) y ya estaba aprobado, no reabrirlo automáticamente por upgrade de CLI;
  - nuevas aprobaciones/reviews estampan versión nueva;
  - migración opcional `review-scope-v2` o fallback de hash legacy para tickets abiertos.

### D6 — Prompts (Grupo E)

#### PR-2 — Umbral de preguntas humanas (discovery/leader)

Regla genérica:
- antes de abrir `open_question`, buscar respuesta en ticket, discovery, specs, docs/arquitectura, convenciones, contratos y precedentes del proyecto;
- clasificar:
  - resoluble por documentos/precedente → no preguntar; registrar decisión/fuente;
  - decisión técnica de arquitectura/rol → `owner: architect|qa|...` con `needs_human: false` y derivar al rol;
  - decisión humana real → `needs_human: true` con opciones/impacto;
- limitar preguntas `conditions_result`/informacionales a las que cambian el resultado; no pedir confirmación de decisiones ya cubiertas por precedente;
- documentar que preguntar tiene costo de espera humana y no es un sustituto de investigar.

#### PR-5 — Frontera QA/documentación

- QA valida **comportamiento**; la documentación (`docs/**`, prosa Markdown) la valida el owner/reviewer salvo que el ticket tenga un requisito explícito de documentación.
- Prohibido crear checks de QA que validen prosa documental inferida por convenciones/arquitectura (`includes()`, regex, búsqueda de tokens en Markdown) como cobertura de requisitos.
- Un check `static` sobre documentación solo es admisible si:
  - existe un R/DA explícito de contrato documental;
  - valida estructura/parseo (JSON/XML/frontmatter/schema/AST) o datos estructurados, no prosa libre inferida.
- Reflejar la regla en `§4.5` del prompt QA y en `validateQaMatrix` para casos detectables (por ejemplo `artifact`/`target` documental sin `basis` explícito, o checks que operan sólo sobre `.md` con texto libre). Sin hardcodear `docs.cjs`.

#### PR-8 — Procesos batch/migraciones (discovery/diseño/programador)

Agregar regla genérica para procesos que procesan conjuntos de datos/registros:
- inventariar datos preexistentes y estados posibles;
- definir aislamiento/fallo parcial por registro vs aborto global;
- idempotencia/reintento y registro de errores;
- precondiciones, dry-run/rollback cuando aplique;
- no asumir que un registro preexistente inválido debe abortar todo el lote si el contrato permite continuar, ni viceversa: declarar la política en design/tasks.

#### PR-1 residual

- Reforzar discovery: si la capability permitida está disponible y el broker responde (aunque sea con error de datos), no cerrar con una OQ genérica de “shell/MCP denegado”; registrar evidencia/fallback concreto. Solo OQ si falta dato que no se puede obtener ni resolver por rol/documento.

### D7 — Mensajería QA CLI-9

- `probeSuspectCommands(featureId, cwd, { gateRunId? })` debe distinguir:
  - probes pre-impl históricos (`phase: pre-impl`, `certifiable: false`) de la ejecución actual;
  - resultados actuales (`qa_validation.json`/ledger del gate actual).
- Mensaje de Gate 2:
  - no decir “se tratarán como defecto de instrumento” si el gate actual tiene `check_defects: 0`/`product_pending: 0`;
  - mostrar: “Aviso histórico: N checks fallaron/se saltaron en probes pre-impl; si vuelven a fallar en este gate se clasificarán según el resultado actual (instrumento vs producto)”;
  - si el gate actual falla, mostrar el conteo final real y la causa.
- `instrumentSuspectCommands` debe leer solo la validación vigente; `not_run` de precondición no es `check_defect` por sí solo.

### D8 — Observabilidad de agentes con adaptador agnóstico (Grupo G)

- Definir contrato de eventos genérico (sin nombres de plataforma) en `src/runtime/agentEvents.js` / timeline:
  ```jsonc
  {
    "ts": "ISO",
    "ticket": "...",
    "role": "leader|discovery|...",
    "phase": "discovery|docs|implementation|qa|review|merge",
    "session_id": "...",
    "parent_session_id": "...",
    "event": "agent.start | agent.end | agent.error | agent.continue_failed",
    "outcome": "ok|failed|timeout|blocked|no_worker",
    "reason": "...",
    "duration_ms": 123,
    "source": "cli-worker | external-hook"
  }
  ```
- CLI:
  - `runner.js`/`agentWait` registran eventos de workers CLI y `state.runs` con `session_id`, `run_id`, outcome/reason;
  - el lector de telemetría/`status`/`timeline` incluye eventos externos si existen y muestra explícitamente `external_untracked`/“subagentes sin lifecycle reportado” en vez de presentar `runs: []` como si no hubiera trabajo.
  - `timeline.jsonl` no debe depender de que el subagente sea lanzado por el CLI worker para registrar lo que sí observa (tool errors/llamadas subagent).
- Adaptadores de plataforma (scaffold hooks/plugins existentes) emiten eventos `agent.*` cuando la plataforma expone lifecycle de subagentes; si no lo expone, se degrada a `tool.*` y se documenta la limitación. **No hardcodear OpenCode/Claude en el core.**
- Prompt leader:
  - si una llamada a subagente falla/vuelve vacía o no puede continuar una sesión hija, no reintentar la misma sesión rota; abrir/re-delegar nueva sesión con contexto mínimo y registrar motivo/fallo;
  - el resultado de una delegación debe validarse por archivos/salida, no por el simple retorno de la herramienta.
- `tools.jsonl`: mantener wave de tools, agregar campo `session/role` cuando el adaptador lo provea; no inventar lifecycle si la plataforma no lo emite.

---

## 3. Orden de implementación (fases)

| Fase | Issues | Archivos principales | Cierre / verificación |
|---|---|---|---|
| 0. Baseline | — | — | Suite completa + integración verdes; working tree identificado; no reabrir cambios de otro ticket. |
| 1. Requisitos con lifecycle | CLI-1, PR-3, PR-4 | `config/schema.js`, `discovery/validator.js`, `specs/generator.js`, `qa/artifactValidator.js`, `scaffold/agentRoles.js` | Tests generator/validator/matrix: deferred/conditional/out_of_scope no generan R ni covers obligatorios; legacy sin status igual. |
| 2. Ownership + boundary | CLI-2, CLI-6, PR-9 | `config/schema.js`, `specs/generator.js`, `project/scope.js`, `qa/artifactValidator.js`, `commands/approve.js`, prompts | Tasks de otro owner fuera del checklist de implementación; paths `progress/<otro>/...` rechazados temprano; tests discovery/specs/checkpoint. |
| 3. Evidencia de gates | CLI-5, PR-7, 4.4 | `config/schema.js`, `qa/gateEvidence.js`, `gates/checkpoint.js`, `state/progress.js`, `commands/approve.js`, `scaffold/agentRoles.js` | Evidencia vacía/binaria detectada temprano; salida/resumen/exit code obligatorio en passed; aviso de IDs solo en legacy/necesario; tests `gateEvidence`/`checkTestsGate`/`validateAgentOutput`. |
| 4. Checkpoint + doc_review + prompts owner | CLI-3, PR-6, PR-10, PR-11 | `gates/contractsGate.js`, `gates/docReview.js`, `commands/approve.js`, `cli/prompt.js`, `qa/reviewFindings.js`, `scaffold/agentRoles.js` | Checkpoint con cause/details/options; impacts vigentes sin acumulación; docs findings coherentes; prompt leader/reviewer/QA actualizados; tests contractsGate/docReview/reviewFindings/prompts. |
| 5. Hashes de review/matriz | CLI-4 | `state/progress.js`, `qa/matrixDelta.js`, `qa/reviewScope.js`, `review/snapshot.js`, `commands/approve.js` | `arch_diff.md` no invalida producto; notas/annotations no cambian criterios; compatibilidad de hash legacy; tests matrixDelta/reviewScope/snapshot/flow. |
| 6. Prompts E (PR-2/5/8/1 residual) | PR-1, PR-2, PR-5, PR-8 | `scaffold/agentRoles.js`, `scaffold/sessionCommands.js`, tests prompts/integration | Prompts con umbral de preguntas, frontera docs, fallos batch, uso de capacidad disponible; tests de prompts. |
| 7. CLI-9 mensajería | CLI-9 | `qa/qaValidation.js`, `commands/approve.js`, `gates/checkpoint.js` | Mensaje coherente con resultados finales; no anuncia check_defect si final 0; tests qaValidation/approveSummary/flow. |
| 8. Observabilidad adaptadora | CLI-7, CLI-8, 4.1, 4.2 | `runtime/ticketTimeline.js`, `runtime/telemetryReport.js`, `agents/runner.js`, `gates/agentWait.js`, `scaffold/watchdogArtifacts.js`, `scaffold/agentRoles.js` | Contrato agent.* + fallback `external_untracked`; workers loguean lifecycle; prompt de subagente fallido; tests timeline/telemetry/prompts. |
| 9. Cierre | — | `DOCS.md`, `CHANGELOG.md`, `package.json` (si release), migraciones si aplica | Suite completa + integración + `node --check` + proyecto prueba regenerate/doctor si se toca scaffold. |

> Las fases 1–3 son las de mayor impacto estructural; 4–5 reducen ciclos de revisión/re-aprobación; 6–7 son bajo riesgo; 8 puede ir en PR/fase separada por depender de adaptadores de plataforma.

---

## 4. Matriz de tests y criterios de aceptación

| Fase | Tests a crear/actualizar | Criterio de aceptación |
|---|---|---|
| 1 | `tests/specs/generator.test.js`, `tests/discovery/validator.test.js`, `tests/qa/artifactValidator.test.js` | behavior `deferred/conditional/out_of_scope` no produce `R3.x`; `requirements.md` los lista aparte; QA no requiere covers; discovery legacy sin `status` sigue generando R3; `validateQaMatrix` no exige cubrir no activos. |
| 2 | `tests/specs/generator.test.js`, `tests/qa/artifactValidator.test.js`, `tests/gates/checkDocsGate.test.js`, `tests/project/scope.test.js` | tasks con owner qa/docs no aparecen en checklist de implementación; task ajena produce handoff; path `progress/OTRO-1/...` rechazado en specs/check; boundary en Gate 2 conserva su defensa. |
| 3 | `tests/qa/gateEvidence.test.js` (nuevo/ampliado), `tests/gates/checkTestsGate.test.js`, `tests/gates/validateAgentOutput.test.js` | gate passed sin exit_code falla; evidence inexistente/vacía falla; binario sin summary falla; evidencia textual válida pasa; se detecta al validar impl/Gate 2 temprano; aviso legacy de IDs no aparece en post-impl. |
| 4 | `tests/gates/contractsGate.test.js`, `tests/gates/docReview.test.js`, `tests/qa/reviewFindings.test.js`, `tests/scaffold/prompts.test.js` | checkpoint `doc_review` muestra causa/path/owner/acción y decision correcta; impacts viejos desaparecen al resolverse; finding `docs` normalizado coherente; leader/reviewer/QA prompts contienen reglas nuevas. |
| 5 | `tests/qa/matrixDelta.test.js`, `tests/qa/reviewScope.test.js`, `tests/review/snapshot.test.js`, `tests/commands/flowRegression.test.js` | cambiar solo `arch_diff.md`/notas no invalida review; cambiar expected/covers/producto sí; `review_scope_version` legacy no reabre ticket existente; `qa_matrix` coverage hash estable ante cambios de instrumento/prosa. |
| 6 | `tests/scaffold/prompts.test.js`, `tests/integration_v1.js` | prompts contienen umbral de preguntas, frontera documental, fallos batch, uso de broker antes de OQ; integración actualizada. |
| 7 | `tests/qa/qaValidation.test.js`, `tests/commands/approveSummary.test.js`, `tests/commands/flowRegression.test.js` | probe pre-impl histórico no imprime “se tratarán como defecto” si gate actual 0; con fallo actual reporta conteo real; `not_run` no se clasifica como check_defect solo por histórico. |
| 8 | `tests/runtime/ticketTimeline.test.js`, `tests/runtime/telemetryReport.test.js`, `tests/agents/runner.test.js` si existe, `tests/scaffold/prompts.test.js` | worker CLI emite agent.start/end/error con session/outcome/reason; timeline/status muestra eventos externos y `external_untracked`; sin eventos externos no finge runs; prompt leader maneja fallo de continuación de subagente. |

---

## 5. Backcompat, migraciones y riesgos

- **Requisitos:** `status` ausente = `active`.
- **Tasks:** `owner` ausente = `programador`.
- **Gates:** `exit_code`/`summary` se vuelven exigibles para nuevas ejecuciones; `gateEvidenceIssues` mantiene fallback de lectura para evidencia legacy que ya exista (no romper tickets cerrados).
- **Hashes:** versionar scope/criteria; no invalidar approvals/reviews ya cerrados; nuevas approvals usan hash v2. Si una migración normaliza estado, debe ser idempotente y no tocar tickets `done`.
- **Prompts:** se regeneran con `harness regenerate-agents`; proyectos existentes ven cambios tras regenerar. La documentación (`DOCS.md`) y `CHANGELOG.md` se actualizan al final.
- **No hay hardcode:** todos los fixes usan conceptos genéricos y las pruebas usan fixtures sintéticos; ningún test debe requerir CRM/PostgreSQL/Twenty/Jira/OpenCode/Claude real.
- **Riesgo principal:** tocar prompts y validadores a la vez puede romper matrices legacy; por eso cada regla nueva debe tener default compatible y tests de “legacy sigue pasando”.

---

## 6. Criterios de cierre globales

1. `npm test -- --runInBand` verde (suites actuales + nuevas).
2. `npm run test:integration` verde (actualizar 140/140 si cambia texto de recetas/prompts).
3. `node --check` en todos los archivos tocados.
4. En proyecto temporal: `harness regenerate-agents` y `regenerate-agents --check` limpios; `harness doctor` sin errores si se tocó scaffold.
5. Ninguna cadena específica de CRM/stack/plataforma agregada al core (`grep` de control en `src/`).
6. Revisión de flujo:
   - discovery con B diferido → no R ni tests obligatorios;
   - tasks con owner ajeno → no checklist de programador;
   - path de otro ticket → rechazo temprano;
   - gate evidence vacío/binario → fallo temprano con acción;
   - doc_review resuelto → checkpoint desaparece y no queda impact viejo;
   - editar `arch_diff`/notas → no re-review;
   - `probeSuspectCommands` no contradice resultado final;
   - timeline/status muestra limitación explícita si no hay lifecycle externo.
