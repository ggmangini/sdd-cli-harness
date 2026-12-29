# Plan y diseño — Cambio de fase de QA + fixes PRYE9Q2-730

> Documento autocontenido para que un agente (`deepseek-v4.1-flash`) pueda ejecutarlo de principio a fin **sin contexto adicional**.
> Repo: `D:\github\harness-sdd-cli-v1.2\harness-sdd-cli` (CLI `harness-sdd-cli`, `package.json` 1.55.2, rama `main`).
> Estado de referencia: el código fuente **ya contiene** los fixes F1–F8 de PRYE9Q2-34 (marcados `Unreleased` en `CHANGELOG.md`): `confirm` en core review, `contracts[]` + `harness:arch-resolutions`, `edge_cases[]`, credenciales `unverified`/`probe`, `reviewScope`/`qaCoverageContract`, `qa-validate --self-test`, MCP read-only, `harness base commit`, preguntas/arquitectura. **No los reimplementes**; tomalos como base.

---

## 0. Resumen ejecutivo

1. **Cambio de fase de QA:** hoy el flujo es `specs → QA matriz/TCs → programador implementa`. El objetivo es `specs → programador implementa → QA matriz/suite/TCs → Gate 2 (tests + review) → merge`. La matriz deja de ser "guía de diseño del programador" y pasa a ser "validación de QA sobre la implementación real".
2. **Fixes PRYE9Q2-730:** 17 issues (CLI-1..9, P-1..8). Sólo `CLI-3`/`P-4` (testMatch de Playwright) y parte de `CLI-4`/`P-6`/`CLI-9`/`CLI-2` se benefician del cambio de fase; el resto son fixes independientes.
3. **Orden de ejecución:** primero los fixes independientes (Fase 1..5), después el cambio de fase (Fase 6), y al final migración/backcompat, regeneración de agentes, suite y release (Fase 7).

---

## 1. Objetivo y alcance

### 1.1 Objetivo
- Reordenar el pipeline para que **QA valide después de la implementación** (ciclo humano correcto), sin romper `harness start/docs/tests/run` ni el modo humano `/harness-start|docs|tests` ni `/harness-run`.
- Corregir todos los issues atribuibles al CLI y a los prompts de agentes del reporte **PRYE9Q2-730**.

### 1.2 Fuera de alcance
- Documentación del proyecto CRM (`docs/architecture.md`, `docs/lecciones.md`, etc.): se trabaja aparte.
- Reescritura de la capa Graphify (niveles/índice): ya resuelta en 1.55.2 y migraciones.
- Reglas específicas de Twenty/PostgreSQL: el CLI y los prompts se mantienen agnósticos; esos nombres sólo aparecen como ejemplos en tests o configuración del proyecto.
- Checks nativos MCP con escritura (`checks[].mcp` + `mode:write`): fase opcional previa ya implementada; no se reabre.

### 1.3 Cómo verificar (comandos base)
```powershell
cd D:\github\harness-sdd-cli-v1.2\harness-sdd-cli
node --check <archivo>                    # sintaxis de un archivo
npx jest tests/<path> --runInBand         # suite focalizada
npm test -- --runInBand                   # suite completa
npm run test:integration                  # integración
node bin/harness.js <comando> --help      # comportamiento CLI
```

---

## 2. Estado actual (línea base)

### 2.1 Flujo vigente
1. `harness start <T>` → preflight → **discovery** → arquitecto (si `arch_impact`) → `spec_author` → specs.
2. `harness approve docs <T>` (Gate 1) → valida specs, detecta integraciones, espera/valida **matriz QA**, aprueba matriz, **reconcilia TCs en Jira**, transiciona `spec_ready → in_progress`, handoff al programador.
3. `harness approve tests <T>` (Gate 2) → valida `impl.json`/`tests_run`, detecta cambio de matriz, re-aprueba/reconcilia TCs, corre QA/checks + suite (retry loop), handoff/espera reviewer (`review.json`), sello, marca TCs `Done`.
4. `harness approve merge <T>` (Gate 3) → checkMergeGate, diff, versionado, `--promote-core`, merge/squash, bookkeeping, tag/closure.

### 2.2 Mapa de archivos y funciones clave
| Área | Archivo | Funciones / responsabilidad |
|---|---|---|
| Gates | `src/gates/checkpoint.js` | `checkDocsGate`, `checkTestsGate`, `checkMergeGate` |
| Orquestación | `src/commands/approve.js` | `approveDocs` (Gate 1), `approveTests` (Gate 2), `approveMerge` (Gate 3); `reviewIsCurrent`, `stampReviewScopeHash`, `writeReviewHandoff`, `writeReviewSnapshot` |
| Start | `src/commands/start.js` | preflight (`runEnvironmentPreflight`, `mcp_catalog`), discovery handoff, generación de specs |
| TCs | `src/jira/reconcile.js` | create/update/retire de test cases |
| Matriz | `src/qa/artifactValidator.js`, `matrixChecks.js`, `matrixDelta.js`, `matrixMarkdown.js` | validación de matriz, checks, delta, render |
| Probes | `src/qa/probePlan.js`, `probeSpec.js` | `probePlanIssues`, validación de `probe_plan` |
| Suite | `src/qa/playwrightSuite.js`, `playwright.js` | `checkPlaywrightSuite`, suite Playwright |
| Review | `src/qa/reviewScope.js`, `src/review/snapshot.js` | `reviewScopeHash`/`Entries`, `implReviewHash`, snapshot |
| QA runtime | `src/qa/qaValidation.js`, `executionPlan.js`, `executionLedger.js`, `timeouts.js`, `budget.js` | ejecución/reuso/evidencia/presupuesto |
| Config | `src/config/schema.js` | esquema Zod de `qa.*`, `project.*`, core candidate, lecciones |
| Prompts | `src/scaffold/agentRoles.js` | prompts de roles y secuencia del leader |
| Templates | `src/scaffold/templates.js` | plantillas `guideline`/`component`/etc. del core |
| Permisos | `src/agents/capabilities.js`, `src/scaffold/guardrails.js`, `src/scaffold/generator.js` | capabilities y wrappers |
| MCP | `src/commands/mcp.js` | `harness mcp list|tools|call|exec`, parseo de `--args` |
| Estado | `src/state/ticketState.js`, `progress.js`, `featureList.js`, `questions.js` | estado del ticket, gates, transiciones |
| Migraciones | `src/migrations/registry.js` + `src/migrations/*.js` | migraciones idempotentes |

---

## 3. Diseño objetivo — Cambio de fase de QA

### 3.1 Nuevo orden del pipeline

