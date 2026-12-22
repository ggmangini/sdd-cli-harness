# Release Report — harness-sdd-cli 1.45.0

**Fecha:** 2026-11-02  
**Versión anterior:** 1.44.0  
**Versión nueva:** 1.45.0  
**Alcance:** CLI completo (Jira + Git se mantienen; no se introduce un modo local de tickets)  
**Origen principal:** validación del reporte PRYE9Q2-18 + cambios que ya estaban en `Unreleased` desde 1.44.0.

---

## 1. Resumen ejecutivo

1.45.0 consolida dos bloques:

1. **Los cambios que estaban pendientes en `Unreleased`** desde 1.44.0: ciclo matriz↔TCs, modo no interactivo, specs desde discovery, stash, deploy, Playwright, Jira y prompts.
2. **La validación PRYE9Q2-18:** gates más estrictos, evidencia por test, escritura segura de specs, protección del tooling de agentes, operación sin TTY, base branch configurable y Graphify con reindexado real.

La validación automática ejecutada en este repo:

- `npm test`: **223/223** tests.
- `npm run test:integration`: **140/140** checks.
- `node --check`: limpio en todos los archivos modificados.

No se ejecutó una prueba E2E contra Jira/Git/Chroma reales; ver sección 7.

---

## 2. Qué debe validar el proyecto

Checklist mínimo para aceptar la release:

- [ ] `harness --version` responde `1.45.0`.
- [ ] Un `harness start` con specs ya refinados **no** los sobrescribe; deja `*.generated.md`.
- [ ] Un `harness approve docs` con design/tasks solo `Open question` **falla**.
- [ ] Un `tasks.md` con `(M)`, trazas múltiples y `[x]` **pasa**.
- [ ] Un `qa_matrix.json` con `manual_tests[].steps/expected` vacíos **falla** en Gate 2.
- [ ] Un verde global de `test_command` **no** marca todos los TCs; solo con `--trust-global-tests`.
- [ ] Una matriz vacía **no** mergea sin exención registrada.
- [ ] Un checkout con prompts dirty **no** los manda al stash; si choca, falla claro.
- [ ] `harness stash apply` de un stash con prompts exige `--include-tooling`.
- [ ] `harness regenerate-agents --check` detecta prompts viejos y no escribe.
- [ ] Un `arch_diff` ya aplicado no vuelve a pedir `--arch`.
- [ ] `harness promote --approve` funciona sin TTY.
- [ ] Playwright corre headless por defecto; `--headed` solo si se pide.
- [ ] `approve docs/tests --no-wait` devuelve `2` cuando solo escribió handoff; `run` lo trata como espera.
- [ ] En un proyecto con `master`, PR/merge usan `master` o `project.base_branch`, no `main`.
- [ ] `docs/lecciones.md`/`docs/lessons.md` aparecen en el contexto de los roles.
- [ ] Si Graphify está activo, `graphify-index` reindexa el repo completo y `graphify-query` informa fallos de Chroma/Ollama.

---

## 3. Cambios de esta sesión — PRYE9Q2-18

