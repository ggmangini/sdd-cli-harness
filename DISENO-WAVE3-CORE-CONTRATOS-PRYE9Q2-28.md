# Diseño de implementación — Wave 3

**Reporte:** CORE/CONTRATOS PRYE9Q2-28  
**Base:** Wave 1 (schemas/validadores) y Wave 2 (gates/ejecución) implementadas.  
**Objetivo:** que los agentes **produzcan** los contratos que los gates ya validan, y activar el modo estricto en proyectos nuevos.

---

## 0. Alcance

### Incluye

1. Prompts de los 8 roles: core review, doc impact, result contract, comandos permitidos.
2. Capabilities: lectura de core, `core-template`, límites por rol.
3. QA: `--check` obligatorio, probe opcional, autoridad de verificación.
4. Flujo de sesión: `/harness-tests`, `/harness-fail`, `/harness-core-template`, R18.13.
5. Specs pendientes: `Crear <path>`, `## Reuse plan`, validación efectiva.
6. Migraciones: `tc-result-contract`, `doc-contracts-sync`.
7. Strict por defecto en proyectos nuevos + `setup --strict`.
8. Tests de prompts, capabilities, migraciones y strict.

### No incluye (Wave 4)

- `core retire`.
- Auto-promoción al core.
- Cambios de contenido del store global más allá de metadata.
- Reescritura de tickets históricos fuera de las migraciones definidas.

---

## 1. Prompts por rol

`src/scaffold/agentRoles.js` sigue siendo la fuente. `harness regenerate-agents` escribe wrappers. Los tests de prompts verifican texto y comandos.

### 1.1. Contrato compartido

Agregar a los roles con autoridad de core:

```md
## Core review
- Aplicabilidad: mecanismo de plataforma | base reutilizable | contenido del negocio.
- Si no sirve a proyectos similares: `no_aplica` con `reason`.
- Si sirve: buscá con `graphify-query`, `core list`, `core show`.
- Misma capacidad → `update` (nueva versión del mismo nodo).
- Capacidad relacionada distinta → `new` + relación.
- Ya no se sostiene → `retire`.
- Registrá candidato con: id, capability, classification, applies_to,
  existing, action, decided_by, reason, evidence, artifact.
- No ejecutes `promote`, `core relate` ni `core retire`: son humanos/sesión.
```

Y a todos los roles:

```md
## Doc impact
Declará `doc_impact`:
- `none`: sin impacto.
- `updated`: sos maintainer y actualizás; path en `files_modified`/`artifacts` o evidencia.
- `handoff`: no sos owner; path + owner + reason + evidence.
- `open`: no se puede resolver; reason + open_questions con owner.
```

### 1.2. `discovery`

Agregar:

- `discovery.json.core_candidates[]` con `origin: discovery`, `status: proposed`, `action: undecided`, `classification`, `applies_to`, `reason`, `evidence`.
- No decide `update/new/retire/no_aplica`; recomienda.
- `doc_impact` para prerrequisitos/documentos.
- Comandos: `graphify-query`, `core list`, `core show`.
- Prohibido: `core-template`, `core relate`, `core retire`, `promote`.

### 1.3. `arquitecto`

Agregar:

- Bloque `harness:core-review` en `arch_diff.md`:
  ```md
  <!-- harness:core-review
  { "candidates": [ ... ] }
  -->
  ```
- Bloque `harness:doc-impact` opcional si actualiza docs que no son arquitectura.
- Regla de enmienda: buscar nodo por DA/tema, `action: update`, mismo name/category, `existing`.
- Si es nuevo: `action: new`, `applies_to`, `reason`.
- Comandos: `graphify-query`, `core list`, `core show`, `core-template --output`.
- Prohibido: `core relate`, `core retire`, `promote`.

### 1.4. `spec_author`

Agregar:

- Lee core (`graphify-query`, `core list`, `core show`) para decisiones aplicables.
- No es autoridad de core: deriva decisiones a arquitecto/programador/qa.
- `doc_impact` en `design.md` o `open_questions` si toca `docs/specs.md`.
- Mantiene `docs/specs.md`.

### 1.5. `programador` / `implementer`

Reemplazar el “Metadata Wrapper” subjetivo:

