# Auditoría de Gate 2/3 — checks de apariencia (read-only)

**Fecha:** 2026-12-02
**Alcance:** identificar checks de Gate 2 (`checkTestsGate`) y Gate 3
(`checkMergeGate`) que solo validen apariencia (no un fallo funcional, de
seguridad o de merge). **No se removió ni cambió nada**: este reporte requiere
aprobación humana antes de tocar un gate (principio del draft §1/§3).

**Fuente:** `src/gates/checkpoint.js`, `src/qa/reuseContract.js`,
`src/qa/reviewFindings.js`.

---

## Gate 2 — `checkTestsGate` (antes de aprobar tests)

| Check | Qué valida | ¿Funcional/seguridad/merge? | Recomendación |
|---|---|---|---|
| `qa_matrix.json` existe/legible | contrato presente | Funcional | Mantener |
| `validateQaMatrix` | checks ejecutables, no-placeholder, cobertura de requisitos, `covers`, cleanup para mutates, preflight | Funcional | Mantener |
| Playwright suite presente + hash aprobado | aceptación UI | Funcional | Mantener |
| Matriz vacía exige exención humana | evita falso verde | Funcional | Mantener |
| `impl.json` existe + `files_modified` no vacío | entregable declarado | Funcional | Mantener |
| `missingAutomatedDeclarations` | el impl declara todos los tests automatizados | Funcional | Mantener |
| Archivos declarados existen / tocados por el ticket | scope real | Funcional | Mantener |
| Frontera source/no-source (rechazo de node_modules/tooling) | seguridad/scope | Funcional | Mantener |
| `.core.md` fuera de `progress/<t>/core/` | convención de ubicación | Apariencia (ya **warning**, no bloquea) | Mantener como warning; no promover a gate |
| Hash de matriz / aprobación | el humano aprobó esa matriz | Funcional | Mantener |

## Gate 3 — `checkMergeGate` (antes de mergear)

| Check | Qué valida | ¿Funcional/seguridad/merge? | Recomendación |
|---|---|---|---|
| Hash de matriz / integridad de aprobación | contrato aprobado | Funcional | Mantener |
| Playwright hash | aceptación UI | Funcional | Mantener |
| Matriz vacía sin exención | falso verde | Funcional | Mantener |
| TCs linkeados / pendientes / faltantes | aceptación | Funcional | Mantener |
| TCs `retire`/`orphan`/`update` | sincronización de TCs | Apariencia/estado (ya **warning**) | Mantener como warning |
| `review.json` existe | evidencia de review | Funcional | Mantener |
| `reviewScopeIssues` (findings blocking fuera de alcance) | alcance del review | Funcional | Mantener |
| `validateImplReuse` (declaraciones de reuse/refactor) | consistencia de declaraciones (no prueba sem?ntica) | **Removido (Ola 6A)** | Review-only; no bloquea el merge. |
| `blockingFindings` | veredicto del reviewer | Funcional | Mantener |
| `risks` / `limitations` | riesgos no bloqueantes | Informativo (ya no bloquea) | Mantener como warning |
| `architecture_compliance` | DA violada | Funcional | Mantener |

---

## Conclusión

- **No se identificó ningún check de apariencia que bloquee indebidamente** y
  deba removerse de forma automática.
- Los ítems de "apariencia/estado" (`.core.md`, TCs retire/orphan/update,
  risks/limitations) **ya son warnings** y no bloquean.
- **Decisión aplicada (Ola 6A):** `validateImplReuse` **se removió del Gate 3**.
  No bloquea el merge ni se muestra en `doctor`/`status` (sería ruido sin acción).
  El contrato de reuso/patrones vive en **discovery** (schema + `validateReuseAssessment`)
  y en **review** (lentes del reviewer). El merge solo valida hechos de
  merge/aceptación: scope por diff, TCs, review aprobado, cierre.

---

## Contrato vigente (Ola 6A)

- **Reuso/refactor es review-only.** El merge no valida contabilidad de `reused`/`refactors`; Gate 3 solo verifica hechos de merge/aceptación.
- `validateImplReuse` fue eliminado: no tiene llamadores de producción.
- El reviewer solo puede marcar `blocking` si demuestra un defecto funcional concreto (duplicación divergente, call site roto, símbolo existente no usado que cambia contrato). La falta de espejo `impl.reused` es `risk`, no bloqueo automático.
- En `design.md`, la decisión negativa va en `new_code[]`; `new` no es un modo de `reuse[]`.
