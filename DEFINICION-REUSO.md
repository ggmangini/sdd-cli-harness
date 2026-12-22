# DEFINICIÓN — Reuso (ECC→CLI) y deduplicación de código (CLI→proyecto)

**Estado:** en definición (paso a paso). Doc canónico que **supersede** a
`DRAFT-PLAN-REUSO-SKILLS.md` en cuanto esté completo (el draft queda solo como
historial).
**Fecha:** 2026-12-02

**Regla de oro de este documento:** solo se registra lo **verificado** contra el
árbol real de ECC (`https://github.com/affaan-m/ecc`, rama `main`) o contra el
código del CLI. Nada se inventa. Toda sección pendiente se marca `[PENDIENTE]`.

---

## 1. Dos ejes (no confundirlos)

### Eje A — ECC → CLI (nuestra herramienta)

Qué sirve del repo ECC hacia **nuestro** CLI, que es **agnóstico de proyecto
(multiproyecto)**. Es sobre cómo construimos/hardenamos el CLI, no sobre el
proyecto donde el CLI corre.

### Eje B — CLI → proyecto objetivo (reuso/deduplicación de código real)

Feature del CLI sobre el proyecto en el que se usa: detectar funciones/objetos/
documentos con **el mismo contrato que hacen lo mismo**, y forzar **importar/
llamar lo que ya existe antes que recrear**. Es sobre el código del *proyecto
objetivo* (lo que graphify indexa + el repo real), no sobre ECC.

> Estos dos ejes se separan explícitamente porque "reuso" significa cosas
> distintas en cada uno (reuso de skills/agentes ECC vs. reuso de código del
> proyecto), e "capability" también (ver §5 en pasos siguientes).

---

## 2. Filtro de Eje A (agnóstico)

ECC aporta **principios / procedimientos / matrices de decisión**, NO código ni
catálogo por lenguaje. Para un CLI multiproyecto se descarta:

- Revisores por lenguaje (`django-reviewer`, `flutter-reviewer`, `php-reviewer`…).
- `scripts/lib/harness-capabilities.js` (matriz de instalación/soporte por
  harness: claude/codex/kimi/cursor…). Es de ECC, no nuestro.
- `manifests/install-*.json` (distribución de ECC).
- `memory-vault` / `context-retrieval` / `contexts/` (mecanismo de memoria/contexto
  de ECC; a evaluar recién en Ola 6C si acaso).
- `schemas/*` (schemas de instalación/plugin/memoria de ECC).

---

## 3. Fuente de verdad verificada (anti-reinvención)

### 3.1 Hechos de ECC (verificados contra el árbol real, 6.756 rutas)

- Conteos: **72 agentes / 328 skills / 99 legacy command shims**.
- `scripts/hooks/gateguard-fact-force.js` existe; `scripts/lib/gateguard-*.js`
  (8 archivos) y `docs/gateguard/design-notes.md` existen.
- `.opencode/plugins/lib/ecc-runtime.ts` existe.
- Skills reales citadas: `search-first`, `verification-loop`, `security-review`,
  `contract-first`, `architecture-decision-records`, `context-and-decisions`,
  `product-capability`.
- Agents reales citados: `spec-miner`, `code-explorer`, `refactor-cleaner`,
  `tdd-guide`, `security-reviewer`, `silent-failure-hunter`, `doc-updater`.
- Otras superficies reales (no cubiertas por el draft anterior):
  - Prompts: `.opencode/prompts/agents/*.txt` (30+) y `.github/prompts/*.prompt.md`
    (`plan`, `tdd`, `security-review`, `build-fix`, `refactor`).
  - Rules: `.cursor/rules/common-*.md` (security, testing, git-workflow, patterns,
    performance, coding-style) + por lenguaje.
  - `schemas/agent.schema.json`, `schemas/memory.schema.json`,
    `schemas/context-profile.schema.json`, `schemas/plugin.schema.json`.