```md
## Core review — implementation authority
Antes de crear un símbolo:
1. Buscá en docs/architecture.md, discovery y graphify-query.
2. Si existe algo similar:
   - update: nueva versión del mismo nodo,
   - new: nodo distinto + relación,
   - retire: ya no se sostiene,
   - no_aplica: negocio.
3. Registrá en `impl.json.core_candidates[]`.
4. Si new/update: `progress/<ticket>/core/<nombre>.core.md` con
   `core-template --output` o escritura directa.
5. No ejecutes `promote`, `core relate` ni `core retire`.
```

- Comandos: `graphify-query`, `core list`, `core show`, `core-template --output` + build/test.
- `doc_impact` en `impl.json`.
- No editar `docs/architecture.md`.
- `implementer`: misma sección; si comparte flujo, `programador` es autoridad final.

### 1.6. `qa`

Agregar:

```md
## Core review — verification authority
Sos autoridad de verification:
- lecciones de verificación,
- patrones de harness de test,
- precondiciones/cleanup/entorno,
- criterios de evidencia.
Registrá en qa_matrix.json.core_candidates[] con origin: qa, decided_by: qa.
Discovery/arquitecto/programador pueden proponer; vos decidís.
Si new/update: progress/<ticket>/core/<nombre>.core.md (lesson|guideline).
No ejecutes core relate/core retire/promote.
```

- `qa_matrix.json.doc_impact` para `docs/verification.md`.
- `result`/`result_kind`/`result_threshold`; `checks[].kind`.
- `--check` obligatorio antes de cerrar; `--probe` opcional.
- Regla de tamaño: inline >2000 chars → `progress/<ticket>/checks/<name>.js`.
- Comandos: `qa-validate`, `graphify-query`, `core list`, `core show`, `core-template --output`.
- Stop condition: `--check` verde.

### 1.7. `reviewer`

Agregar:

```md
## Core review verification
Verificá state.json.core_review:
- cada candidato con decisión y evidencia,
- update/new con artefacto,
- retire con registro,
- no_aplica con reason.
Si falta/contradice: finding object: process|contract|docs,
impact: blocks_verdict, action: "<rol dueño> debe ...", evidence.
Podés proponer candidatos status: proposed, action: undecided.
No decidas core, no edites arch_diff/impl/discovery, no crees .core.md.
```

- `ReviewFindingSchema.object` ya acepta `docs`.
- `doc_impact` findings `object: docs`.
- Comandos: `graphify-query`, `core list`, `core show`, `qa-validate --status`, git read-only.
- Prohibido: `core-template`, `core relate`, `core retire`, `promote`.

### 1.8. `leader`

Agregar:

- Si `core_review` queda pending: resumen de 10 líneas y `question` con:
  - `[A] rol — acción: resumen`
  - `[B] rol — acción: resumen`
  - `[N] No aplica`
  - `[W] Diferir con waiver`
- Detalle completo en `progress/current.md` + `state.json.core_review.conflicts`.
- No elegir por el humano; no promover sin aprobación.
- Docs: asignar owner/handoff y verificar cierre.

---

## 2. Capabilities

### 2.1. Cambios

- `graphify_context`: agregar `harness core list*` (ya tiene `graphify-query*` y `core show*`).
- Nueva capability:

```js
write_core_artifact: {
  tools: ['Bash'],
  opencode: { bash: { 'harness core-template*': 'allow' } },
  claudeTools: [],
  fallback: 'write-direct',
}
```

### 2.2. Grants

| Rol | `graphify_context` | `write_core_artifact` |
|---|---|---|
| `discovery` | sí (ya) | no |
| `spec_author` | sí (ya) | no |
| `arquitecto` | sí (nuevo) | sí (nuevo) |
| `programador` | sí (ya) | sí (nuevo) |
| `implementer` | sí (ya) | sí (nuevo) |
| `qa` | sí (nuevo) | sí (nuevo) |
| `reviewer` | sí (nuevo) | no |
| `leader` | `orchestrate` | `harness *` |

Prohibido en subagentes: `core relate`, `core retire`, `promote`, wildcard `core*`.

### 2.3. Claude

- `write_core_artifact` degrada a `write-direct`.
- El rol escribe el `.core.md` con Write; Gate 1 valida categoría/secciones.
- No se da Bash extra.

