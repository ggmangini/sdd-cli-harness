# Diseño de soluciones — Reporte CORE/CONTRATOS PRYE9Q2-28

**Ticket origen del reporte:** PRYE9Q2-28  
**CLI:** harness-sdd-cli 1.55.1  
**Objetivo:** resolver los 19 findings del reporte sin romper el contrato agnóstico del CLI.

---

## 0. Resumen ejecutivo

El diseño se apoya en cuatro contratos nuevos, todos dentro de archivos existentes:

1. **Resultado de TC** (`result` + `checks[].kind`): el TC declara el resultado observable; el comando es instrumento.
2. **Core review** (`state.json.core_review`): decisión determinista de aplicabilidad, búsqueda, update/new/retire/no_aplica.
3. **Doc impact** (`doc_impact` en outputs existentes): la documentación del proyecto tiene lector, dueño y disposición por ticket.
4. **Evidencia de reuso/cierre** (`environment_hash`, resolución explícita de defectos): el reuso no ignora el entorno y el cierre no deja defectos abiertos.

No se agregan comandos top-level ni archivos de runtime nuevos. La única extensión de comando es una acción dentro de `harness core` (`retire`), necesaria para AC5.

---

## 1. Principios y restricciones

- **Multi-proyecto:** core global por usuario; docs y configuración por proyecto.
- **Multi-tecnología:** nada de lenguajes, frameworks, ORMs ni plataformas hardcodeadas. `project.source_paths`, `applies_to`, `doc_contracts` y `qa.environment` son la fuente de verdad.
- **Multi-plataforma:** se mantiene `qa.shell` y el preflight existente para bash/sh/cmd/powershell. Los paths se normalizan con `/`.
- **Sin comandos nuevos:** se reutilizan `start`, `approve docs|tests|merge`, `qa-validate`, `core list|show|audit`, `core-template`, `promote`, `doctor`, `setup`, `init`.
- **Sin archivos de runtime nuevos:** `state.json`, `qa_matrix.json`, `discovery.json`, `impl.json`, `review.json`, `arch_diff.md`, `execution.jsonl`, `defects.json` y `~/.harness_core/**/meta.json`.
- **Compatibilidad:** los tickets/matrices existentes siguen funcionando en modo `legacy`. El modo estricto se activa por proyecto o en proyectos nuevos.
- **Humano en el loop:** la promoción al core sigue siendo manual y aprobada. El CLI verifica la decisión, no promueve solo.

---

## 2. Contratos de datos

### 2.1. QA matrix: resultado vs instrumento

Se agregan campos al schema de tests automatizados y manuales:

```json
{
  "name": "AT-INSTALL-METADATA",
  "artifact": "metadata installation",
  "covers": ["R1.1"],
  "basis": "requirement",
  "source": ["R1.1"],
  "result": "El metadata queda instalado y visible para el objeto",
  "result_kind": "state",
  "result_threshold": null,
  "checks": [
    {
      "name": "apply",
      "kind": "action",
      "command": "app apply ...",
      "run_once": true,
      "mutates": true
    },
    {
      "name": "metadata-visible",
      "kind": "verify",
      "command": "app metadata show ...",
      "read_only": true,
      "expected": { "stdout_contains": "..." }
    }
  ]
}
```

Reglas:

- `result`: obligatorio en modo `strict`; describe el resultado observable. No es un comando.
- `result_kind`: `state | response | threshold | security | coverage | behavior | manual`.
- `result_threshold`: obligatorio para `security` y `coverage` (ej. `"no critical/high"`, `">= 80"`).
- `checks[].kind`: `setup | action | verify`. Default legacy: `action`.
- Un test con `mutates`/`requires_clean` o con checks `action` mutantes **debe** tener al menos un check `verify` read-only.
- `expected` a nivel test queda deprecado como contrato; en modo `strict` no se usa como matcher de stdout. `checks[].expected` sigue siendo el matcher del instrumento.
- `run_once` solo aplica a `setup`/`action`; `verify` siempre se ejecuta o se reutiliza por input/código.
- `precondition` y `cleanup` siguen siendo controles del instrumento.
- `result` no reemplaza `basis`/`covers`: la trazabilidad sigue siendo obligatoria.

Modo:
- `qa.acceptance_contract: legacy | strict` (existente). `strict` exige `result`, `result_kind`, `verify` para mutantes y `basis`/`static_reason`.
- Proyectos nuevos: `setup`/`init` escriben `strict`. Proyectos existentes: `legacy` hasta migración/opt-in.

### 2.2. Core review

Se consolida en `progress/<ticket>/state.json`:

```json
{
  "core_review": {
    "version": 1,
    "status": "pending | complete",
    "updated_at": "2026-12-13T00:00:00.000Z",
    "cycles": [
      {
        "gate": "docs | tests | fail | merge",
        "at": "2026-12-13T00:00:00.000Z",
        "candidates": [
          {
            "capability": "metadata installable",
            "artifact": "progress/PRYE9Q2-28/core/metadata-installable.core.md",
            "classification": "platform_mechanism | reusable_base | business_content",
            "applies_to": "Twenty server | global | null",
            "existing": [
              { "name": "opportunity-monetary-model-currency", "version": "v1", "relation": "same | related" }
            ],
            "action": "update | new | retire | no_aplica",
            "reason": "…",
            "promotion": "pending | promoted | deferred | not_applicable",
            "evidence": ["graphify-query:…", "core show:…"]
          }
        ]
      }
    ],
    "summary": {
      "classification": "platform_mechanism | reusable_base | business_content | none",
      "reason": "…"
    }
  }
}
```

Fuentes de candidatos (archivos existentes):
- `discovery.json.core_candidates[]`: discovery detecta y clasifica.
- `arch_diff.md` bloque `harness:core-review`: arquitecto decide.
- `impl.json.core_candidates[]`: programador/implementer deciden componentes/lecciones/guías.
- `review.json`: reviewer verifica; no crea.

El CLI consolida en `state.json`; los agentes no editan `state.json`.

### 2.3. Doc impact

Se agrega a los outputs existentes (`discovery.json`, `impl.json`, `review.json`):

```json
{
  "doc_impact": {
    "status": "none | updated | handoff | open",
    "docs": [
      {
        "path": "docs/runbook.md",
        "owner": "leader",
        "reason": "nuevo prerrequisito de despliegue",
        "evidence": "discovery.md#prerequisites"
      }
    ]
  }
}
```

Reglas:
- `updated`: el path debe estar en `files_modified`/`artifacts` del rol.
- `handoff`: `owner` obligatorio y debe ser maintainer del doc en `doc_contracts`.
- `open`: `reason` obligatorio; queda como deuda visible.
- `none`: no hay impacto.
- `reviewer` no escribe docs; usa `findings` con `object: docs` (nuevo valor del enum) y `action`/`evidence`.

### 2.4. Config

```json
{
  "qa": {
    "acceptance_contract": "strict"
  },
  "core": {
    "review": "warn | required | off"
  },
  "project": {
    "doc_review": "warn | required | off",
    "doc_contracts": { "...": {} },
    "doc_maintenance": { "...": {} },
    "context_docs_by_role": { "...": [] }
  }
}
```

- `core.review`: `warn` por defecto en legacy; `required` en proyectos nuevos.
- `project.doc_review`: `warn` por defecto; `required` en proyectos nuevos.
- `doc_contracts`/`doc_maintenance` ya existen; se validan roles y completitud.

---

## 3. Bloque core

### F-CORE-01 — comportamiento determinista de promoción

**Problema:** la promoción no entra en el razonamiento de los agentes; las reglas son subjetivas o incompletas.

**Diseño:**
1. Contrato compartido `CORE_REVIEW_CONTRACT` en los prompts de `discovery`, `arquitecto`, `programador`, `implementer`, `reviewer`, `qa` y `leader`.
2. Procedimiento obligatorio:
   - ¿Sirve a proyectos similares posteriores? → `no_aplica` si es negocio.
   - ¿Existe algo similar? → `graphify-query` + `core list/show`.
   - Misma capacidad → `update` (nueva versión del mismo nodo) o `retire`.
   - Capacidad relacionada distinta → `new` + `core relate`.
   - No existe → `new` solo si pasa aplicabilidad.
3. Cada rol registra candidatos en su output:
   - `discovery.json.core_candidates[]`
   - `arch_diff.md` bloque `harness:core-review`
   - `impl.json.core_candidates[]`
4. El CLI consolida en `state.json.core_review`.
5. `approve docs` exige decisión para candidatos de discovery/architect; `approve tests` para los del programador; `approve merge` exige `status: complete`.

**Correcciones concretas de prompt:**
- Eliminar `pattern` de la lista de categorías. Válidas: `component`, `lesson`, `guideline`, `decision`. Si el proyecto necesita “pattern”, se mapea a `guideline` o `component`.
- `core-template` debe recibir `--output progress/<ticketId>/core/<nombre>.core.md`; sin `--output` escribe `.core.md` en la raíz.
- Permitir al rol dueño ejecutar `harness core-template` (y `core list/show`, `graphify-query`) o escribir el `.core.md` directamente con la estructura de la plantilla. No dejar la contradicción “usá core-template” + “no ejecutes comandos harness”.
- El programador no decide por “podría ser útil”; decide por la matriz de aplicabilidad y registra evidencia.

**Validación:**
- `approve docs`: si `arch_impact` o hay candidatos y no hay decisión → error accionable.
- `approve tests`: si hay `core_candidates` sin acción → error.
- `approve merge`: `core_review.status === complete`; si `action` es `update/new` y `promotion` no es `promoted|deferred`, error o waiver humano.
- `no_aplica`: no bloquea; exige `reason`.

**Agnosticismo:** clasificación genérica; `applies_to` libre; no se codifica Twenty ni plataformas.

### F-CORE-02 — R18.13 no detecta ausencia

**Problema:** R18.13 solo avisa `.core.md` mal ubicados; con cero archivos no dice nada.

**Diseño:**
- R18.13 deja de ser “aviso de ausencia” y pasa a ser **consistencia de core review**.
- Escanear `.core.md` desde `impl.files_modified`/`artifacts` y desde `progress/<ticket>/core/`; si un `.core.md` no está bajo `progress/<ticket>/core/`, avisar.
- Si no hay `.core.md` y no hay `core_review`, el gate emite el error de F-CORE-01/03, no un aviso genérico de ausencia.
- Si `core_review` dice `no_aplica` con motivo, no hay aviso.
- Evitar escaneo repo-wide: usar los paths declarados y el árbol del ticket.

**Validación:** Gate 1/2/3 comparten el mismo validador `validateCoreReview(featureId, cwd, {gate})`.

### F-CORE-03 — promoción no ejecutada/verificada al cierre

**Problema:** `promoteToCore` solo se llama desde `promote`; el merge no verifica nada.

**Diseño:**
- No auto-promover. La promoción sigue siendo humana (`promote --approve`).
- `core_review` registra `action`, `promotion` y evidencia.
- `approve merge` verifica:
  - `action: update/new` → `.core.md` existe bajo `progress/<ticket>/core/` y está declarado en `files_modified`/`artifacts`.
  - `promotion: promoted` → existe una versión en el core con ese `name`/`category` promovida después del ticket (si el CLI puede verificarlo) o evidencia de `core show`.
  - `promotion: deferred` → motivo humano y waiver.
  - `action: retire` → registro de retiro (`core retire` o meta `retired`).
  - `no_aplica` → motivo.
