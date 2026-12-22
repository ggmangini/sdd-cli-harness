# Plan de correcciones — Dossier CRM (CLI agnóstico)

**Base:** `harness-sdd-cli` 1.55.1, árbol de trabajo posterior a Ola 6A.
**Alcance:** solo el CLI. No se toca contenido del proyecto CRM, su matriz, sus specs ni sus documentos.
**Estado:** plan de ejecución. **Ejecución:** WP0–WP19 implementados (2026-12-07); tests 954/954 e integración 143/143. Este documento no contiene código.
**Objetivo:** corregir los 18 hallazgos del dossier sin agregar comandos de sesión, sin validaciones de apariencia en el merge y sin re-ejecutar tests que no cambiaron.

---

## 0. Reglas de diseño

1. **El CLI es agnóstico del proyecto.** No puede depender de cómo esté escrita la matriz, del stack ni de nombres de archivos del CRM.
2. **El merge es mecánico.** Si review y QA/Gate 2 pasaron, el merge solo mergea: PR/squash, tag, Jira, bookkeeping. No lee `defects.json`, no re-ejecuta tests y no agrega aceptaciones.
3. **Los gates son los únicos que bloquean por calidad/aceptación.** Gate 1 (docs/matriz), Gate 2 (tests) y Gate 3 (review/merge facts) tienen responsabilidades separadas.
4. **No se agregan comandos de sesión.** Se elimina `/harness-qa-validate`. Los cambios nuevos son flags de comandos de terminal existentes o comportamiento interno.
5. **No se reescribe la matriz del proyecto.** `regenerate-agents` regenera tooling; no toca `qa_matrix.json`.
6. **No se pierden checks estáticos útiles.** Los checks de seguridad/invariantes siguen siendo aceptación válida.
7. **Compatibilidad primero.** Entradas viejas del ledger, matrices legacy y aprobaciones existentes deben seguir funcionando.
8. **Un test se ejecuta una vez por intento.** La suite es un vehículo de ejecución del TC, no una segunda capa de validación.

---

## 1. Decisiones cerradas

| Tema | Decisión |
|---|---|
| CLI-01 | Cerrado en el árbol actual; no requiere cambio de código. Se puede agregar una prueba de regresión pura. |
| CLI-02 | Reuso/refactor es **review-only**. Se elimina `validateImplReuse` y se alinean prompts/documentación para que el reviewer no bloquee por contabilidad. Se conservan `reused/new_symbols/refactors` en el schema como contexto. |
| CLI-03 | El sondeo de `programador` en `approve docs` no registra defecto. El path del defecto usa `getOutputPath` (`impl.json`), no `programador.json`. |
| CLI-04 | Un TC se ejecuta una vez por intento. La suite no se repite en cada retry. Los checks `-g` no se re-ejecutan si la suite ya cubrió el mismo test. |
| CLI-05 | `qa-validate` sigue siendo broker (ejecuta por defecto), pero reutiliza resultados certificados. Se agrega `--full/--force` para forzar. |
| CLI-06 | `code_hash` es contenido de código, **no** la matriz completa. El `input_hash` sigue siendo por test. `artifact` se deriva a inputs. `live-*`/`mutates` sin inputs hashables no se reutilizan. |
| CLI-07 | Lectura y escritura de Graphify deben usar la misma colección activa (`resolveCollections`), no la legacy sin `__genN`. |
| CLI-08 | Discovery/reviewer necesitan capability de escritura de su artefacto. QA usa el broker `qa-validate`; no corre la suite directa por diseño. |
| CLI-09 | Diagnóstico de token: distinguir ausente/expirado/401 y mejorar el mensaje. Validación proactiva de JWT `exp` solo si el token es JWT; no bloquea tokens opacos. |
| CLI-10 | El lock verifica PID vivo y clasifica el bloqueo como `environment_blocked`/`human`, no como `product_failed`. |
| CLI-11 | El problema es el canal, no el timeout. En modo agente se emite checkpoint y se sale 3; no se llama a `inquirer`. El timeout queda como red de seguridad para pseudo-TTY. |
| CLI-12 | No hay proceso de cierre ni aceptación en merge. Se corrige generación, clasificación y resolución de defectos en Gate 1/Gate 2. `doctor`/`status` pueden mostrarlos. |
| CLI-13 | Cobertura conductual: `basis` + `static_reason`; los estáticos de seguridad/invariantes se conservan. Solo bloquea cobertura conductual estática sin justificación. |
| CLI-14 | `doctor` valida `agents.capabilities`, `project.doc_maintenance`, documentos sin contrato y ausencia de `harness.config.json`. |
| CLI-15 | El mantenimiento documental se puede extender con contratos de proyecto; `doctor` avisa de docs fuera de contrato. La lectura ya es extensible por `context_docs*`. |
| CLI-16 | No hay doble ejecución de quality. Si se quiere observabilidad, agregar `gate_run_id`; no es un gate. |
| CLI-17 | El deny con `//` se corrige en `rawTestDenyPatterns`; `regenerate-agents` actualiza los wrappers generados, no la matriz. |
| CLI-18 | El merge muestra resultados autoritativos del ledger; `tests_run` solo se muestra como “declarado”, no como resultado del gate. No bloquea. |
| Comandos de sesión | Se elimina `/harness-qa-validate`. No se agregan comandos de sesión. |
| Merge | No lee defectos, no calcula severidad, no acepta defectos, no re-ejecuta tests. |

---

## 2. Estado por hallazgo