### 2.4. Sincronización

- `capabilities.js` es la fuente de permisos.
- `agentRoles.js` es la fuente de texto.
- `regenerate-agents` escribe wrappers.
- `auditCapabilities` detecta drift.
- Tests de prompts y capabilities verifican que coinciden.

---

## 3. Flujo de sesión

### 3.1. `/harness-tests`

- Paso de cierre core: usar `state.json.core_review.status`, no el aviso de ausencia R18.13.
- Si `pending`/conflicto: mostrar resumen y `question`; no cerrar.
- Si `complete`: continuar.
- R18.13: solo avisa `.core.md` fuera de `progress/<ticket>/core/`; no promete ausencia.

### 3.2. `/harness-fail`

- Agregar re-evaluación de core/docs después del fix:
  - `core_review` cycle `fail`.
  - `doc_review` impactos nuevos.
- No dejar que un fix introduzca conocimiento reutilizable sin decisión.

### 3.3. `/harness-core-template`

- Categorías válidas: `component|lesson|guideline|decision`.
- Eliminar `pattern` del texto; mapear a `guideline`/`component`.
- Usar `--output progress/<ticket>/core/<nombre>.core.md`.
- El humano aprueba; el agente no promueve.

### 3.4. `arch_diff`

- El bloque `harness:core-review` se valida en Gate 1.
- El bloque `harness:doc-impact` es opcional para docs fuera de arquitectura.

---

## 4. Specs pendientes (F-SPEC-01/02/03)

### 4.1. F-SPEC-01

- `buildTasks` calcula paths existentes/creados.
- Si una task referencia un path inexistente y no tiene verbo de creación:
  - prefijar `Crear <path>`.
- Mantener formato `- [ ] T{n}: ... (traza: R…)`.
- `validateSpecs` de tasks usa `project.source_paths` (fallback a roots actuales) para multi-tecnología.

### 4.2. F-SPEC-02

- `buildDesign` recibe `discoveryJson.reuse` y emite `## Reuse plan`:
  - capability, mode, existing `path#symbol`, change_sites, tests, refactor.
- Si no hay reuse, no emitir (Gate 1 solo lo exige si `reuse` no vacío).

### 4.3. F-SPEC-03

- Después de `writeSpecsSafely`, construir `effectiveSpecs`:
  - escrito → generado,
  - preservado → leer canónico.
- `validateSpecs({ ...effectiveSpecs, cwd })`.
- Pasar `archDiffText` a `buildDesign` (bug actual: no se pasa).
- `start` advierte; Gate 1 bloquea.

---

## 5. Migraciones

### 5.1. `tc-result-contract`

Objetivo: preparar matrices legacy para strict sin romperlas.

Por cada `progress/*/qa_matrix.json`:

1. Si el test no tiene `result`:
   - `result` = `expected` string si existe;
   - si no, `description`;
   - si no, `<name> (legacy: resultado no declarado)`.
2. `result_kind`:
   - `state` si hay mutación;
   - `behavior` si es live;
   - `manual` si es manual;
   - default `behavior`.
3. `checks[].kind`:
   - `read_only`/sin mutación → `verify`;
   - `mutates`/`requires_clean`/`cleanup` → `action`;
   - resto → `action`.
4. Copiar `expected` objeto del test a cada check sin `expected`.
5. No activar strict; solo preparar.
6. Idempotente; no pisa `result` existente.

### 5.2. `doc-contracts-sync`

1. Ejecutar `planProjectDocContracts(cwd, project)`.
2. Agregar `doc_contracts` faltantes.
3. Completar `readers` y `maintainer` (owner inferido si aplica).
4. No pisar contratos existentes.
5. Persistir `harness.config.json`.
6. Regenerar prompts si cambió el contrato.
7. Idempotente.

### 5.3. Registro y ejecución

- Agregar ambas migraciones a `src/migrations/registry.js`.
- `harness migrate` las ejecuta en orden: `doc-contracts-sync` → `tc-result-contract`.
- Reportar archivos modificados y tests sin `result` derivado.
- No activar strict automáticamente.

---

## 6. Strict por defecto en proyectos nuevos

### 6.1. Flags