- Si no hay candidatos, `summary.reason` explica por qué el ticket no produce conocimiento reutilizable.

**Resultado:** el cierre no promueve solo, pero no deja la decisión en silencio.

### F-CORE-04 — `core audit` no compara core contra repo

**Problema:** `auditCore` solo cuenta nodos y sugiere docs candidatos.

**Diseño de `core audit`:**
- Metadata:
  - `name` vacío → `name_missing`.
  - `applies_to` vacío → `applies_to_missing`.
  - `source` vacío → `source_missing`.
  - `artifact_sha256` vacío → `artifact_hash_missing`.
  - `ticket_origin` vacío en `decision`/`lesson` → `ticket_origin_missing`.
- Divergencia:
  - `source` con archivo: recomputar `artifact_sha256`; si no existe → `source_missing`; si cambió → `source_changed`.
  - `source` con `#anchor`: recomputar hash de la sección markdown; si no existe → `section_missing`; si cambió → `section_changed`.
  - Sin `source` → `unverifiable_source` (warning).
- Estado:
  - `status` desconocido → `status_invalid`.
  - `retired` sin reemplazo → `retired_without_replacement` (warning).
- Salida `--json` con `metadata_issues`, `divergences`, `retired`, `warnings`.
- `core list --status active|superseded|retired`; `core show` muestra `source`, `applies_to`, `artifact_sha256`, `status`.
- No se inventan mapeos DA→nodo: se usa `source`/`ticket_origin` declarado.

**Agnosticismo:** hashing de archivos/secciones markdown; sin plataformas.

### F-CORE-05 — regla del arquitecto no determinista

**Problema:** “si enmienda, crea/actualiza” sin cómo consultar el mapeo.

**Diseño:**
- El arquitecto recibe `CORE_REVIEW_CONTRACT` y un bloque `harness:core-review` en `arch_diff.md`.
- Para enmiendas:
  - `graphify-query "<DA/tema>"` + `core list/show` para encontrar el nodo.
  - `action: update` con `existing: [{name, version, relation: "same"}]`.
  - Crear/actualizar `progress/<ticket>/core/<name>.core.md` con la misma categoría/nombre.
- Para conocimiento nuevo:
  - `action: new` si no existe; `core relate` si se relaciona.
- `approve docs` parsea el bloque y lo consolida en `state.json`.

**Evidencia:** `core_review.cycles[].candidates[].evidence` con query, nombre/versión y archivo.

### F-CORE-06 — condición subjetiva del programador

**Problema:** “podría ser útil en otros proyectos”.

**Diseño:**
- Reemplazar por checklist determinista:
  1. ¿Es mecanismo de plataforma, base reutilizable o contenido del negocio?
  2. ¿Tiene nombres/reglas específicas del negocio? → `no_aplica`.
  3. ¿Existe nodo con la misma capacidad? → `update`/`retire`.
  4. ¿Existe algo relacionado pero distinto? → `new` + `relate`.
  5. ¿No existe y es reutilizable? → `new`.
- El programador registra `impl.json.core_candidates[]` con `classification`, `existing`, `action`, `reason`, `evidence`.
- Si crea `.core.md`, usa categorías válidas y `--output` correcto; o lo escribe directamente con la plantilla.

### F-CORE-07 — metadata incompleta

**Problema:** `name` vacío, `applies_to` vacío, metadata insuficiente.

**Diseño:**
- `promote`:
  - `name` no vacío (default basename; si queda vacío, error).
  - `applies_to` opcional; si se omite, `null` y `applies_to_declared: false`.
  - `--applies-to global` para declarar aplicabilidad global explícita.
  - `source` normalizado; `source_section_hash` si incluye `#anchor`.
  - `ticket_origin` leído del front matter del `.core.md`; warning si falta en decision/lesson.
- `core audit` reporta metadata faltante (F-CORE-04).
- Datos existentes: no se reescriben solos; se corrigen re-promoviendo el nodo (nueva versión) o con el flujo de `core audit` + decisión humana. No se agrega migración global del store.

### F-CORE-08 — cobertura de contenido del core

**Problema:** el core no tiene mecanismos de la plataforma (Twenty).

**Diseño:** fuera del CLI. El CLI no codifica contenido de plataforma.
- `core audit` sugiere bootstrap desde docs existentes.
- `discovery`/`arquitecto` pueden proponer candidatos.
- El proyecto decide qué promover. `applies_to` queda libre.

---

## 4. Bloque TC — F-TC-01

**Problema:** el TC se define por comando/exit code; el resultado observable no es el contrato.

**Diseño:** ver §2.1.

**Reglas de validación:**
- `strict`: `result` no vacío; no aceptar `"exit 0"`, `"ok"`, `"pass"`, `"funciona"` como resultado.
- `result_kind` requerido en strict.
- `security`/`coverage`: `result_threshold` requerido; el check puede ser un scanner read-only.
- Test mutante: al menos un `verify` read-only. Si no, error.
- `verify` no puede declarar `mutates`/`requires_clean`.
- `run_once` no convierte un `action` en aceptación; el `verify` sigue siendo obligatorio.
- `expected` a nivel test: en strict no se usa como matcher; warning si está y no hay `result`.
- `checks[].expected` sigue funcionando para instrumento.
- `qa_matrix.md`: columna “Resultado” + “Checks (instrumento)” agrupados por `kind`.

**Ejecución (`matrixChecks`):**
1. `setup` (con `precondition`, `run_once`, `cleanup`).
2. `action`.
3. `verify` (read-only, siempre; reutilizable por input/código).
4. `cleanup` al final o ante fallo.

**Compatibilidad:** en `legacy` se mantiene el comportamiento actual; en `strict` se aplican las reglas nuevas.

**Agnosticismo:** `result` es texto/umbral, no comando. No se asume shell, lenguaje ni plataforma.

---

## 5. Bloque specs

### F-SPEC-01 — el generador no cumple su propio validador

**Problema:** `tasks.md` copia títulos de discovery; Gate 1 exige `Crear <path>` para archivos nuevos.

**Diseño:**
- `buildTasks` calcula paths existentes y creados por tasks anteriores.
- Si una task referencia un path inexistente y no tiene verbo de creación, prefija `Crear <path>`.
- Si ya tiene verbo de creación (ES/EN), no duplica.
- Mantener el formato `- [ ] T{n}: ... (traza: R…)`.
- `validateSpecs` para tasks usa `project.source_paths` (con fallback a los roots actuales) para no limitar a `src|app|lib|...`. Esto es multi-tecnología.

**Validación:** test unitario con discovery task que “modifica” un archivo nuevo; Gate 1 debe pasar.

### F-SPEC-02 — falta `## Reuse plan`

**Problema:** el generador no emite la sección que Gate 1 exige.

**Diseño:**
- `buildDesign` recibe `discoveryJson.reuse` y emite:
  ```md
  ## Reuse plan
  - <capability> — <mode>
    - existing: `path#symbol`
    - change_sites: ...
    - tests: ...
    - refactor: ...
  ```
- Si `reuse` está vacío, no se emite (el gate solo lo exige si hay reuso).
- Incluir `new_code[]`/`why_not_reuse` si el discovery lo declara.

**Validación:** Gate 1 con `discovery.reuse` no vacío debe pasar.

### F-SPEC-03 — se valida el spec generado, no el preservado

**Problema:** `start.js` valida `specs` en memoria antes de `writeSpecsSafely`, que puede preservar el canónico.

**Diseño:**
- Después de escribir/preservar, construir `effectiveSpecs`:
  - escrito → contenido generado,
  - preservado → leer el canónico.
- Ejecutar `validateSpecs({ ...effectiveSpecs, cwd })` y mostrar warnings/errores sobre el contenido efectivo.
- `archDiffText` debe pasarse a `buildDesign` (hoy no se pasa; bug de integración).
- `start` puede advertir; Gate 1 sigue siendo el bloqueo.

**Validación:** test con canónico limpio y generado con open questions; no debe advertir sobre el generado.

---

## 6. Bloque gates/reuso/cierre

### F-GATE-01 — review invalidada por cambios de instrumento

**Problema:** `qa_matrix.json` está en `files_modified` (contract) y `reviewScopeEntries` hashea el archivo completo, incluyendo `checks`.

**Diseño:**
- `reviewScopeEntries` excluye `progress/<ticket>/qa_matrix.json` del hash de archivo; usa `qa_matrix#coverage`.
- `qaCoverageContract` incluye identidad/trazabilidad y `result`/`result_kind` (aceptación), pero **no** `checks`, `expected`, `cleanup`, `mutates`, `run_once`.
- `syncImplFilesModified` sigue poniendo `qa_matrix.json` en `files_modified` para commit; el review lo ignora por tener hash especializado.
- Tests: con `qa_matrix.json` en `files_modified`, cambiar solo `checks` → review current; cambiar `covers`/`result` → review invalidada.

### F-GATE-02 — reuso no considera estado del entorno

**Problema:** el reuso usa input/code hash; el estado externo puede cambiar.

**Diseño:**
- Calcular `environment_hash` desde:
  - `resolveQaEnvironmentMulti` (valores resueltos, no secretos en claro; hash),
  - entorno seleccionado (`HARNESS_QA_ENV`/`default_environment`),
  - `qa.shell` y `process.platform` (para commands dependientes de shell).
- Guardar `environment_hash` en `execution.jsonl`.
- `executionReusable`: si el entry tiene `environment_hash` y no coincide, no reutilizar.
- `run_once` sin `attestation_expires_at` ni `environment_hash` → no reutilizar (o warning).
- `buildTestFingerprints` incluye el hash de entorno para live/mutating.
- `qa-validate --status` muestra por qué reutiliza o no.
- `--full` sigue ignorando reuso.
- Test: cambiar valor de `qa.environment` invalida; mismo entorno reutiliza; `not_run` nunca reutiliza.

### F-GATE-03 — `instrument_suspect` abierto al cerrar

**Problema:** Gate 2 resuelve `product_failed/check_defect/not_run/environment_blocked`, pero no `instrument_suspect`; el merge no revisa defectos.

**Diseño:**
- Gate 2: resolver `instrument_suspect` solo si el check fue revalidado (probe/verify pasó) o si el mismo comando ahora tiene entrada terminal `passed`; registrar `resolved_by: gate:tests`, `resolution: revalidated`.
- Si sigue sospechoso, queda abierto.
- Gate 3: leer `defects.json`; bloquear si hay abiertos de tipo `instrument_suspect`, `check_defect`, `product_failed`, `artifact_invalid`; `not_run`/`environment_blocked` solo con waiver humano.
- `qa-validate --probe` puede resolver el `instrument_suspect` del comando si pasa.
- Tests: defecto abierto bloquea merge; revalidado se resuelve con registro.

---

## 7. Bloque prompts

### F-PROMPT-01 — documentación del proyecto: lectura y mantenimiento no opcionales

