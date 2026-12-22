<!--
  Recuperado de la sesión OpenCode ses_dc5ab3678ffe9ZQ73qNnFPYcP3
  ("Dossier v2 CLI issues PRYE9Q2-31"), mensaje seq=6972, 2026-12-05 20:41.
  Contenido original del análisis; no implementado todavía.
-->
# Revisión completa: todo lo pendiente, no solo preguntas

Tienes razón: me quedé en el bloque de preguntas. Este es el inventario completo de lo que definimos y de lo que falta, separando **ya implementado** de **pendiente**, con cambios por archivo, contratos, orden y decisiones abiertas.

---

## 0. Estado actual

### Ya implementado y verificado

- WP0–WP13: correcciones del dossier original.
- WP14: diagnóstico de tokens.
- WP15: `gate_run_id`.
- WP16: construcción automática de `doc_contracts` en init/retrofit/setup.
- WP17: `auth_failed` se conserva en matrix checks.
- Estado verificado: **145 suites / 936 tests**, integración **143/143**.

### Pendiente: los 12 hallazgos del reporte PRYE9Q2-22

No está implementado ninguno de los 12. Algunos comparten diseño con lo ya hecho, pero no están resueltos.

---

# 1. Ejecución de Gate 2 y `qa-validate`

## Hallazgos

- #1: cada check se ejecuta hasta 3 veces.
- #6: `qa-validate` muere por timeout en checks vivos.

## Cambio raíz

Separar dos conceptos:

```text
ejecución intra-gate  ≠  reutilización entre gates
```

- Intra-gate: una sola ejecución por `gate_run_id`.
- Entre gates: reuso solo con hashes válidos.

## Modelo funcional

```text
CheckId = (test, checkIndex, normalizedCommand)

Step =
  SuiteRun(command)
  CheckRun(CheckId)
  Derived(CheckId, fromSuite)

Plan = (Matrix, Suite, GateContext) -> [Step]

Evidence = Map<(gate_run_id, CheckId), Result>
```

Invariante:

```text
∀ (gate_run_id, CheckId):
  ejecuciones iniciales ≤ 1
```

Plan mínimo:

```text
plan =
  [SuiteRun] si hay suite
  ++ [CheckRun(c) para cada check único no cubierto por la suite]
```

Reintentos:

```text
retry(failed, changed) =
  CheckRun(c) para c ∈ failed ∩ changed
  ++ SuiteRun solo si el runner no puede seleccionar el fallido
```

## Mínimo real

| Escenario | Mínimo |
|---|---|
| 6 checks vivos, sin suite | 6 |
| 6 checks + suite que cubre 2 | 1 suite + 4 checks = 5 |
| 6 checks + suite que cubre todos | 1 suite |
| 1 fallo con selector | 6 + 1 = 7 |
| 1 fallo sin selector | 6 + 1 suite = 7 |
| Reuso entre gates con hashes | 0 |

Hoy hay 3 pasadas: QA + Gate 2 + retry. El mínimo es **1 pasada inicial + retry solo de fallidos**.

## Cambios necesarios

- `src/qa/executionPlan.js`
  - plan único por gate;
  - cobertura de suite;
  - dedupe por `CheckId`;
  - `Derived` para checks cubiertos.

- `src/qa/qaValidation.js`
  - la validación previa a Gate 2 pasa a **preflight estático** por defecto;
  - ejecución real solo si se pide explícitamente o si es `qa-validate`;
  - compartir `gateRunId`/evidencia si se ejecuta.

- `src/commands/approve.js`
  - eliminar la ejecución automática duplicada antes de Gate 2;
  - ejecutar suite una vez;
  - pasar evidencia al plan de matrix checks;
  - retry solo de fallidos.

- `src/qa/matrixChecks.js`
  - consumir evidencia intra-gate;
  - no relanzar checks ya cubiertos;
  - cachear passed/failed por comando;
  - no deduplicar mutating/exclusive a ciegas.

- `src/qa/executionLedger.js`
  - separar evidencia intra-gate de reuso cross-gate;
  - `gate_run_id` como clave de evidencia, no solo observabilidad.

- `src/commands/qa-validate.js`
  - conservar ejecución bajo demanda;
  - `--check` estático;
  - `--full`/`--force` explícitos;
  - no imponer una pasada extra a Gate 2.

## Tests

- `tests/qa/executionPlan.test.js`
- `tests/qa/qaValidation.test.js`
- `tests/qa/matrixChecks.test.js`
- integración Gate 2 con suite + checks.

## Decisión abierta

Elegir una:

1. QA previo **solo estático** por defecto; la ejecución viva empieza en Gate 2.
2. QA previo ejecuta una vez y Gate 2 consume su evidencia dentro del mismo `gate_run_id`.

La opción 1 es más simple; la 2 conserva validación temprana. Ambas eliminan la duplicación.

---

# 2. Timeouts y presupuesto de ejecución

## Hallazgo

- #6: timeout fijo por comando (120/180 s) mata checks vivos de ~6 min.

## Cambio raíz

El timeout es una red de seguridad, no una regla de negocio.

```text
ExecutionBudget {
  gate_ms
  block_ms
  check_ms
}

deadline(check) = min(now + check_ms, block_deadline)
```

## Cambios necesarios

- `src/utils/process.js`
  - mantener timeout de proceso;
  - agregar deadline por check/bloque;
  - separar idle timeout de total timeout.

- `src/qa/timeouts.js`
  - estimar por historial (`duration_ms` del ledger);
  - p95 por comando;
  - detectar presupuesto insuficiente antes de ejecutar.

- `src/config/schema.js`
  - `qa.execution`:
    - `gate_budget_ms`
    - `block_budget_ms`
    - `check_budget_ms`
    - `default_live_timeout_ms`
  - Mantener `timeout_ms` por test/check como override.

- `src/qa/artifactValidator.js` / `checkPreflight.js`
  - un check `live-*` sin `timeout_ms` ni presupuesto → error de Gate 1 o warning fuerte;
  - validar `precondition` y readiness.

- `src/qa/matrixChecks.js`
  - bloques:
    - `static`
    - `live-db`
    - `live-api`
    - `live-ui`
    - `mutating`
  - read-only independientes en paralelo;
  - mutating/exclusive en serie;
  - presupuesto por bloque.

- `src/commands/qa-validate.js` / `approve.js`
  - reportar `timeout`, `budget_exceeded`, `not_run` por bloque;
  - no matar todo el gate por un bloque caro.

## Detección temprana

- preflight estático en Gate 1;
- readiness de DB/API/contenedor/token;
- `precondition` existente;
- estimación p95 del ledger;
- fail-fast si el presupuesto restante no alcanza.

## ¿Bloques?

Sí, pero **no sustituyen** el presupuesto por check. Los bloques limitan el daño y permiten paralelismo/veredicto parcial; el presupuesto por check evita que un único check de 6 min muera a los 180 s.

---

# 3. Specs: contratos e invariantes

## Hallazgos

- #2: `requirements.md` pierde `contracts[].description`.
- #3: `resolveDecisions` aplica DA desde prosa.

## 3.1 Contratos

### Cambio raíz

`requirements.md` debe contener el cuerpo contractual, no solo el nombre.

- `src/specs/generator.js`
  - `textOf()` no debe priorizar `name` sobre `description`;
  - `contractText()` debe usarse también en requirements;
  - emitir `description`, `request`, `response`, `errors` como sub-bullets bajo R3;
  - no inventar campos ausentes: open question si falta detalle.

- `tests/specs/generator.test.js`
  - contrato con `description` → requirements lo contiene;
  - design sigue conteniéndolo;
  - contrato sin detalle → open question.

## 3.2 Decisiones aplicables

### Modelo

```text
Decision {
  id
  status: proposed | active | superseded | deprecated | rejected
  scope: { projects, paths, components, operations }
  applies_when: [Predicate]
  supersedes
  superseded_by
  valid_from
  valid_until
  source
  evidence
}
```

```text
DiscoveryDecision {
  id
  relationship: applies | candidate | context
  rationale
  evidence
}
```

### Función

```text
applicable(d, ctx) =
  d.status == active
  && scopeMatches(d.scope, ctx)
  && all(predicate, d.applies_when)(ctx)
  && !superseded(d)
  && withinValidity(d, ctx.now)
```

Salida:

```text
Applicable | Candidate(reason) | Ignored(reason)
```

Reglas:

- `candidate` no entra en requirements como obligación.
- `unknown` no se interpreta como `true`.
- `superseded/deprecated/rejected/expired` no aplica.
- La prosa solo produce candidatos; nunca aplicabilidad automática.

### Cambios necesarios

- `src/specs/decisions.js` nuevo:
  - `extractDecisionCandidates`;
  - `resolveApplicableDecisions`;
  - predicados de scope/status/vigencia.
- `src/specs/generator.js`
  - requirements/design solo con `applicable`.
- `src/config/schema.js`
  - `DiscoveryOutputSchema.decisions[]` estructurado.
- Registro máquina de decisiones:
  - opción A: `docs/decisions.json` project-level;
  - opción B: bloque estructurado en `docs/architecture.md`.
  - No es un archivo por ticket.
