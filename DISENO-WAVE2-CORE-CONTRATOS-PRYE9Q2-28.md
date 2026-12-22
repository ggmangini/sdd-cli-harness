# Diseño de implementación — Wave 2

**Reporte:** CORE/CONTRATOS PRYE9Q2-28  
**Base:** Wave 1 ya implementada (schemas + validadores + tests).  
**Objetivo de Wave 2:** conectar esos contratos a la ejecución y a los gates, sin tocar todavía prompts/capabilities ni migraciones masivas.

---

## 0. Alcance

### Incluye

1. Review scope: `qa_matrix.json` deja de invalidar el review por cambios de instrumento.
2. Ejecución de checks por `kind`: `setup → action → verify`.
3. Consolidación y gate de `core_review`.
4. Consolidación y gate de `doc_impact`.
5. Resolución explícita de `instrument_suspect` y bloqueo de defectos abiertos en merge.
6. `environment_hash` en el ledger para reuso consciente del entorno.
7. `core audit`: metadata y divergencia fuente↔core.
8. `doctor`/`setup` para docs custom y ownership.
9. Tests unitarios y de integración de todo lo anterior.

### No incluye (Wave 3/4)

- Cambios de prompts y capabilities.
- `core retire`.
- Migraciones `tc-result-contract` / `doc-contracts-sync`.
- Activación de strict por defecto en proyectos nuevos.
- `spec_author`/`architect` prompt refinements.
- `core-template`/`core relate` permissions.

---

## 1. Mapa de cambios por archivo

| Área | Archivo | Cambio |
|---|---|---|
| Review scope | `src/qa/reviewScope.js` | Excluir `qa_matrix.json`; clave `qa_matrix#coverage`; incluir `result` |
| Review snapshot | `src/review/snapshot.js` | Sin cambio de forma: ya guarda `files: [{path, hash}]` |
| Review output | `src/commands/approve.js` | Sin campo nuevo; `reviewed_scope` sigue con paths |
| Ejecución | `src/qa/matrixChecks.js` | Orden por `kind`; verify read-only; limpieza |
| Markdown | `src/qa/matrixMarkdown.js` | Columna Resultado + checks por kind |
| Core review | `src/gates/coreReview.js` (nuevo módulo de código) | Parseo, consolidación, autoridad, conflictos, gate |
| Core review state | `src/state/ticketState.js` | `validateCoreReview` (ya existe) + `writeCoreReview`/helpers |
| Doc review | `src/gates/docReview.js` (nuevo módulo de código) | Consolidación y gate de `doc_impact` |
| Doc contracts | `src/scaffold/docContracts.js` | `validateDocContracts`/`validateDocImpact` (ya existen); owner/readers |
| Doctor/setup | `src/commands/doctor.js`, `setup.js` | Escaneo `docs/**`, sync de contratos |
| Defects | `src/state/defects.js` | Resolver `instrument_suspect` revalidado |
| Env hash | `src/qa/environment.js`, `executionLedger.js`, `matrixChecks.js`, `qaValidation.js`, `approve.js` | Fingerprint de entorno y comparación |
| Core audit | `src/graphify/audit.js`, `commands/core.js`, `graphify/promote.js` | Metadata, divergencia, `source_section_hash` |
| Schema | `src/config/schema.js` | `DocReviewSchema`, `domain` en CoreCandidate |
| Tests | `tests/qa`, `tests/gates`, `tests/state`, `tests/scaffold`, `tests/graphify` | Nuevos y actualizados |

No se agregan archivos de runtime nuevos. Los dos módulos `src/gates/coreReview.js` y `src/gates/docReview.js` son código fuente.

---

## 2. Review scope (F-GATE-01)

### 2.1. Comportamiento actual

- `syncImplFilesModified` pone `progress/<ticket>/qa_matrix.json` en `impl.files_modified`.
- `reviewScopeEntries` hashea todos los `files_modified`.
- Cambiar `checks`, `cleanup`, `mutates` o `run_once` invalida el review.