**Problema:** el mecanismo existe (`doc_contracts`, `doc_maintenance`, `context_docs_by_role`), pero es opt-in, sin validación ni enforcement.

**Diseño:**
1. **Registro completo y continuo**
   - `doctor` escanea `docs/**` y reporta docs sin contrato, sin reader, sin maintainer, o maintainer que no lee.
   - `setup --apply` agrega contratos faltantes; `doctor` sugiere el comando.
   - `planProjectDocContracts` garantiza `readers` no vacío y que el maintainer esté entre los readers (o lo agrega).
2. **Validación de roles**
   - `doc_contracts.maintainer`, `readers`, `doc_maintenance.maintainer` deben ser roles conocidos.
   - Reusar la validación de `context_docs_by_role`.
3. **Sección siempre presente**
   - `maintenanceForRole` devuelve al menos una línea para todos los roles:
     - si es maintainer: sus docs y trigger;
     - si no: “si este ticket cambia un doc del proyecto, actualizalo si sos maintainer o registrá un handoff (doc, owner, motivo) en `open_questions`”.
   - `agentRoles` siempre agrega `## Project docs maintenance`.
4. **Doc impact por ticket**
   - `discovery.json`, `impl.json`, `review.json` incluyen `doc_impact`.
   - `updated` exige path en `files_modified`/`artifacts`.
   - `handoff` exige owner maintainer.
   - `open` exige motivo.
   - Gate 1/2/3 validan; `approve merge` bloquea handoffs abiertos con `blocks_verdict`, advierte el resto.
5. **Reviewer**
   - `object: docs` en findings; no escribe docs.
6. **`doc_maintenance` como override**
   - El proyecto puede reasignar owner/trigger sin tocar prompts.
   - `doctor`/`setup` documentan el override.

**Agnosticismo:** docs y roles configurables; no se hardcodea ninguna plataforma.

### F-PROMPT-02 — validación del instrumento opcional y cierre inmediato

**Problema:** el probe es opcional y el cierre es inmediato; `node -e` grande llega a Gate 1.

**Diseño:**
- `qa-validate --check` (preflight estático, sin ejecutar producto) es **obligatorio** antes de escribir/cerrar la matriz.
- `--probe` sigue opcional; Gate 1 exige probe/`probe_plan` solo para dinámicos.
- Regla de tamaño: si un `node -e`/inline supera 2000 caracteres, moverlo a `progress/<ticket>/checks/<nombre>.js` (artefacto del ticket) y usar `node <archivo>`; el preflight ya valida archivos.
- El stop condition del QA incluye “`--check` en verde”; si falla, corrige antes de detenerse.
- Gate 1 mantiene el preflight; no se duplica lógica.

---

## 8. Bloque flujo

### F-FLOW-01 — `/harness-tests` promete un aviso inexistente

**Problema:** el texto dice “si el CLI advirtió su ausencia (R18.13)”, pero R18.13 no avisa ausencia.

**Diseño:**
- Reemplazar por “si `core_review` quedó pendiente o hay candidatos sin decisión”.
- El cierre de `/harness-tests` usa `state.json.core_review`, no R18.13.
- Agregar el mismo chequeo al flujo `/harness-fail` para ciclos de fix/re-review.

### F-FLOW-02 — el checkpoint de arquitectura no verifica la obligación de promoción

**Problema:** se aprueba `arch_diff.md` sin declarar deuda de core.

**Diseño:**
- `arch_diff.md` incluye bloque `harness:core-review` cuando el ticket enmienda o produce conocimiento reutilizable.
- `start`/`approve docs` parsean el bloque; si `arch_impact` y no hay decisión → checkpoint pendiente/error.
- `action: update` exige mapeo `existing` (name/version); `new` exige `applies_to`/reason; `no_aplica` exige reason.
- El CLI consolida en `state.json.core_review`.

---

## 9. Mapeo AC1–AC8

| AC | Diseño |
|---|---|
| AC1 | `core_review.cycles[]` por gate (docs/tests/fail/merge); el flujo `fail` vuelve a evaluar candidatos. |
| AC2 | `classification` enum: `platform_mechanism`, `reusable_base`, `business_content`; `reason` obligatorio. |
| AC3 | `action: update/new` exige `.core.md` en `progress/<ticket>/core/` y declaración; `no_aplica` justificado. |
| AC4 | `business_content` → `no_aplica` con `reason`; no bloquea. |
| AC5 | `update` = re-promote mismo nombre/categoría (nueva versión); `retire` = acción `harness core retire`; `core audit` reporta. |
| AC6 | `core_review` en `state.json` al cierre de cada ciclo; `approve merge` exige `complete`. |
| AC7 | `core audit` reporta divergencia fuente↔core y `applies_to` vacío. |
| AC8 | `result` + `result_kind` + `verify` read-only; `exit_code` solo instrumento/estado read-only. |

---

## 10. Compatibilidad y migraciones

- **Matrices existentes:** `qa.acceptance_contract` default `legacy`; no se rompen. En `strict` se exigen `result`/`result_kind`/`verify`.
- **Core review:** `core.review: warn` por defecto en proyectos existentes; `required` en nuevos. No bloquea tickets viejos sin `core_review`.
- **Docs:** `project.doc_review: warn` por defecto; `required` en nuevos. `doctor` reporta deuda.
- **Migración `tc-result-contract`:**
  - Deriva `result` de `description`/`expected` (marcado `[legacy]`).
  - Asigna `checks[].kind`: `read_only` → `verify`, `mutates` → `action`, resto `action`.
  - No activa `strict` automáticamente.
- **Migración `doc-contracts-sync`:**
  - Ejecuta `planProjectDocContracts` y agrega contratos faltantes; completa `readers`/`maintainer`.
- **Core store:** no se migra automáticamente. `core audit` reporta metadata faltante; se corrige re-promoviendo o con decisión humana.
- **Retrocompatibilidad de `expected`:** en legacy se mantiene el matcher actual; en strict no se usa a nivel test.

---

## 11. Plan de pruebas

### Unitarias
- `validateQaMatrix` strict: `result` obligatorio, `result_kind`, `verify` para mutantes, `security/coverage` con threshold.
- `matrixChecks`: orden setup/action/verify, `run_once` no salta verify, `expected` por check, test-level string no matcher en strict.
- `matrixMarkdown`: columna Resultado y checks por kind.
- `reviewScopeEntries`: `qa_matrix.json` en `files_modified`; cambio solo checks no invalida; cambio covers/result invalida.
- `executionLedger`: `environment_hash` invalida/reutiliza; `not_run` nunca reutiliza; `run_once` expira.
- `defects`: resolver `instrument_suspect` revalidado; merge bloquea abierto.
- `core audit`: metadata/divergencia/section hash/retired.
- `core review`: consolidación, acciones, no_aplica, promotion deferred.
- `docContracts`: readers/maintainer válidos; maintainer en readers; sección siempre presente; doc_impact.
- `generator`: `Crear <path>`, `## Reuse plan`, archDiff en design.
- `start`: valida effective specs, no generado preservado.

### Integración
- Ticket con `app install` → `action` + `verify` read-only; Gate 2 pasa por estado, no por exit code.
- Ticket con security/coverage → `result` con threshold; scanner read-only.
- Ticket que enmienda DA → `core_review update`, `.core.md`, `arch_diff` block; merge verifica.
- Ticket de negocio → `no_aplica`; merge no bloquea.
- Proyecto con docs nuevos → `doctor` los detecta; `setup --apply` crea contratos; roles reciben lectura/mantenimiento.
- Fix cycle → `core_review` re-evalúa; `harness fail` no deja deuda.
- Matriz legacy → sigue pasando; strict → falla con mensajes accionables.

---

## 12. Waves de implementación

**Wave 1 — contratos y validadores (sin cambiar ejecución)**
- Schemas: `result`, `result_kind`, `checks[].kind`, `core_candidates`, `core_review`, `doc_impact`, `doc_contracts` validation.
- Validadores: `validateQaMatrix` strict, `validateCoreReview`, `validateDocImpact`.
- Tests unitarios.

**Wave 2 — ejecución y gates**
- `matrixChecks`: setup/action/verify.
- `approve docs|tests|merge`: core review, doc impact, defects.
- `reviewScope` qa_matrix exclusion.
- `executionLedger` environment_hash.
- `core audit` metadata/divergencia.
- Tests de integración.

**Wave 3 — prompts, flujo y migraciones**
- `CORE_REVIEW_CONTRACT`, docs maintenance always-on, QA `--check` obligatorio, `Crear`/Reuse plan/effective specs.
- `/harness-tests`/`/harness-fail` text; `arch_diff` block.
- Migraciones `tc-result-contract` y `doc-contracts-sync`.
- Suite completa.