| ID | Estado | Work package |
|---|---|---|
| CLI-01 | Cerrado; regresión opcional | WP0 |
| CLI-02 | Corregir dead code + prompts | WP1 |
| CLI-03 | Corregir defecto falso y path | WP2 |
| CLI-04 | Planificador de ejecución | WP4 |
| CLI-05 | Reuso en `qa-validate` | WP5 |
| CLI-06 | `code_hash` + inputs derivados | WP3 |
| CLI-07 | Graphify: colección activa | WP8 |
| CLI-08 | Capabilities de escritura | WP9 |
| CLI-09 | Diagnóstico de token | WP14 (opcional) |
| CLI-10 | Lock con PID y clasificación | WP2 |
| CLI-11 | Canal/checkpoint + quitar `/harness-qa-validate` | WP0/WP6 |
| CLI-12 | Ciclo de vida de defectos, sin merge | WP2 |
| CLI-13 | Cobertura conductual | WP7 |
| CLI-14 | `doctor` | WP10 |
| CLI-15 | Contratos documentales | WP11 |
| CLI-16 | Sin duplicado; `gate_run_id` opcional | WP15 (opcional) |
| CLI-17 | Deny sin `//` | WP12 |
| CLI-18 | Resumen de merge desde ledger | WP13 |

---

## 3. Arquitectura de la solución

### 3.1 Identidad de reuso y cambios de matriz

El reuso es **por test**, no por matriz completa.

- `input_hash` por test incluye:
  - definición (`name`, `description`, `steps`, `expected`, `check/checks`, `cleanup`, `mutates`, `requires_clean`),
  - inputs declarados (`inputs.files/env`),
  - contrato (`covers`, requirements/design/tasks/decisions).
  - Ya existe en `src/qa/checkInputHash.js` (`buildTestFingerprints`).
- `code_hash` nuevo incluye **solo** el contenido de `impl.files_modified` (y la lista de paths). No incluye `qa_matrix.json`, specs ni `tests_run`.
- Reuso por test:
  - test con `inputs`: manda `input_hash`.
  - test sin `inputs`: manda `input_hash` + `code_hash`.
- Cambiar un check, un `expected`, un `covers` o el contrato de un test invalida **solo ese test**.
- Cambiar un requisito compartido invalida los tests cuyo contrato referencia ese R.
- Cambiar solo `tests_run` no invalida nada.
- `--full` fuerza todos.
- La re-aprobación de la matriz (hash de aprobación) no borra el ledger ni obliga a re-ejecutar.

**Regla:** `qa_matrix.json` no entra en `code_hash`. Si entrara, cualquier corrección de matriz forzaría todos los tests.

### 3.2 Ejecución: TC, checks y suite

- `automated_tests[]` es el TC; `checks[]` son sus aserciones.
- Un TC con N checks ejecuta N checks una vez; pasa solo si todos pasan.
- N TCs con el mismo check puro: se deduplica por comando exacto; se ejecuta una vez y el resultado se comparte.
- Checks mutantes/live: no se deduplican a ciegas; se ejecutan por TC o se declaran como check compartido.
- Suite Playwright: se ejecuta una vez; cada TC se mapea por nombre/`-g` a su resultado.
- Suite + checks extra: suite una vez + extras una vez.
- El detalle de fallo sale de la primera ejecución que falló; no se relanza solo para obtener detalle.
- Retry: solo lo fallido; no se repite la suite completa.

### 3.3 Defectos

- Se generan en Gate 1/Gate 2, no en merge.
- Se clasifican:
  - `product_failed` solo por fallo real de test.
  - `check_defect` por contrato de check inválido.
  - `artifact_invalid` por artefacto requerido ausente/inválido.
  - `environment_blocked`/`not_run` para entorno/precondición.
- Se resuelven al pasar el gate que los provocó.
- `doctor`/`status` los muestran.
- El merge no los lee.
- Las observaciones que no son defectos van a `review.limitations`, `doctor` warnings u `open_questions`; no a `defects.json`.

### 3.4 Prompts y checkpoints

- El CLI no lanza la UI de OpenCode.
- En modo agente (`isAgentLed()`: `HARNESS_AGENT_RUN`, `CLAUDECODE`, `HARNESS_NO_SPAWN`) emite `HARNESS_HUMAN_CHECKPOINT` y sale 3.
- El leader abre `question` y re-corre con la flag.
- En terminal real (`stdin.isTTY && stdout.isTTY`, sin marcadores) usa `inquirer`.
- Timeout solo para pseudo-TTY; default 120 s; override de test/CI clampeado; no autoaprendido ni configurado por agentes.

### 3.5 Comandos de sesión

- Se elimina `buildHarnessQaValidateCommand` y su entrada en `getSessionCommands`.
- `/harness-tests` usa el comando de terminal `harness qa-validate` o confía en la validación interna de Gate 1/Gate 2.
- `regenerate-agents` debe borrar comandos generados obsoletos, solo si coinciden con el contenido generado anterior.
- No se agregan comandos de sesión.

---

## 4. Work packages

### WP0 — Higiene de comandos de sesión y regresión CLI-01

**Objetivo:** quitar `/harness-qa-validate`, evitar comandos huérfanos y blindar CLI-01.

**Cambios:**
- Borrar `buildHarnessQaValidateCommand` de `src/scaffold/sessionCommands.js`.
- Quitar `harness-qa-validate` de `getSessionCommands()`.
- En `/harness-tests`, reemplazar la referencia a `/harness-qa-validate` por `harness qa-validate` (terminal) o por la validación interna de Gate 1/Gate 2.
- En `agentRoles.js` (leader), cambiar `\`/harness-qa-validate\`` por `\`harness qa-validate\``.
- Actualizar `tests/integration_v1.js` y `tests/scaffold/prompts.test.js`.
- Agregar limpieza de comandos generados obsoletos:
  - manifest de comandos de sesión o cleanup explícito en `generateSessionCommands`.
  - borrar solo si el archivo coincide con el contenido generado anterior.
  - `toolingNeedsRefresh` detecta extras; `regenerate-agents --check` los reporta.
- CLI-01: agregar test de regresión puro para `resolveMatrixApproval` (`valid`, `changed`, `missing`) y, si se quiere, un helper puro `approvalChanges()` usado por `approveDocs`/`approveTests`.

**Archivos:** `src/scaffold/sessionCommands.js`, `src/scaffold/generator.js`, `src/scaffold/toolingLifecycle.js`, `src/commands/regenerate-agents.js`, `src/scaffold/agentRoles.js`, `src/jira/reconcile.js`, tests.