```
start
  ├─ preflight entorno + mcp_catalog  (ANTES de discovery — ver CLI-8)
  ├─ discovery
  ├─ arquitecto (si arch_impact)
  └─ spec_author → specs

approve docs (Gate 1)   → valida specs/entorno/integraciones, NO exige matriz,
                           NO crea TCs; transiciona spec_ready → in_progress;
                           handoff al programador (implementa contra specs/DA)

programador             → implementa; escribe impl.json (files_modified, gates[],
                           lessons, core candidates); NO necesita tests_run de matriz

QA (post-impl)          → lee impl + specs + discovery + entorno/MCP;
                           escribe qa_matrix.json (matriz final) + suite Playwright
                           + checks/; ejecuta qa-validate --self-test/--probe

approve tests (Gate 2)  → valida impl; valida/aprueba matriz; reconcilia TCs;
                           ejecuta QA/checks/suite (una vez, reuso por hash);
                           reviewer (snapshot ya generado); sello; TCs Done

approve merge (Gate 3)  → sin cambios de fondo (manual-done sólo si hay manuales)
```

### 3.2 Decisiones tomadas (para que el ejecutor no frene)

- **D1 (matriz en Gate 2):** Gate 1 deja de exigir `qa_matrix.json`. La validación/aprobación de matriz y la reconciliación de TCs se mueven a Gate 2. Gate 1 queda como "gate de docs/entorno".
- **D2 (TCs):** los TCs se crean/actualizan/retiran en Gate 2, **después** de validar la matriz final y **antes** de ejecutar checks. `jira_test_case_id` se anota en `qa_matrix.json` igual que hoy.
- **D3 (`tests_run`):** la declaración `tests_run` 1:1 con la matriz pasa de ser responsabilidad del **programador** a ser **derivada de la evidencia de QA** en Gate 2. El programador ya no debe rellenar `tests_run` contra una matriz que aún no existe. Backcompat: si un `impl.json` legacy trae `tests_run`, Gate 2 lo acepta con warning.
- **D4 (matriz = validación, no diseño):** se prohíbe en el prompt de QA y se valida en Gate 2: checks `static` con regex/grep sobre tokens, comentarios, nombres de funciones o estructura interna de código. Los `static` legítimos son contratos de estructura (manifiesto/JSON/AST/schema), no inspección de implementación.
- **D5 (review):** el snapshot `review_input.json` se genera en el handoff de QA→reviewer (antes de que corra el reviewer), no recién cuando Gate 2 detecta review pendiente. El scope de review excluye evidencia (`tests_run`, `gates`, `artifacts`, `open_questions`), usando el mismo helper en `reviewScope.js` y `snapshot.js`.
- **D6 (playwright.config):** QA es dueño de la suite y de `playwright.config.ts`/`testMatch`. Gate 2 verifica el descubrimiento de la suite en preflight y devuelve error accionable si falta el literal (o acepta glob general `progress/*/playwright/**/*.spec.ts`).
- **D7 (backcompat + flag explícita):** el modo se controla con config explícita **`qa.post_impl_matrix`** (`false` = flujo legacy actual, `true` = flujo nuevo). Default `false`. Esto permite migrar por proyecto y revertir con un cambio de config, sin revertir código. Como defensa secundaria, si `post_impl_matrix` no está definido, se detecta "¿matriz ya aprobada?" para no reabrir tickets legacy. No se reabren tickets cerrados.
- **D8 (una sola fuente de verdad del orden):** el prompt del leader tiene hoy dos textos contradictorios (`agentRoles.js`): la secuencia de delegación pone `@qa` antes de `@programador`, y la línea `Pipeline order: docs → implementation → review → QA check validation → Gate 2 tests → merge` dice otra cosa. Al reordenar, dejar **un único texto**: `docs → implementation → QA matrix/suite post-impl → review → Gate 2 tests → merge`, y actualizar en consecuencia la secuencia de delegación y las guardas `Never` (ver §3.4).

### 3.3 Cambios de estado y gates

| Dónde | Hoy | Objetivo |
|---|---|---|
| `gates.docs` | se aprueba con `matrix_hash` | se aprueba **sin** matriz (sólo specs/entorno); `matrix_hash` queda vacío/nulo |
| `gates.qa` | se crea en Gate 2 | se crea en Gate 2 (matriz final); se registra `matrix_hash`, `tc_reconciled_at` |
| `gates.tests` | aprobado en Gate 2 | igual, pero con evidencia derivada de QA |
| `gates.review` | se marca `approved` recién en merge (CLI-6) | se marca `approved`/`approved_at` **en Gate 2**, al pasar el review |
| `state.phase`/handoff | `qa` antes de `programador` | `programador` antes de `qa` |

### 3.4 Texto único del orden (para el prompt del leader — ver D8)

Reemplazar en `src/scaffold/agentRoles.js` la secuencia de delegación y las guardas para que coincidan con esta **única fuente**:

```
docs → implementation → QA matrix/suite post-impl → review → Gate 2 tests → merge
```

- Secuencia de delegación (líneas ~138-153): `discovery → spec review → @programador → @qa → @reviewer`.
- Guardas `Never` (líneas ~193-194): quitar `Call @programador before @qa has written qa_matrix.json`; agregar `Call @qa before @programador has written progress/<ticketId>/impl.json`; conservar `Call @qa before specs/requirements.md exists`.
- `@programador` `When to run` (línea ~876): `After Gate 1 approved docs; write impl.json (no matrix needed)`. No exige TCs de Jira.
- `@implementer` `When to run` (línea ~782): `After impl.json; before QA matrix`.
- `@qa` `When to run` (línea ~147): `After programador wrote impl.json; the matrix validates the implementation`.

---

## 4. Contratos y esquemas nuevos (aditivos)

### 4.1 `impl.json` — programador (nuevo)
```jsonc
{
  "feature": "PRYE9Q2-730",
  "files_modified": ["db/migrations/V14__....sql", "src/logic-functions/....ts"],
  "gates": [
    { "command": "npm run typecheck", "run_id": "...", "status": "passed", "evidence": "..." }
  ],
  "lessons": [
    { "statement": "...", "evidence": ["..."], "path": "...", "owner": "...", "decision": "..." }
  ],
  "mcp_evidence": [
    { "server": "TwentyCRM_MCP", "tool": "list_objects", "summary": "metadata leída", "result_hash": "..." }
  ],
  // "tests_run" ya NO es obligatorio en modo nuevo (lo deriva QA/Gate 2)
  "core_candidates": []
}
```
- `lessons[].evidence` es **array de strings** (P-3). Validación: `z.array(z.string()).default([])`.
- `mcp_evidence[]` opcional pero esperado cuando el ticket toca sistemas con MCP configurado (P-5). Si no aplica: `mcp_evidence: []` + `no_mcp_reason` en `notes`.