### 2.2. Cambio

En `src/qa/reviewScope.js`:

```js
const SPECIALIZED_SCOPE = new Set([
  `progress/${featureId}/qa_matrix.json`,
])
```

- Al recorrer `impl.files_modified`, saltar `SPECIALIZED_SCOPE`.
- Agregar `progress/${featureId}/qa_matrix#coverage` con el hash de `qaCoverageContract`.
- `qaCoverageContract` incluye:
  - `name`, `artifact`, `covers`, `basis`, `type`, `source`
  - `result`, `result_kind`, `result_threshold`
- No incluye:
  - `checks`, `check`, `expected`, `cleanup`, `mutates`, `requires_clean`,
    `run_once`, `timeout_ms`, `inputs`, `exclusive`, `precondition`,
    `probe_plan`, `test_result`, `granularity`, `ui`.

### 2.3. Lectura del hash

No se agrega campo nuevo:

- `progress/<ticket>/review_input.json` → `files[]` ya guarda `{ path, hash }`.
- La entrada es `path: "progress/<ticket>/qa_matrix#coverage"`.
- `progress/<ticket>/review.json` → `scope_hash` es el agregado.
- `reviewed_scope` sigue guardando solo paths.

`writeReviewSnapshot` ya escribe `files`; no se toca su forma. `stampReviewScopeHash` sigue escribiendo `scope_hash`/`reviewed_scope`.

### 2.4. Efecto

- Cambiar solo `checks`/`cleanup`/`mutates`/`run_once` → review vigente.
- Cambiar `covers`/`result`/`artifact`/`basis`/`type`/`source` → review invalidada.
- Agregar/quitar test → invalidada.
- Cambiar un archivo de producto → invalidada.

**Nota de upgrade:** el cambio de scope (saltear el archivo) y la clave `qa_matrix#coverage` invalidan los reviews existentes una vez. Es esperable; se re-estampan al re-correr `approve tests`.

### 2.5. Tests

- `reviewScopeEntries` con `qa_matrix.json` en `files_modified`.
- Cambiar solo checks → hash igual.
- Cambiar result/covers → hash distinto.
- `review_input.json.files` contiene la clave y el hash.
- Windows/Unix normalization.

---

## 3. Ejecución setup/action/verify (F-TC-01)

### 3.1. Orden

En `testCheckEntries`:

- Orden estable por `kind`: `setup` (0), `action`/sin kind (1), `verify` (2).
- Los checks string y legacy sin `kind` quedan como `action`.
- Un `verify` no hereda `mutates`/`requires_clean`/`cleanup` del test; es read-only por contrato.
- `read_only` de verify se fuerza a `true` si no está declarado.

### 3.2. Ejecución

`runMatrixChecks` mantiene el loop actual, pero recibe los entries ya ordenados:

1. Precondition del test.
2. `setup` (si aplica).
3. `action`.
4. `verify` (read-only).
5. Cleanup por entry; cleanup del test al final.

Reglas:

- Si falla la precondition: `not_run` del test; no se ejecuta `verify`.
- `run_once` aplica a `setup`/`action`; no saltea `verify`.
- Si `action` se reutiliza, `verify` igual se ejecuta (o se reutiliza por input/código/entorno).
- `verify` no puede mutar; si el preflight/validador detecta mutación, es `check_defect`.
- `expected` se evalúa por check; el test-level `expected` no es matcher en strict.

### 3.3. Reporte

- `checks` incluye `kind` y status.
- `matrixMarkdown`:
  - Columna `Resultado`.
  - Checks agrupados: Setup / Action / Verify.
  - Checks largos siguen en bloque cercado.
- `matrixDelta` incluye `result`/`result_kind` (aceptación); no necesita incluir `checks` para invalidar review.

### 3.4. Reuso

- `executionReusable` recibe `environmentHash` (ver §7).
- Un verify puede reutilizarse si input/código/entorno no cambiaron.
- `run_once` no convierte el action en aceptación: verify sigue siendo obligatorio por el validador.