- `src/commands/doctor.js` / `doctorJson.js`
  - validar estado, supersession, scope.
- Prompts:
  - discovery propone decisiones con relación explícita;
  - arquitecto mantiene el registro;
  - spec_author no aplica candidates.
- Tests:
  - DA activa aplica;
  - DA vencida/superseded no;
  - DA con precondición desconocida → candidate;
  - prosa no crea obligación.

### Decisión abierta

Dónde vive el registro máquina de decisiones. Es project-level, no per-ticket. Hay que elegir sidecar vs bloque estructurado.

---

# 4. Evidencia de gates en `impl.json`

## Hallazgo

- #4: no hay campo para tsc/build/apply; se meten en `tests_run` y el schema los rechaza.

## Cambio raíz

Separar TC de evidencia de gate:

```text
tests_run[]  -> TCs de la matriz, con jira_test_case_id
gates[]      -> comandos de verificación del proyecto (tsc, build, apply)
```

### Cambios necesarios

- `src/config/schema.js`
  - `ImplOutputSchema` agrega `gates: GateRunSchema[]`;
  - `GateRunSchema`:
    - `name`
    - `command`
    - `status`
    - `exit_code`
    - `duration_ms`
    - `run_id` / `gate_run_id`
    - `evidence`
    - `timestamp`
  - `tests_run[].jira_test_case_id` sigue obligatorio para TCs.
- `src/gates/checkpoint.js`
  - validar `gates`;
  - no confundirlos con TCs.
- `src/commands/approve.js`
  - mostrar gates en resumen;
  - usar `execution.jsonl` como evidencia autoritativa.
- `src/qa/executionLedger.js`
  - vincular `run_id` de gate.
- `src/scaffold/agentRoles.js`
  - programador/implementer escriben `gates[]`, no `tests_run`.
- `src/commands/fail.js`
  - mismo contrato si aplica.
- Tests:
  - `gates[]` válido;
  - `tests_run` con comando de build sigue inválido;
  - reviewer/merge leen gates.

---

# 5. `scope_hash` del review

## Hallazgo

- #5: cambiar `tests_run` invalida el review aunque el código no cambió.

## Cambio raíz

El review evalúa **producto**, no evidencia de ejecución.

`implContract()` debe excluir:

- `tests_run`
- `gates`
- `artifacts`
- `open_questions`
- cualquier evidencia de ejecución

Debe incluir:

- `files_modified`
- `reused`
- `new_symbols`
- `refactors`
- specs
- `qa_matrix.json`
- `docs/architecture.md`

### Cambios necesarios

- `src/qa/reviewScope.js`
  - `implContract()` solo con contrato de producto;
  - tests de hash.
- `src/review/snapshot.js` hereda el cambio.
- `src/commands/approve.js`
  - `stampReviewScopeHash` y validez usan el nuevo scope.
- Tests:
  - cambiar solo `tests_run`/`gates` → mismo hash;
  - cambiar un archivo/spec/matriz → hash distinto;
  - review reutilizado sin re-revisar código.

---

# 6. Gate 1: archivos nuevos

## Hallazgo

- #7: error “modifica un archivo inexistente” sin explicar la regla de “Crear”.

## Cambio raíz

No relajar la regla; hacerla explícita y detectable.

### Cambios necesarios

- `src/qa/artifactValidator.js`
  - mensaje:
    ```text
    tasks.md: la tarea modifica un archivo inexistente (src/x.js).
    Si el archivo es nuevo, usa "Crear src/x.js" o declara otra tarea que lo cree.
    ```
  - mantener `createdPaths` para T1 crea + T2 modifica;
  - no aceptar “modificar” sobre inexistente sin creación explícita.
- `docs/specs.md`
  - la regla ya está; mantenerla.
- Tests:
  - modificar inexistente → error con hint;
  - crear + modificar → pasa;
  - crear sin verbo → error.

---

# 7. Checkpoint de matriz con granularidad

## Hallazgo

- #8: el checkpoint muestra 8 tests/8 checks, pero no `type`/`granularity` ni costo.

## Cambio raíz

El humano debe aprobar con información de riesgo/costo, no solo conteos.

### Cambios necesarios

- `src/commands/approve.js`
  - `matrixCounts` agrega:
    - distribución por `type` (`static`, `live-db`, `live-api`, `live-ui`, `manual`);
    - distribución por `granularity`;
    - estimación de costo desde `timeout_ms` o duración histórica.
  - `matrixSummary`/`printQaCheckpointSummary` muestran:
    ```text
    8 tests (5 live-api, 2 static, 1 manual)
    Checks: 8 | Granularidad: 3 tc-integration, 5 tc-security
    Costo estimado: ~6 min
    ```
