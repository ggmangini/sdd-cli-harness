# CORRECCIONES OLA 5 — post-CRM (spec para ejecución)

**Base:** código en `1.55.0`. **Contexto:** validación del proyecto CRM contra el
CLI (ver `PLAN-MAESTRO-OLA5.md`, `TAREAS-IMPLEMENTACION-OLA5.md`, y el informe del
CRM en `REPORTE-CAMBIOS-CRM.md`). Este documento es la **fuente única de tareas
de corrección**: el ejecutor (DeepSeek Flash 4.1) lo sigue de arriba abajo.

> **Estado:** ✅ IMPLEMENTADO F1–F6 y **bump a 1.55.1** (2026-12-02). `npm test` 133 suites / 859
> tests (858 verdes; único fallo = flake de carga `apply.test.js`), integración
> 143/143, E2E 2/2. `harness --version` → `1.55.1`. Tag/push/release pendientes
> (no hay Git local).

> Regla: no reinventar. Si una corrección no define un detalle, se lee el módulo
> citado. Si aun así falta, se para y se anota; no se decide por conveniencia.

---

## 0. Decisiones YA CERRADAS (no reabrir)

1. **`[generated]` bloquea Gate 1.** Un `[generated]` es “el CLI no pudo producir
   contenido”, no un artefacto aprobable. El humano/agente debe sustituirlo por
   contenido real. No hay vía “declarar open question y aprobar”: toda open
   question sin resolver bloquea (ya era así para las no-generadas).
2. **Cache de Graphify va en `doctor`.** `doctor` reporta caches `stale`;
   `doctor --fix` los invalida; `graphify-index --reindex` reindexa. Separar
   `needs_reindex` (índice) de `stale_caches` (caches por ticket).
3. **P4: perfil solo con valores reales detectados.** `setup --apply` materializa
   `.harness/project-profile.json` con detecciones reales; lo no detectable queda
   `ambiguous` o ausente, nunca default/supuesto.
4. **P5 = opción A:** solo documentar la selección por impacto (`qa.impact.mode`,
   `select.by_name/by_file`, `coverage_file`, `include_ticket_artifacts`). **No**
   agregar `qa.impact.include[]/exclude[]`.
5. **P6: re-validación es incremental.** Re-ejecución por impacto + reutilización;
   re-aprobación a nivel de matriz (hash), no por test. `criteria_hash` legacy →
   re-aprobación completa de la matriz, no re-ejecución total.

---

## F1 — Q16: un design.md esqueleto no debe pasar Gate 1

**Objetivo:** bloquear un design (y requirements) cuyo contenido real está
reemplazado por open questions `[generated]`.

**Archivos:**
- `src/qa/artifactValidator.js` (cambio mínimo)
- `tests/qa/artifactValidator.test.js` (o el test de specs que exista)

**Cambio exacto:**
1. En `src/qa/artifactValidator.js:29`, `OPEN_QUESTION_RE` hoy es
   `/^\s*-\s*open question\b(?!.*\[generated\])/im` (excluye `[generated]`).
   Cambiarlo a `/^\s*-\s*open question\b/im` (incluir `[generated]`).
   Con eso, las compuertas existentes ya bloquean:
   - `validateSpecs` línea ~152 (requirements) y ~168 (design) rechazan “Open
     questions sin resolver; complétalas o elimínalas”.
2. **No** tocar `tasks.md`: en `validateSpecs` línea ~185 ya se salta `[generated]`
   para las tasks (las tasks generadas por falta de datos son informativas y no
   bloquean su propio gate). Mantenerlo.

**Efecto:** el generador (`src/specs/generator.js`) sigue emitiendo `[generated]`
en `requirements.md` (`:241`, `:276-278`, `:284`) y `design.md` (`:310`, `:339`,
`:349`). Ahora esas líneas bloquean Gate 1 (`checkDocsGate`) hasta que el agente
las resuelva con contenido real.

**Aceptación:**
- Un design con `### Contratos declarados` solo con `[generated]` (caso CRM:
  7 títulos sin valores) → `approve docs` falla con “design.md: contiene Open
  questions sin resolver…”.
- Un design con contratos reales + archivos reales → pasa.
- Requirements con `[generated]` (sin EARS) → falla (misma regla).

**Tests (unitarios, `validateSpecs`):**
- design con `- Open question: … [generated]` → `validateSpecs(...).errors` incluye
  “Open questions sin resolver”.
- design sin ningún `[generated]` y con componentes → sin ese error.
- requirements con `[generated]` → error.
- (Regresión) tasks con `[generated]` sigue sin bloquear.

---

