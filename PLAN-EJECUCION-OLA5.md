# PLAN DE EJECUCIÓN — Ola 5

**Derivado de:** `PLAN-MAESTRO-OLA5.md` (diseño cerrado).
**Objetivo:** nada queda fuera ni parcialmente implementado; 7 work packages con
dependencias estrictas y gates de aceptación.

> **Este archivo es la fuente única de estado.** Cualquier modelo que retome la
> implementación debe leer primero «Estado de progreso» y luego `PLAN-MAESTRO-OLA5.md`
> (orden de la sección 31.1). No rehacer lo ya marcado como HECHO.

---

## Estado de progreso (WP0–WP6 implementación COMPLETA — release final pendiente — 2026-12-02)

### HECHO

| Pieza | Archivos | Resultado |
|---|---|---|
| Aliases/normalización | `src/config/normalize.js` (nuevo) | `normalizeConfig`, `toV2Config`, `stableStringify`, `configSha256` |
| Schema aditivo+nullable | `src/config/schema.js` | `config_version`, `qa.runner`, `qa.environments`, `qa.default_environment`, `qa.quality_reuse`, `qa.impact.{mode,select,coverage_file}`, `agents.capabilities`, `closure`, `result_format` (`go-json`/`trx`), `quality[].inputs`, `min_similarity` nullable |
| Loader por capas | `src/config/loader.js` | allowlist local, `shared_sha256`/`local_sha256`, ignorar local en CI, `loadEffectiveConfig`, `assertNoCredentials` en saves, `saveLocalConfig` rechaza prohibidas |
| Perfil | `src/config/profileFields.js` + `src/config/profile.js` (nuevos) | registro de campos, `resolveProfileField` (precedencia 18.3), `entryExpired`, `readProfile`/`writeProfile` (atómico+lock+backup), `checkProfileHealth` |
| Plan v2 | `src/setup/plan.js` | `PLAN_VERSION=2`, `sections.boundary`, `emptySections`, `planBoundary`, migración v1→v2 |
| **Migraciones (WP0.5)** | `src/migrations/{base,registry,config-v1-to-v2,setup-plan-v1-to-v2,local-config-forbidden,env-flat-to-multi}.js` (nuevos); `src/commands/migrate.js`; `bin/harness.js` | registry con detect/plan/apply/verify, `.harness/migrations.json` (idempotencia); flags `migrate --check/--apply/--dry-run/--only/--json/--allow-dirty`; layout legacy preservado |
| **Wire de comandos (WP0.6)** | `src/config/profileDetect.js`, `src/config/profileProposal.js`, `src/graphify/migrationState.js` (nuevos); `src/commands/init.js`, `src/commands/setup.js`, `src/commands/doctor.js` | `init` escribe perfil detectado; `retrofit` marca `needs_reindex`; `setup --check` ingiere `profile_proposal.json`; `doctor` reporta salud del perfil |
| Tests | `tests/config/{normalize,profile,profileDetect,profileProposal}.test.js`, `tests/migrations/registry.test.js` (nuevos); ampliados `loader/plan` | suite total: 115 suites / 743 tests |
| **Runner (WP1)** | `src/qa/{runnerDetect,suiteResults,timeouts,selectTests}.js` + `src/qa/parsers/{common,junit,json,go-json,trx,index}.js` (nuevos); `src/qa/executionLedger.js` (`kind:suite`); `src/qa/testCommand.js` (`qaRunner`); consumidores `fail/approve/generator/guardrails/manifestValidation` migrados a `qa.runner.*` | detect/resolve runner, parsers `junit/json/go-json/trx`, `readSuiteResults` (fresh+merge+`suite_run_id`), timeout medido global, `selectTests` por inputs, Gate 2 registra suite + freshness. `toV2Config` cableado en saves (alias cerrado). Tests: `tests/qa/{parsers,suiteResults,timeouts,runnerDetect,selectTests,executionLedger}.test.js` |
| **Quality/CI (WP2)** | `src/qa/ciAdapter.js` (nuevo); `src/qa/qualityChecks.js` (+`mapQualityChecks`,`classifyQualityCommand`,reuso `ticket|repo` con `ci_config_hash`); `src/qa/coverage.js` (+`parseCoverage`) | `detectCi`/`readCiChecks` (GitHub/GitLab/Azure, sin ejecutar, límite 1 MB), blocking derivado de CI, `parseCoverage` (`lcov/cobertura/jacoco/json-summary`), Gate 2 mapea CI→quality + `ci_config_hash` + `reuse`. Tests: `tests/qa/{ciAdapter,qualityMapping,coverageReport}.test.js` |
| **Graphify (WP3)** | `src/graphify/{generations,scores,contextCache}.js` (nuevos); `src/graphify/{indexer,handoff,client,migrationState}.js`; `src/commands/graphify-index.js` (nuevo); `bin/harness.js` | `detectGraphifyMigration`, `resolveCollections`, `planGenerationIndex`/`verifyGeneration`/`activateGeneration`/`rollbackGeneration`; reindex **verifica staging antes de activar**; cache versionado (start no usa cache viejo); calibración `min_similarity` (≥50 muestras, clamp 0.10–0.30); flags `graphify-index --check/--verify/--reindex/--generation/--rollback/--purge/--all/--json`. Tests: `tests/graphify/{generations,scores,contextCache}.test.js` |
| **Capabilities/env/impact (WP4)** | `src/agents/capabilities.js` (+`effectiveCapabilities`,`auditCapabilities`,`validateCapabilityOverrides`); `src/qa/environment.js` (+`resolveQaEnvironmentMulti`,`validateQaEnvironment`); `src/scaffold/generator.js`; `src/commands/qa-validate.js`; `bin/harness.js` | mapa efectivo por rol (deny gana; grant prohibido descartado; capability desconocida = error), auditoría wrappers vs mapa, entorno multi-entorno con herencia + validación de secretos, `qa-validate --plan --json` (selección por inputs con `selected/skipped/unknown`). Tests: `tests/agents/capabilitiesEffective.test.js`, `tests/qa/environmentMulti.test.js` |
| **Merge/cierre/E2E (WP5)** | `src/state/mergeFacts.js` (nuevo); `src/state/closure.js` (+`reopened`,`verifyClosureEvidence`); `src/state/mergeState.js`; `src/commands/mergeScope.js` (verificado); `tests/e2e/ola5Hybrid.test.js`; `package.json` (`test:e2e`) | `evaluateMergeFacts`/`verifyMergeFacts` (pr/local/offline/degraded), cierre con `facts`+`evidence` y fase `reopened` (done sin evidencia se reabre), scope (declarado+ticket dir, ajenos unscoped), E2E ampliado (scope/impacto/capabilities/graphify/migración/cierre/merge facts), script `test:e2e`. Tests: `tests/state/{mergeFacts,closureOla5}.test.js` |
| **Observabilidad/cierre (WP6)** | `src/cli/json.js`, `src/runtime/metrics.js`, `src/commands/doctorJson.js` (nuevos); `src/commands/{status,doctor}.js`; `bin/harness.js`; `CHANGELOG.md`, `DOCS.md`, `MIGRACION-OLA5.md` | sobre JSON `{ok,command,exit,data,warnings,errors}` + exit codes, `status --json` / `doctor --json` (perfil, graphify, capabilities, cierre), métricas derivadas del ledger, flags registrados, CHANGELOG de Ola 5 + catálogo DOCS + guía de migración. Tests: `tests/commands/jsonOutput.test.js` |