**Wave 4 — core retire y pulido**
- `core retire` (acción bajo `core`), `core list --status`, `graphify-query` filtra retired.
- `doctor` docs/** y metadata.
- Documentación de usuario.

---

## 13. Riesgos y decisiones abiertas

1. **`core retire`:** AC5 requiere retiro. Es una acción nueva dentro de `core`, no un comando top-level. Si no se quiere, la alternativa es editar `meta.json` a mano, que no es determinista. Recomendación: agregar la acción.
2. **`result` como campo nuevo vs reutilizar `expected`:** se elige `result` para no romper matrices legacy ni confundir instrumento con aceptación. `expected` queda deprecado a nivel test.
3. **Strict por defecto en proyectos nuevos:** puede aumentar fricción; se mitiga con mensajes accionables y migración.
4. **Core review `required`:** si se activa en proyectos existentes, puede bloquear tickets sin candidatos. Se mitiga con `no_aplica`/`summary.reason` y modo `warn` inicial.
5. **Doc impact en todos los outputs:** agrega campo a schemas; se mantiene opcional en legacy y obligatorio en strict.
6. **`verify` obligatorio para mutantes:** puede requerir checks extra; es el precio de no certificar por exit code.
7. **Environment hash:** debe hashear sin exponer secretos; usar SHA-256 de valores, nunca el valor en claro.
8. **Core audit source hash:** archivos grandes (architecture.md) pueden marcar divergencia por cambios no relacionados; usar `#anchor`/section hash cuando esté disponible y tratar el resto como warning.

---

## 14. Fuera de alcance

- Codificar mecanismos de Twenty (`defineObject`, `MANY_TO_ONE`, etc.) en el CLI.
- Auto-promover al core sin aprobación humana.
- Reemplazar Jira, Git o el ejecutor de tests.
- Cambiar el modelo de ownership documental por “todos escriben todo”.
- Migrar automáticamente el store global del core.

---

# Anexo A — Evolución de candidatos de core (F-CORE-01)

## A.1. Principio

Discovery **propone**, no cierra. Su lista es un punto de partida, no un techo. Cualquier rol posterior puede:

- agregar un candidato que discovery no vio;
- rechazar un candidato de discovery (`no_aplica`, `already_in_core`, `not_reusable`);
- reclasificar (`business_content` → `reusable_base` o viceversa);
- corregir el match existente (`same`/`related`/`none`);
- fusionar duplicados;
- superseder una decisión anterior con evidencia nueva.

El gate no exige que discovery haya acertado. Exige que **todo candidato tenga una decisión final con evidencia**, venga de donde venga.

## A.2. Modelo de candidato

```json
{
  "id": "cc-metadata-installable",
  "capability": "metadata installable",
  "classification": "platform_mechanism | reusable_base | business_content",
  "applies_to": "Twenty server | global | null",
  "origin": "discovery | arquitecto | programador | implementer | reviewer | qa | leader",
  "status": "proposed | confirmed | rejected | superseded",
  "action": "undecided | update | new | retire | no_aplica",
  "supersedes": ["cc-..."],
  "decided_by": "arquitecto | programador | implementer | qa | reviewer | leader | null",
  "reason": "…",
  "evidence": ["graphify-query:…", "core show:…", "impl:…"],
  "artifact": "progress/<ticket>/core/<name>.core.md"
}
```

Reglas:

- `id` explícito o derivado de `capability` normalizada (minúsculas, sin acentos, slug). Dos candidatos con la misma `capability` se consideran el mismo nodo lógico.
- `origin` dice quién lo propuso; `decided_by` dice quién tomó la decisión final.
- `status: proposed` es válido en Gate 1/2, no en merge.
- `action: undecided` es válido solo mientras el ciclo está abierto.
- `supersedes` permite que un candidato posterior reemplace una decisión anterior sin borrar historia.

## A.3. Autoridad por tipo de conocimiento

| Ámbito | Decide | Puede proponer |
|---|---|---|
| Decisión arquitectónica / patrón de arquitectura | `arquitecto` | discovery, reviewer, qa |
| Componente / guía / lección de implementación | `programador` o `implementer` | discovery, reviewer, qa |
| Lección de verificación / harness de test | `qa` | discovery, reviewer, programador |
| Validación de evidencia y consistencia | `reviewer` | reviewer |
| Consolidación final / conflicto | `leader` (con `question` si es humano) | leader |

Discovery nunca es `decided_by`. Su salida es `status: proposed`, `action: undecided` (o una recomendación explícita, que igualmente requiere confirmación).

## A.4. Algoritmo de consolidación

El CLI consolida en cada gate:

1. Leer candidatos de:
   - `discovery.json.core_candidates[]`
   - `arch_diff.md` bloque `harness:core-review`
   - `impl.json.core_candidates[]`
   - `review.json` (`core_candidates` o findings que referencian candidatos)
   - `qa`/`leader` si aplica
2. Normalizar `capability` y agrupar por `id`/`capability`.
3. Aplicar en orden de ciclo: discovery → arquitecto → programador/implementer → reviewer → qa/leader.
4. Para cada grupo:
   - Si un candidato posterior tiene `supersedes`, marcar el anterior `superseded`.
   - Si el posterior trae `action` y `decided_by` con autoridad, esa es la decisión vigente.
   - Si el posterior trae `status: rejected` o `action: no_aplica`, exige `reason`; el anterior queda `superseded`.
   - Si dos roles con autoridad deciden distinto (`new` vs `update`, `no_aplica` vs `new`), crear `conflict` y dejar `status: pending`.
5. Persistir en `state.json.core_review`:
   - `candidates`: última decisión por grupo,
   - `history`: todas las propuestas/decisiones por ciclo,
   - `conflicts`: lista de conflictos,
   - `status`: `pending` si hay `proposed`/`undecided`/conflictos; `complete` si todo tiene decisión.

## A.5. Qué pasa en cada gate

- **Gate 1 (docs):**
  - Se procesan discovery + arquitecto.
  - El arquitecto puede rechazar candidatos de discovery con `reason`.
  - Si discovery propuso algo y el arquitecto no lo decidió, queda `pending` (no es error todavía).
  - Si el arquitecto agrega un candidato que discovery no vio, es válido; no se exige que exista en discovery.
- **Gate 2 (tests):**
  - Se procesan programador/implementer + reviewer.
  - El programador puede agregar candidatos nuevos y rechazar los de discovery que no apliquen.
  - El reviewer verifica que cada candidato tenga decisión/evidencia; puede agregar candidatos que descubrió en la revisión.
  - Si un candidato de discovery sigue `proposed`, se reporta; en modo `required`, bloquea.
- **Gate 3 (merge):**
  - `core_review.status` debe ser `complete`.
  - `proposed`/`undecided`/conflictos → error con la lista exacta.
  - `no_aplica` con `reason` no bloquea.
  - `update/new` exige artefacto/evidencia; `retire` exige registro; `promotion` resuelto o `deferred` con waiver.

## A.6. Evolución entre ciclos

- En un `fail`/fix, se agrega un nuevo ciclo a `core_review.cycles[]`.
- Un candidato puede pasar de `no_aplica` a `new` si el fix revela reutilización; se registra con `supersedes` y nuevo `reason`.
- Un candidato `new` puede pasar a `update` si aparece un nodo existente; también con `supersedes`.
- Nada se borra: la historia queda en `cycles[]`/`history`.

## A.7. Ejemplos

- Discovery no vio un componente: el programador lo agrega con `origin: programador`, `action: new`.
- Discovery propuso un “mecanismo” que en realidad es negocio: el arquitecto lo marca `no_aplica`, `reason: "regla específica del cliente"`.
- Discovery propuso `update` de un nodo que ya no existe: el programador lo corrige a `new` con `supersedes`.
- Reviewer detecta que falta evidencia en un candidato: agrega finding `object: process` con el `id`; no lo promueve.
- QA detecta una lección de verificación: agrega `origin: qa`, `classification: reusable_base`, `action: new`.

## A.8. Anti-caos

- IDs estables y `capability` normalizada para deduplicar.
- `decided_by` con autoridad; discovery no decide.
- `reason` obligatorio en rechazo/no_aplica.
- `evidence` obligatoria en update/new.
- Reviewer valida; leader resuelve conflictos.
- El gate no acepta `undecided` al cerrar, pero sí acepta que discovery se haya equivocado.

## A.9. Efecto en review

`core_candidates` y `doc_impact` son metadata de proceso, no producto. Se excluyen de `implContract` (junto con `artifacts`, `tests_run`, `gates`, `open_questions`) para que agregar/ajustar un candidato no invalide el review del código.

## A.10. QA: lecciones de verificación

Sí, está considerado. `qa` es autoridad del dominio `verification`:

- Puede proponer y decidir candidatos de:
  - lecciones de verificación,
  - patrones de harness de test,
  - precondiciones/cleanup/entorno,
  - criterios de evidencia.
- Registra en `qa_matrix.json.core_candidates[]` (campo top-level, opcional).
- Puede usar `action: new | update | retire | no_aplica`, `decided_by: qa`.
- Puede rechazar candidatos de discovery/arquitecto que sean de verificación, con `reason`.
- Discovery/arquitecto/programador pueden proponer lecciones de verificación, pero **qa decide**.
- Reviewer valida evidencia; no override.
- Si el candidato es `new`/`update`, qa crea/actualiza `progress/<ticket>/core/<nombre>.core.md` (categoría `lesson` o `guideline`) con `core-template --output` o escritura directa.
- `qa_matrix.json.core_candidates` es metadata de proceso: **no** entra en `qaCoverageContract` ni en el hash de review, y no se renderiza como test en `qa_matrix.md`.
- Gate 1/2 consolida; Gate 3 exige decisión final. Sin candidatos de verificación, no hay obligación extra.

## A.11. Capacidades de comandos de core por rol

No se da `harness core*` completo. Se dan comandos explícitos:

| Rol | Lee core | Crea plantilla | Puede mutar core |
|---|---|---|---|
| `arquitecto` | `graphify-query`, `core list`, `core show` | `core-template --output` | No |
| `programador` | `graphify-query`, `core list`, `core show` | `core-template --output` | No |
| `implementer` | `graphify-query`, `core list`, `core show` | `core-template --output` | No |
| `qa` | `graphify-query`, `core list`, `core show` | `core-template --output` | No |
| `reviewer` | `graphify-query`, `core list`, `core show` | No | No |
| `leader` | `harness *` (orquestación) | Sí | Solo con aprobación humana |

Cambios de capabilities:

- Agregar `graphify_context` a `qa` y `reviewer`.
- Agregar `harness core list*` al allow de `graphify_context` (junto a `harness core show*`).
- Nueva capability `write_core_artifact`:
  ```js
  write_core_artifact: {
    tools: ['Bash'],
    opencode: { bash: { 'harness core-template*': 'allow' } },
    claudeTools: [],
    fallback: 'write-direct',
  }
  ```
- `arquitecto`, `programador`, `implementer` y `qa` reciben `write_core_artifact`.
- **No** se permite `core relate`, `core retire` ni `promote` a subagentes. Esos son acciones humanas/sesión.
- Claude: no filtra comandos por subagente. `write_core_artifact` degrada a `write-direct`: el rol escribe el `.core.md` con su herramienta Write usando la estructura de la plantilla; Gate 1 valida categoría/secciones.

---

# Anexo B — F-GATE-01 en detalle

## B.1. Por qué se invalida hoy

1. `syncImplFilesModified` clasifica `progress/<ticket>/qa_matrix.json` como `contract` y lo agrega a `impl.files_modified` (`progress.js:278,329`).
2. `reviewScopeEntries` hashea **todos** los paths de `impl.files_modified`, incluido `qa_matrix.json` (`reviewScope.js:79-82`).
3. Cambiar un `check`, `cleanup`, `mutates` o `run_once` cambia el hash del archivo completo → `reviewIsCurrent` da `false`.
4. `approve tests` sale con `review_pending` antes de ejecutar checks.

## B.2. Diseño

- `reviewScopeEntries` mantiene un conjunto de paths con hash especializado:
  ```js
  const SPECIALIZED = new Set([`progress/${featureId}/qa_matrix.json`])
  ```
- Al recorrer `impl.files_modified`, se salta `SPECIALIZED` para el hash de archivo.
- Ya existe `progress/<ticket>/qa_matrix#coverage`; ese es el único aporte de la matriz al review.
- `qaCoverageContract` incluye:
  - `name`
  - `artifact`
  - `covers`
  - `basis`
  - `type`
  - `source`
  - `result`
  - `result_kind`
  - `result_threshold`
- `qaCoverageContract` **no** incluye:
  - `checks` / `check`
  - `expected` (test-level o check-level)
  - `cleanup`
  - `mutates`
  - `requires_clean`
  - `run_once`
  - `timeout_ms`
  - `inputs`
  - `exclusive`
  - `precondition`
  - `probe_plan`
  - `test_result`
  - `granularity` / `ui` (ejecución, no contrato de producto)

## B.3. Resultado

- Cambiar solo el comando de un check → review sigue vigente.
- Cambiar `cleanup`, `mutates`, `run_once`, `timeout_ms` → review sigue vigente.
- Cambiar `covers`, `artifact`, `basis`, `type`, `source`, `result` → review se invalida.
- Agregar/quitar un test → review se invalida (cambia identidad/cobertura).
- Cambiar `impl.files_modified` agregando un archivo de producto → review se invalida.
- Gate 2 igual re-ejecuta el check si cambió su fingerprint (`definition` incluye checks), aunque el review siga vigente. Eso es correcto: el review es del código; la evidencia de ejecución es otra.

## B.4. Compatibilidad

- Reviews con `scope_hash` usan el nuevo cálculo.
- Reviews legacy sin `scope_hash` conservan el fallback actual hasta re-estamparse.
- `qa_matrix.md` es derivado; no entra en el scope.
- `qa_matrix.json` sigue en `files_modified` para commit/merge; solo se excluye del hash de review, no del scope de commit.

## B.5. Tests

- `impl.files_modified` incluye `progress/P-1/qa_matrix.json` y `src/a.js`.
- Cambiar solo `checks[0].command` → `reviewScopeHash` igual.
- Cambiar `checks[0].cleanup`/`mutates`/`run_once` → igual.
- Cambiar `covers`/`result`/`artifact`/`type`/`basis`/`source` → distinto.
- Agregar/quitar test → distinto.
- Cambiar `src/a.js` → distinto.
- Windows/Unix: normalización de `\` y `/`.

---

# Anexo C — `core retire` en detalle

## C.1. Forma

Acción dentro del comando existente `core`:

```text
harness core retire <name> [--category <tipo>] [--version <v>] --reason "<motivo>" [--approve] [--json]
```

- No es un comando top-level nuevo.
- `--reason` obligatorio.
- Interactivo: pide confirmación; no interactivo: exige `--approve`.
- No borra archivos: retiro lógico (soft delete) con historia.

## C.2. Comportamiento

1. Resolver el nodo por `name` + `category`/`version` (si no hay versión, la activa).
2. Si no existe → error accionable.
3. Si ya está `retired` → no-op idempotente (o error claro; se prefiere no-op con mensaje).
4. Escribir en `meta.json`:
   ```json
   {
     "status": "retired",
     "retired_at": "2026-12-13T...",
     "retired_reason": "...",
     "retired_by": "<user>"
   }
   ```
5. Actualizar metadata de ChromaDB (`harness_core`/artefacto) a `status: retired`.
6. Rebuild del grafo.
7. Si la versión retirada era la activa y existe una versión anterior, **no** se reactiva sola: queda retirada. `core audit` avisa `retired_without_replacement`.

## C.3. Lectura y búsqueda

- `core list` excluye `retired` por defecto; `--status active|superseded|retired` filtra.
- `core show` muestra `status`, `retired_reason`, `retired_at`.
- `graphify-query` filtra `status: active` para nivel 3 (o el índice excluye retired). `retired` no aparece como candidato.
- `core relate` puede relacionar retired, pero avisa.

## C.4. Interacción con `promote`

- Promover el mismo `name` después de retirar crea `vN+1` activo.
- La versión retirada conserva `status: retired` y se le agrega `replaced_by: vN+1`.
- `core audit` considera que hay reemplazo y no marca `retired_without_replacement`.
- No se borra la historia ni se marca `superseded` (semántica distinta: retirado por decisión, no por versión nueva).

## C.5. `core audit`

- `retired_without_replacement` (warning) si no hay activo ni `replaced_by`.
- `retired_reason_missing` (metadata issue).
- `retired` en el listado.
- `core_review` con `action: retire` exige que el nodo esté `retired` o que `promotion: deferred` tenga waiver.

## C.6. Tests

- Retirar nodo activo → status retired, list/show/audit.
- Retirar sin `--reason` → error.
- Retirar inexistente → error.
- Retirar dos veces → idempotente.
- `graphify-query` no devuelve retired.
- Promover después de retirar → nueva versión activa, retired con `replaced_by`.
- `core audit` reporta retired sin reemplazo.
- `core_review action: retire` verifica el estado.

## C.7. Agnosticismo

Es el store global del core, no un proyecto ni una plataforma. El motivo es texto libre; no se hardcodea nada.

---

# Anexo D — `result` como campo nuevo, en detalle

## D.1. Schema

```js
const ResultKind = z.enum([
  'state', 'response', 'threshold', 'security', 'coverage', 'behavior', 'manual',
])

const TestResultFields = {
  result: z.string().optional(),          // obligatorio en strict
  result_kind: ResultKind.optional(),     // obligatorio en strict
  result_threshold: z.string().optional(),// obligatorio en security/coverage
}

const CheckKind = z.enum(['setup', 'action', 'verify'])
// CheckObjectSchema:
kind: CheckKind.optional()
```

- `result` es el contrato de aceptación.
- `checks[].kind` es el rol del instrumento.
- `expected` a nivel test queda deprecado; `checks[].expected` sigue siendo el matcher.

## D.2. Semántica de `result_kind`

| kind | Uso | Ejemplo |
|---|---|---|
| `state` | estado persistido/observable | “El metadata queda instalado y visible” |
| `response` | respuesta de API/UI/CLI | “POST /orders responde 201 y devuelve el id” |
| `threshold` | umbral numérico | “La latencia p95 es < 300 ms” |
| `security` | postura de seguridad | “No hay vulnerabilidades críticas/altas” |
| `coverage` | cobertura | “Cobertura de líneas >= 80%” |
| `behavior` | comportamiento funcional | “Un usuario sin permiso recibe 403” |
| `manual` | resultado manual | “El operador ve el estado `paid` en la UI” |

## D.3. Validación strict

- `result` no vacío.
- Rechazar resultados genéricos: `exit 0`, `exit code 0`, `ok`, `pass`, `passed`, `success`, `funciona`, `works`, `sin errores` (sin más contexto).
- `result_kind` requerido.
- `security`/`coverage`: `result_threshold` requerido.
- Test mutante: al menos un `verify` read-only.
- `verify` no puede tener `mutates`, `requires_clean` ni `cleanup`.
- `run_once` solo en `setup`/`action`; no exime de `verify`.
- `expected` a nivel test en strict: warning y no se usa como matcher; migrar a `checks[].expected`.
- `manual` en `automated_tests` → error; va en `manual_tests`.

## D.4. Ejecución

1. `setup` (precondition, run_once, cleanup).
2. `action`.
3. `verify` read-only, siempre.
4. `cleanup`.

- Si `precondition` falla → `not_run` (no fallo de producto).
- Si `action` falla → fallo de producto/instrumento según preflight/expected.
- Si `verify` falla → el resultado no se cumple: fallo de producto (o defecto de instrumento si el comando es inválido; el preflight lo detecta antes).
- `verify` se reutiliza por input/código/entorno; no se salta por `run_once`.

## D.5. Ejemplos

**Instalación**

```json
{
  "result": "El metadata queda instalado y visible para el objeto",
  "result_kind": "state",
  "checks": [
    { "kind": "action", "command": "app apply ...", "run_once": true, "mutates": true },
    { "kind": "verify", "command": "app metadata show ...", "read_only": true,
      "expected": { "stdout_contains": "metadata" } }
  ]
}
```

**Seguridad**

```json
{
  "result": "No hay vulnerabilidades críticas ni altas en dependencias",
  "result_kind": "security",
  "result_threshold": "0 critical/high",
  "checks": [
    { "kind": "verify", "command": "npm audit --audit-level=high", "read_only": true,
      "expected": { "exit_code": 0 } }
  ]
}
```

**Cobertura**

```json
{
  "result": "La cobertura de líneas del módulo es >= 80%",
  "result_kind": "coverage",
  "result_threshold": ">= 80",
  "checks": [
    { "kind": "verify", "command": "npm run coverage", "read_only": true,
      "expected": { "stdout_regex": "Lines\\s*:\\s*(8[0-9]|9[0-9]|100)%" } }
  ]
}
```

**Funcional**

```json
{
  "result": "POST /orders responde 201 y persiste la orden",
  "result_kind": "response",
  "checks": [
    { "kind": "action", "command": "curl -X POST ...", "mutates": true },
    { "kind": "verify", "command": "curl -sf .../orders/<id>", "read_only": true,
      "expected": { "stdout_contains": "\"status\":\"created\"" } }
  ]
}
```

**Estado read-only**

```json
{
  "result": "El archivo de configuración existe y contiene el flag",
  "result_kind": "state",
  "checks": [
    { "kind": "verify", "command": "grep -q 'flag' config.yml", "read_only": true }
  ]
}
```

## D.6. `qa_matrix.md`

- Columnas: `Test | Artefacto | Cubre | Resultado | Tipo | Checks`.
- Checks agrupados por `kind`: Setup / Action / Verify.
- Los checks largos siguen en bloque cercado (S3).
- `result` se muestra como texto; no se pega el comando en el resumen humano.

## D.7. Migración `tc-result-contract`

- Para cada test sin `result`:
  - usar `expected` string si existe,
  - si no, `description`,
  - si no, `<name> (legacy: resultado no declarado)`.
- `result_kind`: `state` si hay mutación; `behavior` si es live; `manual` si es manual; default `behavior`.
- `checks[].kind`:
  - `read_only`/sin mutación → `verify`,
  - `mutates`/`requires_clean`/`cleanup` → `action`,
  - resto → `action`.
- Copiar `expected` objeto de test a cada check que no tenga uno.
- No activar strict; solo preparar.
- Idempotente.

## D.8. Compatibilidad

- Legacy: `result` opcional; comportamiento actual; `expected` test-level sigue como hoy.
- Strict: `result`/`result_kind`/`verify` obligatorios; `expected` test-level no matcher.
- Un proyecto strict con matriz legacy falla en Gate 1 con mensajes accionables; la migración lo prepara.

---

# Anexo E — Strict por defecto en proyectos nuevos

## E.1. Qué activa strict

Tres flags independientes, todos en `harness.config.json`:

```json
{
  "qa": { "acceptance_contract": "strict" },
  "core": { "review": "required" },
  "project": { "doc_review": "required" }
}
```

- `qa.acceptance_contract: strict`: `result`, `result_kind`, `verify` para mutantes, `basis`, `static_reason`.
- `core.review: required`: `core_review complete` al merge.
- `project.doc_review: required`: `doc_impact` obligatorio en los roles que producen outputs.

## E.2. Detección de “proyecto nuevo”

Se considera nuevo si:

- no existe `progress/`, o
- no existe ningún `progress/*/qa_matrix.json`, y
- no hay tickets en `feature_list.json` con estado distinto de `pending`.

En `init` y `setup --apply`:

- proyecto nuevo → escribir los tres flags en strict/required.
- proyecto existente → mantener legacy/warn; imprimir:
  ```
  ○ Proyecto existente: se mantiene acceptance_contract=legacy.
    Para migrar: harness setup --strict (o editar harness.config.json).
  ```

## E.3. `setup --strict` (opt-in)

- No es un comando nuevo: es un flag de `setup`.
- Hace:
  1. Ejecuta migración `tc-result-contract` sobre matrices existentes.
  2. Ejecuta `doc-contracts-sync`.
  3. Escribe los tres flags strict/required.
  4. Regenera prompts (`ensureToolingAfterCheckout`) para que los roles reciban el contrato nuevo.
- Si la migración no puede completar una matriz, no activa strict y reporta los archivos.

## E.4. Qué falla en strict (mensajes)

- “`AT-X` no declara `result`. Agregá el resultado observable; el comando es instrumento.”
- “`AT-X` es `security` y no declara `result_threshold`.”
- “`AT-X` muta estado y no tiene un check `kind: verify` read-only.”
- “`AT-X` declara `expected` a nivel test; movelo a `checks[].expected` o usá `result`.”
- “`core_review` está `pending`: candidatos sin decisión: …”
- “`doc_impact` falta en `impl.json`; declaralo (`none|updated|handoff|open`).”

## E.5. Rollout y compatibilidad

- Proyectos existentes no cambian solos.
- `doctor` muestra el modo actual y si hay migración pendiente.
- `approve docs`/`tests`/`merge` respetan el modo del proyecto.
- Un ticket legacy en proyecto strict se migra antes de aprobar; no se aprueba silenciosamente.
- Multi-proyecto: cada `harness.config.json` decide; el core global no cambia.

## E.6. Tests

- `init` en directorio vacío → strict/required.
- `setup --apply` en proyecto con `progress/` → legacy/warn.
- `setup --strict` con matrices legacy → migra y activa strict.
- Matriz legacy en proyecto strict → Gate 1 falla con mensajes accionables.
- Matriz migrada → Gate 1 pasa.
- `doctor` reporta modo y migración pendiente.
- `regenerate-agents` incluye el contrato strict en los prompts.

## E.7. Opt-out

- `qa.acceptance_contract: legacy`
- `core.review: warn` (o `off`)
- `project.doc_review: warn` (o `off`)

El opt-out es explícito por proyecto; no hay default global silencioso.

---

# Anexo F — Conflictos de `core_review` y comportamiento del reviewer

## F.1. Qué es un conflicto

Un conflicto existe cuando dos roles con autoridad discrepan sobre el mismo candidato:

- `action` distinta: `update` vs `new`, `no_aplica` vs `new`, `retire` vs `update`.
- `classification` distinta: `reusable_base` vs `business_content`.
- `existing` distinto: `same` vs `related` vs `none`.
- Evidencia contradictoria: un rol dice que el nodo existe, otro que no.
- `applies_to` incompatible.

No es conflicto:

- Discovery propone y el rol con autoridad decide distinto. Eso es evolución normal; discovery no tiene autoridad final.
- El reviewer reporta un finding. Eso es validación, no una nueva decisión de core.

## F.2. Autoridad por dominio

Cada candidato tiene un `domain` implícito:

| Dominio | Autoridad final |
|---|---|
| Arquitectura / patrón / decisión | `arquitecto` |
| Componente / guía / lección de implementación | `programador` (o `implementer` si es el rol activo) |
| Lección de verificación / harness | `qa` |
| Documentación | maintainer del doc (`doc_contracts`) |
| Validación de evidencia | `reviewer` (no decide core) |
| Conflicto entre dominios | `leader`, con `question` al humano |

Reglas:

- `decided_by` debe ser una autoridad del dominio.
- `discovery` nunca es `decided_by`.
- `reviewer` nunca es `decided_by` de un candidato; solo valida.
- Si `programador` e `implementer` discrepan, se consideran el mismo dominio; gana el que tenga `supersedes` + evidencia. Si no, conflicto → leader.
- Si arquitecto y programador discrepan sobre si algo es arquitectura o implementación, el leader/humano define el dominio. No se auto-pick.

## F.3. Resolución automática permitida

Solo se auto-resuelve si:

1. Un candidato posterior tiene `supersedes` explícito, `decided_by` con autoridad del dominio y `evidence`.
2. El candidato anterior queda `superseded`; la decisión vigente es la nueva.
3. No hay dos candidatos vigentes con acciones incompatibles.

No se auto-resuelve por:

- “el último que escribió gana”,
- “el rol más alto gana” sin dominio,
- “el reviewer dijo que está mal” (el reviewer no decide),
- “el CLI eligió la primera opción”.

## F.4. Si el conflicto persiste

`core_review.status: pending` y:

```json
{
  "conflicts": [
    {
      "id": "cc-metadata-installable",
      "capability": "metadata installable",
      "positions": [
        { "role": "arquitecto", "action": "update", "classification": "reusable_base", "evidence": ["..."] },
        { "role": "programador", "action": "new", "classification": "reusable_base", "evidence": ["..."] }
      ],
      "reason": "misma capacidad, acción incompatible",
      "required_decision": "leader"
    }
  ]
}
```

Comportamiento por modo:

- `core.review: warn`:
  - El gate imprime el conflicto y continúa.
  - `core_review.status` queda `pending`.
  - `approve merge` advierte, no bloquea.
- `core.review: required`:
  - Gate 1/2 se detiene en un checkpoint humano (exit 3) con resumen: candidato, dos posiciones, evidencia, opciones.
  - `approve merge` bloquea.
- Waiver humano:
  - Único camino para mergear con `pending` en `required`.
  - Se registra en `state.json`:
    ```json
    {
      "core_review": {
        "waiver": {
          "by": "<human>",
          "at": "…",
          "reason": "…",
          "conflict_ids": ["cc-..."]
        }
      }
    }
    ```
  - El waiver es explícito y visible en `core audit`/reporte; no es un default.

## F.5. Checkpoint humano

### F.5.1. Opciones con resumen de justificación

Cada opción del `question` lleva un resumen corto (rol + acción + motivo), no solo el rol:

1. `[A] Arquitecto — update: existe nodo v1 que cubre la capacidad (core show …)`
2. `[B] Programador — new: el nodo v1 no cubre la implementación (impl …)`
3. `[N] No aplica: contenido del negocio (ver detalle)`
4. `[W] Diferir con waiver (motivo obligatorio)`

Reglas de la pregunta:

- Máximo ~120 caracteres por opción; una línea de justificación.
- No pegar JSON, stacks ni evidencia completa en la pregunta.
- La pregunta es para decidir; el detalle va al documento.

### F.5.2. Documento con detalle completo

El detalle completo de cada posición se escribe en un documento existente:

- `progress/current.md` → sección `## Core review conflict` con:
  - `id`, `capability`, `classification`, `applies_to`, gate y fecha;
  - **Posición A:** rol, acción, clasificación, `reason` completo, `evidence[]` completo, artefacto(s);
  - **Posición B:** lo mismo;
  - decisión requerida y consecuencias.