### 3.5. Tests

- Orden setup → action → verify.
- `run_once` action reutilizado y verify ejecutado.
- Precondition falla → no verify.
- Verify con `expected` falla → producto/defecto según clasificación.
- Verify mutante → defecto de check.
- Markdown con resultado y grupos.

---

## 4. Core review (F-CORE-01/02/03/05/06)

### 4.1. Módulo `src/gates/coreReview.js`

Funciones:

```js
parseCoreReviewBlock(archDiffText)          // bloque harness:core-review
collectCoreCandidates(featureId, cwd)       // discovery + arch_diff + impl + review + qa_matrix
normalizeCandidate(candidate, origin)
candidateAuthority(candidate)               // architecture|implementation|verification|docs
consolidateCoreReview(featureId, { gate }, cwd)
evaluateCoreReview(featureId, { gate, mode, final }, cwd)
```

### 4.2. Fuentes

- `discovery.json.core_candidates[]` → `origin: discovery`.
- `arch_diff.md` bloque:
  ```md
  <!-- harness:core-review
  { "candidates": [ ... ] }
  -->
  ```
  → `origin: arquitecto`.
- `impl.json.core_candidates[]` → `origin: programador|implementer`.
- `review.json.core_candidates[]` → `origin: reviewer` (solo propuestas).
- `qa_matrix.json.core_candidates[]` → `origin: qa`.

Si el bloque de `arch_diff.md` es inválido → error accionable; no se ignora.

### 4.3. Consolidación

- Clave: `id` explícito o `capability` normalizada.
- Aplicar `supersedes`; el anterior queda `superseded`.
- Autoridad:
  - `architecture` → `arquitecto`.
  - `implementation` → `programador` (o `implementer` si es el rol activo).
  - `verification` → `qa`.
  - `docs` → maintainer del doc.
  - `reviewer` no decide.
  - `leader` resuelve conflictos entre dominios.
- Si dos autoridades del mismo dominio deciden distinto → `conflict`.
- Si el conflicto persiste → `status: pending`, `conflicts[]` con posiciones y evidencia.
- Persistir en `state.json.core_review`:
  - `candidates` (última decisión),
  - `cycles` (histórico por gate),
  - `conflicts`,
  - `status`,
  - `waiver` si existe.

### 4.4. Gate

- `approve docs`:
  - Después de validar matriz/specs/preflight y antes de reconciliar TCs.
  - `gate: docs`, `final: false`.
  - Si `core.review: required` y hay error/pending → exit 1/3.
  - Si `warn` → imprime y continúa.
- `approve tests`:
  - Después de `reviewIsCurrent`/`stampReviewScopeHash` y antes de ejecutar checks.
  - `gate: tests`, `final: true`.
  - Consolida **todas** las fuentes (discovery + arquitecto + programador + implementer + reviewer + qa).
  - `status !== complete`, `proposed`, `undecided`, conflictos, `update/new` sin artefacto/evidencia, `waiver` sin reason → bloquean Gate 2.
  - Si `core.review: required`, este es el último punto donde se puede resolver un conflicto o pedir un waiver.
  - Al cerrar, escribe el sello `state.gates.tests.contracts.core_review = 'complete'` + hash.
- `approve merge`:
  - **No consolida ni evalúa core review.** No abre `question`, no pide decisiones, no crea conflictos.
  - Solo verifica el sello de Gate 2:
    - `state.gates.tests.contracts.core_review === 'complete'`;
    - `core_review_hash` coincide con el estado actual;
    - no hay conflictos/waiver inválido.
  - Si falta o está viejo: falla con “Gate 2 no cerró core review; re-corré `harness approve tests <ticket>`”.
  - `no_aplica` con reason ya quedó cerrado en Gate 2; merge no lo re-evalúa.

### 4.5. Conflicto y checkpoint

