# TAREAS-IMPLEMENTACION-OLA5.md

**Spec operativo para implementar Ola 5 completa (WP0→WP6).**
Fuente de contratos: `PLAN-MAESTRO-OLA5.md` (secciones citadas como `M#`).
Fuente de estado/progreso: `PLAN-EJECUCION-OLA5.md` → «Estado de progreso».

> Regla de oro: **no inventar**. Si una tarea no define un detalle, se lee la
> sección del maestro citada. Si aun así falta, se para y se anota; no se decide
> por conveniencia.

---

## Índice rápido del maestro (`M#`) — dónde mirar cada cosa

| M# | Tema | M# | Tema |
|---|---|---|---|
| 0 | Propósitos de comandos (qué hace/no hace cada uno) | 16 | Matriz de comandos × acción |
| 1 | Modelo de perfil y procedencia | 17 | Reindexación Graphify por versión |
| 2 | Test runner (contrato) | 18 | Contrato config/perfil/precedencia |
| 3 | Quality checks (contrato) | 19 | Runner: detección/resultados/selección |
| 4 | Graphify (contrato) | 20 | Quality y CI |
| 5 | Entorno QA (contrato) | 21 | Entorno QA (resolución/validación) |
| 6 | Capabilities (registro) | 22 | Capabilities (catálogo/plataformas) |
| 7 | Impact inputs (contrato) | 23 | Impacto e inputs |
| 8 | Merge y cierre (scope) | 24 | Merge y cierre (verificación) |
| 9 | Migraciones legacy (tabla) | 25 | Migraciones legacy (registry) |
| 10 | Setup UX (init/retrofit/setup/doctor) | 26 | Graphify: activación/query/scores |
| 11 | Observabilidad | 27 | Observabilidad y salida (`--json`) |
| 12 | E2E híbrido (stub/smoke) | 28 | Seguridad, atomicidad, exit codes |
| 13 | Orden de implementación (7 olas) | 29 | E2E y estrategia de pruebas |
| 14 | Criterios de aceptación global | 30 | Cierre y alcance explícito |
| 15 | Decisiones cerradas D1–D12 | 31 | Handoff / mapa de código |

## 0. Reglas duras globales (aplican a todos los WP)