**Aceptación:**
- `getSessionCommands()` no contiene `harness-qa-validate`.
- `regenerate-agents` elimina el comando viejo en proyectos existentes.
- `regenerate-agents --check` falla si queda un comando generado obsoleto.
- Los tests de re-aprobación pasan.

**Riesgos:** no borrar comandos personalizados por el humano. Solo los que coinciden con el generado anterior.

---

### WP1 — CLI-02: dead code y contrato review-only

**Objetivo:** eliminar el validador muerto y evitar que el comportamiento reaparezca en el reviewer.

**Cambios:**
- Borrar `validateImplReuse` de `src/qa/reuseContract.js`.
- Borrar sus tests de `tests/qa/reuseContract.test.js` (los casos de `impl`).
- Mantener `validateReuseAssessment` y sus tests.
- En `agentRoles.js` (reviewer):
  - “Falta `impl.reused`” deja de ser blocking automático.
  - Solo es blocking si se demuestra un defecto funcional: duplicación con comportamiento divergente, call site roto, símbolo existente no usado que cambia contrato.
  - En caso contrario: `risk` con `object: process|contract`.
- En `agentRoles.js` (diseño): quitar `new` de `reuse[]`; usar `new_code[]`.
- Documentar en `DOCS.md`/`AUDIT-GATE2.md`: reuso/refactor es review-only; el merge no valida contabilidad.
- Mantener `reused/new_symbols/refactors` en `ImplOutputSchema`.

**Archivos:** `src/qa/reuseContract.js`, `src/scaffold/agentRoles.js`, `src/config/schema.js`, `DOCS.md`, tests.

**Aceptación:**
- No hay imports de `validateImplReuse` en producción.
- El prompt del reviewer dice `risk`, no blocking automático.
- El prompt de diseño no ofrece `new` en `reuse[]`.
- `validateReuseAssessment` sigue funcionando.

---

### WP2 — CLI-03/10/12: defectos y locks, sin merge

**Estado:** implementado.

**Objetivo:** corregir generación, clasificación y resolución; el merge no participa.

**Cambios:**
- `validateAgentOutput(role, featureId, retryCount, cwd, { recordDefect = true })`.
- `approveDocs` usa `recordDefect: false` en los sondeos de `programador`.
- El `artifact` del defecto usa `getOutputPath(role, featureId, cwd)`.
- `ResourceLockedError` con `kind: 'environment_blocked'`, `owner: 'human'`, `lockPath`, `pid`, `ageMs`.
- `resourceLock` verifica PID vivo (`process.kill(pid, 0)`); si no existe, elimina el lock.
- `retryLoop` respeta `err.kind` y no clasifica locks como `product_failed`.
- Resolución por corrida:
  - `runStartedAt` al inicio del gate.
  - al terminar verde: resolver defectos abiertos anteriores a `runStartedAt` que no se re-observaron.
  - Gate 1, Gate 2 y Gate 3 (review) resuelven lo suyo.
- No agregar severidad, `blocks_close`, `--accept-open-defects` ni lectura de defectos en `approveMerge`.
- `doctor`/`status` siguen mostrando abiertos.

**Archivos:** `src/qa/resourceLock.js`, `src/gates/retryLoop.js`, `src/gates/checkpoint.js`, `src/state/defects.js`, `src/commands/approve.js`, `src/commands/doctor.js`, tests.

**Aceptación:**
- `approve docs` con `impl.json` ausente no crea `artifact_invalid`.
- Lock ocupado → `environment_blocked`/`human`.
- Gate 2 verde resuelve los `product_failed` de tests que pasaron.
- Defecto re-observado sigue abierto.
- `approveMerge` no importa ni lee `defects.json`.
- No hay flag nueva de aceptación.

---

### WP3 — CLI-06: identidad de código y inputs

**Estado:** implementado.

**Objetivo:** reutilizar sin `inputs` cuando el código no cambió, sin falsos verdes.

**Cambios:**
- Nuevo `code_hash`:
  - contenido de `impl.files_modified` (ordenado, `missing` si no existe),
  - lista de paths de `files_modified`.
  - **No** incluye `qa_matrix.json`, specs, `tests_run`, `reused`, `new_symbols`, `refactors`.
- `normalizeExecution` agrega `code_hash`.
- `executionReusable` acepta `codeHash` y exige coincidencia.
- `impl_hash` se mantiene como contrato para compatibilidad, pero no se usa para reuso si incluye `tests_run`.
- `resolveTestInputs(test, { impl })`:
  1. `test.inputs` explícito.
  2. `test.artifact` con tokens que parecen ruta → globs; directorios → `dir/**`.
  3. fallback a todos los `files_modified`.
- `checkInputHash` usa `resolveTestInputs`.
- Reuso:
  - static: `input_hash` + `code_hash`.
  - live/mutates/requires_clean sin inputs hashables/precondition: no reutilizar.
  - live/mutates con inputs hashables + precondition verificable: puede reutilizar.
  - `inputs.services` solo (nombres) no alcanza para probar estado.
- `qa-validate` y Gate 2 usan el mismo resolver.

**Archivos:** `src/qa/checkInputHash.js`, `src/qa/executionLedger.js`, `src/qa/qaValidation.js`, `src/commands/approve.js`, `src/qa/impact.js` (exportar helpers), tests.

**Aceptación:**
- Matriz con `artifact` y sin `inputs`: segunda corrida con código sin cambios reutiliza.
- Cambiar un check de un test: solo ese test se re-ejecuta.
- Cambiar solo `tests_run`: no se re-ejecuta.
- Cambiar un archivo de `files_modified`: no reutiliza.
- `live-*`/`mutates` sin estado hashable: se ejecutan siempre.

---

### WP4 — CLI-04: planificador de ejecución y retry

**Estado:** implementado (endurecido en Fase 1).

**Fase 1:** `buildExecutionPlan` construye pasos `SuiteRun`/`CheckRun`/`Derived`, deduplica por `CheckId` y Gate 2 consume evidencia del mismo `gate_run_id`; `runMatrixChecks` obedece el plan y no decide por su cuenta.