### 4.2 `qa_matrix.json` — QA (sin cambios de forma, cambio de semántica)
- Se escribe después de implementar y debe cumplir el **criterio de admisibilidad §4.5** (fuentes, filtro de decisión, prohibiciones, DoD).
- `probe_plan` de `live-db` debe contener una **consulta/herramienta concreta de schema**, no prosa (CLI-4): tokens aceptados listados en CLI-4 (§5).
- `jira_test_case_id` lo anota Gate 2 (como hoy), no QA.

### 4.3 `state.json` — campos nuevos/tocados
```jsonc
{
  "gates": {
    "docs": { "status": "approved", "approved_at": "...", "matrix_hash": null },
    "qa":   { "status": "approved", "matrix_hash": "...", "tc_reconciled_at": "...", "probe_summary": "..." },
    "tests": { "status": "approved", "approved_at": "..." },
    "review": { "status": "approved", "approved_at": "..." }
  }
}
```
- Al aprobar un gate: **borrar** `failed_at` y `errors` del gate (CLI-6). Los errores de intentos previos van a `gates.<gate>.history[]` si se quieren auditar, nunca como estado vigente.

### 4.4 `qa.execution` (CLI-9)
```jsonc
"qa": {
  "execution": {
    "fail_fast_instrument": true   // corta ante error de instrumento repetido
  }
}
```
- Default `true`. Detecta errores SQL/sintaxis de instrumento (`42846`, `42P01`, `42703`, `42601`, `22P02`, etc.) y, si el mismo signature se repite en el mismo test o entre tests, clasifica `check_defect` y salta el resto.

### 4.5 Criterio de admisibilidad de checks (contrato de la matriz post-impl)

**Regla única:** un check entra a la matriz si y solo si verifica un **criterio de aceptación observable** que nace de un requerimiento (`R*`), una decisión de arquitectura (`DA-*`) o un NFR declarado (seguridad, integridad, latencia, idempotencia) en specs/requirements. **Nunca** verifica "cómo se implementó" ni nombres/tokens/comentarios/estructura interna del código. La implementación es el **medio** para ejercitar el contrato, no la fuente del contrato.

#### 4.5.1 Fuentes permitidas
| Fuente | Qué cubre | Cómo se valida |
|---|---|---|
| `requirements.md` (`R*`) | comportamiento observable, resultados, side-effects | `live-*` o `manual` sobre el sistema real |
| `DA-*` / `docs/architecture.md` | restricciones estructurales/contractuales | `static` **contractual** (manifiesto/schema/AST) o check vivo si es observable |
| NFR en specs (seguridad, integridad, idempotencia, latencia, volumen) | propiedad medible declarada con `source`/`measured_at` | check vivo con umbral + fuente citada |
| Contrato de datos (schema, claves, constraints) | forma física real | probe read-only (`pg_class`/`information_schema`/`PRAGMA`/`SHOW COLUMNS`/`DESCRIBE`/`qa.introspection`) |

**No son fuente:** el diff de la implementación; lo que QA "vio" en el código; convenciones de estilo, nombres de variables/funciones, comentarios; "buenas prácticas" inferidas; un test que duplica la aceptación de otro.

#### 4.5.2 Reglas de admisibilidad (las valida Gate 2)
1. **Trazabilidad:** todo `automated_tests[].covers` apunta a un `R{n}` existente; no hay test sin `covers` ni `covers` sin requerimiento. Un test sin trazabilidad es `check_defect` (owner QA).
2. **`expected`/`result` observable:** el aserto describe estado/efecto final (dato persistido, respuesta, fila, efecto), no el texto del código.
3. **Prohibido regex/grep sobre tokens/comentarios/estructura interna.** Prohibidos explícitamente: contar ocurrencias de un literal en un archivo; exigir bloques comentados; filtrar archivos por nombre (`/lead/i`); asertar nombres de funciones/imports internos. Una restricción estructural real se expresa como R/DA y se verifica por **parseo de manifiesto/JSON/AST/schema**, no por texto libre.
4. **`static` solo para contratos estáticos legítimos.** En `strict`, un requerimiento de **comportamiento** no puede quedar cubierto solo por `static`; necesita `live`/`manual` o queda gap.
5. **`static_reason` no es pase libre:** justifica por qué el check es estático, no cubre comportamiento con un grep.
6. **Umbrales con fuente:** todo número de latencia/volumen/carga/tiempo cita `source` + `measured_at`, o es Open question.
7. **`live-db` verifica schema físico real** con probe read-only; si no se puede, `probe_plan` con herramienta concreta (MCP solo acredita metadata lógica, no nombres físicos).
8. **Checks mutantes:** `mutates`/`requires_clean` + `cleanup`, fixture con marker/id único, assert sobre el registro afectado (no solo agregados globales), `0` residuos tras la suite.
9. **Sin tests "de cómo se implementó":** filtro de decisión — *"¿si el programador lo hubiera implementado distinto y aun así cumpliera R/DA, el check seguiría siendo correcto?"*. Si la respuesta es no, el check es de implementación y se descarta.
10. **Restricción real no declarada:** se promueve (Open question / propuesta al owner arquitecto/leader) **antes** de escribir el check; QA no la agrega por su cuenta.

#### 4.5.3 Orden de lectura de QA al escribir la matriz
1. `requirements.md` (criterios observables) → 2. `design.md`/`docs/architecture.md` (DA/restricciones) → 3. `discovery.json` (entorno/servicios/credenciales/integraciones) → 4. `impl.json` **solo** para saber qué se implementó y poder ejercitarlo, **nunca** para extraer criterios.

Filtro por check: **¿traza a R/DA/NFR? → ¿es observable? → ¿depende de cómo se implementó? → ¿tiene probe/evidencia según su tipo?** Si falla cualquiera, el check no entra o es `check_defect`.

#### 4.5.4 Tipo → criterio → evidencia (resumen ejecutable)
| Tipo | Cuándo es válido | Evidencia exigida |
|---|---|---|
| `static` | requerimiento estructural (manifiesto/schema/config/invariante) | parseo/AST/schema, no regex de texto |
| `live-db` | estado físico real de la DB | probe read-only de schema (o `probe_plan` concreto) |
| `live-api` | respuesta/efecto de API observable | request real + aserto de respuesta/estado |
| `live-ui` | comportamiento visible en UI | suite Playwright real (dueño QA) |
| `manual` | verificación humana genuina | pasos/expected claros; nunca para lo automatizable |