- Reutilizar `src/qa/coverage.js`/`matrixMarkdown.js`.
- Tests:
  - checkpoint incluye tipos/granularidad;
  - sin datos no inventa costo.

---

# 8. Versionado: app vs release

## Hallazgo

- #9: “No bumpees versión” mezcla release del repo con versión de app interna.

## Cambio raíz

Dos contratos separados:

```text
release_version:
  fuente: project.versioning
  dueño: CLI/release
  cambia solo con ticket.release.bump o instrucción explícita

app_version:
  fuente: manifiesto/componente del proyecto
  dueño: proyecto
  el CLI no la infiere ni la bumpea
```

### Cambios necesarios

- `src/config/schema.js`
  - `project.versioning.release` (compatible con el actual `provider/file/pattern`);
  - `project.versioning.apps[]` o `components[]`:
    - `name`
    - `file`
    - `pattern`.
- `src/scaffold/agentRoles.js`
  - sección Versioning explícita:
    - release version;
    - app version;
    - prohibición de confundirlas.
- `src/commands/doctor.js` / `doctorJson.js`
  - reportar ambas fuentes.
- Gates:
  - bump de release sin `release.bump` → bloqueo;
  - cambio de app version sin tarea → warning/bloqueo.
- Tests:
  - backwards compatibility de `project.versioning` actual;
  - prompt no contiene la frase ambigua;
  - doctor muestra app/release.

### Decisión abierta

Forma exacta de `versioning.apps` y si el CLI solo valida o también ejecuta el bump de app. Recomendación: **solo validar/reportar**; el proyecto es dueño del bump de app.

---

# 9. Fecha de `CHECKPOINTS.md`

## Hallazgo

- #10: usa fecha UTC y puede escribir el día siguiente.

## Cambio raíz

`CHECKPOINTS.md` es un documento humano: usar fecha local del proyecto/humano. `state.json` sigue en UTC ISO.

### Cambios necesarios

- `src/utils/date.js` o `src/runtime/clock.js`:
  - `localDate(date)`;
  - `formatDate(date, timezone)`.
- `src/commands/approve.js`
  - `updateCheckpoints` usa fecha local, no `toISOString().split('T')[0]`.
- Tests:
  - inyectar fecha cerca de medianoche;
  - `CHECKPOINTS.md` usa día local;
  - `state.json` sigue UTC.

---

# 10. Preguntas sin archivo nuevo

Esto ya lo definimos; lo incluyo completo porque es parte del total.

## Modelo

- Preguntas de etapa → `open_questions[]` del artefacto.
- Preguntas cross-sesión/plataforma → `state.json.questions[]`.
- `history.md` y `status` → vista humana.
- No `questions.json`.

## Cambios necesarios

- `src/state/ticketState.js`
  - `defaultTicketState.questions = []`;
  - `mutateTicketState` atómico.
- `src/state/questions.js` nuevo:
  - fingerprint;
  - ask/answer/consume;
  - dedupe;
  - open/answered.
- Recolector de preguntas:
  - state + `discovery.json` + `qa_matrix.json` + `impl.json` + `review.json`.
- Leader:
  - consume antes de preguntar;
  - no repregunta.
- Subagentes:
  - preguntas de etapa en su artefacto;
  - no canal paralelo.
- `src/commands/status.js`
  - preguntas abiertas/respondidas.
- `history.md`
  - líneas Q/A/C.
- Plugin/hook de plataforma:
  - captura eventos `question`;
  - escribe en `state.json`;
  - si no existe, regla leader-only.
- Tests:
  - idempotencia;
  - no duplicados;
  - estado viejo sin `questions`;
  - status;
  - integración sin archivos nuevos.

---

# 11. Background y sesiones solapadas

## Hallazgo

- #12: subagente devuelve turno con background vivo; dos programadores trabajan a la vez.

## Cambio raíz

Convertir el agente en una transacción supervisada.

```text
AgentRun {
  run_id
  ticket
  session_id
  owner_role
  lease
  processes[]
  state: running | completed | failed | cancelled
  evidence[]
}
```

### Cambios necesarios

- `src/runtime/supervisor.js` nuevo:
  - registro de runs en `state.json.runs` (sin archivo nuevo);
  - process group por run;
  - cancelación;
  - estado terminal.
- `src/utils/process.js`
  - vincular procesos a `run_id`;
  - matar/reapear hijos al cerrar turno.
- `src/agents/runner.js`
  - no devolver turno con hijos no terminales;
  - detached solo con handle explícito.