```json
{
  "qa": { "acceptance_contract": "strict" },
  "core": { "review": "required" },
  "project": { "doc_review": "required" }
}
```

### 6.2. Detección de proyecto nuevo

Nuevo si:

- no existe `progress/`, o
- no hay `progress/*/qa_matrix.json`, y
- no hay tickets con estado distinto de `pending`.

`init` y `setup --apply`:

- nuevo → escriben strict/required.
- existente → mantienen legacy/warn; imprimen:
  ```
  ○ Proyecto existente: acceptance_contract=legacy.
    Para migrar: harness setup --strict
  ```

### 6.3. `setup --strict`

No es un comando nuevo; flag de `setup`.

1. Ejecuta `doc-contracts-sync`.
2. Ejecuta `tc-result-contract`.
3. Escribe flags strict/required.
4. Regenera prompts (`ensureToolingAfterCheckout`).
5. Si una migración falla, no activa strict y reporta archivos.

### 6.4. `doctor`

- Muestra modo actual: `qa.acceptance_contract`, `core.review`, `project.doc_review`.
- Reporta migración pendiente:
  - matrices sin `result`;
  - docs sin contrato.
- Sugiere `setup --strict` o `migrate`.

### 6.5. Rollout

- Proyectos existentes: legacy/warn.
- Proyectos nuevos: strict/required.
- Tickets existentes en proyecto strict: se migran antes de Gate 1; no se aprueban silenciosamente.
- Multi-proyecto: cada `harness.config.json` decide; core global no cambia.

---

## 7. Prompts y tests

### 7.1. Tests de prompts

- Cada rol tiene la sección que corresponde:
  - core: discovery/arquitecto/programador/implementer/qa/reviewer/leader.
  - doc impact: discovery/programador/implementer/qa/reviewer/spec_author.
  - result: qa.
- Comandos permitidos exactos; no `core*` wildcard.
- No aparece `promote`, `core relate`, `core retire` en subagentes.
- `core-template --output` presente donde corresponde.
- No aparece `pattern` como categoría.
- QA incluye `--check` obligatorio y `--probe` opcional.
- Reviewer incluye `object: docs` y no escritura.

### 7.2. Tests de capabilities

- `qa`/`reviewer` tienen `graphify_context`.
- `arquitecto`/`programador`/`implementer`/`qa` tienen `write_core_artifact`.
- `write_core_artifact` solo permite `core-template*`.
- Claude degrada a `write-direct`.
- `auditCapabilities` no reporta drift después de `regenerate-agents`.

### 7.3. Tests de migraciones

- Matriz legacy sin `result` → migra; idempotente.
- `checks[].kind` correcto por mutación.
- `expected` objeto copiado a checks.
- No activa strict.
- Docs custom → contratos agregados; no pisa existentes.
- `harness migrate` reporta cambios.

### 7.4. Tests de strict

- `init` vacío → strict/required.
- `setup --apply` con `progress/` → legacy/warn.
- `setup --strict` migra y activa.
- Matriz legacy en strict → Gate 1 falla accionable.
- Matriz migrada → Gate 1 pasa.
- `doctor` reporta modo/migración.

### 7.5. Tests de specs

- Task sobre archivo nuevo → `Crear <path>`.
- `discovery.reuse` → `## Reuse plan`.
- `start` valida effective specs; no advierte sobre generado preservado.
- `archDiffText` llega a `buildDesign`.

---

## 8. Compatibilidad y riesgos

1. **Strict nuevo vs legacy:** solo proyectos nuevos; existentes opt-in.
2. **Migración de resultados:** derivados marcados como legacy; no se inventa un resultado semántico perfecto.
3. **Prompts largos:** tests de prompts y capabilities evitan drift.
4. **Claude:** `write_core_artifact` degrada; el agente escribe directo.
5. **`pattern`:** eliminar del texto; mapear a `guideline`/`component`.
6. **R18.13:** no prometer ausencia; usar `core_review`.
7. **Docs owner:** `owner_inferred` es diagnóstico; el humano confirma.
8. **Migraciones:** no activan strict ni promueven core.

---

## 9. Fuera de alcance

- `core retire` (Wave 4).
- Auto-promoción.
- Reescritura de contenido del core.
- Cambios de plataforma/lenguaje en prompts.