#### 4.5.5 DoD de la matriz (Gate 2 exige antes de aceptarla)
- Cobertura: todo `R*` de comportamiento cubierto por `live`/`manual`; gaps declarados.
- Trazabilidad: `covers` ↔ `requirements` 1:1, sin huérfanos.
- Cero checks prohibidos (regex/tokens/comentarios/estructura interna).
- Todo umbral con `source`/`measured_at`.
- Todo `live-db` con probe/`probe_plan` concreto.
- Todo mutante con fixture único + `cleanup` + assert por registro.
- `qa-validate --self-test`/`--probe` ejecutado sobre checks read-only aplicables.

**Implementación en dos lugares idénticos:** prompt `qa.md` (reglas §4.5.1–§4.5.3, para que QA no invente casos) y validador (`artifactValidator.js`/`checkPreflight.js`/`probePlan.js`) con mensajes que apunten a la regla violada y al campo a corregir.

---

## 5. Fixes PRYE9Q2-730 — especificación por issue

> Formato por issue: **Causa raíz → Archivos → Cambio exacto → Tests.**

### CLI-1 — Falso positivo "read-only/spike" por texto libre
- **Causa:** el validador de specs (en `start`) infiere modo `read-only/spike` por la presencia literal de "read-only" en `design.md`/`requirements.md`/`arch_diff.md`, y lo contrasta con `tasks.md`.
- **Archivos:** `src/commands/start.js` (buscar string `read-only/spike` y `contradice el modo read-only/spike`), `src/specs/generator.js`, `src/discovery/validator.js`.
- **Cambio:**
  1. Eliminar la inferencia por regex/texto libre. El modo `read-only/spike` se lee **solo** de metadata estructurada: `state.json`/`discovery.json` (`mode`, `read_only`) o campo explícito. Si no hay metadata, no se flaggea.
  2. Si por compatibilidad se mantiene un detector de heurística, excluir términos compuestos (`MCP read-only`, `read-only access`, `read-only API`) y documentar el token exacto.
- **Test:** `design.md` con "catálogo MCP read-only" y `tasks.md` normal sobre ticket `mode: standard, read_only: false` → `validateSpecs` en verde, sin "defecto de formato".

### CLI-2 — Review atado a `review_input.json` generado tarde
- **Causa:** `review_input.json` (snapshot) lo escribe `writeReviewHandoff` recién cuando Gate 2 detecta review no vigente; el reviewer puede correr antes sin snapshot y Gate 2 lo vuelve a pedir.
- **Archivos:** `src/commands/approve.js`, `src/review/snapshot.js`, `src/qa/reviewScope.js`, `src/state/mcpHandoff.js` (handoff).
- **Cambio:**
  1. Generar `review_input.json` en el **handoff de QA→reviewer** (nueva función `writeReviewHandoff`/`writeReviewSnapshot` llamada al terminar la fase QA post-impl), **antes** de delegar al reviewer.
  2. Alinear `implReviewHash` (snapshot.js `normalize`) con `implContract` de `reviewScope.js`: excluir también `tests_run`, `gates`, `open_questions` (hoy sólo excluye `artifacts`). Extraer helper compartido `implProductContract(impl)` para no duplicar.
  3. `reviewIsCurrent` ya acepta `scope_hash`; mantener. El cambio de `playwright.config.ts` (archivo de producto) **debe** invalidar review; el de evidencia (`tests_run`/`gates`) **no**.
- **Tests:** (a) cambiar sólo `tests_run`/`gates` → `reviewIsCurrent` = true; (b) cambiar `playwright.config.ts` → false; (c) snapshot existe antes del primer intento de reviewer.

### CLI-3 / P-4 — Gate 2 no verifica `testMatch` de Playwright
- **Causa:** la suite se crea antes de implementar; `playwright.config.ts` no incluye el literal del ticket; ni discovery/tasks/prompt lo piden; Gate 2 falla con `No tests found`.
- **Archivos:** `src/qa/playwrightSuite.js` (o nuevo `src/qa/playwrightTestMatch.js`), `src/commands/approve.js` (preflight Gate 2), `src/scaffold/agentRoles.js`, `src/specs/generator.js`.
- **Cambio:**
  1. Nuevo `validatePlaywrightTestMatch(featureId, cwd)`: lee `playwright.config.ts`, verifica que `testMatch` cubra `progress/<featureId>/playwright/**/*.spec.ts` **o** que exista un glob general `progress/*/playwright/**`. Devuelve `{ ok, hint }`.
  2. Gate 2 lo ejecuta en preflight (antes de `checkPlaywrightSuite`/ejecución). Si falla: error accionable `Agrega 'progress/<ticket>/playwright/**/*.spec.ts' a testMatch (o usa el glob general) y re-corre Gate 2`.
  3. Prompt `programador`/`qa` + generador de `tasks.md`: "si se crea una suite bajo `progress/<ticket>/playwright`, asegurar `testMatch` en `playwright.config.ts`".
  4. Con el cambio de fase (D6), QA es dueño de `playwright.config.ts`; la tarea de actualizar `testMatch` se asigna a QA en `tasks.md` generado.
- **Tests:** matriz con suite y config sin literal → Gate 2 bloqueado con hint; con glob general → pasa.

### CLI-4 / P-6 (parte tokens) — `probe_plan` exige frase literal
- **Causa:** `probePlanIssues` exige una frase compuesta; el prompt no enumera los tokens; rechaza planes conceptualmente válidos.
- **Archivos:** `src/qa/probePlan.js`, `src/scaffold/agentRoles.js` (prompt `qa`), tests.
- **Cambio:**
  1. `probePlanIssues` acepta presencia de cualquiera de estos tokens/herramientas de introspección read-only (case-insensitive): `information_schema`, `pg_class`, `pg_namespace`, `pg_constraint`, `pg_attribute`, `PRAGMA`, `SHOW COLUMNS`, `DESCRIBE`, `sqlite_master`, `qa.introspection.command`, `qa.introspection.mcp`, `mcp.*` (tool read-only de metadata). Sólo rechaza "prosa genérica" sin herramienta/consulta concreta.
  2. Prompt `qa`: listar exactamente esa lista y un ejemplo válido.
- **Tests:** plan con `information_schema` pasa; plan sin herramienta ("verificaré el schema al implementar") falla.

### CLI-5 / P-6 (parte Windows) — `harness mcp call --args` en PowerShell
- **Causa:** `--args '<json>'` con comillas simples no entrega JSON válido en PowerShell 5.1; el agente cae a escapes manuales.
- **Archivos:** `src/commands/mcp.js`, `src/scaffold/agentRoles.js` (prompts), `DOCS.md`.
- **Cambio:**
  1. Mantener `--args` y `--args-file`. Ante `JSON.parse` fallido, emitir error accionable con: (a) ejemplo correcto para el shell detectado (`process.platform`/shell), (b) sugerencia de `--args-file <ruta>`.
  2. Si `--args` llega con comillas externas literales (`'...'`/`"..."`), intentar limpiarlas una vez antes de fallar.
  3. Prompts `discovery`/`qa`/`programador`/`reviewer`: para Windows/PowerShell recomendar `--args-file`, con ejemplo.