## F2 — G01: contexto Graphify parcial con compuerta + niveles faltantes

**Objetivo:** cuando el contexto queda `partial/degraded/unavailable`, (a) reportar
**qué nivel** falta, y (b) exigir que el discovery lo declare.

**Archivos:**
- `src/graphify/context.js` (`buildGraphifyContextResult`)
- `src/graphify/handoff.js` (`ensureGraphifyContextResult`)
- `src/gates/checkpoint.js` (`checkDocsGate`)
- `tests/graphify/context.test.js` (o el de handoff), `tests/gates/checkpoint.test.js`

**Cambio (a) — reporte por nivel:**
1. En `buildGraphifyContextResult` (`src/graphify/context.js`), construir un mapa
   `levels` con el resultado por nivel del `getQueryDepth`:
   - `2/3/4` → `'ok'` (hubo ítems), `'empty'` (sin ítems), `'error'` (el `attempt`
     falló y quedó en `errors`), `'skipped'` (nivel no pedido por depth).
   - Derivar `missing_levels` = niveles con `error` **cuando el nivel era esperado**
     (nivel 4 solo cuenta si la colección existe; hoy `queryLevel4` ya devuelve `[]`
     si no existe `harness_corporate` → no es error).
2. Incluir `levels` y `missing_levels` en el retorno.

**Cambio (b) — persistencia:**
3. En `ensureGraphifyContextResult` (`src/graphify/handoff.js`), añadir al
   `statusArtifact`: `levels`, `missing_levels`, y una línea visible en `current.md`
   (p. ej. en el encabezado `## [GRAPHIFY CONTEXT: PARTIAL]` añadir
   `falta nivel: 3 (query_failed)`).

**Cambio (c) — compuerta:**
4. En `checkDocsGate` (`src/gates/checkpoint.js`), después de validar specs, leer
   `progress/<featureId>/graphify_context.status.json`. Si existe y su `status`
   está en `{partial, degraded, unavailable}` **y** `missing_levels.length > 0`:
   - leer `discovery.json.context`. Si `context.status` es `not_verified`/ausente,
     o `context.missing` está vacío, devolver `passed:false` con error:
     “contexto Graphify parcial (niveles faltantes: …); el discovery debe declarar
     `context.status` y `context.missing`”.
   - Saltar la compuerta si `process.env.HARNESS_GRAPHIFY_BEST_EFFORT === '1'`.

**Aceptación:**
- Con un nivel caído, `graphify_context.status.json` trae `missing_levels`; el
  encabezado lo muestra; `approve docs` no avanza sin declaración del discovery.
- Con `HARNESS_GRAPHIFY_BEST_EFFORT=1`, no bloquea.
- Nivel 4 ausente no se reporta como `missing` (sigue el comportamiento 1.55).

**Tests:**
- `context` unitario: `missing_levels`/`levels` correctos para depth [2,3] con
  nivel 3 fallando (mock de `queryCollection`).
- `checkpoint` unitario (con fixture de `graphify_context.status.json` +
  `discovery.json`): partial sin declaración → `passed:false`; con `context.missing`
  declarado → pasa; con `HARNESS_GRAPHIFY_BEST_EFFORT=1` → pasa.

---

## F3 — `doctor` invalida cache viejo + separar `needs_reindex` de `stale_caches`

**Objetivo:** `doctor --fix` limpia caches Graphify viejos; `graphify-index --check`
no confunde “índice por migrar” con “cache de ticket viejo”.

**Archivos:**
- `src/commands/doctor.js`
- `src/graphify/generations.js` (`detectGraphifyMigration`)
- `src/commands/graphify-index.js`
- `tests/graphify/generations.test.js`, `tests/commands/doctor.test.js` (si existe)

**Cambio (a) — separar en `detectGraphifyMigration`:**
1. Hoy la función suma razones de cache (`cache_version_missing`/`outdated`) a
   `needs_reindex`. Cambiar para devolver:
   - `needs_reindex` solo por razones del **índice** (`index_missing`,
     `schema_version_*`, `chunker_version_*`, `context_cache_version_*`,
     `embedding_model_changed`).
   - `stale_caches: [{ ticket, reason }]` para caches por ticket sin
     `context_cache_version` (y `stale_caches_count`).
2. Mantener la firma: los caches se pasan con su `ticket` (hoy `readCaches` en
   `graphify-index.js` no guarda el ticket; añadirlo).

**Cambio (b) — `graphify-index --check`:**
3. Reportar `stale_caches` como **warning** (no exit 1); `needs_reindex` sigue
   controlando el exit code. En `--json`, ambos campos.