- `printPendingCheckpoint` con resumen de 10 líneas:
  - `[A] rol — acción: resumen`
  - `[B] rol — acción: resumen`
  - `[N] No aplica`
  - `[W] Diferir con waiver`
- Detalle completo en `progress/current.md` (`## Core review conflict`) y `state.json.core_review.conflicts`.
- No se agrega comando. El humano/leader corrige el artefacto fuente o registra waiver; se re-corre.
- Máximo 2 ciclos de auto-resolución por gate; después bloqueo estable.

### 4.6. Tests

- Consolidación de discovery + arch_diff.
- Programador agrega candidato que discovery no vio.
- Discovery propone negocio, arquitecto `no_aplica`.
- Conflicto arquitecto `update` vs programador `new` → pending/conflict.
- `supersedes` resuelve.
- `required` bloquea; `warn` continúa.
- Merge exige `complete`.
- Checkpoint con resumen y detalle en `current.md`.

---

## 5. Doc impact (F-PROMPT-01)

### 5.1. Módulo `src/gates/docReview.js`

Funciones:

```js
collectDocImpact(featureId, cwd)      // discovery/impl/qa_matrix/review/arch_diff
consolidateDocReview(featureId, { gate }, cwd)
evaluateDocReview(featureId, { gate, mode, final }, cwd)
```

### 5.2. Fuentes

- `discovery.json.doc_impact`
- `impl.json.doc_impact`
- `qa_matrix.json.doc_impact`
- `review.json` findings `object: docs` → `open`
- `arch_diff.md` bloque `harness:doc-impact` (opcional, arquitecto)

### 5.3. Validación

Usa `validateDocImpact` (Wave 1) con:

- `contracts = mergeDocContracts(project.doc_contracts)`
- `maintenance = project.doc_maintenance`
- `knownRoles = ROLE_NAMES`
- `role` del output.

Reglas:

- `updated`: path obligatorio; si el rol tiene `files_modified`, el path debe estar ahí; si no, path existente/evidence.
- `handoff`: path + owner; owner debe ser el maintainer efectivo.
- `open`: reason obligatorio.
- `none`: sin docs.
- Rol desconocido → error.

### 5.4. Gate

- `approve docs`: valida `doc_impact` de discovery/arch_diff. No exige el cierre total porque implementación/reviewer todavía no existen.
- `approve tests`: **última instancia de decisión**. Consolida `doc_impact` de impl/qa_matrix/review y exige:
  - `updated` con path válido;
  - `handoff` con owner maintainer;
  - `open` con reason;
  - si `project.doc_review: required`, no quedan handoffs abiertos con `blocks_verdict`.
  - Al cerrar, escribe el sello `state.gates.tests.contracts.doc_review = 'complete'` + hash.
- `approve merge`: **no consolida ni evalúa `doc_impact`**. Solo verifica el sello de Gate 2:
  - `state.gates.tests.contracts.doc_review === 'complete'`;
  - `doc_review_hash` coincide con el estado actual;
  - si falta o está viejo: falla con “Gate 2 no cerró doc review; re-corré `harness approve tests`”.
- `warn` imprime y continúa; `off` no evalúa.
- Persistir `state.json.doc_review`:
  ```json
  {
    "status": "pending|complete",
    "updated_at": "…",
    "impacts": [
      { "gate": "docs", "role": "discovery", "status": "handoff", "docs": [...] }
    ]
  }
  ```

### 5.5. Owner/readers (sin prompts todavía)

- `buildDocContract`/`planProjectDocContracts`:
  - `readers` no vacío.
  - `maintainer` en readers (o se agrega).
  - `owner_inferred: true` cuando se usa el default.
- `docsForRole` incluye el doc para readers y para maintainer.
- `maintenanceForRole` siempre devuelve sección (el texto/prompt se actualiza en Wave 3).

### 5.6. Doctor/setup