**Objetivo:** no ejecutar el mismo test dos veces ni repetir la suite en cada retry.

**Cambios:**
- Nuevo `src/qa/executionPlan.js`:
  - `parseRunnerCommand(command)` para Playwright (`npx playwright test <target> [-g|--grep <pattern>]`).
  - `suiteCoverage(suiteResults, checks)`.
  - `planCheckExecution({ test, entry, suiteResults, preexecuted, skipNames })`.
- Persistir `preexecuted`, `suiteResults`, `suiteRan`, `suiteAttempts` fuera del callback de `retryLoop`.
- Suite solo en intento 1 (o `--full`); en retries no se repite.
- Antes de ejecutar un check:
  - `test_result` → comportamiento actual.
  - runner reconocido + suite cubre el test → reutilizar resultado (passed/failed) sin ejecutar.
  - runner desconocido → ejecutar.
- Un TC con N checks: N checks una vez; TC pasa si todos pasan.
- N TCs con el mismo check puro: dedupe por comando exacto; cachear passed y failed.
- Checks mutantes/live: no dedupe a ciegas.
- Detalle de fallo: primera ejecución que falló; no relanzar solo por detalle.
- Ledger: marcar `reused_from: 'suite'`, `suite_run_id`; no contar como ejecución real.

**Archivos:** `src/qa/executionPlan.js` (nuevo), `src/qa/matrixChecks.js`, `src/qa/playwright.js`, `src/commands/approve.js`, `src/qa/executionLedger.js`, tests.

**Aceptación:**
- Suite + checks `-g`: cada test subyacente se ejecuta una vez.
- Retry con 1 fallo: no se repite la suite; solo el check fallido.
- Suite con test fallido: el check queda failed sin relanzar; retry solo failed.
- Runner desconocido: sin dedupe falso.
- `execution.jsonl` sin duplicados reales por `test`/`attempt`.

---

### WP5 — CLI-05: reuso en `qa-validate`

**Estado:** implementado (endurecido en Fase 1).

**Fase 1:** `resolveQaReusePolicy` unifica la semántica de `qa-validate` y Gate 2; Gate 2 produce evidencia fresca intra-gate y `qa-validate` posterior reutiliza la certificada sin agregar ejecuciones.

**Objetivo:** que `qa-validate` no sume una pasada completa cuando ya hay resultados certificados.

**Cambios:**
- Extraer `planReusableExecutions` compartido por Gate 2 y `validateQaChecks`.
- `validateQaChecks` acepta `{ reuse = true, full = false, force = false }`.
- Antes de ejecutar:
  - cargar `latestExecutions`,
  - calcular fingerprints + `code_hash`,
  - `skipNames` de tests `passed`, `certifiable`, `phase post-impl|gate|fail`, hashes coincidentes.
- `--check` sigue siendo preflight estático.
- `--full`/`--force` fuerzan ejecución.
- No cambiar el default de `qa-validate` a estático.
- No agregar comandos de sesión.

**Archivos:** `src/qa/qaValidation.js`, `src/commands/qa-validate.js`, `src/commands/approve.js`, tests.

**Aceptación:**
- Gate 2 verde + `qa-validate` después: 0 ejecuciones nuevas.
- `qa-validate` pre-impl: ejecuta todo.
- Cambio de código: no reutiliza.
- `--full`: ejecuta todo.
- Fallido: nunca reutiliza.

---

### WP6 — CLI-11: canal de prompts y timeout

**Estado:** implementado.

**Objetivo:** no intentar preguntas humanas por un canal que no puede responder.

**Cambios:**
- `hasInteractiveTTY()`:
  - `stdin.isTTY && stdout.isTTY`,
  - `!CI`, `!HARNESS_NONINTERACTIVE`,
  - `stdin.readable !== false`, `!stdin.readableEnded`.
- `askChoice/askConfirm/askInput`:
  - si `isAgentLed()` o no hay TTY real: `InteractiveRequiredError` (checkpoint/exit 3), sin `inquirer`.
  - si TTY real: `inquirer`.
- `promptWithTimeout`:
  - default 120 s,
  - `HARNESS_PROMPT_TIMEOUT_MS` solo test/CI, clampeado `[30s, 300s]`, `0` no desactiva,
  - al expirar: `p.ui?.close?.()`, `stdin.pause()`, `InteractiveTimeoutError`, exit 3.
- No autoaprendizaje; no configuración por agentes; no nuevo comando.

**Archivos:** `src/cli/prompt.js`, `src/agents/runner.js` (reusar `isAgentLed`), tests.

**Aceptación:**
- En modo agente: checkpoint, exit 3, sin `inquirer`.
- En terminal real: prompt normal.
- Pseudo-TTY sin input: timeout, checkpoint, exit 3.
- `HARNESS_PROMPT_TIMEOUT_MS=0` no desactiva.
- No se agrega configuración de proyecto.

---

### WP7 — CLI-13: cobertura conductual

**Estado:** implementado.

**Objetivo:** no aceptar cobertura conductual solo estática sin justificación, sin perder estáticos útiles.

**Cambios:**
- Nuevo `src/qa/behavioralCoverage.js`:
  - por requisito: tests, `basis`, `live`, `staticOnly`, `manualOnly`, `waived`, `gap`, `legacy`.
  - reglas:
    - `basis: security|invariant` + static → válido.
    - `basis: requirement` + live → válido.
    - `basis: requirement` + static + `static_reason` → waiver.
    - `basis: requirement` + static sin `static_reason` → gap.
    - sin `basis` → legacy (strict: gap; legacy: warning).
- `qa.acceptance_contract: 'strict' | 'legacy'` en config.
- `validateQaMatrix` recibe `contractMode` y agrega errores de gap.
- `acceptanceContractIssues`: `static_reason` no vacío, no placeholder; `basis` obligatorio en strict.
- `coverageSummary` agrega `behavioralGaps`, `waived`, `nonBehavioral`, `legacy`.
- `qa_matrix.md` muestra gaps/waivers; no borra estáticos.
- `approve docs` bloquea solo gaps en strict.

