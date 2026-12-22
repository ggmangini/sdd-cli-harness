# Reporte de validación — cambios del CLI (H1–H12)

**Proyecto:** `harness-sdd-cli`  
**Versión observada:** 1.50.0 (árbol de trabajo, sin commit ni bump)  
**Validación:** 91 suites / 605 tests unitarios; 143/143 de integración  
**Alcance:** cambios del CLI para los hallazgos H1–H12 del reporte de defectos.  
**Fuera de alcance:** contenido del proyecto que usó el CLI, políticas de negocio del CRM y configuración particular de un proyecto.

---

## 1. Resultado por hallazgo

| # | Estado | Cambio en el CLI |
|---|---|---|
| H1 | Cerrado por simplificación | Se eliminó el parser de `arch_diff.md`; un archivo multi-sección ya no se interpreta ni se trunca. |
| H2 | Cerrado por simplificación | Ya no hay `Add` posicional que appendear: el arquitecto edita `docs/architecture.md` directamente. |
| H3 | Cerrado por simplificación | Ya no hay creación silenciosa de `##` al EOF: no hay parser que cree secciones. |
| H4 | Implementado | El review guarda `scope_hash` sobre el contenido revisado. |
| H5 | Implementado (matrix checks) | `--resume` reutiliza matrix checks verdes con el mismo input. |
| H6 | Implementado | `mutates`/`requires_clean`, cleanup obligatorio y guard de señal. |
| H7 | Implementado (comando idéntico) | Dedupe por comando exacto en matrix checks y Playwright precargado. |
| H8 | Implementado | Error con `--test-command` y `HARNESS_TICKET` exportado. |
| H9 | Implementado | ADF con párrafos; `context.md` completo; sin truncado a 1000. |
| H10 | Implementado (comando) | `command.end` con `aborted` ante SIGINT/SIGTERM. |
| H11 | Implementado (payload) | `HARNESS_PENDING_CHECKPOINT` con motivo/decisión/artefacto. |
| H12 | Implementado | Regla positiva en handoff + mensaje accionable; sin comando nuevo. |

---

## 2. Detalle de cada cambio

### H1–H3 — Arch diff simplificado

**Antes:** el arquitecto escribía `arch_diff.md` con `Section Affected / Remove / Add` y el CLI lo aplicaba. Ese parser tomaba la primera sección, appendeba al final y creaba headings al EOF.

**Ahora:**

- el arquitecto edita `docs/architecture.md` directamente en la branch del ticket;
- `arch_diff.md` es racional + work item, no un parche;
- `harness start --arch A` verifica que `docs/architecture.md` haya cambiado, valida conflict markers y commitea;
- si no cambió, falla claro;
- se eliminaron `applyDiffToArchitecture`, `applyArchDiff`, `isDiffAlreadyApplied` y sus tests.

**Validar:** un `arch_diff.md` multi-sección no altera el documento; `--arch A` sin cambios falla; con cambios commitea el archivo real.

### H4 — Review scope hash

- Nuevo `src/qa/reviewScope.js`.
- `scope_hash` cubre:
  - contrato de `impl.json` sin `artifacts`;
  - contenido de cada `files_modified`;
  - `specs/requirements.md`, `design.md`, `tasks.md`;
  - `qa_matrix.json`;
  - `docs/architecture.md`.
- Un doc fuera de scope no invalida; un cambio de contenido dentro del scope sí.
- Fallback para reviews viejos: `impl_hash`/mtime.

**Validar:** `tests/commands/reviewInvalidation.test.js`.

### H5 — `--resume` para matrix checks

- Flag `--resume` en `approve` y `run`.
- Ledger en `state.json → gates.tests.executions`.
- Si el `input_hash` coincide y el check pasó, se reutiliza.
- Un cambio de código/specs/matriz/arquitectura cambia el hash.
- No hay caché automático: solo con el flag.

**Validar:** `tests/qa/matrixChecks.test.js` (skip/ledger) y una corrida real con `approve tests --resume`.