| Área | Cambio | Validación |
|---|---|---|
| Gate 1 / tasks | Parser acepta complejidad `(M)`/`[M]`, trazas múltiples (`coma`, `;`, `cubre`) y `[x]`; rechaza `open question` y trazas inexistentes. | `tests/qa/artifactValidator.test.js` |
| Gate 1 / design | Rechaza design/tasks compuestos solo por open questions. | `tests/qa/artifactValidator.test.js` |
| Gate 2 / manuales | Valida `manual_tests[].steps` y `.expected`; nombres duplicados entre automated/manual. | `tests/qa/artifactValidator.test.js` |
| Gate 2 / evidencia | `selectPassedAutomated` ya no marca todos los TCs por un verde global; exige nombres o `--trust-global-tests`. | `tests/jira/selectPassed.test.js`, `tests/integration_v1.js` |
| Gate 3 / matriz vacía | Exige exención registrada en `qa_matrix.approved.json`; usa `matrixDeclaresTests` para matrices con tests. | `tests/gates/checkMergeGate.test.js` |
| Discovery | `fields/functions/contracts/behavior/tasks` son claves requeridas (arrays vacíos válidos); `current.md` las documenta. | `tests/discovery/validator.test.js` |
| Specs | `start` conserva specs existentes y escribe `*.generated.md`; `--force-specs` para pisar. | `tests/specs/writer.test.js` |
| Arquitectura | Rerun con diff aplicado no pide `--arch`; `arch_signals` no se vierten como R2 si se aplicó. | `tests/architecture/applyDiff.test.js`, `tests/specs/generator.test.js` |
| Git/tooling | El auto-stash protege prompts, wrappers, comandos y `harness.config.json`; `stash apply --include-tooling`; checkout falla claro si el tooling choca. | `tests/git/branches.test.js` |
| Agentes | `regenerate-agents` hace backup y `--check`; `doctor` y `start` detectan deriva de prompts. | `tests/scaffold/agentArtifacts.test.js` |
| No interactivo | `promote --approve`/`--non-interactive`; exit code `2` para handoff de `approve --no-wait`; `run` lo acepta. | `tests/graphify/promote.test.js`, integración |
| Playwright | Headless por defecto; `--headed` explícito. | `tests/qa/playwright.test.js` |
| Retry loop | Sin TTY/worker: un intento y salida; no espera 30 min. | `tests/gates/retryLoop.test.js` |
| Git base | `project.base_branch` configurable; PR/diff/checkout/pull/tag usan esa base. | `tests/git/branches.test.js` |
| Contexto | `project.context_docs` configurable; lecciones incluidas por defecto. | `tests/scaffold/prompts.test.js` |
| Graphify | `upsert`, metadata `category`/`name`, fallback de nivel 2, `git ls-files` completo, error visible. | suite + integración |
| Hooks | No se pisan hooks existentes; `doctor` avisa si Graphify está activo y faltan hooks. | suite + integración |
| `start` base | Avisa si la base local tiene commits no pusheados que la rama nueva no incluirá. | suite + integración |
| Receta `/harness-start` | Documenta el checklist de Gate 1 (mapa de código + QA matrix). | integración |

---

## 4. Cambios acumulados desde 1.44.0

Estos cambios ya estaban en `Unreleased` y quedan incluidos en 1.45.0.

### 4.1 Matriz y test cases

- **Ciclo de vida matriz ↔ TCs:** la matriz aprobada es el contrato vivo. Gate 1 crea/actualiza/retira TCs y guarda `qa_matrix.approved.json`; Gate 2 detecta cambios de matriz y reconcilia antes de ejecutar checks; Gate 3 valida el hash aprobado.
- **Retiro de TCs:** se deslinkea, se etiqueta `harness:retired` y se comenta, sin borrar el issue.
- **TCs manuales fuera de la matriz:** se advierten y no se tocan.
- **Deadlock de `jira_test_case_id`:** los TCs se crean en Gate 1 y `qa_matrix.json` queda anotado; el programador implementa contra IDs reales y Gate 2 solo ejecuta/marca.
- **Gate 2 sin regex sobre `.md`:** la fuente de verdad es `qa_matrix.json`; el `.md` queda como artefacto humano.
- **Ruido y jerarquía al crear TCs:** se crean linkeados con `tests`, sin `parent`; desaparecen el 400 bajo Story y los avisos por TC.
- **Filtros de Jira:** se filtran labels inválidos de `granularity`; errores con `errors`/HTTP/body; el retry sin `parent` solo se hace cuando el 400 es por parent.

### 4.2 Specs, discovery y validación

- **Specs desde discovery:** `discovery.json` es el contrato máquina (`fields`, `functions`, `contracts`, `behavior`, `tasks`); el generador no infiere archivos desde prosa.
- **`sectionBody`:** devuelve el cuerpo real de la sección, no el grupo de captura del header.
- **Validación de artefactos:** Gate 1 valida `requirements/design/tasks`; Gate 2 exige `check` no vacío y no-placeholder en automated.
- **Falsos positivos de `check`:** ya no se confunden comparadores JS, datos de fuzz ni ramas legítimas `process.exit(0)`.
- **Contrato de formato de specs:** `spec_author` documenta `- R{n}.{m}:`, design sin “no tocar” y tasks con traza.

### 4.3 No interactivo y operación

- **Modo no interactivo para `start`/`approve`/`run`:** TTY pregunta; sin TTY o con `--non-interactive`, cada decisión exige flag/env. `--no-wait` solo controla esperas; `--yes` solo defaults seguros.
- **Resolución única de test command:** `--test-command` > `qa.test_command` > `package.json harness:test` > `scripts.test`, usada por `approve` y `fail`.
- **`harness stash`:** lista refs con rama de origen y fecha, muestra el patch y aplica con `stash apply` (nunca `drop`), con `--dry-run`.
- **Restore de stash:** la rama destino se restaura después del checkout, no antes; `restoreCurrentBranchStash()` recupera el trabajo de la rama actual.
- **Auto-stash de `harness.config.json`:** la config no se stashea por accidente; el stash completo solo se usa si la rama destino la cambia.
- **`doctor`:** lista stashes pendientes del CLI.