**Archivos:** `src/qa/behavioralCoverage.js` (nuevo), `src/qa/coverage.js`, `src/qa/acceptanceContract.js`, `src/qa/artifactValidator.js`, `src/config/schema.js`, `src/commands/approve.js`, `src/qa/matrixMarkdown.js`, tests.

**Aceptación:**
- R solo static + `basis: requirement` sin `static_reason` → bloquea.
- R solo static + `basis: security` + source → pasa.
- R static + live → pasa; estático se conserva.
- R con waiver → pasa y se reporta.
- Legacy sin `basis`: strict bloquea con mensaje de migración; legacy avisa.

---

### WP8 — CLI-07: Graphify colección activa

**Estado:** implementado.

**Objetivo:** leer la misma colección que se indexó.

**Cambios:**
- Helper `resolveProjectCollection(cwd, projectId)` que lee el estado Graphify y usa `resolveCollections`.
- `context.js`, `taxonomy.js`, `health.js` usan la colección activa.
- `projectCollectionName` queda solo para legacy/generación 1.
- `doctorJson` y `doctor` reportan la colección activa.
- Fallback claro si no hay estado: legacy, con aviso.

**Archivos:** `src/graphify/client.js`, `src/graphify/context.js`, `src/graphify/taxonomy.js`, `src/graphify/health.js`, `src/graphify/generations.js`, `src/commands/doctor.js`, `src/commands/doctorJson.js`, tests.

**Aceptación:**
- Generación ≥ 2: indexar en `__genN`, consultar contexto/health usa `__genN`.
- `collection_not_found` desaparece cuando la generación existe.
- `doctor` y contexto coinciden.
- Generación 1 sigue funcionando.

---

### WP9 — CLI-08: capabilities de escritura

**Estado:** implementado.

**Objetivo:** que discovery/reviewer puedan escribir su artefacto; documentar QA broker.

**Cambios:**
- Agregar capabilities `write_discovery` y `write_review` (o reutilizar `write_specs` con nombre semántico) con `edit: ask`.
- Asignarlas a discovery/reviewer.
- Mantener QA `write_matrix` + `run_checks` (`harness qa-validate*`).
- Documentar que QA no corre la suite directa: usa el broker; los `Permission denied: shell` de comandos directos son el guardrail.
- No agregar comandos.
- El depth limit de subagentes es de la plataforma; documentarlo como limitación, no como defecto del CLI.

**Archivos:** `src/agents/capabilities.js`, `src/scaffold/agentRoles.js`, `DOCS.md`, tests.

**Aceptación:**
- Discovery/reviewer pueden escribir su JSON.
- QA sigue limitado a `harness qa-validate*`.
- Prompts y capabilities coinciden.
- Tests de capabilities actualizados.

---

### WP10 — CLI-14: doctor

**Estado:** implementado.

**Objetivo:** que `doctor` detecte contratos que hoy pasan silenciosos.

**Cambios:**
- Detectar ausencia de `harness.config.json` con mensaje explícito (no solo warning de deploy).
- Validar `agents.capabilities`:
  - `validateCapabilityOverrides` por rol,
  - reportar capabilities desconocidas y grants prohibidos.
- Validar `project.doc_maintenance`:
  - `checkContextDocs` usa `maintenance`,
  - avisar de claves desconocidas/vacías y docs sin contrato.
- No agregar comando.

**Archivos:** `src/commands/doctor.js`, `src/commands/doctorJson.js`, `src/agents/capabilities.js`, `src/scaffold/docContracts.js`, tests.

**Aceptación:**
- Sin config: aviso explícito.
- `agents.capabilities` inválido: error/warning visible.
- `doc_maintenance` inválido/vacío: aviso.
- `doctor --json` incluye los errores.

---

### WP11 — CLI-15: contratos documentales extensibles

**Estado:** implementado.

**Objetivo:** que un proyecto pueda declarar docs propios con maintainer/trigger, sin tocar el CLI.

**Cambios:**
- Nuevo `project.doc_contracts` opcional en config:
  - `{ "docs/runbook.md": { "maintainer": "leader", "updateWhen": "...", "readers": [...] } }`.
- `DOC_CONTRACTS` se fusiona con `project.doc_contracts` para prompts/doctor.
- `maintenanceForRole` itera el mapa fusionado.
- `checkContextDocs` avisa de docs en `context_docs` sin contrato.
- `docsForRole` sigue inyectando `context_docs`/`context_docs_by_role`.
- No agregar comando.

**Archivos:** `src/config/schema.js`, `src/scaffold/docContracts.js`, `src/scaffold/agentRoles.js`, `src/commands/doctor.js`, tests.

**Aceptación:**
- Doc propio con contrato aparece en prompts y mantenimiento.
- Doc sin contrato: `doctor` avisa.
- Docs core no se pueden degradar accidentalmente.
- Tests de `context_docs_by_role` siguen pasando.

---

### WP12 — CLI-17: deny sin doble slash

**Estado:** implementado.

**Objetivo:** que el deny generado matchee la ruta real.

**Cambios:**
- `rawTestDenyPatterns`:
  - al quitar `${...}` no dejar segmentos vacíos;
  - reemplazar placeholder por `*` o normalizar `//`;
  - probar con `npx playwright test progress/${TICKET}/playwright`.
- `regenerate-agents` reescribe wrappers/denies; no toca la matriz.
- Test del frontmatter generado.

**Archivos:** `src/scaffold/guardrails.js`, `src/scaffold/generator.js`, tests.

**Aceptación:**
- Patrón generado: `npx playwright test progress/*/playwright*` (o equivalente que matchee).
- No aparece `//`.
- El deny aplica al rol QA.
- `regenerate-agents` actualiza proyectos existentes.

---

### WP13 — CLI-18: resumen de merge desde ledger

**Estado:** implementado.

**Objetivo:** no reportar `tests_run` obsoleto como resultado del gate.