### H6 — Contrato de efectos

- Nuevos campos `mutates` y `requires_clean` en checks/tests.
- Gate 1 rechaza `mutates`/`requires_clean` sin `cleanup` ejecutable.
- Runner:
  - ejecuta cleanup antes si `requires_clean`;
  - ejecuta cleanup después, incluso ante fallo;
  - cleanup de test una vez, no por entry;
  - guard SIGINT/SIGTERM para cleanups declarados.

**Validar:** `tests/qa/artifactValidator.test.js`, `tests/qa/matrixChecks.test.js`.

### H7 — Deduplicación

- Matrix checks con mismo comando + mismo `expected` se ejecutan una vez.
- El segundo queda `reused: true`.
- Playwright precarga su comando exacto para que un matrix check idéntico no duplique.
- No se fusionan comandos semánticamente parecidos.

**Validar:** `tests/qa/matrixChecks.test.js`.

### H8 — `test_command` y `HARNESS_TICKET`

- El error de `test_command` sugiere `--test-command` y `qa.test_command` con `${TICKET}`.
- `HARNESS_TICKET` se exporta a test_command, matrix checks y cleanups.
- No se auto-scopea el framework de tests.

**Validar:** `tests/qa/shell.test.js`; una matriz con comando que lea `HARNESS_TICKET`.

### H9 — ADF completo

- Nuevo `src/jira/adf.js`.
- Conserva párrafos (`\n\n`), hard breaks y listas.
- `context.md` guarda la descripción completa.
- `current.md` ya no colapsa espacios ni corta a 1000.
- Sin comando nuevo.

**Validar:** `tests/jira/adf.test.js`; revisar `progress/<ticket>/context.md`.

### H10 — Timeline ante abortos

- `trackCommand` intercepta SIGINT/SIGTERM.
- Escribe `command.end` con `outcome: aborted` y sale 130/143.
- Agente spawneado: duración real.
- Agente externo: span observado; no se inventa CPU.

**Validar:** `tests/runtime/ticketTimeline.test.js`; inspeccionar `timeline.jsonl` tras interrumpir.

### H11 — Checkpoints estructurados

- `HARNESS_PENDING_CHECKPOINT { reason, decision, artifact, ticketId, exit: 2 }`.
- Motivos:
  - `qa_matrix_required`
  - `implementation_required`
  - `review_pending`
  - `review_pending_after_fix`
  - `ticket_proposals_pending`
  - `arch_work_item_pending`
- Checkpoints humanos siguen con `HARNESS_HUMAN_CHECKPOINT` y exit 3.
- No TTY sigue saliendo con checkpoint, sin esperar input.

**Validar:** `tests/cli/prompt.test.js`.

### H12 — Handoff y validador

- `SESSION_BEHAVIOR` incluye la regla positiva de `design.md`:
  - solo archivos en scope;
  - omitir fuera de alcance;
  - no escribir “no tocar”/“fuera de alcance”;
  - exclusión pendiente → open question.
- El error del validador indica la reforma esperada.
- Sin comando nuevo.

**Validar:** `tests/scaffold/prompts.test.js`, `tests/qa/artifactValidator.test.js`.

---

## 3. Cómo validar el CLI

```bash
npm test -- --runInBand
npm run test:integration
```

Tests específicos:

```bash
npm test -- --runInBand \
  tests/architecture/detector.test.js \
  tests/commands/reviewInvalidation.test.js \
  tests/qa/matrixChecks.test.js \
  tests/qa/shell.test.js \
  tests/jira/adf.test.js \
  tests/runtime/ticketTimeline.test.js \
  tests/cli/prompt.test.js \
  tests/scaffold/prompts.test.js \
  tests/qa/artifactValidator.test.js
```

En un proyecto de prueba:

```bash
harness regenerate-agents
harness regenerate-agents --check
harness doctor
```

Y para el flujo de arquitectura:

```bash
# el arquitecto edita docs/architecture.md y escribe arch_diff.md
harness start <TICKET> --arch A
```

---

## 4. Archivos principales

- `src/architecture/detector.js` — parser de arch diff eliminado.
- `src/commands/start.js` — commit directo de `docs/architecture.md`.
- `src/qa/reviewScope.js` — scope hash del review.
- `src/qa/matrixChecks.js` — resume, dedupe, `mutates`/`requires_clean`, cleanup y guard.
- `src/qa/shell.js` — env para `HARNESS_TICKET`.
- `src/jira/adf.js` — extractor ADF con párrafos.
- `src/runtime/ticketTimeline.js` — `command.end` abortado.
- `src/cli/prompt.js` — `HARNESS_PENDING_CHECKPOINT`.
- `src/state/progress.js` — regla de `design.md` en el handoff.
- `src/qa/artifactValidator.js` — validación de efectos y mensaje de `design`.
- `src/config/schema.js` — campos de matriz.
- `DOCS.md`, `CHANGELOG.md` — documentación actualizada.

---

## 5. Límites y decisiones

- **H5:** `--resume` cubre matrix checks. Playwright y `test_command` no se cachean para evitar falsos verdes por estado de entorno.
- **H7:** dedupe por comando idéntico; la equivalencia semántica requiere un `executed_by` declarado (no implementado).
- **H10:** un agente externo se mide por span observado; el CLI no puede medir CPU de un proceso que no lanzó.
- **H11:** `exit 2` se conserva por compatibilidad; la distinción está en el payload estructurado.
- **H6:** el guard de señal cubre cleanups declarados; no garantiza procesos hijos que ignoren SIGTERM.

---

## 6. Estado

- **91 suites, 605 tests, 0 fallos.**
- **Integración: 143/143.**
- Sin commit ni bump de versión.
- Los tests del parser de arch diff fueron eliminados junto con el mecanismo; por eso el total baja respecto de la build anterior.

---

## 7. Rediseño post-reporte — `setup` y capacidades (v1.51.0)

Esta sección documenta el trabajo posterior al reporte H1–H12. **No reabre
H1–H12**; los conserva y agrega el contrato de configuración post-init.

### 7.1 Qué se conservó

- H1–H12 completos (arch diff directo, review scope, `--resume`, `mutates`,
  dedupe, `HARNESS_TICKET`, ADF, timeline abortado, checkpoints, handoff).
- Jira obligatorio en `init`; GitHub/deploy/n8n opcionales.
- `setup --check` con plan en `.harness/setup/plan.json`.
- Sin comandos nuevos.

### 7.2 Qué cambió

- `harness setup` es el asistente post-init: completa y modifica frontera,
  Jira, GitHub, deploy y n8n, incluidos secretos. Escribe cada valor en su capa.
- `plan.json` separa `observations` / `proposal` / `decisions`:
  - `--check` reescribe las dos primeras y **preserva** decisiones;
  - `--apply` consume las decisiones aceptadas y rechaza planes obsoletos;
  - nunca contiene secretos.
- `base_branch`: `origin/HEAD` ya no pisa una base declarada. Vacío → se
  adopta; distinto → conflicto que decide el humano.
- `project.merge_policy`: `pr` exige GitHub y nunca cae a merge local; `local`
  no abre PR; ausente mantiene la conducta histórica con aviso.
- Capas: `harness.config.json` (shared) / `harness.config.local.json` (máquina)
  / `mcp.config.json` (secretos). `deploy-config` escribe local por defecto y
  `--shared` es explícito.
- `doctor` muestra tablero de capacidades; no escribe.
- `.harness/tooling.json` queda explícito en `.gitignore`.

### 7.3 Archivos