### 4.4 Deploy y GitHub

- **`deploy --dry-run` con preflight real:** valida llave SSH, handshake, repo git en el VPS, `git ls-remote`, docker/compose, disco y health. Falla con exit ≠ 0; `--offline` omite checks de red y lo marca como aviso.
- **Errores de acceso a GitHub:** distingue 401 (token inválido/expirado), 403 (permisos/rate limit) y 404 (repo invisible).
- **Crash de libuv en deploy/rollback:** se usa `process.exitCode` en vez de `process.exit(1)` con sockets abiertos.
- **Sin targets de deploy:** el error indica `harness deploy-config --add` y sugiere revisar `git stash list`.

### 4.5 QA y prompts

- **Playwright Gate 2:** filtro relativo POSIX, parser honesto con `exitCode ≠ 0`, `errors` o cero specs, y aplanado de suites anidadas.
- **Leader prompt:** permite los comandos `harness` de la receta activa y aclara que el estado persistido de sesiones previas es contexto válido.
- **Contexto de proyecto:** los roles reciben `docs/conventions.md`, `docs/specs.md` y `docs/verification.md`; 1.45.0 agrega lecciones configurables.

### 4.6 Herramientas del repo

- **`npm run test:all`:** ejecuta Jest verboso + integración en secuencia; el resumen final muestra ambos estados y el exit code global.
- **`npm test` en Windows:** usa `node_modules/jest/bin/jest.js` en vez del shim `.bin/jest`.

---

## 5. Cambios de comportamiento / impacto

Estos cambios son intencionales y pueden requerir ajustes en el proyecto:

1. **Gate 1 es más estricto.**
   - Specs con `Open question` sin resolver ya no pasan `approve docs`.
   - Los specs generados que quedan incompletos deben refinarse con `spec_author`/humano antes de aprobar.
2. **Gate 2 no atribuye verdes globales.**
   - Si el proyecto solo usa `qa.test_command`, los TCs no se marcan automáticamente.
   - Para conservar el comportamiento anterior: `--trust-global-tests` (decisión explícita).
3. **Matriz vacía en Gate 3.**
   - Debe existir una exención registrada por Gate 2 (`--exempt-tests --exempt-reason`).
4. **`start` no sobrescribe specs.**
   - Para regenerar: `--force-specs`.
5. **Tooling de agentes protegido.**
   - `stash apply` requiere `--include-tooling` para pisar prompts/comandos.
   - `regenerate-agents` hace backup y puede ejecutarse con `--check`.
6. **Exit code 2.**
   - `approve docs/tests --no-wait` puede devolver `2` cuando escribió un handoff.
   - `run` lo interpreta como espera, no como fallo.
7. **Playwright headless.**
   - Para ver el navegador: `--headed`.
8. **Base branch.**
   - Proyectos con `master` deben funcionar sin cambios; pueden fijar `project.base_branch` explícitamente.

---

## 6. Evidencia de validación

### Ejecutado en este repo

```text
npm test -- --runInBand
  Test Suites: 29 passed, 29 total
  Tests:       223 passed, 223 total

npm run test:integration
  Passed: 140   Failed: 0   Total: 140

node --check <archivos modificados>
  sin errores
```

### Tests nuevos o ampliados

- `tests/qa/artifactValidator.test.js`
- `tests/discovery/validator.test.js`
- `tests/specs/writer.test.js`
- `tests/specs/generator.test.js`
- `tests/architecture/applyDiff.test.js`
- `tests/gates/checkMergeGate.test.js`
- `tests/gates/retryLoop.test.js`
- `tests/jira/selectPassed.test.js`
- `tests/scaffold/agentArtifacts.test.js`
- `tests/scaffold/prompts.test.js`
- `tests/qa/playwright.test.js`
- `tests/git/branches.test.js`
- `tests/integration_v1.js`

### No ejecutado

- Jira real: los tests usan mocks (`tests/jira/*`, `tests/gates/checkMergeGate.test.js`).
- Git remoto/PR real: los tests de Git usan repos temporales.
- ChromaDB/Ollama reales: Graphify se validó por código y suite; falta E2E con servicios activos.
- Playwright contra una app real: se validó el parser, filtros y modo headless, no un navegador con una app del proyecto.

---

## 7. Cómo validar en el proyecto

### 7.1 Instalación y versión

```bash
harness --version
# esperado: 1.45.0
```

### 7.2 Gate 1