- Contenido verificado de artefactos clave:
  - `spec-miner.md`: extrae Requirements/Invariants con metadata `entities`,
    `enforced`, `id`, `test anchors`; marca no-leído con comentario `deferred`;
    expande por call chain; **no existe un tope "25"** (ese número es decisión
    nuestra, ver §4).
  - `silent-failure-hunter.md`: empty catch, logging inadecuado, fallbacks
    peligrosos, error propagation, missing error handling.
  - `refactor-cleaner.md`: dead code + **duplicate elimination + consolidate**
    (elige la mejor impl, actualiza imports, borra duplicados). Sus herramientas
    (`knip`/`depcheck`/`ts-prune`) son JS/TS: **no se copian**, solo el principio.
  - `code-explorer.md`: tracear paths, mapear capas, "shared utilities worth
    reusing".
  - `search-first/SKILL.md`: research-before-code con matriz Adopt/Extend/Compose/
    Build (busca npm/PyPI/GitHub/web; para nosotros se acota a búsqueda en repo).

### 3.2 Hechos de graphify (verificados en `src/graphify/`)

- `promote.js` **ya guarda el código base**: copia el artefacto + `.core.md` +
  `meta.json` a `~/.harness_core/<cat>s/<name>/<version>/`, e indexa ambos en
  Chroma (`kind: 'core'` y `kind: 'artifact'`).
- `indexProject` (level 2) indexa **todo el repo** vía `git ls-files` +
  `ls-files --others --exclude-standard`; excluye solo tooling/`.env`/
  `node_modules`/`progress/`/dot-dirs/generados (`isIndexableFile`).
- `categoryForFile` está **hardcodeado**: `src|app|lib|packages|services` →
  `component`, el resto → `general`/`decision`/`lesson`/`guideline`. **No respeta
  `project.source_paths`.**
- La frontera "source" del CLI es configurable: `project.source_paths` +
  `project.non_source_paths` (`schema.js`), resuelta en `src/project/scope.js`
  ("sin `source_paths`, todo lo no non-source es source").
- `readCoreArtifact()` (`core.js`) devuelve **solo el `.core.md`**, no el artefacto
  (el artefacto sí está en disco e indexado, pero la API de lectura no lo expone).

---

## 4. Eje B — Modelo de reuso y flujo de discovery (Paso 2)

### 4.1 Modelo de reuso (acordado)

`reuse[].mode` tiene 3 valores reales + `new_code[]` para la decisión negativa.
La discriminación es **una pregunta**: *¿el elemento existente necesita cambiar
para servir al ticket?*

| Caso | Qué significa | ¿El existente cambia? | ¿Se crea elemento nuevo? |
|---|---|---|---|
| `reference` | importar/llamar tal cual | No | No |
| `extend-in-place` | modificar/ampliar el existente | Sí (el existente) | No |
| `extract-common` | unificar N duplicados en uno | Sí (se borran duplicados) | No (queda uno) |
| `new_code[]` | no existe nada que sirva (con evidencia) | — | Sí |

Regla de oro (va literal al prompt del agente):

> **Nunca copies el cuerpo de algo existente para crear otro igual.** O lo
> llamás (`reference`), o lo ampliás (`extend-in-place`), o unificás los
> duplicados (`extract-common`), o justificás por qué nada sirve (`new_code`).

Ejemplos completos de cada `mode` (con los campos reales de `ReuseSchema`):