- `src/setup/observations.js` — hechos, hashes, staleness.
- `src/setup/proposal.js` — propuesta y decisiones, `setupDrift`.
- `src/setup/plan.js` — plan, ownership de decisiones, staleness.
- `src/setup/apply.js` — aplicación atómica (config, gitignore, índice, manifest).
- `src/setup/capabilities.js` — readiness de Jira/GitHub/deploy/n8n.
- `src/setup/files.js` — lectura/escritura JSON, backups, guard de trackeo.
- `src/git/mergePolicy.js` — `pr | local | auto`.
- `src/commands/setup.js` — orquestador de los tres modos.
- `src/commands/deploy-config.js` — local por defecto, `--shared`.
- `src/commands/doctor.js` — tablero y hints sin reescritura.
- `src/commands/approve.js` — enforcement de `merge_policy`.
- `src/commands/start.js` — validación de base y aviso de remoto.
- `src/config/schema.js` — `merge_policy`, defaults de `resources`/`graphify`.
- `src/config/loader.js` — `saveLocalConfig`/`loadLocalConfig`.

### 7.4 Validación

- **94 suites, 626 tests, 0 fallos.**
- **Integración: 143/143.**
- Fixture real: `--check` → `--apply` → segunda corrida idempotente.
- Conflicto `base_branch=develop` vs `origin/HEAD=main`:
  `--check` exit 1; `--apply` sin decisión exit 1; con decisión en
  `plan.json` aplica `main`.
- Plan obsoleto por config editada fuera del plan: `--apply` rechaza.
- `doctor` muestra capacidades y no escribe.
- Versión: **1.51.0**. Sin commit (el workspace no tiene `.git`).

---

## 8. Capa de agentes, instrumentos y Graphify (v1.52.0)

Implementación de los hallazgos del reporte de agentes/prompts y del falso
estado de Graphify.

### 8.1 Defectos con dueño

- `progress/<ticket>/defects.json` registra `kind`, `owner`, comando/artefacto,
  evidencia y `next_action`.
- `check_defect` / `instrument_suspect` → QA.
- `product_failed` → implementer.
- `artifact_invalid` → rol que produjo el artefacto.
- `environment_blocked` / `not_run` → humano.
- `retryLoop` y `validateAgentOutput` escriben el defecto; `doctor` muestra los
  abiertos.

### 8.2 Instrumento vs producto

- `harness qa-validate` acepta `--pre-implementation` y autodetecta la ausencia
  de `impl.json`.
- Antes de implementar, un check ≠ 0 es `instrument_suspect`, no
  `product_pending`.
- `qa_validation.json` guarda `pre_implementation`, `instrument_suspect` e
  `issues`.
- Gate 2 lee esos comandos y los trata como `check_defect`: no lanza un agente
  de producto por un instrumento roto.

### 8.3 Validación de artefactos y review

- `artifact_invalid` se registra con el error exacto y el rol dueño.
- `review.json` guarda `reviewed_scope[]`.
- `object` (`product|process|contract|tooling`) e `impact`
  (`blocks_verdict|conditions_interpretation|informational`) en findings.
- `limitations[]` separado de `findings[]`.
- `open_questions[]` con `impact` y `owner` en discovery/impl/QA/review.
- Discovery declara `context.status/sources/missing/graphify`.

### 8.4 Graphify con estados reales

- Health compuesto: Chroma + Ollama + modelo + colección.
- Estados: `ready|empty|partial|degraded|unavailable|disabled|not_indexed`.
- `status` ya no declara “activo” con solo un heartbeat.
- `buildGraphifyContextResult` distingue empty de degraded/unavailable;
  `formatResults` propaga el error en vez de devolver [].
- Reintentos solo para errores transitorios; colección/modelo faltante no se
  reintenta.
- `graphify_context.md` incluye el estado; `graphify_context.status.json`
  guarda intentos/errores.
- `graphify-query` sale 1 si la consulta no se pudo ejecutar y soporta
  `--json`.

### 8.5 Validación

- **97 suites, 636 tests, 0 fallos.**
- **Integración: 143/143.**
- Fixture real: `status` muestra `disabled` o `degraded` según corresponda;
  `graphify-query` distingue `empty` de `partial/degraded`; una colección
  faltante no se reporta como “sin contexto”.