**Cambios:**
- En `approveMerge`, leer `execution.jsonl`/`latestExecutions` para el resumen autoritativo.
- Si se muestra `impl.tests_run`, etiquetarlo “declarado” y no como gate.
- No bloquear, no validar, no re-ejecutar.
- Test de resumen con `tests_run` viejo vs ledger verde.

**Archivos:** `src/commands/approve.js`, `src/qa/executionLedger.js`, tests.

**Aceptación:**
- Merge muestra 13/13 del ledger, no 7/6 obsoleto.
- `tests_run` declarado no se presenta como gate.
- No hay nueva validación.

---

### WP14 — CLI-09: diagnóstico de token (opcional/robustez)

**Estado:** implementado.

**Objetivo:** distinguir token ausente/expirado/401 y mejorar el mensaje.

**Cambios:**
- `classifyFailure`: separar `auth_failed` de `environment_blocked` o agregar `auth: true`.
- Mensaje accionable: “token ausente/expirado/inválido; revisa …”.
- Si el token es JWT y tiene `exp`, avisar si está expirado/por expirar antes de correr.
- No bloquear tokens opacos.
- `doctor` puede reportar el estado.
- No agregar comando.

**Archivos:** `src/runtime/classify.js`, `src/gates/retryLoop.js`, `src/commands/doctor.js`, `src/auth/tokenDiagnostics.js` (nuevo, si aplica), tests.

**Aceptación:**
- 401/ausente/expirado tienen mensajes distintos.
- JWT con `exp` corto avisa.
- Token opaco no se bloquea.
- No se hardcodea token.

---

### WP15 — CLI-16: observabilidad de gate (opcional)

**Estado:** implementado.

**Objetivo:** evitar que dos corridas parezcan duplicados en el ledger.

**Cambios:**
- Agregar `gate_run_id` a las entradas de `execution.jsonl`.
- `metrics`/`status` pueden agrupar por gate.
- No es un gate; no cambia ejecución.

**Archivos:** `src/qa/executionLedger.js`, `src/commands/approve.js`, `src/commands/status.js`, tests.

**Aceptación:**
- Dos corridas del mismo gate se distinguen.
- No hay cambio de comportamiento de tests.
- Si no se implementa, el hallazgo queda como “no sostenido”.

---

### WP16 — CLI-15: construcción automática de doc_contracts

**Estado:** implementado.

**Objetivo:** que los docs propios no dependan de edición manual de config.

**Cambios:**
- `init`, `init --retrofit` y `setup --apply` descubren `docs/**/*.md`.
- Construyen contratos faltantes: `purpose` desde el primer título, `readers` desde `context_docs_by_role`, `maintainer` desde el único reader o `leader`, y `updateWhen` por defecto.
- Nunca pisan contratos existentes ni los docs base; son idempotentes.
- `init` regenera prompts sin pisar personalizaciones para aplicar los docs detectados.
- `setup --check` muestra docs detectados y cuántos no tienen contrato.

**Archivos:** `src/scaffold/docDiscovery.js`, `src/commands/init.js`, `src/commands/setup.js`, `src/setup/detection.js`, `src/setup/plan.js`, tests.

**Aceptación:**
- Un doc propio existente obtiene contrato en init/retrofit/setup.
- Los docs base no se degradan.
- El contrato existente se preserva.
- `doctor` deja de avisar "sin contrato".

---

### WP17 — Fix WP14: auth_failed en matrix checks

**Estado:** implementado.

**Objetivo:** que la clasificación de auth no se degrade en la ruta de checks.

**Cambios:**
- `runMatrixChecks` conserva `failureKind: auth_failed` cuando el check devuelve 401/token ausente/expirado.
- El detalle del check usa `auth_failed:` en lugar de `environment_blocked:`.
- `retryLoop` puede mostrar el mensaje de token correcto y no lanza agente de producto.

**Archivos:** `src/qa/matrixChecks.js`, tests.

**Aceptación:**
- Un check con 401 devuelve `auth_failed`, no `environment_blocked`.
- El retry loop sigue devolviendo `INFRA_BLOCKED`.
- No cambia la ejecución de checks.

---
### WP18 — Núcleo de ejecución y contratos

**Estado:** implementado.

**Cambios:**
- `ExecutionPlan` único (`SuiteRun`/`CheckRun`/`Derived`, `CheckId`): decide qué corre y qué se deriva de suite/QA/ledger.
- QA validation ejecuta una vez por gate; Gate 2 consume evidencia del mismo `gate_run_id` y no relanza los checks. Evidencia QA conserva passed/failed/not_run/budget_exceeded/check_defect.
- Retry scoped a `failed ∩ changed` con impacto recalculado tras el fix; fallback a todos los fallidos si la intersección queda vacía.
- Presupuesto real: `ExecutionBudget` (`gate_ms`/`block_ms`/`check_ms`), bloques `static`/`live-*`/`mutating`, `exclusive` serial, timeout por check (`declarado → tipo → p95 → check_budget`), `budget_exceeded` como estado propio y paralelismo read-only opt-in.
- `requirements.md` emite el cuerpo contractual (description/request/response/errors/invariantes), no solo el nombre.
- `impl.gates[]` separado de `tests_run[]`; Gate 2/3 exigen `run_id`, estado terminal y evidencia; el merge detalla cada gate.
- Decisiones: registro máquina con `status/scope/supersedes/valid_from/valid_to`; el resolver devuelve `applicable|ignored|invalid` y no aplica prosa. Una decisión citada no verificable abre open question.
- Review scope excluye `tests_run`, `gates`, `artifacts`, `open_questions`; `docs/architecture.md` solo entra con `arch_impact !== false`.
- Gate 1 explica “Crear <path>” para archivos nuevos.
- Checkpoint muestra tipos, granularidad y costo estimado por p95 histórico (sin inventar cuando no hay historial).
- `CHECKPOINTS.md` usa fecha local; `state.json` sigue UTC.
- Preguntas: `state.questions`, `mutateTicketState`, `open_questions`, `status`, sin archivo nuevo.
- Decisiones de versión: schema `version_decisions` con operaciones explícitas; prompts genéricos sin productos.
- Prompts base, `AGENTS.md`/`CLAUDE.md`, `SESSION_BEHAVIOR` y templates de docs actualizados.