- **Tests:** `mcp call` con `--args` inválido → mensaje con `--args-file`; `--args-file` con JSON válido → ok.

### CLI-6 — `state.json` conserva `failed_at`/`errors` obsoletos
- **Causa:** al aprobar un gate no se limpian `failed_at`/`errors` de intentos previos; `gates.review` se marca en merge, no en Gate 2.
- **Archivos:** `src/state/ticketState.js`, `src/commands/approve.js`, `src/gates/checkpoint.js`.
- **Cambio:**
  1. Función `approveGate(state, gate)` que al poner `status:'approved'` borra `failed_at` y `errors` del gate (movidos a `history[]` si se desea).
  2. `approveTests` marca `gates.review.status='approved'`/`approved_at` al pasar `reviewIsCurrent` + `stampReviewScopeHash`; `approveMerge` **no** re-marca review.
- **Tests:** gate con fallo previo → aprobar → `failed_at`/`errors` ausentes; `gates.review.approved_at` presente tras Gate 2.

### CLI-7 — `--manual-done` con 0 manuales y 4 invocaciones de merge
- **Causa:** `approve merge` siempre pide `--manual-done`, y las confirmaciones se acumulan en invocaciones separadas.
- **Archivos:** `src/commands/approve.js` (sección merge), `src/gates/checkpoint.js` (`checkMergeGate`).
- **Cambio:**
  1. Si `qa_matrix.json` tiene `manual_tests` vacío → omitir checkpoint `--manual-done` (registrar `manual_done:'auto_no_manual'`).
  2. Permitir una sola invocación `harness approve merge <T> --manual-done --promote-core y --confirm-merge` que consuma todas las confirmaciones en un checkpoint; no pedirlas por separado.
- **Tests:** merge con 0 manuales → sin prompt de manual; merge con todos los flags → una sola pasada.

### CLI-8 — Discovery corre antes de preflight/entorno sano
- **Causa:** `start` emite handoff de discovery antes de (o sin) validar entorno/MCP; discovery asume "shell/MCP denegado" en vez de "entorno caído".
- **Archivos:** `src/commands/start.js`, `src/qa/environmentPreflight.js`, `src/state/mcpHandoff.js`.
- **Cambio:**
  1. Ejecutar `runEnvironmentPreflight` + obtener `mcp_catalog` **antes** de escribir el handoff de discovery.
  2. Si hay `blocked`, no emitir handoff de discovery; escribir handoff con `environment_preflight.status='blocked'` y texto explícito "servicios caídos (no es permisos de sesión)".
- **Tests:** `start` con servicio down → no handoff discovery / handoff bloqueado; con sano → discovery.

### CLI-9 — `qa-validate` sin fast-fail ante error de instrumento repetido
- **Causa:** el runner ejecuta todos los checks; un mismo error SQL/tipo (`42846`, etc.) repite timeouts en N tests.
- **Archivos:** `src/qa/matrixChecks.js`, `src/qa/qaValidation.js`, `src/qa/checkPreflight.js`, `src/config/schema.js`.
- **Cambio:**
  1. Detectar firma de error de instrumento (SQLSTATE de sintaxis/tipo). Si se repite la misma firma en el mismo test o entre tests, clasificar `check_defect`, saltar checks con igual firma y continuar con el resto.
  2. Config `qa.execution.fail_fast_instrument` (default `true`) para activar/desactivar.
- **Tests:** matriz con 6 tests que comparten el mismo error SQL → un único `check_defect`, sin esperar timeouts de fixtures.

### P-1 — Contradicción de permisos/comandos en `arquitecto`
- **Causa:** prompt dice "no Bash/MCP" pero lista `harness core-template`; wrapper deniega todo bash.
- **Archivos:** `src/agents/capabilities.js`, `src/scaffold/guardrails.js`, `src/scaffold/agentRoles.js` (arquitecto).
- **Cambio:**
  1. Dar a `arquitecto` capability `core_template` (bash permitido `harness core-template*`) y opcionalmente `mcp_read` para `harness mcp list|tools|call*` (read-only), o quitar `core-template` del prompt si no se desea. **Decisión:** otorgar `core_template` + `mcp_read`; quitar la frase "No tenés Bash ni MCP directo" y reemplazar por "Solo comandos `harness ...` listados; sin shell genérico".
  2. Regenerar wrappers con `harness regenerate-agents`.
- **Tests:** capabilities efectivas del arquitecto contienen `core_template`/`mcp_read`; wrapper incluye allowlist.

### P-2 — `discovery.md` no aclara allowlist real de shell
- **Causa:** discovery prueba PowerShell genérico, falla, concluye "shell/MCP denegado" sin intentar `harness mcp`.
- **Archivos:** `src/scaffold/agentRoles.js` (discovery prompt).
- **Cambio:** listar explícitamente: solo `harness ...` permitidos (`harness graphify-query`, `harness core list/show`, `harness mcp list/tools/call`); PowerShell/genérico denegado; si `harness mcp` falla, distinguir "permiso denegado" de "servidor caído". Incluir ejemplo `harness mcp list`.
- **Tests:** prompt discovery contiene la allowlist y la distinción de fallo.

### P-3 — Tipo de `lessons[].evidence` no documentado
- **Causa:** prompt no dice que `evidence` es array; schema usa `z.array(z.string())`.
- **Archivos:** `src/scaffold/agentRoles.js` (programador), `src/qa/artifactValidator.js` (mensaje).
- **Cambio:** documentar `evidence: string[]` + snippet JSON de una lección; mejorar el error a `Expected array, received string (lessons[].evidence)`.
- **Tests:** mensaje de error con tipo esperado; prompt con `string[]`.

### P-5 — Programador: MCP read-only sin evidencia obligatoria/enforcement
- **Causa:** prompt exige consultar MCP read-only cuando aplica, pero `impl.json` no tiene campo ni gate de verificación.
- **Archivos:** `src/config/schema.js`, `src/qa/artifactValidator.js` o `src/gates/checkTestsGate`, `src/scaffold/agentRoles.js`.
- **Cambio:**
  1. Agregar `impl.mcp_evidence[]` (opcional) con `{ server, tool, summary, result_hash }` y `impl.notes` para `no_mcp_reason`.
  2. Gate 2: si `discovery`/ticket toca sistemas con MCP configurado y no hay `mcp_evidence` ni `no_mcp_reason`, avisar (no bloquear en v1; bloqueable vía config futura). Prompt programador: dar comando exacto y exigir registrar fallback.