- `state.json.core_review.conflicts[]` → misma información en formato máquina.

La pregunta muestra el resumen; `progress/current.md` y `state.json` muestran el detalle completo. No se crea un archivo nuevo.

### F.5.3. Al elegir

- Se escribe/actualiza el artefacto fuente (`arch_diff.md`/`impl.json`) con `supersedes`, `decided_by`, `reason`, `evidence`.
- O el CLI registra la resolución humana en `state.json` con `resolved_by: human`, `resolved_at`, `chosen_action`, `reason`.
- Se re-corre el gate; la consolidación deja de ser conflicto.

No se agrega un comando nuevo. El checkpoint usa el patrón existente de `question` + re-run.

## F.6. Límite de reintentos

- Máximo 2 ciclos de resolución automática por gate.
- Si el conflicto sigue, se bloquea con el `conflicts[]` exacto.
- No hay loop infinito ni “reintentar hasta que alguien gane”.

## F.7. Reviewer: ¿falla o corrige?

**El reviewer reporta; no corrige producto, docs ni core.**

Puede:

- agregar `findings` con `severity`, `object`, `impact`, `requirement`, `description`, `evidence`, `action`;
- agregar candidatos con `status: proposed`, `action: undecided`, `decided_by: null` (solo propuesta);
- marcar `approved: false` si hay blocking;
- corregir su propio `review.json` antes de finalizarlo (su artefacto);
- re-revisar en `mode: delta` después de un fix.