```jsonc
// reference: importo/llamo, no toco, no creo
{ "capability": "conversión de moneda", "mode": "reference", "fit": "exact",
  "existing": [{ "path": "src/currency.ts", "symbol": "resolveCurrency",
    "kind": "function", "signature": "resolveCurrency(amount: number, from: string, to: string): number" }],
  "modifies_existing": false, "duplicate": false,
  "reason": "resolveCurrency ya hace USD→EUR idéntico; solo lo importo y llamo.",
  "evidence": { "graphify": "currency:convert", "search_terms": ["resolveCurrency", "convert"] },
  "impacts": { "call_sites": ["src/order.ts"], "tests": [] } }

// extend-in-place: adapto el existente, sin duplicar
{ "capability": "formato de fecha con zona horaria", "mode": "extend-in-place", "fit": "partial",
  "existing": [{ "path": "src/dates.ts", "symbol": "formatDate", "kind": "function",
    "signature": "formatDate(d: Date, fmt: string, tz?: string): string" }],
  "modifies_existing": true, "duplicate": false,
  "reason": "formatDate no soportaba tz; le agrego el parámetro en su lugar, sin crear otra función.",
  "evidence": { "graphify": "dates:format", "search_terms": ["formatDate", "timezone"] },
  "impacts": { "call_sites": ["src/dates.ts"], "tests": ["tests/dates.test.ts"] } }

// extract-common: hay duplicados, unifico
{ "capability": "validación de email", "mode": "extract-common", "fit": "partial",
  "existing": [
    { "path": "src/auth/validate.ts", "symbol": "isValidEmail", "kind": "function" },
    { "path": "src/billing/validate.ts", "symbol": "checkEmail", "kind": "function" } ],
  "modifies_existing": true, "duplicate": true,
  "reason": "isValidEmail y checkEmail implementan la misma regla; unifico en una y actualizo call sites.",
  "refactor": { "from": ["src/auth/validate.ts#isValidEmail", "src/billing/validate.ts#checkEmail"],
    "to": "src/shared/email.ts#isValidEmail",
    "call_sites": ["src/auth/login.ts", "src/billing/invoice.ts"],
    "tests": ["tests/shared/email.test.ts"], "risk": "low" },
  "impacts": { "call_sites": ["src/auth/login.ts", "src/billing/invoice.ts"],
    "tests": ["tests/shared/email.test.ts"] } }

// new_code[]: decisión negativa, NO va en reuse[]
{ "new_code": [{ "capability": "firma digital de documentos",
    "searched": ["sign", "signature", "crypto", "pdf"],
    "found": ["src/crypto.ts#hash", "src/pdf.ts#render"],
    "why_not_reuse": "Solo existen hash y render de PDF; nada firma con certificado.",
    "evidence": ["graphify:pdf", "graphify:crypto"] }] }
```

### 4.2 Flujo de discovery (motor Eje B)

El objetivo: **importar/llamar lo que ya existe antes que recrear**, consumiendo
bien tiempo/punteros/recursos al navegar entre graphify y el código real.

```
1. graphify-query (nivel 2 = TODO el repo, nivel 3 = core)  → CANDIDATOS por similitud
2. discovery lee el CÓDIGO REAL (Read/Grep/Glob sobre project.source_paths)
   → confirma "mismo contrato / mismo comportamiento"
3. declara reuse[] (reference/extend/extract) o new_code[] (con evidencia)
4. programador importa/llama, NO recrea
5. reviewer challengea duplicados ("¿por qué creaste esto si ya existía X?")
```

- **Graphify es contexto/candidatos, no prueba de existencia.** La prueba la da
  leer el código real (Grep/Glob/Read) y confirmar firma + comportamiento.
- **Sin extracción de firmas por AST.** La confirmación de "mismo contrato" es
  lectura del agente + revisión del reviewer. (AST sería por-adaptador-de-lenguaje
  y rompe lo agnóstico; no se hace ahora.)
- **Source ≠ carpeta `src`.** Es `project.source_paths` (configurable; el default
  del CLI ya incluye `migrations/`, `scripts/`, `docs/`, `db/`, `tests/`, etc. —
  ver `DEFAULT_SOURCE_PATHS` en `src/project/scope.js`).

## 5. Eje A — Inventario ECC→CLI (Paso 3)

Qué se adapta y qué se descarta. Filtro: **principios/procedimientos, no código
ni catálogo por lenguaje.**

| Artefacto ECC (verificado) | Decisión | Estado en el CLI |
|---|---|---|
| `search-first` (buscar antes de crear) | adaptar → prompt discovery, acotado a búsqueda en repo (no npm/PyPI/GitHub) | ✅ prompt (`agentRoles.js:156,166`) |
| `code-explorer` (inspeccionar source, "shared utilities worth reusing") | adaptar → procedimiento discovery read-only | ✅ prompt (Grep/Glob/Read sobre source_paths) |
| `refactor-cleaner` (dead code + duplicate elimination + consolidate) | adaptar → **solo el principio**, en prompt programador (`extract-common`); **NO** copiar knip/depcheck/ts-prune | ✅ prompt (extract-common) |
| `spec-miner` (Requirement/Invariant con `enforced`/`id`/`test anchors`, `deferred`) | adaptar → procedimiento opt-in discovery brownfield | ✅ prompt; tope `25` es parámetro **nuestro** |
| `silent-failure-hunter` (empty catch, fallbacks, error propagation) | adaptar → lente reviewer | ✅ prompt reviewer |
| `security-review` (checklist seguridad) | adaptar → lente reviewer condicional a paths sensibles | ✅ prompt reviewer |
| `gateguard-fact-force` (no afirmar hecho sin evidencia) | adaptar → principio "evidencia antes de `new_code`" | ✅ `validateReuseAssessment` |
| `product-capability` (PRD→capability contract) | **descartar** (es sobre intención de producto, no reuso de código) | — |
| `tdd-guide`, `architecture-decision-records` | **descartar** (ya hay DA; TDD es checklist, no gate) | — |
| Prompts `.opencode/prompts/agents/*.txt` + `.github/prompts/*.prompt.md` | **candidatos** a lentes/checklists; evaluar uno a uno en Ola 6B si se necesitan (no copiar en bloque) | `[PENDIENTE]` |
| Rules `.cursor/rules/common-*` (security/testing/git-workflow/patterns) | **candidatos** a guardrails; evaluar si complementan `guardrails.js` | `[PENDIENTE]` |
| `schemas/*` (agent/memory/plugin/context-profile) | **descartar** (schemas de instalación/memoria de ECC, no aplican) | — |
| Revisores por lenguaje, `harness-capabilities.js`, `install-manifests`, `memory-vault`, `contexts` | **descartar** (específico o mecanismo ECC) | — |