- **Tests:** impl con evidencia pasa; sin evidencia avisa.

### P-7 — `leader.md`/handoff contradictorios con entorno bloqueado
- **Causa:** `/harness-run` leader reemplaza al humano; contrato dice `environment_blocked → owner human`; prompt leader solo permite `harness ...`.
- **Archivos:** `src/scaffold/agentRoles.js` (leader), `src/commands/start.js` (handoff).
- **Cambio:** regla explícita: en `/harness-run`, si `environment_preflight` está bloqueado, el leader puede diagnosticar/reparar **solo** con comandos `harness`; si se requiere docker/WSL u otro out-of-band, detenerse y pedir al humano con mensaje accionable (no inventar).
- **Tests:** prompt leader contiene la regla; handoff bloqueado contiene instrucción para humano.

### P-8 — Core review no exige portabilidad
- **Causa:** template `guideline` no separa "contexto de origen"; prompts no exigen reglas genéricas; `--promote-core` copia tal cual.
- **Archivos:** `src/scaffold/templates.js` (guideline), `src/scaffold/agentRoles.js` (arquitecto), `src/commands/approve.js`/`src/graphify/promote.js` (promoción).
- **Cambio:**
  1. Template `guideline`: agregar sección `## Contexto de origen` para `DA-*`, tickets, rutas/tablas internas y ejemplos del proyecto; "La regla"/"Qué viola"/"Cómo verificar" deben quedar genéricas.
  2. Prompt arquitecto: exigir que la regla y la verificación no contengan `DA-*`/tickets/rutas/tablas del proyecto.
  3. `approve merge --promote-core`: pedir `--applies-to` y permitir editar el `.core.md` antes de copiar (o marcar scope proyecto si no es genérico). Cores existentes acoplados: crear `v2` genérica.
- **Tests:** template contiene "Contexto de origen"; prompt exige genericidad; promo con `--applies-to`.

---

## 6. Orden de implementación

> **Orden recomendado:** por **dependencias**, en bloques pequeños que dejan la suite verde entre cada uno. No empezar la Fase 6 (cambio de fase) hasta que 0–5 estén completas y verdes. Cada sub-paso es un commit lógico independiente para poder revertir uno sin tocar los demás.

### Orden paso a paso (secuencia exacta)

| # | Paso | Issues | Archivos principales | Cierre / verificación |
|---|---|---|---|---|
| 0.1 | Baseline verde | — | — | `npm test -- --runInBand` + `npm run test:integration` OK |
| 0.2 | Tests de regresión en rojo | todos | `tests/**` | fallan por la causa esperada |
| 1.1 | Validador de specs sin falso positivo `read-only` | CLI-1 | `start.js`, `specs/generator.js` | test "MCP read-only" en verde |
| 1.2 | MCP `--args` PowerShell + hint `--args-file` | CLI-5 | `commands/mcp.js`, prompts, `DOCS.md` | test mensaje accionable |
| 1.3 | Bookkeeping de gates + review aprobado en Gate 2 | CLI-6 | `ticketState.js`, `approve.js`, `checkpoint.js` | `failed_at/errors` limpios; `review.approved_at` en Gate 2 |
| 1.4 | Merge: `--manual-done` sólo con manuales + flags combinados | CLI-7 | `approve.js`, `checkpoint.js` | 0 manuales sin prompt; una invocación con flags |
| 1.5 | **Gate de mitad de camino** | — | — | suite focalizada + `node --check` de tocados |
| 2.1 | `probe_plan` por tokens de introspección + prompt QA | CLI-4/P-6 | `probePlan.js`, `agentRoles.js` | `information_schema` pasa; prosa falla |
| 2.2 | `testMatch` Playwright en preflight Gate 2 + prompt/tasks | CLI-3/P-4 | `playwrightSuite.js`, `approve.js`, `agentRoles.js`, `specs/generator.js` | config sin literal bloquea con hint; glob pasa |
| 2.3 | Fast-fail de error de instrumento repetido | CLI-9 | `matrixChecks.js`, `qaValidation.js`, `checkPreflight.js`, `schema.js` | 6 tests con mismo SQL → un `check_defect` |
| 2.4 | **Gate de mitad de camino** | — | — | suite focalizada QA + `node --check` |
| 3.1 | `implProductContract` compartido + `implReviewHash` alineado | CLI-2 | `reviewScope.js`, `snapshot.js` | evidencia no invalida review |
| 3.2 | Snapshot `review_input.json` en el handoff QA→reviewer | CLI-2 | `approve.js`, `snapshot.js` | snapshot existe antes del primer intento de reviewer |
| 3.3 | **Gate** | — | — | tests reviewScope/snapshot/flow |
| 4.1 | Preflight de entorno/MCP antes del handoff de discovery | CLI-8 | `start.js`, `environmentPreflight.js`, `mcpHandoff.js` | servicio down → handoff bloqueado, no discovery |
| 4.2 | Regla del leader para `environment_blocked` | P-7 | `agentRoles.js`, `start.js` | prompt/handoff con instrucción |
| 4.3 | **Gate** | — | — | tests de `start` |
| 5.1 | Permisos/prompt de `arquitecto` (`core_template`+`mcp_read`) | P-1 | `capabilities.js`, `guardrails.js`, `agentRoles.js` | capabilities efectivas + wrapper |
| 5.2 | Allowlist de shell en `discovery` | P-2 | `agentRoles.js` | prompt con allowlist |
| 5.3 | `lessons[].evidence` `string[]` + mensaje de error | P-3 | `agentRoles.js`, `artifactValidator.js` | error con tipo esperado |
| 5.4 | `mcp_evidence` + fallback en `impl.json` | P-5 | `schema.js`, `checkTestsGate`/`artifactValidator.js`, `agentRoles.js` | impl con/sin evidencia |
| 5.5 | Portabilidad del core (`Contexto de origen`, `--applies-to`) | P-8 | `templates.js`, `agentRoles.js`, `approve.js`/`promote.js` | template + promo con applies-to |
| 5.6 | Regenerar agentes | — | `agentRoles.js`, `sessionCommands.js`, `templates.js` | `harness regenerate-agents` + `regenerate-agents --check` limpio |
| 5.7 | **Gate de mitad de camino** | — | — | tests prompts/capabilities/guardrails/templates |
| 6.1 | Flag `qa.post_impl_matrix` (default `false`) + schema | D7 | `schema.js` | test schema: default false |
| 6.2 | Criterio de admisibilidad §4.5 en validador (covers→R obligatorio, prohibición regex/tokens, `static` strict, umbral source) | D4/§4.5 | `artifactValidator.js`, `checkPreflight.js` | tests del criterio en verde |
| 6.3 | Orden único del leader + guardas §3.4 | D8 | `agentRoles.js` | prompts con orden único; sin contradicción |
| 6.4 | Gate 1 sin matriz/TCs (sólo con flag) | D1/D2 | `approve.js`, `checkpoint.js` | flujo `false` intacto; `true` sin matriz en Gate 1 |
| 6.5 | Handoff Gate 1 → programador; `impl.json` sin `tests_run` | D3 | `approve.js`, `agentRoles.js` | programador arranca sin matriz |
| 6.6 | Handoff post-impl → QA + criterio §4.5 en prompt QA + dueño de suite/testMatch | D6/§4.5 | `approve.js`, `agentRoles.js`, `specs/generator.js` | QA recibe impl/specs/entorno; prompt con criterio |
| 6.7 | Gate 2: validar matriz, reconciliar TCs, ejecutar, review, sello | D2/D5 | `approve.js`, `jira/reconcile.js`, `checkpoint.js` | TCs en Gate 2; evidencia derivada; snapshot previo |
| 6.8 | `checkTestsGate` con `tests_run` derivado de QA + backcompat legacy | D3 | `checkpoint.js` | legacy pasa con warning; nuevo deriva de evidencia |
| 6.9 | Recetas de sesión (`sessionCommands.js` → §7.1) + `DOCS.md` | §7.1 | `sessionCommands.js`, `DOCS.md` | recetas regeneradas coherentes; `--check` limpio |
| 6.10 | **Gate de fase** | — | — | suite focalizada flujo + `tests/commands/flowRegression.test.js` |
| 7.1 | Migración `qa-phase-reorder` (backcompat) | D7 | `migrations/` + `registry.js` | detect/plan/apply/verify idempotente |
| 7.2 | Regeneración en proyecto de prueba + `doctor` | — | — | `regenerate-agents --check` y `doctor` limpios |
| 7.3 | Suite completa + integración | — | — | `npm test -- --runInBand` + `npm run test:integration` verdes |
| 7.4 | Versión + `CHANGELOG.md` | — | `package.json`, `package-lock.json`, `CHANGELOG.md` | sección nueva con fecha y lista de fixes |