**Cambio (c) — `doctor`:**
4. `doctor` (solo lectura): listar `stale_caches` (usar `readGraphifyState` +
   `isCacheValid` de `src/graphify/contextCache.js` sobre `progress/*/`).
5. `doctor --fix`: invalidar caches stale (borrar o marcar) y reportar cuántos.
   No reindexa.

**Aceptación:**
- Un ticket viejo con `graphify_context.status.json` sin `context_cache_version`
  → `doctor` lo lista; `doctor --fix` lo invalida; `graphify-index --check` lo
  muestra como warning y NO como `needs_reindex`.
- `needs_reindex` solo cuando el índice requiere migración.

---

## F4 — `setup` materializa el perfil (solo detecciones reales) + mensaje doctor

**Objetivo:** tras `setup --apply`, `.harness/project-profile.json` existe con
detecciones reales; `doctor` deja de prometer algo que `setup` no hace.

**Archivos:**
- `src/commands/setup.js`
- `src/commands/doctor.js` (mensaje)
- `src/config/profileDetect.js` (ya existe; solo reusar)
- `tests/commands/setup.test.js`, `tests/commands/doctorJson.test.js` (si aplica)

**Cambio:**
1. En `setup.js`, al final de `--apply` (y en el flujo interactivo cuando aplica),
   si `readProfile(cwd)` es null → `buildDetectedProfile({ cwd, config, hashes:
   loadEffectiveConfig(cwd).hashes })` + `writeProfile`. Sin inventar: la función
   ya solo detecta lo real (p. ej. runner desde `package.json`; si no, `ambiguous`).
2. `setup --check`: mostrar “perfil ausente → se creará al aplicar”.
3. `doctor.js:136`: corregir el texto a “se crea con `init` o `setup --apply`”.

**Aceptación:**
- Tras `setup --apply` en un proyecto sin perfil, existe `project-profile.json`
  con entradas detectadas reales; `doctor` no reporta “sin perfil”.
- Campos no detectados: ausentes o `ambiguous`, nunca con default.

---

## F5 — Documentar selección por impacto (sin código)

**Objetivo:** dejar claro que 1.55 usa `qa.impact.mode` + `select` + `coverage_file`
+ `include_ticket_artifacts`, no `qa.impact.include[]/exclude[]`.

**Archivos (solo docs):**
- `DOCS.md` (sección de configuración, junto a `qa.impact`).
- `MIGRACION-OLA5.md` (nota).

**Cambio:** añadir un bloque explicando `qa.impact.mode: declared|full`,
`select.by_name/by_file`, `coverage_file` (aditivo) y `include_ticket_artifacts`.
Aclarar que **no existen** `include[]/exclude[]`.

---

## F6 — `criteria_hash` legacy: documentar + migración opcional

**Objetivo:** aclarar el comportamiento (correcto) y ofrecer backfill opcional.

**Comportamiento actual (correcto):** `src/jira/reconcile.js:312` escribe
`criteria_hash`; `:373` reutiliza solo si coincide. Aprobación sin `criteria_hash`
→ legacy → re-aprobación al reabrir. No rompe tickets cerrados.

**Cambio (opcional, bajo):**
- Migración `qa-approval-criteria-hash` en `src/migrations/` que, solo para tickets
  **cerrados**, backfillee `criteria_hash = matrixCriteriaHash(qa_matrix)` si falta.
- Documentar la regla de re-validación: **re-ejecución incremental, re-aprobación
  por matriz** (ver §0.5).

---

## 1. Orden de implementación y verificación

1. F1 (Q16) → F2 (G01) → F3 → F4 → F5 (docs) → F6 (docs/opcional).
2. Antes de codificar F1: correr `npm test` para confirmar baseline (`1.55.0`,
   850 tests, solo flakes preexistentes).
3. Por cada F: tests unitarios verdes + sin regresiones en el dominio.

Verificación final:

```text
npm test
npm run test:integration
npm run test:e2e
```

Checklist por F:
- F1: `validateSpecs` rechaza `[generated]` en requirements/design.
- F2: `missing_levels` en status; `checkDocsGate` exige declaración con parcial.
- F3: `doctor --fix` invalida cache; `--check` separa `stale_caches`/`needs_reindex`.
- F4: `setup --apply` crea perfil real; mensaje `doctor` corregido.
- F5: docs actualizados.
- F6: regla documentada (+ migración opcional si se decide).

## 2. Versión

- NO hacer bump automático. Las correcciones van a **1.55.1** (patch) al final,
  tras verificación completa y con confirmación explícita. Mientras, `CHANGELOG.md`
  bajo `## Unreleased (sin bump)`.