1. Correr `harness start <TICKET>` sobre un ticket con discovery structurado.
2. Verificar que los specs se generan.
3. Refinar `requirements.md`/`design.md`/`tasks.md`.
4. Re-ejecutar `harness start <TICKET>`.
   - Esperado: los specs refinados se conservan y aparece `*.generated.md`.
5. Ejecutar `harness approve docs <TICKET>`.
   - Esperado: falla si queda una `Open question` o una task sin traza real.

### 7.3 Gate 2

1. Crear `qa_matrix.json` con un manual sin `steps`/`expected`.
2. Ejecutar `harness approve tests <TICKET>`.
   - Esperado: falla indicando el manual incompleto.
3. Corregir el manual y ejecutar de nuevo.
4. Si solo hay `test_command` global, verificar que no se marcan TCs sin `--trust-global-tests`.

### 7.4 Gate 3

1. Probar una matriz vacía sin exención.
   - Esperado: `approve merge` falla.
2. Ejecutar Gate 2 con `--exempt-tests --exempt-reason "..."`.
3. Reintentar el merge.
   - Esperado: pasa si el resto de gates está en verde.

### 7.5 Git/tooling

1. Modificar un prompt en `.harness/agents/prompts/`.
2. Ejecutar `harness start <TICKET>` o `harness approve docs <TICKET>`.
   - Esperado: el prompt no desaparece del working tree; si el checkout choca, falla con mensaje claro.
3. Ejecutar `harness stash apply <ref>` sobre un stash que contenga prompts.
   - Esperado: aborta salvo `--include-tooling`.
4. Ejecutar `harness regenerate-agents --check`.
   - Esperado: reporta diferencias sin escribir.

### 7.6 Operación sin TTY

1. Ejecutar `harness promote <path> --category lesson --approve` sin TTY.
   - Esperado: promueve.
2. Ejecutar sin `--approve`.
   - Esperado: error claro, sin prompt.
3. Ejecutar `harness approve docs <TICKET> --no-wait` cuando falta la matriz.
   - Esperado: exit code `2`, instrucciones escritas.

### 7.7 Graphify (opcional)

1. Con Chroma/Ollama activos, ejecutar `harness graphify-index --level 2`.
2. Verificar que el conteo incluye archivos fuera de los últimos 20 commits.
3. Ejecutar `harness graphify-query "<tema>"`.
   - Esperado: si Chroma está caído, se ve el error; si no hay resultados, se distingue de “nivel no disponible”.

---

## 8. Riesgos y limitaciones conocidas

- **Jira/Git reales no probados en esta sesión.** La lógica se validó con mocks y repos temporales. El proyecto debe ejecutar al menos un ticket completo en un entorno real.
- **Graphify quedó en el mínimo honesto.** Se corrigió `upsert`, `category`, fallback e índice completo; no se rediseñó la API de resultados ni se agregó un `graphify doctor` completo.
- **Manual tests.** La validación exige `steps`/`expected`, pero la ejecución manual sigue siendo responsabilidad del humano en Jira.
- **`package-lock.json` estaba en 1.2.0.** Se normalizó a 1.45.0 junto con `package.json`; no se modificaron dependencias.
- **Sin commit.** Este repo no está versionado en Git; los cambios están en disco.

---

## 9. Instalación / upgrade / rollback

### Upgrade

```bash
npm install -g harness-sdd-cli@1.45.0
harness --version
```

No se agregaron dependencias nuevas. El cambio de `package-lock.json` es solo de versión del paquete.

### Rollback

```bash
npm install -g harness-sdd-cli@1.44.0
harness --version
```

Si el proyecto tiene specs existentes, 1.45.0 los conserva; al volver a 1.44.0, `start` volverá a sobrescribirlos. Hacer backup de `progress/<TICKET>/specs/` antes del rollback.

---

## 10. Trazabilidad

- Reporte original: PRYE9Q2-18.
- Backlog local: `TICKETS.md` (sección “Implementación PRYE9Q2-18”).
- Changelog: `CHANGELOG.md` → `## 1.45.0 — 2026-11-02`.
- Versión: `package.json` y `package-lock.json` → `1.45.0`.

---

## 11. Mensaje sugerido para el proyecto

> Se publica `harness-sdd-cli@1.45.0` con la validación PRYE9Q2-18 y los cambios acumulados desde 1.44.0. La suite local pasa 223/223 tests y 140/140 checks de integración. Para aceptar la release, validar el checklist de la sección 2 en un ticket real con Jira/Git: especialmente Gate 1 estricto, Gate 2 sin verdes globales atribuidos, Gate 3 con exención registrada, specs existentes preservados y tooling de agentes fuera del stash. Graphify y deploy quedan como validación opcional según el proyecto los use.