### Por qué este orden

1. **Primero arreglar los validadores/reglas de QA (Fase 2) antes del cambio de fase:** porque el cambio de fase mueve la matriz a Gate 2; si el validador de `probe_plan`/`testMatch`/fast-fail todavía tiene los defectos, el flujo nuevo los hereda amplificados.
2. **Review lifecycle y start (Fases 3–4) antes del reordenamiento:** el reordenamiento hace que el reviewer dependa del snapshot generado en QA; si el snapshot/hash no está arreglado primero, se rompe el review en el flujo nuevo.
3. **Prompts/schema/core (Fase 5) antes de Fase 6:** los prompts ya deben tener los fixes (P-1/P-2/P-3/P-5/P-8) y las capabilities correctas; si se reordena primero, el leader nuevo invoca roles con prompts todavía malos.
4. **Fase 6 detrás de `qa.post_impl_matrix=false`:** la suite existente debe seguir verde con el default; recién con `true` en un test de flujo/fixture se prueba el flujo nuevo. Esto permite identificar cualquier regresión como causada por Fase 6.
5. **Fase 7 al final:** migración/backcompat, regeneración y release sólo cuando todo lo anterior está verde.

### Regla de parada

Si una fase deja un test rojo no relacionado con esa fase, **no avanzar**: resolver o revertir ese sub-paso antes de continuar. El objetivo es que cada fila de la tabla sea revertible de forma aislada.

---

## 7. Cambios de prompts por rol (reglas exactas a inyectar en `agentRoles.js`)

- **leader:** una sola fuente de orden (`docs → implementation → QA matrix/suite post-impl → review → Gate 2 tests → merge`, D8/§3.4); secuencia `@programador` antes de `@qa`; regla de entorno bloqueado (P-7).
- **programador:** implementa contra specs/requirements/DA (no matriz); no adapta código/comentarios a checks de QA; `lessons[].evidence` es `string[]` (P-3); `mcp_evidence`/fallback (P-5); no es dueño de `playwright.config.ts` (salvo que tasks lo indique); `tests_run` ya no es su obligación (modo nuevo).
- **qa:** escribe matriz **después** de la implementación aplicando el **criterio de admisibilidad §4.5** (fuentes permitidas, filtro de decisión, prohibición de regex/tokens/comentarios, tabla tipo→evidencia, DoD); prohibido regex/grep sobre tokens/comentarios/código (D4); `static` sólo contratos de estructura; `probe_plan` con tokens concretos de schema (CLI-4); self-test/probe antes de cerrar; dueño de suite + `playwright.config.ts`/`testMatch` (D6); `mcp call` con `--args-file` en Windows (CLI-5).
- **reviewer:** snapshot `review_input.json` ya generado; revisa scope de producto (evidencia no invalida); MCP read-only cuando aplica.
- **arquitecto:** `core_template`/`mcp_read`; core candidates genéricos sin `DA-*`/tickets/rutas (P-8); `confirm` para endosar.
- **discovery:** allowlist `harness ...` explícita; distinción permiso vs servidor caído (P-2).

### 7.1 Comandos de sesión (recetas) — TODOS, no solo `/harness-run`

Las recetas se generan desde `src/scaffold/sessionCommands.js` y se copian a `.claude/commands/*` y `.opencode/commands/*` con `harness regenerate-agents`. **La fuente de verdad es `sessionCommands.js`**; editá ahí y regenerá, no edites los `.md` copiados a mano.