**Archivos:** `src/qa/matrixChecks.js`, `src/qa/qaValidation.js`, `src/commands/approve.js`, `src/commands/status.js`, `src/commands/qa-validate.js`, `src/qa/artifactValidator.js`, `src/state/ticketState.js`, `src/state/questions.js`, `src/utils/date.js`, `src/config/schema.js`, `src/specs/generator.js`, `src/qa/reviewScope.js`, `src/scaffold/agentRoles.js`, `src/scaffold/templates.js`, `src/state/progress.js`, tests.

**Continuado en WP19 (implementado):** supervisor/lease de agentes, migración automática de overrides legacy y aplicación/doctor de `version_decisions`.

---
### WP19 — Supervisión, overrides y cierre del bloque

**Estado:** implementado.

**Cambios:**
- `state.runs` y `writer_lease`; supervisor de runs y API de lease. Dos niveles: **proyecto** (`.harness/writer_lease.json`) serializa todo writer, incluido tooling sin ticket; **ticket** (`state.writer_lease`) protege su estado. Acciones read-only excluidas; owner/run_id se propaga por env a stages/agentes, se renueva por heartbeat y se libera en `postAction`/TTL/PID. `harness lease status|acquire|release` toma ambos para TUI; agentes sin padre también adquieren lease de proyecto.
- `agents.runner` registra y cierra runs del agente con `run_id`, PID, duración y evidencia; adquiere/reusa el lease antes de spawnear.
- Registro de hijos vivos + reaping en señales/exit; stages de `run`, Playwright y deploy se registran y matan en grupo POSIX. Runs con PID muerto se marcan `orphaned` al reclamar el lease.
- Migración automática de `prompt_overrides` legacy en `regenerate-agents`, sin flags ni rutas manuales; detecta personalizaciones aunque el config no las liste, extracción robusta, CRLF, base editada/ambigua preservada sin duplicar base y reporte en `--check`.
- Handoff `progress/current.md` incluye preguntas abiertas y respuestas pendientes de consumir.
- Preguntas: `harness questions list|ask|answer|consume`; dedupe por identidad (pregunta + dueño) contra state + `open_questions[]`; sin archivo por ticket. `questionContract.js` es la única fuente de identidad/fingerprint/estados.
- Plugin OpenCode: helper `questions.mjs` compartido con lock `state.json.lock`, dedupe, historial `progress/history.md` y ticket desde `HARNESS_TICKET`/feature_list/current.md.
- OpenCode V1 `permission.question` + V2 `permissions` (action/resource/effect); subagentes también con `harness questions*` denegado. Claude hook `AskUserQuestion` y `harness questions` por Bash deny a subagentes, y captura la respuesta del leader con `PostToolUse`.
- Presupuesto por gate/bloque/check en `runMatrixChecks`; `budget_exceeded` en matrix, retry loop y defectos.
- `version_decisions` valida target/operación, duplicados, executor/source y conflicto con `release`; `approve merge` ejecuta repo-release y bloquea cambios de versión sin decisión; targets project/external no se ejecutan. Doctor reporta targets, decisiones e issues.
- `DOCS.md`, prompts base, templates y recetas actualizadas.

**Residual de plataforma:** el flujo de preguntas está implementado y verificado en Node (hook real, lib real, permisos V1/V2). Falta ejecutar OpenCode/Claude reales para confirmar que la plataforma aplica los permisos; si los ignora, el plugin captura los formularios. La migración real de prompts del proyecto CRM no se ejecutó (el CRM no está en este repo). La aplicación de targets de versión no-release queda delegada al proyecto/tarea por diseño.

---
## 5. Matriz de validación

### Unitarias

- `tests/jira/qaApproval.test.js` (CLI-01).
- `tests/qa/reuseContract.test.js` (CLI-02).
- `tests/state/defects.test.js` + `tests/qa/resourceLock.test.js` (CLI-12).
- `tests/qa/checkInputHash.test.js` (nuevo/ampliado, CLI-06).
- `tests/qa/executionPlan.test.js` (nuevo, CLI-04).
- `tests/qa/executionFlow.test.js` (nuevo, CLI-04/05 end-to-end).
- `tests/qa/retryScope.test.js` (nuevo, CLI-04).
- `tests/qa/budget.test.js` (nuevo, CLI-04/CRM-06).
- `tests/qa/reusePolicy.test.js` (nuevo, CLI-05).
- `tests/qa/qaValidation.test.js` (CLI-05).
- `tests/specs/decisions.test.js` (ampliado, CRM-03).
- `tests/qa/gateEvidence.test.js` (nuevo, CRM-04).
- `tests/commands/reviewInvalidation.test.js` (ampliado, CRM-05).
- `tests/specs/generator.test.js` (ampliado, CRM-02).
- `tests/cli/prompt.test.js` + `tests/cli/promptTimeout.test.js` (CLI-11).
- `tests/qa/behavioralCoverage.test.js` (nuevo, CLI-13).
- `tests/graphify/context.test.js` / `health.test.js` (CLI-07).
- `tests/agents/capabilities.test.js` (CLI-08 + OpenCode V2 question).
- `tests/state/questions.test.js` (CRM-11: dedupe/consume).
- `tests/commands/questions.test.js` (CRM-11: CLI leader).
- `tests/scaffold/questionsPlugin.test.js` (CRM-11/19.4: helper, hook runtime, artifacts).
- `tests/runtime/supervisor.test.js` + `tests/runtime/projectLease.test.js` + `tests/commands/lease.test.js` (CRM-12: lease proyecto/ticket, run evidence).
- `tests/runtime/childRegistry.test.js` (CRM-12: hijos/reaping).
- `tests/scaffold/promptMigration.test.js` (CRM-09/19.2: extracción/ambigüedad).
- `tests/project/versioning.test.js` + `tests/release/versioning.test.js` + `tests/commands/doctorVersioning.test.js` (CRM-09/19.3).
- `tests/state/doctor.test.js` (CLI-14).
- `tests/scaffold/docContracts.test.js` (CLI-15).
- `tests/scaffold/docDiscovery.test.js` + `tests/setup/docsApply.test.js` (WP16).
- `tests/qa/matrixChecks.test.js` (WP17).
- `tests/scaffold/guardrails.test.js` (CLI-17).
- `tests/commands/approveMerge.test.js` (CLI-18).