### PENDIENTE (cierre de release)

- **Correcciones post-CRM:** ✅ implementadas F1–F6 y **bump a 1.55.1** (spec en `CORRECCIONES-OLA5-CRM.md`). Tag/push/release pendientes (sin Git local).
- **F7 (detección conectada):** ✅ F7.1–F7.4 implementados (spec en `F7-DETECCION-CONECTADA.md`). Gate 2 usa `resolveRunner`/`detectRunner`.
- **Bump aplicado:** `package.json`/`package-lock.json` en **1.55.0**; `harness --version` → `1.55.0`; CHANGELOG finalizado (`## 1.55.0 — Ola 5`). Las correcciones irían a **1.55.1** al final (gated).
- **Falta (humano, sin Git local):** `git add/commit`, `git tag v1.55.0`, `git push --tags` y crear el release; además probar el rollback de release en el entorno real.
- **Smoke real** (OpenCode/Claude + Postgres + Chroma/Ollama): pendiente en entorno real.
- Refinamientos menores opcionales (no bloquean): cablear `requirements`+`facts` en `approve`; `--affected` por inputs; staging nivel 3 (core).

### Decisiones de diseño YA TOMADAS (no re-derivar)

1. `normalizeConfig` es **aditivo**: eleva `qa.test_command`→`qa.runner.command` **sin borrar** el alias legacy. Los 6 consumidores legacy (`fail.js:646`, `approve.js:1115,1321-1344`, `generator.js:144`, `guardrails.js:168`, `manifestValidation.js:30`) se migran a `qa.runner.*` **en WP1**. `toV2Config` (strip) está listo pero **no** cableado en saves todavía.
2. `resolveProfileField` trata `config` como **efectiva** (local+shared ya resuelto por `loadEffectiveConfig`). Precedencia: `ticket/test > config > perfil > fallback`.
3. Allowlist local usa semántica de prefijo: una entrada `x` permite `x` y `x.*`. `filterLocalOverrides` desciende nodos intermedios y solo prohíbe hojas/subárboles sin descendiente permitido.
4. `config_sha256`/`shared_sha256`/`local_sha256` usan `stableStringify` (claves ordenadas).
5. `config-v1-to-v2` es aditivo (conserva alias); el strip de aliases ocurre en WP1 con `toV2Config`.