No puede:

- editar código, docs, `arch_diff.md`, `impl.json` ni `discovery.json`;
- cambiar `action`/`classification` de un candidato;
- aprobar con un blocking finding;
- “arreglar” para que el gate pase.

### Errores vs contradicciones

| Caso | Acción del reviewer |
|---|---|
| `core_review` con `action: update` pero sin artefacto | finding `object: contract`, `impact: blocks_verdict`, `action: "arquitecto/programador debe crear el .core.md"` |
| `core_review` con `decided_by` inválido | finding `object: process`, owner del candidato |
| Dos roles con autoridad contradictorios | finding `object: process`, `action: "leader debe resolver"`; no elige |
| Discovery y arch_diff contradictorios | finding con ambas fuentes; owner `arquitecto`/`leader` |
| Doc del proyecto desactualizado | finding `object: docs`, owner maintainer |
| Error en su propio review | lo corrige antes de escribir; no queda registrado como finding |

### Normalización del CLI vs corrección semántica

- El CLI puede normalizar **estructura**: completar `status: proposed` si falta, ordenar arrays, deduplicar por `id`.
- El CLI **no** cambia `action`, `classification`, `existing` ni `decided_by`.
- El reviewer **no** corrige semántica; la reporta.
- El rol dueño corrige; el reviewer re-revisa.

### Flujo típico

1. Reviewer detecta contradicción.
2. Escribe finding blocking con `action` y evidencia.
3. Gate 2/3 falla.
4. Rol dueño corrige el artefacto.
5. Reviewer re-revisa en delta.
6. Si no hay blocking, `approved: true`; el CLI re-estampa `scope_hash`.

## F.8. Tests

- Conflicto `update` vs `new` → `pending` + `conflicts[]`.
- `required` → exit 3 con opciones; no merge.
- `warn` → merge con warning.
- Waiver humano → merge con registro; `core audit` lo muestra.
- Reviewer con finding blocking → `approved: false`; no edita artefactos.
- Reviewer agrega candidato → `status: proposed`; no decide.
- Rol dueño corrige + `supersedes` → conflicto desaparece.
- Dos ciclos sin resolver → bloqueo estable, sin loop.

---

# Anexo G — F-GATE-01: ¿archivo nuevo o reutilizar?

## G.1. Opciones

| Criterio | A. Reutilizar `qa_matrix.json` + `qa_matrix#coverage` | B. Nuevo `progress/<t>/qa_contract.json` | C. Nuevo `review_scope.json` |
|---|---|---|---|
| Fuente de verdad | Una (`qa_matrix.json`) | Dos (matriz + contrato) | Dos (review + scope) |
| Duplicación | Ninguna | Alta | Alta |
| Legibilidad humano | Media; se mejora con `qa_matrix.md`/`review.json` | Alta | Alta |
| Legibilidad agente | Alta (matriz + `review.json`) | Alta | Alta |
| Mantenimiento | Bajo | Alto: generar, sincronizar, validar, commitear | Alto |
| Riesgo de drift | Nulo | Alto | Alto |
| Migración | Mínima | Archivo nuevo + limpieza | Archivo nuevo |
| “Sin archivos nuevos” | Cumple | No cumple | No cumple |
| Veredicto | **Recomendado** | Solo si hay otro consumidor | No |

## G.2. Recomendación

**No crear un archivo nuevo.** Reutilizar `qa_matrix.json` y el hash `qa_matrix#coverage` que ya existe en `reviewScope`.

Implementación mínima:

- `reviewScopeEntries` salta `progress/<ticket>/qa_matrix.json` en el hash de archivo.
- Agrega la clave lógica `progress/<ticket>/qa_matrix#coverage`.
- `review.json.reviewed_scope` sigue guardando solo claves (compatibilidad).
- No se agrega ningún campo nuevo: el hash por entrada ya se persiste en
  `progress/<ticket>/review_input.json`, que `writeReviewSnapshot` escribe como
  `files: [{ path, hash }]`.