| Receta | Cambio requerido con la nueva fase QA |
|---|---|
| `/harness-setup` | Sin cambio de orden. Verificar que no afirme "matriz antes de implementar". |
| `/harness-start` | Quitar/reformular la nota de que "Gate 1 exige QA matrix antes de aprobar" (líneas ~183-187). `start` termina en specs revisados; la matriz ya no se define ahí. |
| `/harness-docs` | Reformular de "matriz QA aprobada + implementación" a **docs → implementación → QA matriz/suite post-impl → Gate 2**. El checkpoint de aprobación de matriz se mueve **después** de delegar al programador; TCs se crean en Gate 2, no en Gate 1. |
| `/harness-tests` | Quitar "los TCs ya existen desde Gate 1" y "no creación en Gate 2 / `--create-tcs`"; TCs se reconcilian en Gate 2. Agregar preflight de `testMatch` (CLI-3/P-4) y "snapshot `review_input.json` ya generado antes del reviewer" (CLI-2). |
| `/harness-run` | Corregir "Crea los TCs al aprobar la matriz (Gate 1)" (línea ~386) → "la matriz se define/valida después de implementar; los TCs se reconcilian en Gate 2". Reordenar el resumen de checkpoints al orden único §3.4. |
| `/harness-fail` | Sin cambio de orden. Verificar que no diga "matriz ya aprobada en Gate 1"; el loop de bugfix sigue contra la matriz vigente del ticket. |
| `/harness-core-template` | Aplicar P-8: exigir "Contexto de origen", reglas genéricas (sin `DA-*`/tickets/rutas/tablas) y `--applies-to` antes de promover. |
| `harness-qa-validate` (retirada como receta) | Verificar que el texto de "retired" apunte a `harness qa-validate` y no insinúe "solo antes de Gate 2". |

**Regeneración:** tras editar `sessionCommands.js` → `harness regenerate-agents` → verificar que `.claude/commands/harness-docs.md` y `.opencode/commands/harness-docs.md` (y el resto) reflejan el orden nuevo, y `regenerate-agents --check` queda limpio.

---

## 8. Matriz de tests y criterios de aceptación

| Issue | Test(s) a crear/actualizar | Criterio |
|---|---|---|
| CLI-1 | `tests/commands/start.test.js` o specs validator | "MCP read-only" no dispara defecto de formato |
| CLI-2 | `tests/review/snapshot.test.js`, `tests/qa/reviewScope.test.js`, `tests/commands/flowRegression.test.js` | evidencia no invalida review; snapshot previo |
| CLI-3/P-4 | `tests/qa/playwrightSuite.test.js` + nuevo testMatch | testMatch faltante → bloqueo accionable; glob → pasa |
| CLI-4 | `tests/qa/probePlan.test.js` | `information_schema` pasa; prosa falla |
| CLI-5 | `tests/commands/mcp.test.js` | args inválido → hint `--args-file` |
| CLI-6 | `tests/state/ticketState.test.js`, `tests/commands/approveSummary.test.js` | aprobar limpia failed_at/errors; review approved_at en Gate 2 |
| CLI-7 | `tests/commands/mergeScope.test.js` / `tests/gates/checkMergeGate.test.js` | 0 manuales → sin prompt; flags combinados |
| CLI-8 | `tests/commands/start.test.js` | preflight bloqueado → no discovery |
| CLI-9 | `tests/qa/matrixChecks.test.js`, `tests/qa/qaValidation.test.js` | error repetido → único check_defect |
| P-1 | `tests/agents/capabilities.test.js` | arquitecto con core_template/mcp_read |
| P-2 | `tests/scaffold/prompts.test.js` | discovery con allowlist |
| P-3 | `tests/qa/artifactValidator.test.js` | mensaje de tipo esperado |
| P-5 | `tests/qa/checkTestsGate.test.js` / schema | impl con/sin mcp_evidence |
| P-7 | `tests/scaffold/prompts.test.js` | leader con regla environment_blocked |
| P-8 | `tests/scaffold/templates.test.js`, `tests/gates/coreReview.test.js` | template con "Contexto de origen"; promo con applies-to |
| Criterio §4.5 | `tests/qa/artifactValidator.test.js`, `tests/qa/checkPreflight.test.js`, `tests/scaffold/prompts.test.js` | check sin `covers`→R es defecto; check de regex/tokens/estructura interna es defecto; `static` no cubre comportamiento en `strict`; umbral sin `source`/`measured_at` es defecto/Open question |
| Flag `qa.post_impl_matrix` | `tests/config/schema.test.js`, `tests/commands/flowRegression.test.js` | `false` (default) preserva flujo legacy; `true` activa matriz/TCs en Gate 2 |

**Criterios globales (Definition of Done):**
- `npm test -- --runInBand` verde (≥ suites actuales).
- `npm run test:integration` verde.
- `node --check` en todos los archivos tocados.
- `harness regenerate-agents --check` limpio en un proyecto regenerado.
- Sin secretos en config/logs/commits.
- Backcompat: tickets legacy (con matriz ya aprobada) siguen cerrando sin intervención manual nueva.

---

## 9. Compatibilidad, migraciones y regeneración

- **Compatibilidad de estado:** todos los campos nuevos son aditivos con default. `gates.docs.matrix_hash` pasa a aceptar `null`. El modo nuevo se habilita con `qa.post_impl_matrix=true` (default `false`); con `false` el flujo legacy queda intacto. Si `post_impl_matrix` no está definido, se usa detección de "matriz ya aprobada" como defensa.
- **Migración opcional `qa-phase-reorder`** (`src/migrations/` + registro en `registry.js`): si `gates.docs` tiene `matrix_hash` no nulo y `gates.qa` aún no existe, no toca nada (es legacy válido). Si `impl.json` tiene `tests_run` legacy, lo deja (backcompat). La migración sólo normaliza timestamps/estado de review si corresponde; idempotente.
- **Regeneración:** tras tocar `agentRoles.js`/`templates.js`/`capabilities.js`/`guardrails.js`, correr `harness regenerate-agents` (y `doctor`) en un proyecto de prueba; verificar hashes de `.harness/tooling.json` y `regenerate-agents --check`.
- **Versionado:** subir `package.json`/`package-lock.json` a una versión nueva; documentar en `CHANGELOG.md` bajo una sección con fecha, listando el cambio de fase y los fixes CLI-1..9 / P-1..8.

---

## 10. Checklist final para el ejecutor (paso a paso)

1. Fase 0: baseline verde (suite + integración).
2. Implementar Fase 1 (CLI-1, CLI-5, CLI-6, CLI-7) con sus tests; correr suite focalizada.
3. Implementar Fase 2 (CLI-3/P-4, CLI-4/P-6 tokens, CLI-9); correr suite focalizada.
4. Implementar Fase 3 (CLI-2); correr suite focalizada.
5. Implementar Fase 4 (CLI-8, P-7); correr suite focalizada.
6. Implementar Fase 5 (P-1, P-2, P-3, P-5, P-8); correr suite focalizada.
7. Fase 6: reordenar pipeline (D1–D8, §3) detrás de `qa.post_impl_matrix`; aplicar el **criterio de admisibilidad §4.5** en prompt `qa` + validador; actualizar `approve.js`/`checkpoint.js`/`reconcile.js`/`start.js`/`agentRoles.js`/recetas `/harness-run`/`DOCS.md`.
8. Fase 7: migración backcompat, `regenerate-agents`, suite completa + integración, versión + changelog.
9. Verificar Definition of Done (§8).