- `doctor`:
  - `discoverProjectDocs(cwd)` + `planProjectDocContracts`.
  - Reporta `doc_missing_contract`, `doc_contract_without_file`, `doc_no_reader`, `doc_no_maintainer`, `doc_maintainer_not_reader`, `doc_unknown_role`.
  - Usa `validateDocContracts`.
- `setup --check`: muestra missing.
- `setup --apply`: agrega contratos faltantes, completa readers/owner.
- `init`: ya sincroniza; se alinea con las mismas reglas.

### 5.7. Tests

- Doc custom sin contrato → doctor/setup.
- Readers vacío → owner leader + reader leader.
- 2 readers → owner leader; si no está, se agrega/reporta.
- `doc_maintenance` override.
- `doc_impact` updated/handoff/open.
- Gate required/warn.
- `docsForRole` incluye maintainer.

---

## 6. Defects (F-GATE-03)

### 6.1. Resolución de `instrument_suspect`

`src/state/defects.js`:

```js
resolveInstrumentSuspects(ticketId, { commands = [], resolution = 'revalidated' }, cwd)
```

- Busca defectos abiertos `instrument_suspect` cuyo `command` esté en `commands`.
- Los marca `resolved`, `resolved_at`, `resolved_by: gate:tests`, `resolution`.

### 6.2. Gate 2

- Si `checkDefects === 0` y no hay `instrumentCommands` pendientes:
  - resolver `instrument_suspect` de los comandos revalidados.
- Mantener `resolveDefectsBefore` para `product_failed`, `check_defect`, `not_run`, `environment_blocked`.
- `qa-validate --probe`: si el probe pasa, resolver el `instrument_suspect` de ese comando.
- Al cerrar, escribe el sello `state.gates.tests.contracts.defects = 'closed'`.

### 6.3. Gate 3

`checkMergeGate` **no resuelve defectos**. Solo verifica el sello de Gate 2:

- `state.gates.tests.contracts.defects === 'closed'`.
- Si hay defectos abiertos o el sello falta: falla con “Gate 2 no cerró defectos; re-corré `harness approve tests`”.
- `not_run`/`environment_blocked` ya deben tener exención de Gate 2; merge no la re-evalúa.
- No hay cierre silencioso ni decisión nueva en merge.

### 6.4. Tests

- Defecto abierto bloquea merge.
- Revalidado se resuelve con registro.
- Probe pass resuelve.
- `not_run` no bloquea con exención.

---

## 7. Environment hash (F-GATE-02)

### 7.1. Fingerprint

`src/qa/environment.js`:

```js
export function environmentFingerprint({ config, env = process.env } = {}) {
  const resolved = resolveQaEnvironmentMulti({ config, env })
  const payload = {
    environment: resolved.environment,
    source: resolved.source,
    shell: config?.qa?.shell ?? 'auto',
    platform: process.platform,
    values: {
      container: resolved.values.container,
      database: resolved.values.database,
      schema: resolved.values.schema,
      api_url: resolved.values.api_url,
      token_env: resolved.values.token_env,
      service: resolved.values.service,
    },
  }
  return { hash: sha256(JSON.stringify(payload)), payload }
}
```

No incluye valores de secretos; solo `token_env` (nombre).

### 7.2. Ledger

- `normalizeExecution` agrega `environment_hash`.
- `appendExecution` guarda.
- `executionReusable` recibe `environmentHash`:
  - Si entry y actual tienen hash y no coinciden → no reutiliza.
  - Si el test es `run_once`/live y falta hash → no reutiliza (o warning).
- `approve.js` calcula una vez y pasa a `validateQaChecks`/`runMatrixChecks`/`executionReusable`.
- `qa-validate --status` puede mostrar el hash/motivo.

### 7.3. Tests

- Cambiar `qa.environment` invalida.
- Mismo entorno reutiliza.
- `not_run` nunca reutiliza.
- `run_once` expira por `attestation_expires_at`.
- Token distinto no se guarda en claro.

---

## 8. Core audit (F-CORE-04/07)

### 8.1. Metadata