### Baseline de tests (sin regresiones de WP0)

`npm test`: **131 suites / 850 tests; 846 verdes**. Los fallos son **flakes de carga/entorno** (preexistentes; pasan aislados):
- `tests/qa/checkPreflight.test.js`: relay WSL de `bash` + `spawnSync powershell ETIMEDOUT`.
- `tests/setup/apply.test.js`, `tests/git/stashPrune.test.js`, `tests/gates/checkTestsGate.test.js`: timeout de 5 s bajo carga paralela (pasan aislados en ~2–8 s).

Integración: `npm run test:integration` → **143/143**. E2E: `npm run test:e2e` → 2 verdes. `harness --version` → `1.55.0` (bump minor aplicado).

### Reglas duras (inviolables)

- **Bump de versión:** aplicado a **1.55.0** al cerrar WP6. Tag/push/release pendientes (no hay Git local); rollback de release a probar en entorno real.
- No agregar comandos top-level; solo flags de la sección 30.3.
- No escribir credenciales fuera de `mcp.config.json`.
- Tests sin red; reloj inyectable; paths normalizados para Windows.

---

## 0. Estructura canónica (reconcilia secciones 13 y 31.4)

Se adopta el desglose de la sección 31.4 (7 olas). La sección 13 del maestro
queda reescrita para coincidir. No se abre un paso sin que el anterior esté verde.

| WP | Nombre | Depende de | Secciones del maestro |
|---|---|---|---|
| WP0 | Config, perfil, precedencia y migraciones base | — | 1, 9, 16, 18, 25 |
| WP1 | Test runner, resultados y timeout medido | WP0 | 2, 19 |
| WP2 | Quality y CI | WP1 | 3, 20 |
| WP3 | Graphify: versionado, generaciones, scores | WP0 | 4, 17, 26 |
| WP4 | Capabilities, entorno QA e impacto | WP0–WP2 | 5, 6, 7, 21, 22, 23 |
| WP5 | Merge, cierre y E2E stub | WP1–WP4 | 8, 12.1, 24, 29 |
| WP6 | Observabilidad, seguridad transversal, métricas, release | WP5 | 10, 11, 12.2, 13, 14, 27, 28, 30 |

Secciones transversales: 0 y 15 son restricciones aplicables a todos; 28
(seguridad/atomicidad/exit-codes) se cumple en cada WP; 31 es este plan.

---

## 1. Correcciones al documento maestro (aplicadas antes de codificar)

1. Sección 13 reescrita con 7 olas (ver arriba).
2. `reopened` añadido al enum de fase de cierre (24.3 y `derivePhase`).
3. `qa.impact.mode` con enum `declared | full`.
4. `suite_run_id` definido: `sha256(ticket, command, started_at, impl_hash)`.
5. `min_similarity` nullable en schema (`null` = usar capa inferior).
6. Punto único de normalización de aliases (`normalizeConfig`).
7. Registro de campos de perfil (`src/config/profileFields.js`) como fuente única
   de campo/allowlist/seguridad.
8. Muestra de timeout **global por comando** en `.harness/timeouts.json` (no por
   ticket, que carece de historial en tickets nuevos).
9. Parsers explícitos `src/qa/parsers/{junit,json,go-json,trx}.js`.
10. Lista cerrada de reparaciones seguras de `doctor --fix`.
11. Idempotencia de migraciones persistida en `.harness/migrations.json`.
12. Schema: añadir `qa.quality_reuse` y `qa.impact.{coverage_file,mode,select}`
    (ya en ejemplos, ausentes en la lista de huecos de 31.2).

---

## 2. Entregables por work package

### WP0 — Config, perfil, precedencia y migraciones base
- `src/config/schema.js`: aditivo + nullable (`config_version`, `qa.runner`,
  `qa.environments`, `qa.quality_reuse`, `agents.capabilities`, `closure`,
  `result_format` con `go-json`/`trx`, `quality[].inputs`, `impact.*`).
- `src/config/loader.js`: allowlist local, hashes por capa (`shared_sha256`/
  `local_sha256`), ignorar local en CI, `assertNoCredentials` en saves.
- `src/config/profile.js` + `src/config/profileFields.js`: perfil con procedencia,
  `resolveProfileField`, escritura atómica + lock, `normalizeConfig`.