- No se agrega `reviewed_scope_hashes`, `review_scope_summary`, ni una sección
  nueva en `qa_matrix.md`.
- No se agrega un mensaje nuevo: `approve tests` ya imprime “Review vigente”
  cuando el scope no cambió.

Cómo leerlo:

1. **Contrato de coverage (qué invalida):** abrir `progress/<ticket>/qa_matrix.json` y leer `covers`, `result`, `result_kind`, `basis`, `type`, `source`, `artifact`. Esos son los campos que entran en el hash.
2. **Hash por entrada:** abrir `progress/<ticket>/review_input.json` y buscar en `files[]` la entrada con `path: "progress/<ticket>/qa_matrix#coverage"`.
3. **Hash agregado:** `progress/<ticket>/review.json` → `scope_hash`.
4. **Camino humano:** `review_input.json.files` da el hash por entrada; `review.json.reviewed_scope` lista las claves y `review.json.scope_hash` es el agregado.
5. **Camino agente:** leer `qa_matrix.json` para el contrato y `review_input.json.files` para el hash exacto.

No hay archivo nuevo ni campo nuevo. `review_input.json` ya existe y ya guarda `{path, hash}`.

## G.3. Por qué no conviene el archivo nuevo

- `qa_matrix.json` ya es la fuente de verdad y los agentes la leen.
- Un `qa_contract.json` derivado introduce:
  - doble escritura y riesgo de drift,
  - necesidad de regenerarlo atómicamente en cada cambio,
  - un artefacto más que commitear/mergear,
  - validación de que no fue editado a mano,
  - migración/limpieza de tickets viejos,
  - un nuevo punto de fallo si la generación queda vieja.
- El problema real no es falta de archivo: es que el hash de review incluía el archivo completo. Se resuelve con el hash especializado, no con otro archivo.

## G.4. Cuándo sí valdría un archivo nuevo

Solo si aparece un consumidor externo que necesita el contrato separado:

- una UI/reporte que no debe leer la matriz completa,
- un contrato firmado/aprobado independientemente de los checks,
- una matriz demasiado grande o con comandos que no deben exponerse.

En ese caso:

- el archivo sería generado por el CLI, nunca editado por agentes;
- `qa_matrix.json` seguiría siendo la fuente;
- el archivo llevaría header `generated`, hash y versión;
- el review hashearía ese archivo, no la matriz.

Pero para el problema actual, **A es suficiente y más mantenible**.

## G.5. Legibilidad sin archivo nuevo

- **Humano:** `qa_matrix.json` (contrato) + `review_input.json.files` (hash por entrada) + `review.json.scope_hash` (agregado).
- **Agente:** los mismos archivos; `review_input.json.files` permite verificar el hash exacto sin recalcular.
- **Mantenimiento:** un solo lugar donde se calcula el hash (`reviewScope.js`), tests unitarios, sin sincronización.
- No se agregan archivos, campos ni secciones.

## G.6. Tests

- No existe `qa_contract.json`.
- `review.json.reviewed_scope` contiene `progress/<t>/qa_matrix#coverage`.
- `review_input.json.files` contiene `{ path: 'progress/<t>/qa_matrix#coverage', hash }` que coincide con el hash calculado.
- Cambiar solo `checks` no invalida.
- Cambiar `covers`/`result` sí invalida.
- `approve tests` mantiene el mensaje existente de review vigente.
- No hay `reviewed_scope_hashes`, `review_scope_summary` ni sección nueva en `qa_matrix.md`.

---

# Anexo H — Prompts y capabilities por rol

`src/scaffold/agentRoles.js` es la fuente de verdad de los prompts. `src/agents/capabilities.js` es la fuente de verdad de los permisos. `harness regenerate-agents` escribe ambos en los wrappers; `auditCapabilities` detecta drift. Los tests de prompts deben verificar que el texto permitido coincide con las capabilities.

## H.1. Capabilities

### Cambios

- `graphify_context`: agregar `harness core list*` al allow (ya tiene `harness graphify-query*`, `harness core show*`).
- Nueva capability:
  ```js
  write_core_artifact: {
    tools: ['Bash'],
    opencode: { bash: { 'harness core-template*': 'allow' } },
    claudeTools: [],
    fallback: 'write-direct',
  }
  ```

### Por rol

| Rol | Capabilities | Comandos de core permitidos | Comandos prohibidos |
|---|---|---|---|
| `leader` | `orchestrate` | `harness *` (incluye core) | `promote` sin humano |
| `discovery` | `graphify_context` | `graphify-query`, `core list`, `core show` | `core-template`, `core relate`, `core retire`, `promote` |
| `spec_author` | `graphify_context` | `graphify-query`, `core list`, `core show` | `core-template`, `core relate`, `core retire`, `promote` |
| `arquitecto` | `graphify_context` + `write_core_artifact` | `graphify-query`, `core list`, `core show`, `core-template --output` | `core relate`, `core retire`, `promote` |
| `programador` | `write_core_artifact` (ya tiene `graphify_context`) | `graphify-query`, `core list`, `core show`, `core-template --output` | `core relate`, `core retire`, `promote` |
| `implementer` | `write_core_artifact` (ya tiene `graphify_context`) | idem programador | idem |
| `qa` | `graphify_context` + `write_core_artifact` | `qa-validate`, `graphify-query`, `core list`, `core show`, `core-template --output` | `core relate`, `core retire`, `promote`, suite directa |
| `reviewer` | `graphify_context` | `graphify-query`, `core list`, `core show`, `qa-validate --status`, git read-only | `core-template`, `core relate`, `core retire`, `promote`, escritura |

### Claude

Claude no filtra comandos por subagente. `write_core_artifact` degrada a `write-direct`:

- el rol escribe `progress/<ticket>/core/<nombre>.core.md` con su herramienta Write,
- usa la estructura de la plantilla (`component|lesson|guideline|decision`),
- Gate 1 valida categoría/secciones.

No se le da Bash extra en Claude.

## H.2. Prompt: `qa`

Agregar/ajustar:

```md
## Core review — verification authority
Eres autoridad del dominio `verification`. Podés proponer y decidir:
- lecciones de verificación,
- patrones de harness de test,
- precondiciones/cleanup/entorno,
- criterios de evidencia.
Registrá en `qa_matrix.json.core_candidates[]`:
  id, capability, classification, applies_to, origin: qa,
  status, action (new|update|retire|no_aplica), decided_by: qa,
  reason, evidence, artifact.
Discovery/arquitecto/programador pueden proponer; vos decidís.
Si action es new/update, creá/actualizá `progress/<ticket>/core/<nombre>.core.md`
(categoría lesson o guideline) con `core-template --output` o escritura directa.
No ejecutes `core relate`, `core retire` ni `promote`.

## Commands (solo estos)
- `harness qa-validate <ticket> --check|--plan|--status|--affected|--test <nombre> [--probe]`
- `harness graphify-query "<keywords>"`
- `harness core list [--category <tipo>]`
- `harness core show <name>`
- `harness core-template --output progress/<ticket>/core/<name>.core.md --category <component|lesson|guideline|decision> --name <name>`
No corras la suite directa.

## Result contract
- `result` es el resultado observable; el `check` es instrumento.
- `result_kind`: state|response|threshold|security|coverage|behavior|manual.
- `security`/`coverage` requieren `result_threshold`.
- Test mutante exige un `check` kind=verify read-only.
- `--check` es obligatorio antes de cerrar; `--probe` es opcional (dinámicos según Gate 1).

## Doc impact
Declará `doc_impact` en `qa_matrix.json`:
  none | updated | handoff | open.
Si actualizás `docs/verification.md`, `updated` + path en `doc_impact`.
Si el cambio es de otro doc, `handoff` con owner maintainer.
```

Además:

- Stop condition: no cerrar hasta que `qa-validate --check` esté en verde.
- `qa_matrix.json.core_candidates` no es un test ni entra en coverage.

## H.3. Prompt: `arquitecto`

Agregar:

```md
## Core review — architecture authority
Para cada decisión/patrón/componente:
1. ¿Sirve a proyectos similares posteriores?
2. ¿Existe algo similar? graphify-query + core list/show.
3. Misma capacidad → action: update (nueva versión del mismo nodo).
   Distinta pero relacionada → action: new + core relate (humano/sesión).
   Ya no se sostiene → action: retire.
   Negocio → action: no_aplica + reason.
4. Escribí el bloque `harness:core-review` en `arch_diff.md` con:
   id, capability, classification, applies_to, existing,
   action, decided_by: arquitecto, reason, evidence, artifact.
5. Si action new/update, creá/actualizá `progress/<ticket>/core/<nombre>.core.md`
   con `core-template --output` o escritura directa.

## Commands (además de las actuales)
- `harness graphify-query`
- `harness core list`
- `harness core show`
- `harness core-template --output ...`
No `core relate`, `core retire`, `promote`.
```

También:

- `doc_impact` para docs que no sean `docs/architecture.md`; para arquitectura, el cambio se declara en `arch_diff.md`.
- No aprobar `arch_diff.md` sin bloque de core review si el ticket enmienda/produce conocimiento reutilizable.

## H.4. Prompt: `programador` / `implementer`

Reemplazar el “Metadata Wrapper” subjetivo por:

```md
## Core review — implementation authority
Antes de crear un símbolo nuevo:
1. Buscá en docs/architecture.md, discovery y graphify-query.
2. Si existe algo similar, decidí:
   - update: nueva versión del mismo nodo,
   - new: nodo distinto + relación,
   - retire: el nodo ya no se sostiene,
   - no_aplica: contenido del negocio.
3. Registrá en `impl.json.core_candidates[]`:
   id, capability, classification, applies_to, existing,
   action, decided_by, reason, evidence, artifact.
4. Si action new/update, creá/actualizá `progress/<ticket>/core/<nombre>.core.md`
   con `core-template --output` o escritura directa.
5. No ejecutes `core relate`, `core retire` ni `promote`.

## Commands (además de build/test)
- `harness graphify-query`
- `harness core list`
- `harness core show`
- `harness core-template --output ...`

## Doc impact
Declará `doc_impact` en `impl.json`:
  none | updated | handoff | open.
`updated` exige path en files_modified/artifacts.
`handoff` exige owner maintainer.
No edites docs/architecture.md: eso es del arquitecto.
```

- Quitar “Si el componente podría ser útil en otros proyectos”.
- Quitar la contradicción “usá core-template” + “no ejecutes comandos harness”: ahora sí puede ejecutar `core-template`, y no puede `promote`/`relate`/`retire`.
- `implementer`: misma sección; si comparte flujo con `programador`, `programador` es la autoridad final.

## H.5. Prompt: `discovery`

Agregar:

```md
## Core candidates
Detectá conocimiento reutilizable y registralo en `discovery.json.core_candidates[]`:
  id, capability, classification (platform_mechanism|reusable_base|business_content),
  applies_to, origin: discovery, status: proposed, action: undecided,
  reason, evidence.
No decidas update/new/retire/no_aplica: eso lo decide arquitecto/programador/qa.
Podés recomendar, pero discovery no es decided_by.

## Commands
- graphify-query, core list, core show.
No core-template, core relate, core retire, promote.

## Doc impact
Registrá `doc_impact`:
  none | handoff | open.
Si el ticket cambia un doc existente, inventariá referencias (`references_checked`)
y derivá al maintainer con owner + reason.
```