> `[PENDIENTE]` = no se implementa en esta Ola; se decide en Ola 6B/6C solo si el
> humano lo pide. No se asume.

## 6. Gaps y decisiones de implementación (Paso 4)

### G1 — Alinear `categoryForFile` (graphify) con `project.source_paths`

- **Hecho:** `DEFAULT_SOURCE_PATHS` (`scope.js:19-32`) ya incluye
  `migrations/`, `scripts/`, `docs/`, `db/`, `tests/`… La frontera "source" del CLI
  es configurable y amplia.
- **Problema:** `categoryForFile` (`indexer.js:86-93`) clasifica **hardcodeado**
  `src|app|lib|packages|services` → `component`, el resto → `general`. Entonces un
  `migrations/`/`scripts/` que sea source queda etiquetado `general`, no `component`.
- **Decisión:** hacer `categoryForFile` **boundary-aware**: source (vía
  `isSourcePath`/`boundary.sourcePaths`) → `component`; `docs/architecture|adr|decision`
  → `decision`; `docs/lecciones|lessons` → `lesson`; `docs/conventions|guidelines`
  → `guideline`; resto → `general`.
- **Impacto:** los candidatos de reuso en migrations/scripts/config se etiquetan
  correctamente `component` (y se recuperan con `queryLevel2(..., 'component')`).
  `context.js:166` ya consulta `general`, así que no se pierde nada hoy; esto mejora
  la clasificación semántica, no "rescata" archivos que hoy no se consulten.

### G2 — Exponer el artefacto en `readCoreArtifact`

- **Hecho:** `promote.js` ya copia el artefacto (código base) + `.core.md` +
  `meta.json`, y los indexa con `kind: 'artifact'` / `kind: 'core'`.
- **Problema:** `readCoreArtifact` (`core.js:52-62`) devuelve **solo el `.core.md`**,
  no el código base.
- **Decisión:** `readCoreArtifact` debe devolver también el artefacto (archivo del
  versionDir que no es `.core.md` ni `meta.json`), en un campo `artifact` (string, o
  `null` si es binario/ausente). Así un agente puede "reusar el código de un
  componente promovido a core" sin adivinar.

### G3 — Parámetros propios separados de ECC

- `SPEC_MINER_MAX_FILES = 25` es **decisión nuestra**, no de ECC (ECC no define el
  tope). Queda documentado acá para que ninguna sesión lo atribuya a ECC.
- Cualquier tope/umbral nuevo (tokens de graphify, `nResults`, similitud mínima)
  se documenta en este mismo doc como "parámetro propio".

## 7. Re-derivación de PLAN-OLA6 (Paso 5)

Lo ya implementado (Fases 0–5 de `PLAN-OLA6-REUSO-SKILLS.md`) queda vigente y es
correcto: schema `new_code[]`/`patterns[]`, `validateReuseAssessment`,
prompts discovery/reviewer + spec-miner + lentes, migración
`reuse-new-to-new-code`, y `validateImplReuse` removido de Gate 3.

Lo **nuevo** que surge de esta definición (motor Eje B) son solo **G1 y G2**.
Tareas exactas, con rutas y tests, en `PLAN-OLA6B-REUSO-ENGINE.md`.