- `src/setup/plan.js` (v2 con `sections`), `observations.js`, `proposal.js`,
  `apply.js`, `commands/setup.js`, `commands/init.js`, `commands/doctor.js`.
- `src/migrations/registry.js` + `commands/migrate.js`: `--check/--apply/--only/
  --json`, idempotente.
- **Gate:** tests de precedencia/allowlist/aliases/migración v1↔v2 verdes;
  `setup --check` muestra fuentes sin romper configs viejas.

### WP1 — Runner, resultados, timeout
- `src/qa/testCommand.js` (detector por ecosistema), `src/qa/testResults.js` +
  `src/qa/parsers/*`, `src/qa/executionLedger.js` (`kind: suite`),
  `src/qa/matrixChecks.js`.
- `detectRunner`, `resolveRunner`, `measureTimeout` (p95×2, clamp 60s–30min),
  `readSuiteResults` (`fresh`, `suite_run_id`), selección con fallback a suite.
- **Gate:** inequívoco se aplica, `ambiguous` no; fixture runner fake; timeout
  con fuente.

### WP2 — Quality y CI
- `src/qa/ciAdapter.js` (GitHub/GitLab/Azure, YAML size-limited),
  `src/qa/qualityChecks.js`, `src/qa/coverage.js`.
- `detectCi`, `readCiChecks`, `mapQualityChecks`, `parseCoverage`, reuso por
  clave sha256.
- **Gate:** required→blocking; sin token→advisory; quality no genera TCs.

### WP3 — Graphify
- `src/graphify/indexer.js`, `client.js`, `context.js`, `handoff.js`,
  `health.js`.
- `detectGraphifyMigration`, `planGenerationIndex`/`verifyGeneration`/
  `activateGeneration`/`rollbackGeneration`, `resolveCollections`, cache
  versionado, `min_similarity` auto.
- **Gate:** legacy reindexa a `__genN` staging y activa solo si verifica; sin
  duplicados; rollback conserva generación anterior.

### WP4 — Capabilities, entorno, impacto
- `src/agents/capabilities.js` (grant/deny, auditoría, invariantes),
  `src/scaffold/generator.js`, `commands/regenerate-agents.js`,
  `src/qa/environment.js`, `src/qa/impact.js`, `src/qa/qaValidation.js`.
- `effectiveCapabilities`/`auditCapabilities`, `resolveQaEnvironment`,
  `buildTestFingerprints`/`selectMatrixTests`, `qa-validate --plan`.
- **Gate:** QA no corre runner directo; reviewer no escribe source; inputs
  completos ⇒ 0 afectados omitidos.

### WP5 — Merge, cierre, E2E
- `src/commands/mergeScope.js`, `src/state/closure.js`, `src/state/mergeState.js`
  (verificación de hechos), `src/commands/approve.js`, `tests/e2e/ola5Hybrid.test.js`.
- `verifyMergeFacts` (pr/local/offline/degraded), cierre por fases con
  `facts`+`evidence`, `--resume-closure` idempotente, E2E determinista.
- **Gate:** 0 commits ajenos; 0 "done" sin evidencia; E2E verde.

### WP6 — Observabilidad, seguridad, release
- `src/commands/status.js`, `doctor.js` (`--json`), `bin/harness.js` (flags 30.3),
  `CHANGELOG.md`, `DOCS.md`, guía de migración.
- `--json` en status/doctor/setup/qa-validate/migrate, exit codes 28.2,
  métricas derivadas, smoke real, bump de versión solo al final + rollback.
- **Gate:** checklist 30.4 completo; baseline sin regresiones.

---

## 3. Orden y verificación

Baseline antes de WP0:

```text
npm test
npm run test:integration
```

Nuevos scripts al final:

```text
npm run test:e2e        # stub determinista
npm run test:smoke      # real/nocturno
```

Verificación manual mínima:

```text
harness doctor --json
harness setup --check --json
harness qa-validate --plan --json
harness migrate --check --json
harness graphify-index --level 2 --verify --json
```

---

## 4. Riesgos vigilar

- `normalizeExecution` corrompería `kind: suite` a `acceptance` (WP1, riesgo
  más alto de regresión).
- `mergeConfig` local-pisa-todo hasta activar allowlist (WP0 primero).
- Regresión de 110 suites / 686 tests: confirmar baseline antes de empezar.
- Windows: normalizar paths (`\`→`/`) en globs/scope/Graphify.

---

## 5. Decisiones que no se reabren

- 7 work packages (31.4) como estructura canónica.
- `reopened` es fase de cierre válida.
- Muestra de timeout global por comando.
- `impact.mode ∈ {declared, full}`.
- `suite_run_id = sha256(ticket, command, started_at, impl_hash)`.
- Resto de decisiones D1–D12 de la sección 15 del maestro.