## H.6. Prompt: `reviewer`

Agregar:

```md
## Core review verification
Verificá que `state.json.core_review` esté completo:
- cada candidato con decisión y evidencia,
- update/new con artefacto,
- retire con registro,
- no_aplica con reason.
Si falta o contradice, agregá finding:
  object: process|contract|docs, impact: blocks_verdict,
  action: "<rol dueño> debe ...", evidence.
Podés proponer candidatos con status: proposed, action: undecided.
No decidas core, no edites arch_diff/impl/discovery, no crees .core.md.

## Commands
- graphify-query, core list, core show, qa-validate --status, git diff/status.
No core-template, core relate, core retire, promote.
```

- `object: docs` para deuda documental.
- No corregir producto/docs/core; reportar y re-revisar en delta.

## H.7. Prompt: `spec_author`

Agregar/ajustar:

```md
## Core y docs
Podés leer core con graphify-query, core list, core show para decisiones aplicables.
No sos autoridad de core: no decidís update/new/retire/no_aplica.
Mantené `docs/specs.md` (sos maintainer) y declaralo en doc_impact/open_questions.
Si el ticket requiere una decisión de core, derivala al arquitecto/programador/qa.
```

## H.8. Prompt: `leader`

Agregar:

```md
## Core review y conflictos
- Si `core_review` queda pending por conflicto, mostrá un resumen de 10 líneas
  y abrí `question` con:
  [A] rol — acción: resumen
  [B] rol — acción: resumen
  [N] No aplica
  [W] Diferir con waiver (motivo obligatorio)
- El detalle completo de cada posición vive en `progress/current.md`
  (sección "Core review conflict") y `state.json.core_review.conflicts`.
- No elijas por el humano; no promuevas sin aprobación.
- Si un doc queda en handoff, asigná owner maintainer y verificá el cierre.
```

## H.9. Sincronización y tests

- `harness regenerate-agents` regenera prompts/wrappers desde `agentRoles.js` + `capabilities.js`.
- `auditCapabilities` compara wrappers vs capabilities; drift → `harness regenerate-agents`.
- Tests de prompts:
  - cada rol tiene la sección de core que corresponde,
  - los comandos permitidos coinciden con capabilities,
  - no aparece `harness core*` wildcard,
  - QA no tiene `core-template` si se le quitó, y sí lo tiene si se le dio,
  - `promote`/`core relate`/`core retire` no están en subagentes,
  - `doc_impact` y `result` están en QA/programador/discovery/reviewer.
- Tests de capabilities:
  - `qa` incluye `graphify_context` + `write_core_artifact`,
  - `reviewer` incluye `graphify_context`,
  - `write_core_artifact` solo permite `core-template*`,
  - Claude degrada a `write-direct` sin Bash extra.

---

# Anexo I — Prompts de mantenimiento de docs y detección de docs custom

## I.1. Sección siempre presente

Hoy `maintenanceForRole` solo devuelve líneas si el rol es maintainer; si no, no hay sección. Se cambia para que **todos** los roles reciban `## Project docs maintenance`, siempre:

### Rol con docs propios

```md
## Project docs maintenance

Sos maintainer de:
- `docs/verification.md`: actualizalo cuando cambian las reglas de verificación/evidencia/trazabilidad. Si este ticket cambia ese contrato, actualizalo y declaralo en `doc_impact`/`files_modified`.
- `docs/specs.md`: actualizalo cuando cambia el formato EARS o el contrato de specs.

Si este ticket cambia un doc del proyecto que NO es tuyo:
- no lo reescribas;
- registrá un `doc_impact` con `status: handoff`, `path`, `owner` (maintainer), `reason` y `evidence`.
```

### Rol sin docs propios

```md
## Project docs maintenance

No sos maintainer de docs del proyecto.
Si este ticket cambia un doc del proyecto:
- no lo reescribas;
- registrá un `doc_impact` con `status: handoff`, `path`, `owner` (maintainer), `reason` y `evidence`;
- si no sabés el owner, usá `open_questions` con `owner` y el path.

Si el cambio es tuyo y el proyecto te asignó el doc vía `doc_contracts`/`doc_maintenance`, actualizalo y declaralo.
```

`agentRoles` agrega la sección siempre, aunque `maintenanceForRole` no devuelva docs propios. El fallback no es opcional.

## I.2. Por rol

| Rol | Docs propios (default) | Sección |
|---|---|---|
| `leader` | `docs/conventions.md` | Maintainer + handoff |
| `arquitecto` | `docs/architecture.md` | Maintainer + handoff |
| `spec_author` | `docs/specs.md` | Maintainer + handoff |
| `qa` | `docs/verification.md` | Maintainer + handoff |
| `discovery` | Ninguno | Handoff/open question |
| `programador` | Ninguno | Handoff/open question |
| `implementer` | Ninguno | Handoff/open question |
| `reviewer` | Ninguno | Handoff/finding `object: docs` |

Los docs custom pueden cambiar el owner vía `doc_contracts`/`doc_maintenance`; la sección se genera desde el contrato efectivo, no desde una lista fija.

## I.3. Cómo se detectan los docs custom

Hoy:

- `discoverProjectDocs(cwd)` escanea `docs/**/*.md` y `.mdx`, excluyendo ocultos y `node_modules`.
- `BASE_DOCS` = claves de `DOC_CONTRACTS` (`architecture`, `conventions`, `specs`, `verification`, `lecciones`, `lessons`).
- `custom = docs.filter(doc => !isBaseDoc(doc))`.
- `planProjectDocContracts` crea contratos solo para los custom que faltan.
- `init` y `setup --apply` persisten `project.doc_contracts`.
- `setup --check` muestra “Docs sin contrato”.
- `doctor` **no** escanea `docs/**`; solo valida los docs que ya están en config.

Diseño:

1. **Descubrimiento continuo**
   - `doctor` escanea `docs/**` y compara contra `doc_contracts`.
   - Reporta:
     - `doc_missing_contract`: doc custom sin contrato.
     - `doc_contract_without_file`: contrato de un doc que ya no existe.
     - `doc_no_reader`: contrato sin readers.
     - `doc_no_maintainer`: contrato sin maintainer.
     - `doc_maintainer_not_reader`: owner que no lee el doc.
     - `doc_unknown_role`: maintainer/reader que no es rol conocido.
   - `setup --check` muestra los missing; `setup --apply` los agrega.
2. **Alcance**
   - Canon: `docs/**/*.md`/`.mdx`.
   - `doc_contracts` puede declarar paths fuera de `docs/` (ej. `README.md`, `CONTRIBUTING.md`) manualmente; no se auto-escanea todo el repo para no capturar templates/node_modules.
3. **No sobreescribir**
   - `planProjectDocContracts` no pisa contratos existentes.
   - `doc_maintenance` es el override de owner/trigger; `doc_contracts` es el registro.
4. **Nuevos docs después del setup**
   - `doctor` los detecta; `setup --apply` los agrega.
   - Gate 1 puede advertir si un doc custom modificado no tiene contrato (no bloquea en legacy; en strict, warning/error según `doc_review`).

## I.4. Cómo se determina el owner

Prioridad efectiva:

1. `doc_maintenance[doc].maintainer` (override explícito del proyecto).
2. `doc_contracts[doc].maintainer` (registro).
3. Inferencia:
   - si `readers` tiene exactamente 1 rol → ese rol;
   - si `readers` tiene 0 o >1 → `leader` como coordinador por defecto.

Reglas:

- `readers` se infiere de `context_docs_by_role` (si el proyecto asignó el doc a roles).
- Si no hay readers:
  - el owner por defecto es `leader`;
  - se agrega `leader` a readers (para que el owner lea el doc) y se marca `owner_inferred: true`;
  - `doctor` pide confirmar/cambiar vía `doc_maintenance`.
- Si hay >1 reader:
  - owner por defecto `leader` (coordinador);
  - si `leader` no está en readers, se agrega o se reporta `doc_maintainer_not_reader`;
  - el proyecto puede fijar otro owner con `doc_maintenance`.
- Si `doc_contracts`/`doc_maintenance` traen un rol desconocido → error de `doctor`/`setup`, no se ignora.
- `docsForRole` incluye el doc para `readers` **y** para el `maintainer` (aunque no esté en readers), para que el owner siempre lo lea.
- `maintenanceForRole` usa el contrato efectivo (`override` > `contract`) y siempre agrega la sección.

### Ejemplos

| Caso | Readers | Owner | Resultado |
|---|---|---|---|
| `docs/runbook.md` asignado a `qa` en `context_docs_by_role` | `[qa]` | `qa` | qa lee y mantiene |
| `docs/decisions.md` leído por arquitecto y reviewer | `[arquitecto, reviewer]` | `leader` | leader coordina; se agrega a readers o se reporta |
| `docs/onboarding.md` sin asignación | `[]` | `leader` | leader lee/mantiene; `owner_inferred` para confirmar |
| `doc_maintenance: { "docs/onboarding.md": { maintainer: "qa" } }` | `[leader]` | `qa` | qa mantiene; se agrega qa a lectura |
| `maintainer: "architect"` (typo) | — | inválido | error de rol desconocido |

## I.5. `doc_impact` y prompts

- El prompt de cada rol explica `doc_impact`:
  - `none`: no impacta;
  - `updated`: el rol es maintainer y actualiza; path en `files_modified`/`artifacts`;
  - `handoff`: no es owner; path + owner + reason + evidence;
  - `open`: no se puede resolver; `open_questions` con owner.
- `reviewer` no escribe docs; usa `findings` con `object: docs`, `action` y `evidence`.
- `leader` verifica que todo `handoff` tenga owner y que el owner haya actuado antes del merge.

## I.6. `doctor`/`setup` y validación

- `checkContextDocs` valida:
  - `doc_contracts`/`doc_maintenance` con roles conocidos;
  - `maintainer` no vacío;
  - `updateWhen` no vacío;
  - `readers` no vacío;
  - `maintainer` en readers (o lo agrega/reporta).
- `doctor` escanea `docs/**` y reporta los problemas de I.3.
- `setup --check` muestra missing; `setup --apply` agrega contratos y completa readers/owner.
- `setup --strict` también ejecuta `doc-contracts-sync` antes de activar strict.
- `regenerate-agents` regenera prompts con los contratos efectivos.

## I.7. Tests

- Doc custom sin contrato → `doctor` reporta; `setup --apply` lo agrega.
- Doc con readers vacío → owner leader y leader en readers.
- Doc con 2 readers → owner leader; si leader no está, se agrega o se reporta.
- `doc_maintenance` override → owner efectivo y sección del rol correcto.
- Rol inválido → error.
- Doc borrado → `doc_contract_without_file`.
- Todos los roles tienen `## Project docs maintenance`.
- `doc_impact` `updated` sin path → Gate falla.
- `handoff` sin owner → Gate falla.
- `reviewer` `object: docs` no escribe docs; reporta.