- Lease por ticket/branch:
  - reutilizar `resourceLock`/estado;
  - segundo programador se bloquea o se adjunta.
- `impl.json.gates[]`:
  - evidencia ligada a `run_id`;
  - Gate 2/3 exigen run terminal.
- Plugin/hook de plataforma:
  - envolver shell de sesiones TUI;
  - redirigir comandos de efectos al broker supervisado.
- Tests:
  - background vivo → se espera/cancela;
  - dos sesiones → una sola escribe;
  - evidencia obligatoria.

---

# 12. Archivos y módulos afectados

## Ya existentes a modificar

```text
src/commands/approve.js
src/commands/qa-validate.js
src/commands/status.js
src/commands/doctor.js
src/commands/doctorJson.js
src/qa/executionPlan.js
src/qa/qaValidation.js
src/qa/matrixChecks.js
src/qa/executionLedger.js
src/qa/timeouts.js
src/qa/artifactValidator.js
src/qa/checkPreflight.js
src/qa/reviewScope.js
src/qa/coverage.js
src/specs/generator.js
src/config/schema.js
src/state/ticketState.js
src/state/progress.js
src/scaffold/agentRoles.js
src/utils/process.js
src/agents/runner.js
```

## Nuevos módulos

```text
src/qa/executionBudget.js
src/specs/decisions.js
src/state/questions.js
src/runtime/supervisor.js
src/utils/date.js
```

## Documentos/config

```text
DOCS.md
AGENTS.md / CLAUDE.md generados
CHANGELOG.md
PLAN-CORRECCIONES-DOSSIER-CRM.md
harness.config.json (nuevas secciones qa.execution, versioning.apps)
```

No se agregan archivos por ticket.

---

# 13. Orden de implementación recomendado

1. **Ejecución única + presupuesto** (#1/#6)
   - mayor ahorro;
   - define evidencia intra-gate;
   - habilita review/evidence.

2. **Review scope + evidencia de gates** (#4/#5)
   - elimina revisiones inválidas;
   - depende de `gates[]`.

3. **Decisiones aplicables + contratos** (#2/#3)
   - evita bloqueos por DA vencidas;
   - requiere registro máquina.

4. **Preguntas sin archivo** (#11)
   - puede ir en paralelo con #3;
   - no depende de supervisor.

5. **Supervisor de agentes** (#12)
   - más invasivo;
   - depende de `runs`, evidencia y lease.

6. **UX y fechas** (#7/#8/#9/#10)
   - menor riesgo;
   - se puede cerrar al final.

---

# 14. Decisiones abiertas antes de implementar

1. **QA pre-Gate 2**
   - ¿solo estático por defecto, o ejecución única con evidencia compartida?

2. **Registro de decisiones**
   - ¿`docs/decisions.json` project-level o bloque estructurado en architecture?

3. **Presupuesto**
   - ¿los checks live deben declarar `timeout_ms` obligatoriamente?
   - ¿valores default por tipo o solo derivados de historial?

4. **Versionado**
   - ¿`versioning.apps` valida/reporta solamente o también hace bump?

5. **Preguntas de plataforma**
   - ¿plugin/hook obligatorio o leader-only como fallback?
   - ¿qué evento expone OpenCode/Claude para `question`?

6. **Supervisor externo**
   - ¿el broker cubre solo agentes spawneados por el CLI o también sesiones TUI?
   - ¿la sesión TUI se bloquea con lease o se adjunta?

---

# 15. Criterios de aceptación global

- [ ] Gate 2 ejecuta cada check una vez por gate; retry solo fallidos.
- [ ] Suite una vez; checks cubiertos no se relanzan.
- [ ] `qa-validate` no duplica la pasada de Gate 2.
- [ ] Checks vivos tienen presupuesto real, no 180 s arbitrarios.
- [ ] Requirements incluye el cuerpo de contratos.
- [ ] Solo decisiones aplicables entran en requirements/design.
- [ ] `impl.json.gates[]` existe y no contamina `tests_run`.
- [ ] Cambiar evidencia no invalida review de producto.
- [ ] Gate 1 explica la regla de archivos nuevos.
- [ ] Checkpoint muestra tipo/granularidad/costo.
- [ ] Release version y app version están separadas.
- [ ] `CHECKPOINTS.md` usa fecha local.
- [ ] Preguntas: sin archivo nuevo, sin duplicados, visibles en status/history.
- [ ] Ningún agente deja background sin dueño ni evidencia.
- [ ] No se agregan archivos por ticket.

No implementé nada en este turno. Esto es el mapa completo de cambios y decisiones que faltan.