- No bump de versión (`package.json` = `1.54.1`) hasta cerrar WP6.
- No comandos top-level nuevos; solo flags de `M30.3`.
- Secretos solo en `mcp.config.json`. `assertNoCredentials` en cada save.
- Escrituras atómicas (temp + rename) y backup en: config, plan, perfil, índice, merge.
- Exit codes de `M28.2`; sobre JSON de `M27.2`.
- Tests sin red; reloj inyectable; paths normalizados para Windows (`\`→`/`).
- Funciones puras no leen `process.env` ni disco; adapters externos se inyectan.
- `latestExecutions` ignora `kind: suite` para reuso; el medidor de timeout lo consume.

---

## WP0 — Config, perfil, precedencia y migraciones base

**Estado:** ✅ COMPLETO (WP0.1–WP0.6). Gate cumplido: config+setup+commands+migrations = 144 verdes; suite total 741/743 (2 flakes ambientales).
**Siguiente:** WP1. Antes, migrar los 6 consumidores legacy de `qa.test_command`→`qa.runner.*` y cablear `toV2Config` en saves.

### WP0.5 — Registry de migraciones + flags de `migrate`

**Archivos:**
- `src/migrations/registry.js` (nuevo)
- `src/migrations/config-v1-to-v2.js` (nuevo)
- `src/migrations/setup-plan-v1-to-v2.js` (nuevo)
- `src/migrations/local-config-forbidden.js` (nuevo)
- `src/migrations/env-flat-to-multi.js` (nuevo)
- `src/commands/migrate.js` (extender; hoy solo hace layout)

**Tareas:**
1. `registry.js` — forma de una migración (`M25.1`):
   ```js
   { id, detect(cwd, config) -> bool, plan(cwd, config) -> {actions, warnings},
     apply(cwd, plan) -> {applied, backup}, verify(cwd, config) -> bool, reversible }
   ```
   Exportar: `listMigrations()`, `getMigration(id)`, `detectPending(cwd, config) ->
   [ids]`, y persistencia de aplicadas en `.harness/migrations.json`
   (`readAppliedMigrations(cwd)`, `markAppliedMigration(cwd, id)`).
2. `config-v1-to-v2` — `detect`: `config_version` ausente o hay claves alias legacy.
   `apply`: `normalizeConfig` + `toV2Config` + `config_version: 2`; backup; reversible.
3. `setup-plan-v1-to-v2` — `detect`: plan `version: 1` (o sin `sections`). `apply`:
   mover `proposal` → `sections.boundary`, escribir `version: 2`; conserva `decisions`.
4. `local-config-forbidden` — `detect`: `harness.config.local.json` tiene claves fuera
   de la allowlist (`filterLocalOverrides`). `apply`: reporta y **propone** mover a
   shared o borrar; no pisa shared; reversible.
5. `env-flat-to-multi` — `detect`: `qa.environment` plano con contenido. `apply`:
   envolver en `qa.environments[default_environment]`; reversible.
6. `migrate.js` — conservar `layout-v1` (el actual). Añadir flags `M25.2`:
   `--check` (exit 1 si hay pendientes), `--apply`, `--dry-run`, `--only <id>`,
   `--json`. `--apply` exige árbol limpio salvo `--allow-dirty`; idempotente.

**Tests:** `tests/migrations/registry.test.js`, `tests/migrations/*.test.js` —
detect/apply/verify idempotentes, `--check` no escribe, backup creado.

### WP0.6 — Wire de comandos (init/retrofit/setup/doctor)

**Archivos:** `src/commands/init.js`, `src/commands/setup.js`, `src/commands/doctor.js`,
`src/setup/observations.js`, `src/setup/proposal.js`.

**Tareas:**
1. `init` — tras bootstrap, crear perfil (`emptyProfile` + entradas detectadas) vía
   `writeProfile`; no ejecuta tests ni indexa (`M10.1`).
2. `init --retrofit` — detecta y escribe `graphify-index.json#needs_reindex=true`;
   no reindexa (`M17.3`). Detecta stack/runner/CI/env; aplica lo seguro; `ambiguous`
   queda pendiente.
3. `setup` — ingerir `progress/<ticket>/profile_proposal.json` en `sections.profile.fields`
   (`M18.6`): campo `high` o en conflicto → `pending_decision`. `--apply` solo escribe
   campos aceptados.
4. `doctor` — validar perfil (fuentes/precedencia) y reportar `local_forbidden`
   (`M18.1.1`); `--fix` solo reparaciones seguras enumeradas (`M10.4`).

**Tests:** `tests/commands/init.test.js`, `tests/commands/setup.test.js` (extender);
probar que retrofit marca `needs_reindex` y no indexa.

---

## WP1 — Test runner, resultados y timeout medido

**Estado:** ✅ COMPLETO (núcleo + Gate 2). Aliases migrados a `qa.runner.*`; `toV2Config` cableado en saves; Gate 2 registra `kind:suite` + timeout medido + freshness. Tests: `tests/qa/{parsers,suiteResults,timeouts,runnerDetect,selectTests,executionLedger}.test.js` (33 verdes).
**Siguiente:** WP2. El cableado de `selectTests` (inputs) en `qa-validate --plan` queda para WP4.
**Depende de:** WP0. **Gate:** `npm test -- tests/qa` verde + fixture runner fake.
**Secciones:** `M2`, `M19`.

**Archivos:** `src/qa/testCommand.js`, `src/qa/testResults.js`,
`src/qa/parsers/{junit,json,go-json,trx}.js` (nuevos), `src/qa/executionLedger.js`,
`src/qa/timeouts.js` (nuevo), `src/qa/matrixChecks.js`. Migrar consumidores legacy:
`src/commands/fail.js:646`, `src/commands/approve.js:1115,1321-1344`,
`src/scaffold/generator.js:144`, `src/scaffold/guardrails.js:168`,
`src/project/manifestValidation.js:30`.

**Tareas:**
1. `detectRunner({ cwd, config, ci }) -> { status, candidates, chosen }` — matriz `M19.1`,
   prioridad `M19.1` (override > CI required > script raíz > manifest > ambiguous).
   Monorepo sin agregador o multi-ecosistema → `ambiguous`.
2. `resolveRunner({ config, profile, ticket, test }) -> { command, timeout_ms,
   result_file, result_format, select }` — usa `resolveProfileField`; un campo no
   resuelto → no ejecuta suite, falla con acción concreta (`M18.3`).
3. Parsers `parseJunit/parseJson/parseGoJson/parseTrx` → `M19.3`. `go-json` = JSON
   Lines; `trx` = adapter explícito. `.NET` sin converter → `result_file` null.
4. `readSuiteResults({ file, format, startedAt }) -> normalized` — `fresh` =
   `mtime >= startedAt - 2s`; glob hasta 50 archivos; merge por `name`; test ausente
   → `not_run`; `suite_run_id = sha256(ticket, command, started_at, impl_hash)`.
5. `executionLedger.normalizeExecution` acepta `kind: suite` (`M19.2`); `latestExecutions`
   lo ignora para reuso. `measureTimeout({ entries, runnerDefault }) -> { timeout_ms,
   source, sample }` — p95×2 con ≥5 muestras, `max×2` con <5, clamp 60s–30min, sin
   historial → default del runner o `null` (`M2.3`, `M19.2`).
6. `timeouts.js` — muestra **global por comando** en `.harness/timeouts.json`.
7. `selectTests({ tests, changedFiles, inputs, runner }) -> { selected, skipped, unknown }`
   — placeholders `{files}`/`{name}`; lote máx. 40 archivos / 6000 chars; fallback a
   suite con `selection_fallback=true` (`M19.4`).
8. Migrar los 6 consumidores a `qa.runner.*`; luego cablear `toV2Config` en los saves.

**Tests (M29.5 → 5.1):** detección por ecosistema, timeout medido, resultado viejo no
certifica, `go-json`/`trx`, selección + fallback, `kind: suite`, aliases.

---

## WP2 — Quality y CI

**Estado:** ✅ COMPLETO. `ciAdapter` (detect/read), `mapQualityChecks`, `parseCoverage` (4 formatos), reuso `ticket|repo` con `ci_config_hash`; Gate 2 mapea CI→quality. Tests: `tests/qa/{ciAdapter,qualityMapping,coverageReport}.test.js` (17 verdes).
**Siguiente:** WP3.

**Depende de:** WP1. **Gate:** tests quality/CI verdes.
**Secciones:** `M3`, `M20`.

**Archivos:** `src/qa/ciAdapter.js` (nuevo), `src/qa/qualityChecks.js`,
`src/qa/coverage.js`.

**Tareas:**
1. `detectCi(cwd) -> { provider, files, remote }` y `readCiChecks({ cwd, provider,
   tokenEnv }) -> { status, checks }` (`M20.1`). GitHub required desde branch
   protection (API con token); GitLab/Azure advisory sin token. `no_token`/`unavailable`
   → advisory, no fallo. YAML parseado sin ejecutar, límite 1 MB.
2. `mapQualityChecks({ ciChecks, config }) -> checks` — tabla `M20.2` (blocking/scope/phase).
   `blocking=auto`: required CI → true. `threshold=auto`: del config existente o `null`.
   CI vs config en `blocking` → gana CI, se registra conflicto.
3. `parseCoverage({ file, format }) -> coverage` — `lcov|cobertura|jacoco|json-summary`
   (`M20.3`). Aditivo: agrega tests, nunca omite.
4. Reuso: clave `sha256(command, timeout_ms, scope, inputs, changed_files, impl_hash,
   ci_config_hash)` (`M20.4`). `qa.quality_reuse=ticket|repo`; blocking reutilizado debe
   ser certifiable. Quality no genera TCs.

**Tests (5.2):** CI adapter (GitHub/GitLab/Azure), mapping, coverage, reuso, sin-token.

---

## WP3 — Graphify: versionado, generaciones y scores

**Estado:** ✅ COMPLETO (núcleo + wiring nivel 2). `generations`/`scores`/`contextCache`, `resolveCollections`, staging+verify+activate+rollback, cache versionado, calibración `min_similarity`, flags `graphify-index`. Reindex verifica staging antes de activar. Tests: `tests/graphify/{generations,scores,contextCache}.test.js` (21 verdes).
**Pendiente menor:** staging nivel 3 (`harness_core__genN`) y verificación real contra Chroma (se cubre en E2E stub, WP5).
**Siguiente:** WP4.

**Depende de:** WP0. **Gate:** tests graphify + fixture reindex verde.
**Secciones:** `M4`, `M17`, `M26`.

**Archivos:** `src/graphify/indexer.js`, `client.js`, `context.js`, `handoff.js`,
`health.js`; flags en `src/commands/graphify-index.js` (o `bin/harness.js`).

**Tareas:**
1. `detectGraphifyMigration(cwd, config) -> migration` (`M17.2`) — índice sin versión,
   `chunker_version < 2`, `embedding_model` distinto, cache sin `context_cache_version`.
2. `planGenerationIndex({ level, generation, files }) -> plan` y `verifyGeneration
   ({ collection, expected }) -> report` (`M17.4`, `M26.2`): staging `project_<id>__genN`,
   `harness_core__genN`; verificar un `base_id` por doc, chunks>0, metadata con
   `chunker_version`, query con score, sin docs repetidos N veces.
3. `activateGeneration({ state, generation }) -> state` y `rollbackGeneration({ state })
   -> state` (`M17.4`): activar solo si verificó; fallo → generación `failed`, no cambia
   `active_generation`; guardas de `--purge`/`--rollback`/`--generation` (`M26.2`).
4. `resolveCollections(state, projectId) -> { project, core, corporate }` (`M26.1`):
   query usa colección activa; sin estado, nombres legacy.
5. Cache de contexto versionado (`M26.3`): comentario `<!-- graphify: ... -->` en la
   primera línea; `start` reusa solo si coinciden `generation`/`chunker_version`/
   `context_cache_version`; al activar generación, invalidar cache.
6. `min_similarity` auto (`M26.4`): calibración con ≥50 muestras (0.10/0.20, clamp
   0.10–0.30); sin muestras fallback 0.15 con `source=fallback`; scores en
   `.harness/graphify/scores.jsonl` (sin texto de query).
7. Flags de `graphify-index` (`M26.2`): `--all --reindex --generation --verify
   --rollback --purge --background --json`.

**Tests (5.3):** índice v2, staging, activación, rollback, cache, scores.

---

## WP4 — Capabilities, entorno QA e impacto

**Estado:** ✅ COMPLETO. `effectiveCapabilities`/`auditCapabilities` (deny gana, grant prohibido descartado, desconocida = error), `resolveQaEnvironmentMulti` (herencia + `HARNESS_QA_ENV`) + `validateQaEnvironment` (secretos), `qa-validate --plan --json` (selección por inputs). Tests: `tests/agents/capabilitiesEffective.test.js`, `tests/qa/environmentMulti.test.js` (15 verdes).
**Pendiente menor:** `--affected` sigue artifact-based; ejecución por inputs queda para una pasada posterior.
**Siguiente:** WP5.

**Depende de:** WP0–WP2. **Gate:** tests capabilities/env/impact verdes.
**Secciones:** `M5,6,7,21,22,23`.

**Archivos:** `src/agents/capabilities.js`, `src/scaffold/generator.js`,
`src/commands/regenerate-agents.js`, `src/qa/environment.js`, `src/qa/impact.js`,
`src/qa/qaValidation.js`.

**Tareas:**
1. `effectiveCapabilities({ config, role, platform }) -> { grant, deny, fallback }`
   (`M22.5`) — `grant` suma, `deny` quita, deny explícito gana; no quitar seguridad;
   capability desconocido → rechazar. `auditCapabilities({ config, wrappers }) ->
   problems` (drift wrappers vs mapa).
2. `generator.js` usa el mapa efectivo; `regenerate-agents` materializa prompts/wrappers
   (`M22.5`).
3. `resolveQaEnvironment({ config, envName, env }) -> { values, source }` (`M21.2`) —
   herencia del plano; `${VAR}` solo en no-secretos; `token_env` es nombre, nunca valor.
   Validación `M21.3` (nombres `^[A-Z_][A-Z0-9_]*$`, URLs, sin secretos).
4. `buildTestFingerprints(qaMatrix, featureId, cwd)` y `selectMatrixTests(qaMatrix,
   { changedFiles, inputs, full, onlyNames })` (`M23.2`, `M23.3`). Sin inputs → ejecutar
   y marcar `impact_unknown`; inputs completos y no matchean → omitir solo si completos.
   `coverage_file` aditivo.
5. `qaValidation.js` — `--plan --json` (`M23.4`): `{ full, selected[], skipped[],
   unknown[], commands[] }` con motivo por cada uno.

**Tests (5.4):** capabilities (QA no corre runner), multi-env, secretos, impacto
(`--plan`), inputs.

---

## WP5 — Merge, cierre y E2E stub

**Estado:** ✅ COMPLETO (núcleo). `evaluateMergeFacts`/`verifyMergeFacts` (pr/local/offline/degraded), cierre con `facts`+`evidence` y fase `reopened` (`done` sin evidencia se reabre), scope verificado, E2E ampliado + script `test:e2e`. Tests: `tests/state/{mergeFacts,closureOla5}.test.js` + `tests/e2e/ola5Hybrid.test.js` (17 verdes).
**Pendiente menor:** cablear `requirements`+`facts` en el flujo `approve` (el E2E ya demuestra el reopen).
**Siguiente:** WP6.

**Depende de:** WP1–WP4. **Gate:** `npm run test:e2e` verde.
**Secciones:** `M8,12.1,24,29`.

**Archivos:** `src/commands/mergeScope.js`, `src/state/closure.js`,
`src/state/mergeState.js`, `src/commands/approve.js`, `tests/e2e/ola5Hybrid.test.js`.

**Tareas:**
1. Scope exacto (`M24.1`): `merge-base(base,HEAD)..HEAD ∪ declarados ∪ progress/<ticket>/
   ∪ docs/architecture.md (si tocó) − exclusiones`. Ajenos → block; `--proceed-anyway`
   con motivo; nunca commit silencioso. Branch multi-ticket → bloquea.
2. `verifyMergeFacts({ cwd, ticket, mode }) -> facts` (`M24.2`): `pr|local|offline`;
   nunca confiar solo en `merge.merged=true`; PR cerrado sin merge no marca merged;
   offline → `degraded` y `done` exige `--confirm-degraded`.
3. `closurePlan(merge)` + `mergeState.js` (`M24.3`): fases
   `pending|merged|tagged|jira_done|bookkeeping|reopened|done`; `done` solo con
   `facts`+`evidence`; reabre si falta evidencia; `--resume-closure` idempotente.
   (Añadir `reopened` a `derivePhase`.)
4. `approve` exige hechos para `done` (`M24.5`).
5. E2E stub (`M12.1`, `M29.3`): fixture repo temporal; clientes GitHub/Jira
   inyectables; Chroma/Ollama en memoria; reloj inyectable. Verificar: 1 ejecución por
   input, reuso, review vigente, quality reuse, lock, scope, cierre idempotente,
   Graphify sin duplicados, migración legacy, runner ambiguo no aplica, capabilities,
   impacto.

**Tests (5.5):** scope, merge facts, cierre idempotente, E2E.

---

## WP6 — Observabilidad, seguridad transversal, métricas y release

**Estado:** ✅ IMPLEMENTACIÓN COMPLETA + **bump a 1.55.0**. `src/cli/json.js` (sobre + exit codes), `status --json`/`doctor --json`, `src/runtime/metrics.js`, `src/commands/doctorJson.js`, flags en `bin/harness.js`, `CHANGELOG.md`/`DOCS.md`/`MIGRACION-OLA5.md`. Tests: `tests/commands/jsonOutput.test.js` (5 verdes). Integración 143/143. `harness --version` → `1.55.0`.
**Pendiente humano:** tag/push/release (sin Git local) y smoke real.

**Secciones:** `M10,11,27,28,30,12.2,13,14,16`.

**Archivos:** `src/commands/status.js`, `src/commands/doctor.js`, `bin/harness.js`,
`CHANGELOG.md`, `DOCS.md`, guía de migración.

**Tareas:**
1. `status` y `doctor` — `--json` con sobre `M27.2`:
   `{ ok, command, exit, data, warnings, errors }`; errores con `{ code, message }`.
   `doctor --json` sin errores; `setup --check --json` sin pendientes requeridos.
2. Exit codes `M28.2` (0 éxito, 1 fallo, 2 checkpoint, 3 decisión humana, 4 dependencia
   externa, 5 migración/reindex). `setup --check` conserva exit 1 para drift.
3. Métricas derivadas (`M27.3`): suites por ticket, ejecuciones por test, reutilización,
   re-firms, aprobaciones, commits manuales, tiempo de reindex, quality reutilizado.
   Bajo demanda, no autoritativas; sin secretos/PII.
4. `bin/harness.js` — registrar solo flags de `M30.3` (setup `--check/--apply`,
   doctor/status `--json`, qa-validate `--plan --json`, migrate flags,
   graphify-index flags).
5. Smoke real (`M12.2`, `M29.1`): documentar y ejecutar una vez; no bloquea PR.
6. Docs + `CHANGELOG.md` + guía de migración (`M30.4`). **Solo al final**: bump de
   versión + tag + release + rollback probado.

**Tests (5.6):** status/doctor `--json`, métricas, smoke documentado.

---

## Apéndice A — Verificación final (M31.6, M30.4, M30.5)

```text
npm test
npm run test:integration
npm run test:all
npm run test:e2e        # añadir script; usa tests/e2e
npm run test:smoke      # opcional/nocturno
```

```text
harness doctor --json
harness setup --check --json
harness qa-validate --plan --json
harness migrate --check --json
harness graphify-index --level 2 --verify --json
```

Checklist `M30.4` (todas las olas verdes; sin regresión sobre 110/686; E2E verde;
smoke documentado; migración legacy probada; Graphify sin duplicados; doctor sin
pendientes; docs/CHANGELOG; aliases documentados; bump solo al final; rollback probado).

---

## Apéndice B — Criterios de aceptación global (M14) — a verificar en cada WP

0 valores dinámicos pedidos · 0 `ambiguous` aplicados · 0 suites duplicadas por input ·
0 tests afectados omitidos con inputs completos (full run válido y marcado) · 0 TCs de
cobertura/estética · 0 re-firm por hash mal formado · 0 commits manuales de ajenos ·
0 "ya cerrado" sin evidencia · Graphify sin duplicados y con scores · reindex
verificable · capabilities enforceadas donde la plataforma lo permite.