`src/graphify/audit.js` reporta:

- `name_missing`
- `applies_to_missing`
- `source_missing`
- `artifact_hash_missing`
- `ticket_origin_missing` (decision/lesson)
- `status_invalid`
- `retired_without_replacement` (si existe retired)

### 8.2. Divergencia

- `source` archivo: comparar `artifact_sha256`.
- `source#anchor`: comparar `source_section_hash` si existe; si no, warning `section_hash_missing`.
- `source` no existe → `source_missing`.
- `source` cambió → `source_changed`.
- `source` sin hash → `unverifiable_source` (warning).

### 8.3. `promote`

- Aceptar `--source <path[#anchor]>`.
- Guardar `source` normalizado.
- Si hay `#anchor`, calcular `source_section_hash` y guardarlo.
- Mantener `artifact_sha256`.

### 8.4. `core audit` output

- `metadata_issues`
- `divergences`
- `retired`
- `warnings`
- `--json` con los campos.
- `core list`/`show` muestran `status`, `applies_to`, `source`.

### 8.5. Tests

- Source cambió → divergencia.
- Sección cambió → section_changed.
- Metadata faltante.
- Retired sin reemplazo (si aplica).
- `--json` estable.

---

## 9. Flujo de gates

### 9.1. `approve docs`

1. `checkDocsGate` (specs/arquitectura).
2. Validar `qa_matrix` + preflight estático.
3. `consolidateCoreReview({gate:'docs'})` solo discovery + arquitecto.
4. `consolidateDocReview({gate:'docs'})` solo discovery + arquitecto.
5. Evaluar solo lo que ya existe:
   - error de arquitectura/descubrimiento → exit 1.
   - conflicto de arquitectura y required → checkpoint + exit 3.
   - candidatos de implementación quedan `pending` para Gate 2.
   - warn → print y continuar.
6. Reconciliar TCs / transición / handoff.

Gate 1 **no exige** el cierre total de core/docs: todavía no existe implementación ni review.

### 9.2. `approve tests`

1. `checkTestsGate` (matriz/impl/scope).
2. `reviewIsCurrent` / `stampReviewScopeHash`.
3. `consolidateCoreReview({gate:'tests'})` con **todas** las fuentes.
4. `consolidateDocReview({gate:'tests'})` con **todas** las fuentes.
5. Evaluar modos:
   - error → exit 1.
   - pending/conflicto y required → checkpoint + exit 3.
   - warn → print y continuar.
6. Si todo cierra, escribir sello:
   ```json
   state.gates.tests.contracts = {
     "core_review": "complete",
     "doc_review": "complete",
     "defects": "closed",
     "core_review_hash": "...",
     "doc_review_hash": "...",
     "stamped_at": "..."
   }
   ```
7. Ejecutar checks/quality.
8. Resolver defects revalidados.
9. `reviewIsCurrent` final (HC-14).

**Gate 2 es la última instancia de decisión.** Ahí se resuelven conflictos, handoffs y `instrument_suspect`.

### 9.3. `approve merge`

1. `checkMergeGate` (matriz/review/plan).
2. `verifyContractsStamp(featureId, cwd)`:
   - `state.gates.tests.contracts.core_review === 'complete'`;
   - `doc_review === 'complete'`;
   - `defects === 'closed'`;
   - hashes coinciden con el estado actual.
3. Si falta o está viejo: falla con “Gate 2 no cerró contratos; re-corré `harness approve tests`”.
4. Merge. **No hay consolidación, ni `question`, ni waiver nuevo en merge.**

### 9.4. Códigos

- Error de contrato → exit 1.
- Pendiente humano/checkpoint → exit 3.
- `warn` → continua con warning.
- No se transiciona estado si hay error/pending.

---

## 10. Estado

### 10.1. `core_review` (Wave 1)

Ya definido en `CoreReviewSchema`.

### 10.2. `doc_review`

Agregar `DocReviewSchema` en `src/config/schema.js`:

```json
{
  "status": "pending|complete",
  "updated_at": "…",
  "impacts": [
    { "gate": "docs|tests|merge", "role": "…", "status": "none|updated|handoff|open", "docs": [] }
  ]
}
```

Se escribe con `updateTicketState`/`ensureTicketState`.

### 10.3. Sello de Gate 2

`state.gates.tests.contracts` es el contrato que merge solo verifica:

```json
{
  "core_review": "complete",
  "doc_review": "complete",
  "defects": "closed",
  "core_review_hash": "…",
  "doc_review_hash": "…",
  "stamped_at": "…"
}
```

- Lo escribe `approve tests` al final, después de resolver core/docs/defects.
- `approve merge` no lo recalcula: lo lee y compara hashes.
- Si un artefacto de core/docs cambió después de Gate 2, el hash no coincide y merge manda a re-correr `approve tests`.

---

## 11. Plan de pruebas

### Unitarias

- `reviewScopeEntries` (scope, hashes, `review_input.json.files`).
- `testCheckEntries` orden/verify.
- `coreReview` parse/merge/authority/conflict.
- `docReview` collect/validate.
- `defects` resolve/block.
- `environmentFingerprint`/`executionReusable`.
- `auditCore` metadata/divergence.
- `docContracts` owner/readers.

### Integración

- Matrix con `app apply` action + `app metadata show` verify; verify falla → producto.
- `run_once` action reutilizado y verify ejecutado.
- Core review: discovery propone; arquitecto rechaza; programador agrega; merge verifica.
- Core conflict: `update` vs `new` → pending; waiver; merge.
- Doc impact: discovery handoff; programador updated; merge bloquea open.
- Doc custom: doctor/setup.
- Defecto `instrument_suspect` abierto bloquea merge; revalidado se resuelve.
- Env cambia → no reuso.
- Review: cambio solo checks → vigente; cambio result → re-review.

---

## 12. Compatibilidad y rollout

- `core.review`/`project.doc_review` default `warn`: tickets existentes no se bloquean.
- `qa.acceptance_contract: strict`: Wave 1 ya exige `result`; migración en Wave 3.
- Review scope: un re-review único al upgrade por el cambio de hash.
- `environment_hash`: entradas viejas sin hash no se reutilizan para live/run_once; se ejecutan.
- `core audit`: salida aditiva; no rompe consumidores.
- No se agregan archivos de runtime.
- No se agregan comandos top-level.

---

## 13. Riesgos y decisiones abiertas

1. **Scope hash one-time:** el cambio de review scope invalida reviews existentes una vez. Aceptado; se re-estampa.
2. **Core review `required`:** puede bloquear tickets sin candidatos; se mitiga con `summary.reason`/`no_aplica`.
3. **Doc impact `updated` en discovery/QA:** no tienen `files_modified`; validar por path/evidence. Decisión: path existente + evidence.
4. **Environment hash:** no incluir secretos; solo nombres/valores no sensibles.
5. **Core audit section hash:** si no existe `source_section_hash`, warning; no bloquear.
6. **Dos módulos nuevos de código:** `coreReview.js`/`docReview.js`; no son archivos de runtime.
7. **Merge no decide:** merge solo verifica el sello de Gate 2. Si un defecto/doc/core quedó abierto, el error es de Gate 2 y se corrige re-corriendo `approve tests`; merge no abre `question` ni resuelve.
8. **Sello de Gate 2:** si un artefacto de core/docs cambia después de Gate 2, el hash del sello no coincide y merge rechaza el cierre; no re-evalúa el contenido.
9. **Defectos en Gate 2:** se resuelven/revalidan ahí. Merge solo verifica `defects: closed`.

---

## 14. Fuera de alcance

- Prompts/capabilities (Wave 3).
- `core retire` (Wave 4).
- Migraciones y strict default (Wave 3).
- `core-template` path/permissions (Wave 3).
- `core relate`/`promote` automáticos (nunca).