- Versión: **1.52.0**. Sin commit (el workspace no tiene `.git`).

---

## 9. Presupuesto de contexto Graphify (v1.53.0)

Implementación del presupuesto acordado: 15 %–20 % de la ventana, fallback a
250 000 tokens, sin truncar ítems y con diferido a archivo.

### 9.1 Configuración

```json
"graphify": {
  "context": {
    "context_window_tokens": 250000,
    "max_context_fraction": 0.15,
    "max_items": 12,
    "order": [2, 3, 4],
    "defer_dir": ".harness/graphify"
  }
}
```

- Default: 250 000 × 0.15 = **37 500 tokens / 150 000 chars**.
- `max_context_fraction` acepta 0.15–0.20.
- `max_tokens`/`max_chars` explícitos mandan.
- `levels.<n>.max_items` es opcional.

### 9.2 Artefactos completos

- Los chunks se agrupan por `base_id` / `file` / `name+version`.
- Se recuperan **todos** los chunks del artefacto con `getChunksByBaseId`.
- Una decisión que empieza a mitad de frase ya no se inyecta así.
- El artefacto completo se formatea sin `slice` ni `break` silencioso.

### 9.3 Diferido

- Lo que no entra completo se escribe en
  `.harness/graphify/<ticket>/level-<n>/<id>.md`.
- `graphify_context.md` incluye el índice de diferidos con path.
- `graphify_context.status.json` guarda `budget`, `included`, `deferred`,
  `totals` y `errors`.
- Los roles sin shell leen los diferidos con `Read`.

### 9.4 Validación

- **99 suites, 648 tests, 0 fallos.**
- **Integración: 143/143.**
- Fixture real con presupuesto chico: 1 ítem inline completo, 4 diferidos
  completos; las decisiones reconstruidas pasaron de ~6k a ~18k/22k chars
  completos, sin corte.
- Versión: **1.53.0**. Sin commit (el workspace no tiene `.git`).

---

## 10. Hallazgos del reporte de instrumentos/specs/git (v1.54.0)

Implementación de los hallazgos 2–10 y anexos de prompts.

- **#2 placeholder:** `TODO/TBD` dentro de strings/regex no se marca; un `TODO`
  desnudo o un no-op sigue bloqueando.
- **#3 generador vs gate:** las open questions generadas llevan `[generated]`;
  el gate las ignora y las tasks generadas no exigen traza R.
- **#4 DA:** se resuelven contra `docs/architecture.md`; se omiten DA
  inexistentes, descartadas o superseded.
- **#5 branch:** validación de `merge-base`, commits detrás de la base y
  `project.required_paths`; mensaje real de `created` vs `checkout`.
- **#6 `--resume`:** fingerprint por TC/check (definición, inputs declarados,
  secciones R, tasks y DA). Un cambio en R2 no re-ejecuta el TC de R1; un doc no
  declarado no invalida nada; el ledger guarda hash por check.
- **#7 merge:** solo evidencia estructural (branch ancestro/base, PR). Una
  mención en commit ajeno no marca mergeado; si no está mergeado, sigue
  branch/PR. `PR #?` eliminado.
- **#8 core:** ruta canónica `progress/<T>/core/**/*.core.md` para cualquier
  categoría; aviso solo si hay `.core.md` fuera de `core/`.
- **#9 status:** `state.json` es autoritativo; warning si `feature_list` difiere.
- **#10 review:** sin `scope_hash`/`impl_hash` no es vigente; se invalida una vez
  y se estampa. No se usa mtime.
- **Prompts:** checks verifican estado/exit code, no texto localizado; no usan
  paths/env del host sin declarar; scope exacto; arquitecto re-promueve core;
  discovery inventaría `references_checked`.

Validación: **100 suites, 655 tests, 0 fallos; integración 143/143.**
Versión: **1.54.0**. Sin commit (el workspace no tiene `.git`).