### Integración

- `npm run test:integration`.
- Flujo Gate 1 → Gate 2 → merge con matriz cambiada: solo corre el test modificado.
- Flujo con suite + checks `-g`: cada test una vez.
- Flujo con `qa-validate` después de Gate 2: 0 ejecuciones nuevas.
- Flujo con lock interrumpido: siguiente gate no espera 10 min y clasifica entorno.
- Flujo sin TTY/pseudo-TTY: checkpoint/exit 3, sin cuelgue.
- `regenerate-agents` elimina `/harness-qa-validate` y actualiza deny.

### E2E

- `npm run test:e2e`.
- Fixture con 13 tests, 0 `inputs`, `artifact` declarado: segunda corrida reutiliza.
- Fixture con un check corregido: solo ese test corre.
- Fixture con `live-*` sin inputs: corre siempre.

### Manual

- `harness doctor` en proyecto sin `harness.config.json`.
- `harness doctor` con `agents.capabilities` inválido.
- `harness regenerate-agents --check` con comando obsoleto.
- `harness approve merge` no lee `defects.json`.
- `harness approve docs` con `impl.json` ausente no crea defecto.

---

## 6. Compatibilidad y migración

- **Ledger:** entradas viejas sin `code_hash` no se reutilizan hasta una nueva corrida. No se borra nada.
- **Matrices legacy:** sin `basis` se tratan como legacy; en strict se pide migración, en legacy solo warning.
- **Aprobaciones:** `qa_approval.json` y `state.json` siguen siendo válidos. La re-aprobación no borra ejecuciones.
- **Comandos de sesión:** `regenerate-agents` elimina `harness-qa-validate` solo si coincide con el generado anterior.
- **Config:** `qa.acceptance_contract` y `project.doc_contracts` son opcionales; defaults compatibles.
- **Defectos:** sin `severity`/`blocks_close`; no hay migración necesaria. `doctor` los muestra.
- **Merge:** no cambia su contrato; solo deja de recibir nuevas validaciones.

---

## 7. Riesgos y decisiones abiertas

1. **CLI-13:** default de `qa.acceptance_contract`. Recomendación: `strict` para tickets nuevos, `legacy` para aprobaciones existentes.
2. **CLI-09:** ¿se implementa diagnóstico JWT o solo mensaje 401? Recomendación: mensaje 401 + aviso JWT si es decodificable; no bloquear tokens opacos.
3. **CLI-08:** ¿capabilities nuevas `write_discovery/write_review` o reutilizar `write_specs`? Recomendación: capabilities semánticas.
4. **CLI-15:** ¿`project.doc_contracts` permite override de docs core? Recomendación: solo agregar docs nuevos; no degradar core.
5. **CLI-11:** `HARNESS_NO_SPAWN=1` para opencode-led. Sin marcador verificable, el timeout es el respaldo.
6. **CLI-04:** si la suite falla un test, ¿el check se marca failed sin relanzar? Recomendación: sí; el retry corre solo el check fallido si hay fix.
7. **CLI-06:** `live-*` con `inputs.services` no se reutiliza; si se quiere, hace falta un hash de estado/precondition.

---

## 8. Orden de ejecución y criterio de done

1. WP0 — comandos de sesión + regresión CLI-01.
2. WP1 — CLI-02.
3. WP2 — CLI-03/10/12.
4. WP3 — CLI-06.
5. WP4 — CLI-04.
6. WP5 — CLI-05.
7. WP6 — CLI-11.
8. WP7 — CLI-13.
9. WP8 — CLI-07.
10. WP9 — CLI-08.
11. WP10 — CLI-14.
12. WP11 — CLI-15.
13. WP12 — CLI-17.
14. WP13 — CLI-18.
15. WP14/WP15 — opcionales.

**Done por WP:**
- Tests unitarios y de integración pasan.
- No se agregan comandos de sesión.
- No se toca contenido del proyecto.
- No se re-ejecutan tests innecesarios.
- El merge no incorpora validaciones nuevas.
- Documentación actualizada.

---

## 9. Checklist de release

- [ ] `npm test -- --runInBand`
- [ ] `npm run test:integration`
- [ ] `npm run test:e2e`
- [ ] `harness regenerate-agents --check` limpio
- [ ] `harness doctor` sin warnings nuevos
- [ ] `harness qa-validate --check` en fixture
- [ ] Flujo Gate 1 → Gate 2 → merge en fixture
- [ ] Matriz cambiada: solo corre el test modificado
- [ ] Sin TTY/pseudo-TTY: checkpoint/exit 3
- [ ] `approve merge` no lee `defects.json`
- [ ] `regenerate-agents` elimina `/harness-qa-validate`
- [ ] CHANGELOG actualizado

---

## 10. Resumen ejecutivo

- **No se agregan comandos de sesión**; se elimina `/harness-qa-validate`.
- **El merge no valida defectos ni re-ejecuta tests**; solo mergea.
- **El reuso es por test**, no por matriz completa; `code_hash` es solo código.
- **La suite no se repite en retry**; cada TC/check se ejecuta una vez.
- **Los defectos se resuelven en los gates**, no en el cierre.
- **Los estáticos de seguridad/invariantes se conservan**; solo se bloquea cobertura conductual estática sin justificación.
- **El canal de prompts se detecta por modo agente**, no solo por TTY; el timeout es respaldo.
- **Graphify, doctor, docs, deny y resumen de merge** se corrigen sin cambiar el contrato del proyecto.
