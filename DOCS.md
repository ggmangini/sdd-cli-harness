# Harness SDD CLI — Manual de uso completo

> Orquestador determinístico para **Spec-Driven Development** con integración Jira + GitHub.
> Versión: **1.54.0** · Node ≥ 20 · binario: `harness`
> Cambios de esta release: ver `CHANGELOG.md`.

---

## Índice

1. [Qué es y para qué sirve](#1-qué-es-y-para-qué-sirve)
2. [Arquitectura interna (mapa mental)](#2-arquitectura-interna-mapa-mental)
3. [Instalación y primer arranque](#3-instalación-y-primer-arranque)
4. [Archivos y directorios que gestiona](#4-archivos-y-directorios-que-gestiona)
5. [Configuración (`harness.config.json` + `mcp.config.json`)](#5-configuración)
6. [Configuración global del usuario (`~/.harness/config.json`)](#6-configuración-global-del-usuario)
7. [Los 7 agentes y cómo se conectan](#7-los-7-agentes-y-cómo-se-conectan)
8. [Máquina de estados de un feature](#8-máquina-de-estados-de-un-feature)
9. [Catálogo de comandos CLI](#9-catálogo-de-comandos-cli)
10. [Comandos de sesión (los que invoca el agente)](#10-comandos-de-sesión)
11. [Flujo 1 — `init` (bootstrap del proyecto)](#11-flujo-1--init)
12. [Flujo 2 — `start` (discovery → specs)](#12-flujo-2--start)
13. [Flujo 3 - `approve docs` (docs/entorno; matriz legacy)](#13-flujo-3--approve-docs)
14. [Flujo 4 - `approve tests` (QA post-impl + validación máquina + review)](#14-flujo-4--approve-tests)
15. [Flujo 5 — `approve merge` (PR + squash + tag)](#15-flujo-5--approve-merge)
16. [Flujo 6 — `fail` (gestión de TC en Fail hasta cerrar)](#16-flujo-6--fail)
17. [Flujo 7 — `run` (pipeline completo start→docs→tests→merge)](#17-flujo-7--run)
18. [Flujo 8 — promoción al core global (`promote` / `core-template`)](#18-flujo-8--promoción-al-core-global)
19. [Deploy, rollback y adapters](#19-deploy-rollback-y-adapters)
20. [Graphify (ChromaDB + Ollama)](#20-graphify-chromadb--ollama)
21. [Integraciones: n8n, GitHub, arquitectura, retrofits](#21-integraciones)
22. [Mecanismo de spawn de agentes (`agents.runner`)](#22-mecanismo-de-spawn-de-agentes)
23. [Gates, retry loop y checkpoints](#23-gates-retry-loop-y-checkpoints)
24. [QA: Playwright, test_command, matrix checks](#24-qa-playwright-test_command-matrix-checks)
25. [Modo agent-led vs CLI-driven](#25-modo-agent-led-vs-cli-driven)
26. [Variables de entorno y flags](#26-variables-de-entorno-y-flags)
27. [Manejo de errores y casos borde](#27-manejo-de-errores-y-casos-borde)
28. [Solución de problemas frecuentes](#28-solución-de-problemas-frecuentes)
29. [Buenas prácticas del día a día](#29-buenas-prácticas-del-día-a-día)
30. [Glosario de etiquetas Jira (`harness:*`)](#30-glosario-de-etiquetas-jira)
31. [Referencia rápida (cheat sheet)](#31-referencia-rápida)

---

## 1. Qué es y para qué sirve

**Harness SDD CLI** es un **director de orquesta** que integra un pipeline de **agentes de IA especializados** dentro de un flujo de Spec-Driven Development con Jira + GitHub. La diferenciación del producto no es la orquestación en sí (eso podría hacerse con un script), sino la **integración disciplinada de 7 agentes de IA con roles acotados, contratos de I/O estrictos, y gates humanos entre ellos**.

### Los cuatro componentes del sistema

1. **Specs verificables** generadas determinísticamente desde la descripción del ticket (EARS) y el discovery — no por el LLM.
2. **Jira** como fuente de verdad de tickets y test cases (transiciones automatizadas).
3. **GitHub** para PR + squash + tag (con recuperación ante reruns).
4. **Una red de agentes de IA** (opencode o Claude Code) que ejecutan el trabajo técnico con prompts, scopes y permisos diferenciados por rol. Cada uno:
   - Lee solo los archivos que su rol le autoriza.
   - Escribe solo los outputs definidos en su schema (validado con zod).
   - Se detiene al completar su entregable y espera al siguiente gate.
   - No puede transicionar estado — el CLI lo gestiona.

El CLI no es un agente: es el **director de orquesta** que prepara el handoff (`progress/current.md`), lanza al agente correspondiente, espera sus artefactos (`progress/<rol>_<TICKET>.json`), valida por ejecución (exit codes), y aplica los cambios a Jira + Git.

### Principios

- **Lo ejecutado se verifica, lo escrito no cuenta.** Un test pasa si su exit code es 0, no porque el JSON lo declare. Un fix existe cuando se ejecutó y validó, no cuando el LLM dijo "listo".
- **El humano decide, los agentes ejecutan.** Hay checkpoints obligatorios (spec review, QA matrix, manual TCs, merge) que el CLI nunca cruza por ti, y que ningún agente cruza por ti.
- **Reanudable, no idempotente.** El estado vive en `feature_list.json` + archivos en `progress/`. Si el flujo se interrumpe, re-invocar el mismo comando retoma exactamente donde quedó.
- **Determinístico primero, agente después.** Los specs los genera el CLI desde ticket + discovery. El agente `spec_author` solo refina, no reescribe. Mismo principio para el resto: el agente solo aporta lo que el código determinístico no puede.
- **Cada agente tiene scope cerrado.** Ningún agente ve "el proyecto": solo los archivos listados en su `## Input`. Esto previene contaminación entre tickets y alucinación por contexto irrelevante.

Para entender el mapa completo de los 7 agentes (roles, scopes, schemas, conexiones, modo de fallo), ver [sección 7 — Los 7 agentes y cómo se conectan](#7-los-7-agentes-y-cómo-se-conectan). Para el mecanismo de spawn, ver [sección 22](#22-mecanismo-de-spawn-de-agentes).

---

## 2. Arquitectura interna (mapa mental)

```
harness-sdd-cli/
├── bin/harness.js                 ← entrypoint (commander)
├── src/
│   ├── commands/                  ← un archivo por comando CLI
│   │   ├── init.js                ← init / --remote / --oss / --retrofit
│   │   ├── start.js               ← start <ticket>
│   │   ├── approve.js             ← approve {docs|tests|merge}
│   │   ├── fail.js                ← fail [TC]
│   │   ├── run.js                 ← run <ticket>  (pipeline continuo)
│   │   ├── deploy.js / rollback.js
│   │   ├── promote.js / core-template
│   │   ├── status / list / sync / scan / pause / resume / unblock
│   │   ├── regenerate-agents.js
│   │   ├── review.js
│   │   └── graphify-query.js
│   ├── config/
│   │   ├── loader.js              ← carga harness.config.json + mcp.config.json
│   │   ├── schema.js              ← zod schemas (config + agent outputs)
│   │   └── global.js              ← ~/.harness/config.json (ChromaDB/Ollama)
│   ├── jira/                      ← client REST + transitions, testCases, bugs
│   ├── github/                    ← octokit wrapper (PR, merge, tag)
│   ├── discovery/                 ← runner, validator, planning
│   ├── specs/generator.js         ← requirements/design/tasks (determinístico)
│   ├── qa/                        ← playwright, n8n, shell, matrixChecks, scaffold
│   ├── gates/                     ← checkpoint, retryLoop, agentWait
│   ├── agents/runner.js           ← spawn opencode|claude como subproceso
│   ├── runtime/                   ← timeline, telemetría, eventos de agente (contrato genérico)
│   ├── graphify/                  ← ChromaDB indexer + hooks + context
│   ├── architecture/              ← detector, wizard, arch_diff
│   ├── integrations/              ← detector, wizard (nuevas integraciones)
│   ├── scaffold/                  ← generator, templates, agentRoles, sessionCommands
│   ├── retrofit/scanner.js        ← --oss / --retrofit
│   ├── deploy/                    ← adapters (root, panel, restricted, n8n, gcp, aws, azure)
│   ├── state/                     ← featureList.js, progress.js
│   ├── git/branches.js
│   └── retrofits/  (vacío en este snapshot)
├── specs/                         ← plantillas internas (no las del proyecto)
├── tests/integration_v1.js
└── package.json                   ← "bin": { "harness": "./bin/harness.js" }
```

### Módulos críticos

| Módulo | Rol |
|---|---|
| `src/commands/approve.js` | Los 3 gates (docs/tests/merge). Es el archivo más grande y el corazón del flujo. |
| `src/commands/run.js` | Orquestador que encadena `start` → `approve docs` → `approve tests` → `approve merge` con un budget de 12 etapas. |
| `src/commands/fail.js` | Cierre de un TC en Fail (bug, registro, bloqueo, espera del fix, reviewer, validación). |
| `src/specs/generator.js` | Genera `requirements.md` + `design.md` + `tasks.md` desde ticket + discovery. |
| `src/qa/{playwright,shell,matrixChecks,n8n,scaffold}.js` | Capa de verificación máquina. |
| `src/agents/runner.js` | Spawn no-interactivo de opencode/Claude Code. Detecta sesión anidada y registra `agent.*` del worker. |
| `src/runtime/agentEvents.js` | Contrato genérico de eventos `agent.start|end|error|continue_failed` (sin nombres de plataforma). |
| `src/gates/{checkpoint,retryLoop,agentWait}.js` | Validación de gates y bucle de reintentos (5 máx). |
| `src/state/{featureList,progress}.js` | Estado del feature + archivos de progreso. |
| `src/scaffold/sessionCommands.js` | Plantillas de los `/harness-*` (lo que la sesión ejecuta). |

---

## 3. Instalación y primer arranque

### Requisitos

- **Node.js ≥ 20** (verificado en `init` con `process.version`).
- **Git** en el `PATH`.
- **Jira Cloud** con API token (o server compatible con la misma API REST).
- **GitHub** con PAT o SSH (opcional — solo para `approve merge`).
- **Opcionales** (según lo que actives): `npx playwright` (para tests E2E), `chromadb` + Ollama (Graphify), `n8n` (workflows).

### Instalación local

```bash
git clone <repo>
cd harness-sdd-cli
npm install
npm link              # expone el binario "harness" en el PATH
harness --version     # debe imprimir 1.35.4
```

### Instalación como dependencia de un proyecto

```bash
# En el proyecto que vas a orquestar
npm install --save-dev harness-sdd-cli
npx harness init
```

> El binario queda como `npx harness …` o se puede exponer en `package.json`:
> ```json
> { "scripts": { "sdd": "harness" } }
> ```

### Primer arranque

```bash
harness init
```

Esto lanza un wizard de 13 pasos (ver [Flujo 1](#10-flujo-1--init)) que:

1. Pide credenciales Jira → escribe `mcp.config.json` y `.gitignore` lo incluye.
2. Conecta y verifica con `ping()`.
3. Pide el `jira_project` key.
4. Configura ChromaDB/Ollama (Graphify opcional).
5. Lista statuses Jira y te pide cuáles excluir.
6. Mapea transiciones (In Review / In Progress / QA / Reopen / Done) desde un ticket existente.
7. Pregunta por repo GitHub + método de auth.
8. Si flag: `--remote` / `--oss` / `--retrofit` clona y adapta.
9. Crea o reutiliza la Epic de Arquitectura (`harness:architecture`).
10. Configura targets de deploy.
11. Genera scaffold (`.harness/`, `docs/`, `specs/`, `progress/`, `CHECKPOINTS.md`).
12. Genera `docs/architecture.md` (desde la Epic o entrevista).
13. Verifica entorno: Node, git, Jira, Playwright, ChromaDB.

Resultado: proyecto listo, primer comando sugerido: `harness list`.

### 3.1 Setup post-init

`init` crea el proyecto con Jira. GitHub, deploy y n8n son opcionales y se completan después **sin editar JSON a mano**:

```bash
harness setup          # asistente: completa y modifica frontera y capacidades (incluye secretos)
harness setup --check  # diagnóstico: observa y propone; exit 1 si hay pendientes
harness setup --apply  # aplica un plan ya decidido; sin prompts y sin secretos
```

Capas:

```text
harness.config.json        contrato reproducible (se commitea)
harness.config.local.json  overrides de máquina (no se commitea)
mcp.config.json            solo credenciales (no se commitea)
```

`harness setup` y `harness init` incluyen wizards interactivos genéricos para **agregar/editar/eliminar servidores MCP** (`harness.config.json → mcp.servers`) y **modificar credenciales/APIs** de cualquier sección de `mcp.config.json` (Jira, GitHub, deploy, n8n, stripe, supabase, etc.). Los secretos de servidores MCP se guardan solo en `mcp.config.json` (`servers.<nombre>.env|headers`) y en la config compartida queda la referencia `${mcp:servers.<nombre>...}`; nunca se muestran valores secretos en consola, resumen ni plan. En `setup`, cada sección se guarda **al confirmarla** (resumen + `¿Guardar estos cambios ahora?`, con backup y actualización del plan), sin esperar a salir del menú.

`setup --check` escribe `.harness/setup/plan.json` y no toca config/mcp. El plan tiene tres secciones con dueños distintos:

```text
observations  ← lo escribe --check
proposal      ← lo escribe --check
decisions     ← lo escribe el humano (vía setup interactivo o edición)
```

Reglas:

- un campo vacío se completa desde una observación (`origin/HEAD`, lockfiles, roots);
- un campo ya decidido **no se pisa**: un conflicto se resuelve en `setup`;
- `setup --apply` exige decisiones aceptadas y rechaza un plan obsoleto por hash;
- los secretos solo se escriben por `setup` interactivo, nunca por `--apply` ni en el plan.

`project.merge_policy` decide el cierre:

```json
"project": { "merge_policy": "pr" }
```

- `pr`: exige `github_repo` + credenciales; si faltan, `approve merge` falla con la acción exacta.
- `local`: merge local aunque haya token.
- ausente: PR si hay GitHub; si no, merge local con aviso.

---

## 4. Archivos y directorios que gestiona

### En la raíz del proyecto (`.gitignore`-able a discreción)

| Archivo / dir | Propósito | Commiteado |
|---|---|---|
| `harness.config.json` | Config del proyecto (project, jira, qa, deploy, agents, graphify) | **Sí** |
| `harness.config.local.json` | Overlay de máquina (targets SSH, overrides de entorno). **Se ignora en Git** | **No** |
| `.harness/setup/plan.json` | Observaciones + propuesta + decisiones de `harness setup` | **No** (bajo `.harness/`) |
| `.harness/tooling.json` | Manifest de tooling generado (prompts, comandos, runtime) | **No** |
| `.harness/graphify/<ticket>/` | Artefactos completos diferidos por presupuesto de contexto | **No** (caché local) |
| `mcp.config.json` | Credenciales Jira + GitHub. **Auto-añadido a `.gitignore` por `init`/`setup`** | **No** |
| `feature_list.json` | Estado de cada feature (ticket, status local, jira_bug_id, test_cases) | **No** (proyección local) |
| `docs/architecture.md` | Doc de arquitectura. Se edita en la branch del ticket; el humano aprueba el diff real y el CLI lo commitea | **Sí** |
| `CHECKPOINTS.md` | Tabla de gates por fase. Se actualiza con fecha al aprobar | **Sí** |
| `progress/` | Estado vivo por ticket (ver abajo) | **Sí, solo `progress/<TICKET>/` en el cierre scoped** |
| `specs/<TICKET>/` | `requirements.md` + `design.md` + `tasks.md` por ticket | **Sí** (post-discovery) |
| `.harness/agents/prompts/` | Prompts de cada rol (discovery, spec_author, qa, implementer, programador, reviewer) | **No** (tooling generado; se regenera con `harness regenerate-agents`) |
| `.harness/agents/wrappers/` | Wrappers de los roles (si los hay) | **No** (tooling generado) |
| `.opencode/commands/` o `.claude/commands/` | Comandos de sesión (`/harness-*`) | **No** (tooling generado) |

### En `progress/` (todos en español salvo los outputs de agentes)

| Archivo | Quién lo lee | Quién lo escribe |
|---|---|---|
| `current.md` | El agente (handoff) | El CLI (en cada gate) |
| `history.md` | Humano | El CLI (append por evento) |
| `discovery_<TICKET>.md` / `.json` | spec_generator, approve docs | Agente discovery |
| `spec_<TICKET>.json` | (legacy) | Agente spec_author |
| `qa_matrix_<TICKET>.json` | approve tests, run, fail | Agente qa (fuente de verdad) |
| `qa_matrix_<TICKET>.md` | approve docs/tests | CLI (vista renderizada desde el JSON; no es estado) |
| `feature_list.json` (campo `qa_approval`) | approve tests/merge | CLI (hash de matriz + hash de suite + modo de aprobación, en el estado existente) |
| `playwright_<TICKET>/` | approve docs/tests, fail | Agente qa (solo tests automatizados de UI) |
| `impl_<TICKET>.json` | approve tests, reviewer | Agente implementer/programador |
| `review_<TICKET>.json` | approve merge, fail | Agente reviewer |
| `context_<TICKET>.md` | Humano | CLI (al inicio de start) |
| `arch_diff_<TICKET>.md` | start, humano | Agente arquitecto |
| `blocked_<TICKET>.md` | Humano | CLI (al bloquear) |
| `roast_<TICKET>.md` | Programador (prioritario) | `harness roast` |
| `proposals_<TICKET>.md` | Humano | Agente planning |
| `fail_<TC>.md` | programador, reviewer, fail | CLI (al registrar) |
| `fail_<TC>.draft.json` | fail (entrada explícita) | Humano/agente (entrada) |
| `timeline.jsonl` | humano, `status` | CLI (comandos y agentes; metadata sin secretos) |
| `defects.json` | humano, `doctor`, orquestador | CLI (defectos con dueño: qa/implementer/human) |
| `graphify_context.status.json` | humano, `doctor` | CLI (estado real de Graphify: ready/empty/degraded/unavailable) |

> **Convención de oro:** cualquier archivo en `progress/` cuyo nombre empieza con `discovery_`, `qa_matrix_`, `impl_`, `review_`, `arch_diff_`, `proposals_` o `fail_` es **el token de reanudación**. Si existe, no se regenera. Si le falta el JSON o está vacío, el CLI lo reclama.

---

## 5. Configuración

### `harness.config.json`

Validado por `HarnessConfigSchema` (zod) en `src/config/schema.js`. Defaults razonables si falta un campo.

```json
{
  "project": {
    "name": "PROJ",
    "graphify_id": "proj-core",
    "jira_project": "PROJ",
    "github_repo": "owner/repo"
  },
  "resources": { "min_free_ram_gb": 4 },
  "jira": {
    "filter_by_assignee": true,
    "status_map": { "In Progress": "in_progress" },
    "excluded_statuses": ["Won't Fix", "Cancelled"],
    "architecture_epic_id": "PROJ-1",
    "transitions": {
      "in_review":   "11",
      "in_progress": "21",
      "qa_status":   "31",
      "reopen":      "41",
      "done":        "51"
    }
  },
  "qa": {
    "test_command": "npm test",
    "environment": {
      "container": "app-db-1",
      "database": "app",
      "schema": "public",
      "api_url": "http://localhost:3100",
      "token_env": "HARNESS_API_TOKEN",
      "service": "app"
    }
  },
  "agents": { "runner": "opencode" },
  "runtime": {
    "watchdog": {
      "idle_timeout_ms": 600000,
      "queue_timeout_ms": 120000
    }
  },
  "graphify": {
    "enabled": true,
    "chromadb_url": "http://localhost:8000",
    "ollama_url":   "http://localhost:11434"
  },
  "integrations": {
    "n8n": { "enabled": false, "workflows": [] }
  },
  "deploy": {
    "targets": [
      {
        "name": "prod",
        "adapter": "root",
        "host": "1.2.3.4",
        "user": "deploy",
        "path": "/srv/app",
        "compose_file": "docker-compose.yml"
      }
    ]
  }
}
```

#### Claves importantes

- **`jira.transitions`** — IDs numéricos de tu workflow. Vacío = sin transición (best-effort). Los obtienes del wizard de `init` o mapeando a mano desde `…/secure/WorkflowSteps.jspa?workflowMode=draft`.
- **`jira.transitions_required`** — slots que no pueden caer a comentario (ej. `["qa_status"]`). Si falta la transición, el gate falla en vez de dejar el estado de Jira desactualizado.
- **`jira.excluded_statuses`** — la `harness list` los ignora.
- **`jira.architecture_epic_id`** — Epic opcional para work items arquitecturales. Si el architect propone un `harness:arch-work-item` y el humano aprueba `create: true`, el CLI crea el Task/Story aquí. Si no hay work item, solo comenta en el ticket padre.
- **`qa.test_command`** — comando máquina que corre Gate 2 (ej. `npm test`, `pytest`, `go test ./...`). Precedencia: `--test-command` > `qa.test_command` > `package.json scripts["harness:test"]` > `scripts.test`. Los scripts de `package.json` se ejecutan como `npm run <script>` (npm prepara `node_modules/.bin` en el PATH); no se ejecuta el cuerpo suelto. Admite `${TICKET}` para acotar por ticket (ej. `"npm test -- --testPathPattern=${TICKET}"`); el ID se valida antes de interpolar. Vacío en todas = sin verificación de proyecto (solo Playwright/matrix checks si los hay).
- **`qa.environment`** — valores del entorno para los checks: `container`, `database`, `schema`, `api_url`, `token_env`, `service`. Los checks deben leerlos o usar sus equivalentes `HARNESS_QA_CONTAINER`, `HARNESS_QA_DATABASE`, `HARNESS_QA_SCHEMA`, `HARNESS_QA_API_URL`, `HARNESS_QA_TOKEN_ENV`; no hardcodear. Si el entorno falta, el check se clasifica `environment_blocked` y no dispara un agente de corrección.
- **`qa.impact.include_ticket_artifacts`** — default `false`. Si un matrix check declara un `artifact` bajo `progress/<ticket>/`, con `true` se selecciona cuando cambia ese path exacto (sin tratar todo `progress/` como source).
- **`qa.impact.mode` / `select` / `coverage_file`** — `mode: declared|full` (default `declared`: selecciona por inputs; `full` ignora la selección). La selección usa `qa.impact.select.by_name`/`by_file` y, opcionalmente, `coverage_file` (aditivo). **No existen `qa.impact.include[]`/`exclude[]`**; para acotar usá `select`/`coverage_file`.
- **`agents.runner`** — `""` (default, espera agente externo), `"opencode"` o `"claude"`. Ver [Runner de agentes](#21-runner-de-agentes).
- **`runtime.watchdog`** — límites del runner: `idle_timeout_ms` aborta un agente sin actividad (default 10 min) y `queue_timeout_ms` detecta un arranque demorado (default 120 s). Con `HARNESS_TELEMETRY=1` se escribe `.harness/telemetry/tools.jsonl`. `harness init`/`regenerate-agents` instalan el plugin de OpenCode (`.opencode/plugins/harness-watchdog/`), la política `.harness/runtime/watchdog-policy.mjs` y el hook de Claude; `regenerate-agents --check` detecta si faltan. El plugin de OpenCode arranca en `observe`; `HARNESS_WATCHDOG_MODE=enforce` activa la interrupción de tools encoladas, `HARNESS_QUEUE_TIMEOUT_MS` ajusta el umbral y `HARNESS_WATCHDOG_DISABLE=1` lo desactiva.
- **`graphify.enabled`** — activa indexado y context retrieval por ticket. Si ChromaDB no responde, el CLI avisa pero sigue (Graphify no es bloqueante).
- **`deploy.targets[].adapter`** — uno de: `root`, `panel`, `restricted`, `n8n`, `gcp`, `aws`, `azure`. Ver [Deploy](#18-deploy-rollback-y-adapters).
- **`project.source_paths` / `project.non_source_paths`** — frontera source/no-source. Sin `source_paths` la frontera es permisiva (todo lo no non-source es source). Los paths propios del proyecto que no son código (outputs generados, vendor, etc.) van en `non_source_paths`; el CLI no hardcodea vendors.
- **`project.base_branch`** — rama base para PR/diff/merge/tag. Si falta, se detecta desde `origin/HEAD` y luego `main`/`master`.
- **`project.prompt_overrides`** — reglas de rol del proyecto. `string[]` es legacy: roles con prompt personalizado local en `.harness` (no versionado). El objeto `{ "reviewer": "prompts/reviewer.md" }` es versionado: el archivo source se commitea y `regenerate-agents` compone `prompt base + reglas del proyecto`; `doctor`/`regenerate-agents --check` detectan drift. La composición es aditiva: no reemplaza el contrato de seguridad del rol. El CLI nunca escribe el archivo source.
- **`project.context_docs_by_role`** — docs de lectura adicionales por rol. Se suman a `context_docs` (global); un rol desconocido no recibe nada. Sirve para `cli-criteria`, `qa-environment` u otros docs que solo debe leer un rol.
- **`project.doc_maintenance`** — override del maintainer/trigger de un context doc. Ej.: `{ "docs/specs.md": { "maintainer": "spec_author", "updateWhen": "cambia el formato EARS" } }`. El contenido sigue siendo del proyecto; el CLI solo usa el trigger para el prompt del maintainer y para `doctor`.
- **`project.tracker.issue_types`** — mapeo de roles lógicos a nombres reales del tracker (ej. `{ "Sub-task": "Subtask" }`). Default Jira: `Sub-task → Subtask`.
- **`project.versioning`** — fuente de versión para el tag de cierre. Default `{ "provider": "package.json" }`. Para proyectos no-Node: `{ "provider": "file", "file": "VERSION" }` o `{ "provider": "file", "file": "pyproject.toml", "pattern": "version\\s*=\\s*\"(\\d+\\.\\d+\\.\\d+)\"" }`. Solo escritura declarativa: no ejecuta comandos del proyecto; valida semver y que la versión cambie.
  - La decisión de release vive en `progress/<ticket>/discovery.json` → `release` (`none|patch|minor|major`).
  - `review.json.release` puede corregirla con precedencia.
  - El proyecto define sus criterios en sus `context_docs`; el CLI valida y ejecuta bump/tag.

### `mcp.config.json`

```json
{
  "jira": {
    "base_url": "https://yourcompany.atlassian.net",
    "email":    "you@company.com",
    "token":    "ATATT..."
  },
  "github": {
    "token": "ghp_...",
    "ssh_key_path": "/home/you/.ssh/id_ed25519"
  },
  "n8n": {
    "url":    "https://n8n.example.com",
    "api_key": "n8n_api_..."
  }
}
```

- `.passthrough()`: puedes añadir `stripe`, `supabase`, etc. sin que el schema rechace.
- **`mcp.config.json` se añade a `.gitignore` automáticamente en `init`.**
- Si tu Jira es server con URL no estándar, `base_url` puede llevar path (no validamos URL "limpia", pero sí que sea URL).

### MCP del proyecto (`mcp.servers` en `harness.config.json`)

Los servidores MCP son opcionales y genéricos (ningún proveedor está hardcodeado). La definición va en `harness.config.json`; los secretos referenciados (`${mcp:ruta.clave}`) o variables (`${env:VAR}`) viven en `mcp.config.json`/entorno. Para `${env:VAR}`, el resolver MCP también lee `.env` y `.env.local` del proyecto (sin pisar variables ya exportadas en el proceso) y expande refs anidadas (p. ej. `Authorization: "Bearer ${env:TWENTY_API_TOKEN}"`). En el wizard de servidores, al agregar una variable de `env` se elige entre escribirla en `.env` (ref `${env:KEY}`) o guardar el secreto en `mcp.config.json` (ref `${mcp:...}`). `harness init` y `harness setup` permiten agregar, editar y eliminar servidores MCP (transporte, comando/URL, args, tools, `allow_write`, timeout, env/headers) y editar credenciales/APIs existentes sin tocar JSON a mano:

```json
"mcp": {
  "servers": {
    "crm": {
      "transport": "stdio",
      "command": "npx",
      "args": ["-y", "<paquete-mcp-del-proyecto>"],
      "env": { "API_TOKEN": "${mcp:crm.token}" },
      "timeout_ms": 30000,
      "allowed_tools": ["get_*", "list_*", "create_*"],
      "read_only_tools": ["get_*", "list_*"],
      "allow_write": false
    }
  }
}
```

- `harness mcp list` lista servidores configurados; `harness mcp tools [server]` conecta y muestra tools con acceso `read|write|blocked`.
- `harness mcp call <server> <tool> --args '<json>' [--json]` es **read-only**: rechaza tools que no matcheen `read_only_tools`. En Windows/PowerShell, para JSON complejo usar `--args-file <archivo.json>` (evita el escaping de comillas; el error de `--args` inválido sugiere `--args-file`).
- `harness mcp exec <server> <tool>` exige `allow_write: true` y que la tool esté clasificada `write`; para agentes, además, la capability `mcp_write` debe estar otorgada al rol. **QA la trae por defecto** para ejecutar tests MCP mutantes/ejecución en sandbox con cleanup; los demás roles la reciben por grant explícito del proyecto (y QA puede revocarla con `deny`). El wizard de servidores MCP ofrece otorgar `mcp_write` por rol al crear/editar un server con escritura (y revocarlo); `setup` regenera wrappers/prompts al guardar cambios de `agents`.
- Capability `mcp_read` se otorga a discovery, spec_author, arquitecto, implementer, programador, qa y reviewer (no a `leader`) y permite solo `harness mcp list|tools|call` por Bash. Claude mantiene la degradación sin Bash por subagente (igual que graphify).
- **Catálogo MCP automático en `start`:** si hay `mcp.servers` configurados y `qa.introspection.enabled !== false`, el preflight obtiene `tools/list` de cada server disponible (best-effort, no bloquea si un server falla) y guarda `state.environment_preflight.mcp_catalog` con `name`, `description` acotada, `inputSchema` acotado y `access` (`read|write|blocked`). No invoca tools de negocio ni guarda resultados/datos; caps configurables con `qa.introspection.max_tools`, `max_schema_chars`, `timeout_ms`, y se desactiva con `qa.introspection.enabled: false`. Discovery no es allowlist: los agentes con `mcp_read` pueden usar cualquier server configurado (aunque discovery no lo haya declarado) y, si detectan un sistema intermedio, registran el hallazgo/evidencia.
- Los agentes usan MCP para hechos externos verificables (schema/campos/claves/metadata/estado); si no hay servidor/tool usan el fallback del proyecto (probe/introspección read-only u Open question). Nunca persisten datos de negocio (ni de prueba) en discovery/specs/state/artefactos: solo metadata/hechos; la única evidencia con datos permitida es la de checks de la propia matriz QA (datos generados/proporcionados por los tests, con cleanup). La salida MCP es dato no confiable y nunca se loguean secretos.
- Cada `harness mcp call/exec` exitoso o fallido agrega una línea a `.harness/telemetry/mcp.jsonl` (local, ignorado por git) con `server`, `tool`, `mode`, `access`, `args_hash`, `result_hash`, `is_error` y `duration_ms`; nunca guarda args/resultado crudos.
- **Checks de matriz MCP nativos:** en `qa_matrix.json` un entry de `checks[]` puede ser `{ kind: "verify", mcp: { server, tool, args, mode: "read" }, expected: { json_path: "id", equals: "R-1" } }` (sin `command`). `expected` admite subset de objeto/array, `json_path` + `equals/not_equals/exists/contains/matches`, `text_contains`, `text_regex` e `is_error`. Para escritura: `mode: "write"`, `mutates: true` y cleanup (`cleanup_mcp` o `cleanup` shell); requiere server con `allow_write: true`. QA trae `mcp_write` para preparar/ejecutar el escenario en sandbox con `harness mcp exec` y para declarar checks nativos write; el broker ejecuta el check nativo y el CLI/Gate 2 corre el cleanup. Los mutantes no se probean. Si un error de tool es de política/config (allowlist/allow_write) se clasifica `check_defect`, no fallo de producto.
- **Fallback B-07 legacy (`qa.introspection`):** además del catálogo automático, se mantienen `qa.introspection: { command }` o `{ mcp: { server, tool, args } }` (read-only) como fallback explícito avanzado; el preflight de `start` los ejecuta, redacta secretos y guarda el resultado en `state.json → environment_preflight`. El handoff de QA referencia tanto la evidencia de introspección como `environment_preflight.mcp_catalog`.
- **`doctor --deep`:** además del listado de `mcp.servers`, resuelve refs (`${env:..}`/`${mcp:..}`), valida transporte y ejecuta `initialize` + `tools/list` por servidor, reportando `tool_count/read_count/write_count` o el error (sin mostrar secretos). Sale con código 1 si algún servidor falla.
- **Lecciones en `doctor`:** si `project.doc_contracts` declara un doc de lecciones (por path/purpose) sin `maintainer` o `updateWhen` efectivos, `doctor` y `doctor --json` lo advierten (`lessons_contract_warnings` / `lesson_contract_incomplete`) además del gate de `lessons[]` en Gate 2. Un `lessons[]` `documented` requiere `path`; `waiver`/`no_aplica` requieren `reason`.

### Reglas de oro

- **Credenciales SOLO en `mcp.config.json`.** El loader tiene `assertNoCredentials()` que bloquea commits con `ghp_*`, `ATATT*`, etc. en otros archivos.
- **No edites `feature_list.json` a mano** salvo para reparar corrupción (más de 1 `in_progress` simultáneo, por ejemplo).

---

## 6. Configuración global del usuario

`~/.harness/config.json` (en `$HOME`):

```json
{
  "chromadb": { "host": "localhost", "port": 8000 },
  "graphify":  { "embedding_model": "nomic-embed-text", "ollama_url": "http://localhost:11434" }
}
```

Se crea automáticamente la primera vez. Lo usa `harness init` para preguntar si quieres personalizar URLs antes de copiarlas al `harness.config.json` del proyecto.

`~/.harness_core/` es el destino de los artefactos promovidos (ver [Promoción al core](#17-flujo-8--promoción-al-core-global)).

---

## 7. Los 7 agentes y cómo se conectan

El sistema tiene **7 roles de agente** definidos en `src/scaffold/agentRoles.js`, cada uno con un prompt fijo, un scope de lectura cerrado, un schema de salida validado, y un punto de conexión con el CLI. Los prompts viven en `.harness/agents/prompts/<rol>.md` y se regeneran con `harness regenerate-agents`.

### 7.1 Cuadro resumen

| # | Rol | Modo | Herramientas | Cuándo corre | Output principal | Gate previo | Siguiente |
|---|---|---|---|---|---|---|---|
| 1 | **leader** | primary | Read, Write, Bash (`graphify-query` + comandos de la receta `/harness-*` activa) | Inicio de cada sesión | Ninguno (orquesta) | — | discovery, arquitecto, etc. |
| 2 | **discovery** | subagent | Read, Write, Bash (`graphify-query`) | Tras `harness start` (post-resume) | `progress/discovery_<T>.md` + `.json` | specs de la Epic si coordination | arquitecto (si arch_impact) o spec_author |
| 3 | **arquitecto** | subagent | Read, Write, Bash solo `harness ...` listados (graphify/core/mcp read-only) | Si `arch_impact: true` en discovery; o durante `init --oss/--retrofit` | `progress/arch_diff_<T>.md` (o `docs/architecture.md` en init) | discovery | spec_author |
| 4 | **spec_author** | subagent | Read, Write, Bash (`graphify-query`) | Tras spec review humano (refina, no reescribe) | `specs/<T>/requirements.md`, `design.md`, `tasks.md` (in-place) | discovery, arch_diff aplicado | programador |
| 5 | **qa** | subagent | Read, Write, Bash (broker/core/MCP read-only) | Post-impl: después de `impl.json` (modo `post_impl_matrix=true`); en legacy antes del programador | `progress/qa_matrix_<T>.json` (el CLI genera el `.md`) + suite/checks y `playwright.config.ts`/`testMatch` si hay UI | spec review / impl.json | reviewer y Gate 2 (validación/aprobación matriz + TCs) |
| 6 | **implementer** | subagent | Read, Write, Bash (fix + graphify) | Opcional — solo features complejos con varios ciclos | Coordina llamadas a programador | Gate 1 docs aprobado | programador (varias rondas) |
| 7 | **programador** | subagent | Read, Write, Edit, Bash (fix/build + graphify/MCP read-only) | Tras Gate 1 docs aprobado (o en `harness fail` para bugfix) | `progress/impl_<T>.json` (+ `.core.md` si merece); `tests_run` opcional en post-impl | Gate 1 docs (o bug creado) | QA post-impl → reviewer/retry loop |
| 8 | **reviewer** | subagent | Read, Write, Bash (`graphify-query`, MCP read-only) | Tras QA/impl y snapshot `review_input.json` (Gate 2) | `progress/review_<T>.json` | impl + qa_matrix + snapshot | Gate 3 (approve merge) |

> **El leader no es un agente técnico** — es el "cerebro de la sesión": lee `progress/current.md`, entiende qué fase toca, y delega al subagente adecuado verificando que su stop condition se cumpla. Si lo invoca opencode/Claude como primary, hace de dispatcher.

### 7.2 Detalle por agente

#### **leader** — Director de sesión

- **Modo:** primary (es el agente principal de la sesión).
- **Scope de lectura:** solo `progress/current.md`, `feature_list.json`, `docs/architecture.md`.
- **Permisos:** `edit: ask`, `bash: ask` (ejecuta `harness graphify-query` y los comandos de la receta `/harness-*` activa: `start`, `approve`, `fail`, `unblock`).
- **Función:** orientar la sesión actual. No escribe código, no toma decisiones de diseño, no transiciona estado.
- **Delegación:** lee `progress/current.md` → sabe qué fase toca → llama al subagente correspondiente. **Verifica siempre el stop condition** del paso anterior antes de continuar.
- **Stop condition:** termina la sesión cuando ha delegado el paso actual y verificado su entregable.

#### **discovery** — Análisis técnico del ticket

- **Modo:** subagent.
- **Scope de lectura:** `progress/current.md`, `progress/context_<T>.md`, `docs/architecture.md`.
- **Permisos:** `edit: ask`, `bash: ask` (solo `harness graphify-query`), `read: allow`.
- **Output schema (zod `DiscoveryOutputSchema`):**
  ```json
  {
    "feature": "PROJ-54",
    "arch_impact": true,
    "arch_signals": ["new_service:auth"],
    "new_integrations_detected": [{ "system": "stripe", "reason": "..." }],
    "tickets_to_create": [{
      "summary": "...",
      "type": "Story",
      "labels": [],
      "parent": "PROJ-54",
      "create": null,
      "harness_ready": null
    }]
  }
  ```
- **Función:** traducir el ticket en hechos técnicos: archivos impactados, funciones afectadas, señales arquitecturales, integraciones nuevas, tickets hijos propuestos.
- **Reglas duras:** no inventa paths ni funciones. Si no hay dato, marca "Open question". No modifica código. No lee archivos de otros tickets.
- **Stop condition:** ambos archivos `progress/discovery_<T>.md` y `.json` existen.

#### **arquitecto** — Mantenedor de `docs/architecture.md`

- **Modo:** subagent.
- **Scope de lectura:** `progress/current.md`, `docs/architecture.md`, `progress/discovery_<T>.md`.
- **Permisos:** `edit: ask`, `bash: deny`, `read: allow`. (No puede ejecutar comandos — solo propone.)
- **Output:** edita `docs/architecture.md` directamente en la branch del ticket y escribe `progress/<T>/arch_diff.md` como racional:
  ```markdown
  # Architecture Diff: PROJ-54
  ## Rationale
  <por qué>
  ## Changes
  <qué secciones cambian y por qué>
  ## Impact
  <riesgos/migraciones>
  ```
  El CLI no interpreta parches: el humano aprueba el diff real de `docs/architecture.md`. Durante `init --oss/--retrofit` también escribe directamente el documento.
- **Work item opcional:** si el cambio es complejo, agrega el bloque dentro del mismo `arch_diff.md`:
  ```html
  <!-- harness:arch-work-item
  {
    "create": null,
    "harness_ready": null,
    "type": "Task",
    "summary": "Arquitectura: ...",
    "description": "...",
    "acceptance": "...",
    "related_ticket": "<ticket>",
    "parent_feature": "<parent feature key>"
  }
  -->
  ```
  El leader pregunta `create` y `harness_ready` con `question`; el CLI crea y vincula solo si se aprueba. Si el cambio es simple, omite el bloque: solo se comenta en el ticket padre.
- **Función:** proponer y aplicar cambios **mínimos y quirúrgicos** en `docs/architecture.md` en la branch del ticket; el CLI commitea el cambio aprobado. No reescribe secciones ajenas al ticket.
- **Stop condition:** `docs/architecture.md` editado y `arch_diff.md` con el racional existen (o `architecture.md` en init).

#### **spec_author** — Refinador de specs (no autor)

- **Modo:** subagent.
- **Scope:** `progress/current.md`, `specs/<T>/*.md`, `progress/context_<T>.md`, `progress/discovery_<T>.{md,json}`, `docs/architecture.md`.
- **Permisos:** `edit: ask`, `bash: ask`, `read: allow`.
- **Función:** refina los specs que el CLI ya generó determinísticamente desde ticket + discovery. **NO los reescribe desde cero.** Solo completa "Open questions" con datos del ticket o discovery. Si no hay dato, deja el Open question.
- **Reglas duras:** cada R{n} debe trazar a al menos un item de tasks.md. No inventa paths. No añade secciones fuera de las definidas.
- **Stop condition:** los 3 archivos `specs/<T>/{requirements,design,tasks}.md` están refinados.

#### **qa** — Definidor de la matriz de tests (incluye destructivos)

- **Modo:** subagent.
- **Scope:** `specs/<T>/{requirements,design}.md`, `progress/discovery_<T>.md`, `docs/architecture.md`.
- **Permisos:** `edit: ask`, `bash: deny`, `read: allow` (no sondea el entorno; discovery ya trae los datos).
- **Output schema (zod `QAMatrixSchema`):**
  ```json
  {
    "feature": "PROJ-54",
    "automated_tests": [{
      "name": "AT-CheckoutContract",
      "artifact": "POST /api/checkout | src/checkout.ts",
      "covers": ["R1.1", "R1.2"],
      "ui": false,
      "description": "...",
      "steps": "...",
      "expected": "...",
      "granularity": ["unit"],
      "checks": ["npm test -- --grep 'X'", "curl -sf http://localhost:3000/health"]
    }],
    "manual_tests": [{ "name": "...", "artifact": "...", "covers": ["R2.1"], "granularity": ["e2e"] }],
    "n8n_workflows": [{ "workflow_id": "wf_1", "trigger_payload": {}, "expected": {} }]
  }
  ```
- **Función:** validar la implementación con una matriz observable **post-impl** en modo `qa.post_impl_matrix=true` (default legacy: antes de implementar). La matriz nunca es guía de implementación: aplica el criterio §4.5 (fuentes R/DA/NFR, prohibido regex/grep sobre tokens/comentarios/código interno, `static` solo contratos, umbrales con `source`+`measured_at`, `live-db` con probe/plan de schema). QA es dueño de la suite y de `playwright.config.ts`/`testMatch`.
- **Reglas duras:**
  - Cada test automatizado debe declarar `artifact` no vacío y al menos un `covers` explícito; el texto libre ya no sustituye la trazabilidad. Gate 2 valida/aprueba matriz y reconcilia TCs antes de ejecutar checks.
  - Cada R{n} debe estar en el `covers` de al menos un test; el validador rechaza requisitos sin cubrir y tests sin traza.
  - Un test puede cubrir varios R. Se consolida por **artefacto/flujo**, no por requisito.
  - Máximo 3 tests automatizados por `artifact`; para varios asserts usa `checks` (siguen siendo un TC).
  - **Tests destructivos son OBLIGATORIOS**: fuzzing (inputs malformados, unicode, SQLi, XSS), volumen (≥100MB, ≥50 reqs concurrentes), caos/timeouts, seguridad (auth bypass, path traversal, rate limit).
  - Los destructivos son SIEMPRE automatizados.
  - `check`/`checks` son ejecutables: comandos de shell que el CLI corre en Gate 2 (exit ≠ 0 = fail). No placeholders.
  - El agente QA no crea scripts generadores (`gen.js`, `g*.js`) ni ejecuta shell directo: escribe la matriz directamente. El CLI corre el preflight estático con `harness qa-validate --check`, el `--self-test`/`--probe` read-only con el broker y los checks reales en Gate 2; un check defectuoso vuelve como `check_defect` (exit 79/JSON) y `not_run` (exit 78) queda para precondición real.
  - Tests con UI real → Playwright en `progress/playwright_<T>/`.
- **Stop condition:** `progress/qa_matrix_<T>.json` existe; si hay tests automatizados de UI, también la suite real en `progress/playwright_<T>/` y `testMatch` actualizado. El `.md` lo genera el CLI.

#### **implementer** — Coordinador de ciclos múltiples (opcional)

- **Modo:** subagent.
- **Scope:** `specs/<T>/*.md`, `progress/qa_matrix_<T>.md`, `progress/discovery_<T>.{md,json}`, `docs/architecture.md`.
- **Permisos:** `edit: ask`, `bash: ask`.
- **Función:** features complejas que requieren varios ciclos de implementación. Llama a `@programador` con scope específico, verifica cada ciclo, sigue al siguiente.
- **Cuándo se usa:** solo para features grandes. Para Stories simples, el leader llama directo a `@programador`.
- **Stop condition:** el `programador` ha escrito `progress/impl_<T>.json` y todos los ciclos completaron.
- **Coordinación con retry loop:** cuando los tests fallan, `@programador` corrige y `@implementer` re-verifica hasta que el loop pase o el humano redirija. No abandona tras un intento ni implementa él mismo.

#### **programador** — Implementador de código

- **Modo:** subagent.
- **Scope:** todo el código fuente + `progress/roast_<T>.md` (PRIORITARIO si existe) + qa_matrix + specs + discovery + architecture.
- **Permisos:** `edit: allow`, `bash: ask` (puede correr tests, comandos del fix, y `graphify-query`).
- **Output schema (zod `ImplOutputSchema`):**
  ```json
  {
    "feature": "PROJ-54",
    "files_modified": ["src/auth/login.ts"],
    "gates": [
      { "name": "build", "command": "npm run build", "status": "passed", "run_id": "r1", "evidence": "progress/PROJ-54/gates/build.log" }
    ],
    "lessons": [],
    "mcp_evidence": [],
    "notes": "no_mcp_reason: ..."
  }
  ```
  `tests_run` es opcional en modo post-impl (Gate 2 lo deriva de la evidencia QA); si un impl legacy lo trae, Gate 2 lo acepta con warning. `lessons[].evidence` es `string[]`.
- **Función:** implementar el comportamiento de requirements/design/tasks/discovery; la QA matrix post-impl es verificación de aceptación, no guía de diseño.
- **Reglas duras:**
  - Lee PRIMERO `progress/roast_<T>.md` si existe (contexto prioritario del humano).
  - Implementa contra specs/requirements/DA; no adaptes código/comentarios a checks de QA ni agregues features. No es dueño de `playwright.config.ts` salvo que `tasks.md` lo indique.
  - Registra `gates[]` (build/typecheck), `mcp_evidence[]` o fallback `no_mcp_reason` en `notes`, y `lessons[].evidence` como array.
  - En modo legacy, corre los tests con sus herramientas y marca `status` según el resultado real (no lo declara sin ejecutar).
  - En modo bugfix (`harness fail`): **implementa de verdad** — ejecuta DDL/comandos, re-corre el query que fallaba, valida con sus ojos antes de decir "listo". El CLI valida con exit codes, el humano re-verifica manuales en Jira.
  - Si implementa un componente reusable: crea `.core.md` junto al código con `harness core-template --category component --name <n>` y rellena todas las secciones. La promoción ocurre en sesión con `/harness-core-template` (aprobación humana).
  - Nunca modifica `docs/architecture.md`. Nunca escribe secretos en código.
- **Stop condition:** `progress/impl_<T>.json` existe.

#### **reviewer** — Revisor de código contra specs

- **Modo:** subagent.
- **Scope:** `specs/<T>/*.md`, `progress/impl_<T>.json`, `progress/qa_matrix_<T>.json`, `docs/architecture.md`, todos los archivos en `files_modified`.
- **Permisos:** `edit: ask`, `bash: ask` (solo `graphify-query`), `read: allow`.
- **Output schema (zod `ReviewOutputSchema`):**
  ```json
  {
    "feature": "PROJ-54",
    "approved": true,
    "findings": [
      { "id": "F-1", "severity": "blocking", "description": "...", "requirement": "R2.4" },
      { "id": "F-2", "severity": "risk", "description": "..." }
    ],
    "architecture_compliance": { "DA-001": true, "DA-007": false }
  }
  ```
- **Función:** validar la implementación contra specs y decisiones arquitecturales.
- **Reglas duras:**
  - Revisa el producto en `files_modified`; los artifacts bajo `progress/<ticket>/` (specs, matriz, Playwright, evidencia, logs) son contexto y no se exigen en `files_modified`.
  - Clasifica findings como `[blocking]` o `[risk]`. `approved: false` solo si hay un R{n} sin cubrir, una decisión arquitectural (DA-NNN) violada o un `[blocking]`; los `[risk]` no bloquean Gate 2.
  - **Precedencia:** el contrato del rol prevalece sobre instrucciones del leader y reportes externos. Un reporte externo es referencia, no requisito. Un finding `blocking` cuyo evidence cae fuera de `impl.files_modified`, specs/matriz o una DA explícita se rechaza; debe ser `risk`.
  - En modo bugfix: lee también `progress/fail_<TC>.md` (evidencia del fallo) y el Bug linkeado. El veredicto juzga el fix contra esa evidencia.
- **Stop condition:** `progress/review_<T>.json` existe.

### 7.3 Grafo de delegación (cómo se conectan)

```
                       ┌─────────────┐
                       │   leader    │  (primary: dispatcher)
                       └──────┬──────┘
                              │ lee current.md
              ┌───────────────┼───────────────┐
              ↓               ↓               ↓
        ┌──────────┐    ┌──────────┐    ┌──────────┐
        │ discovery│    │arquitecto│    │ spec_    │
        │          │    │ (si arch │    │ author   │
        │          │    │  impact) │    │ (refina) │
        └────┬─────┘    └────┬─────┘    └────┬─────┘
             │               │               │
             └───── output en disco ──────────┘
                              │
                              ↓ (CLI: spec review humano)
                              │
                        ┌──────────┐
                        │    qa    │
                        └────┬─────┘
                             │ matrix aprobada por humano
                             ↓
                    ┌────────────────┐
                    │ implementer    │  (opcional, features complejos)
                    │  coordina →    │
                    │  ┌──────────┐  │
                    │  │programador│  │
                    │  └────┬─────┘  │
                    │       │        │
                    │  reintenta si  │
                    │  tests fallan  │
                    └───────┬────────┘
                            │ impl_<T>.json
                            ↓
                       ┌──────────┐
                       │ reviewer │
                       └────┬─────┘
                            │ approved:true
                            ↓
                    CLI: approve merge
                    (gate humano)
```

### 7.4 Conexión agente ↔ CLI (el contrato)

Cada interacción sigue un ciclo cerrado:

1. **CLI** escribe `progress/current.md` con un handoff que tiene la estructura:
   ```
   # Current Task: <Fase>
   **Ticket:** <TICKET>
   ## Input
   - Read: <archivo 1>
   - Read: <archivo 2>
   - Run: harness graphify-query "<keywords>"
   ## Output
   - Write to: <archivo de salida>
   - <Schema JSON exacto>
   ## Stop conditions
   - <qué debe existir para que esta fase termine>
   ```
2. **Agente** (lanzado por el runner) lee el handoff, hace su trabajo, escribe los outputs especificados.
3. **CLI** valida que los outputs existen en disco y que el JSON cumple el schema zod (`AGENT_OUTPUT_SCHEMAS` en `src/config/schema.js`).
4. **CLI** ejecuta las validaciones de máquina (Playwright, `qa.test_command`, matrix checks, exit codes) y avanza al siguiente gate.

Si el agente no entrega, el CLI re-prepara el handoff y vuelve a esperar (en modo agent-led, le pide a la sesión que lo relance; en modo CLI-driven, lo spawnea de nuevo).

### 7.5 Reglas de scope (lo que el agente NO puede ver)

- **Tickets bloqueantes:** solo se mira su status en `feature_list.json`. Nunca se lee su discovery, specs, ni archivos. Esto previene que un agente trabaje sobre el ticket equivocado por contexto.
- **Sesiones previas:** cada sesión empieza limpia; el contexto conversacional anterior se ignora. El estado persistido en `progress/` y `feature_list.json` sí es válido y es la memoria del flujo.
- **Archivos no listados:** si no están en `## Input`, no existen para esa tarea. Esto fuerza al CLI a declarar el contexto exacto, y al agente a no inventarlo.
- **Bash limitado:** el leader puede correr `harness graphify-query` y los comandos de la receta `/harness-*` activa. Solo `programador` puede correr tests, comandos del fix, y DDL.

### 7.6 Regenerar los agentes

Si editas `src/scaffold/agentRoles.js` (en el repo del CLI), regenera los archivos del proyecto:

```bash
harness regenerate-agents
```

Esto reescribe (con `force=true`):

- `.harness/agents/prompts/<rol>.md` — prompts completos.
- `.claude/agents/<rol>.md` — wrappers para Claude Code (frontmatter con `tools:`).
- `.opencode/agents/<rol>.md` — wrappers para opencode (frontmatter con `mode:` y `permission:`).
- `.opencode/commands/<harness-*.md` y `.claude/commands/<harness-*.md` — recetas de sesión.

El `assertNoModelField` impide que un wrapper contenga `model:` (sería una violación de la política "el modelo se elige en el runner, no en el proyecto").

### 7.7 Contexto del proyecto

El scaffold crea `docs/conventions.md`, `docs/specs.md` y `docs/verification.md`. Los roles con `## Input` los reciben bajo `## Project docs`; el leader los recibe antes de `## Always do first`. Los documentos tienen contrato de lifecycle en `src/scaffold/docContracts.js`:

- propósito y qué información **no** les corresponde;
- lectores y maintainer default;
- trigger de actualización (`updateWhen`);
- versión de template (`<!-- harness-doc: <path> vN -->`);
- validación de existencia/seed/template viejo en `harness doctor`.

`context_docs` sigue siendo la lista global. Para lecturas por rol:

```json
{
  "project": {
    "context_docs": ["docs/conventions.md"],
    "context_docs_by_role": {
      "leader": ["docs/cli-criteria.md"],
      "qa": ["docs/qa-environment.md"]
    },
    "doc_maintenance": {
      "docs/specs.md": { "maintainer": "spec_author" }
    },
    "doc_contracts": {
      "docs/runbook.md": {
        "purpose": "Runbook operativo",
        "readers": ["leader", "qa"],
        "maintainer": "leader",
        "updateWhen": "cambia el procedimiento operativo"
      }
    }
  }
}
```

Reglas:

- `context_docs` se inyecta en todos los roles; `context_docs_by_role` solo en el rol indicado.
- Los docs con template tienen versión; `doctor` avisa si el template quedó viejo, si sigue siendo el seed o si falta.
- El CLI no reescribe el contenido del proyecto. El maintainer actualiza el doc cuando el trigger aplica y lo declara en `files_modified`.
- `docs/lecciones.md`/`docs/lessons.md` son opcionales; no se exigen ni se inyectan si no existen.
- Un doc proyecto-only se declara en `project.doc_contracts`; así tiene readers/maintainer/trigger y `doctor` lo reporta. `context_docs*` sigue sirviendo para lectura explícita.
- `harness init`, `harness init --retrofit` y `harness setup --apply` descubren `docs/**/*.md` y construyen automáticamente los contratos que falten. El `purpose` sale del primer título del documento, los `readers` de `context_docs_by_role`, y el `maintainer` del único reader o de `leader`. Nunca pisan un contrato existente ni los docs base. `regenerate-agents` aplica los readers/triggers a los prompts.

Los prompts incluyen `## Document routing`: cada tipo de información tiene un documento canónico y no se duplica en otro.

### 7.8 Cómo añadir un rol nuevo

1. Edita `src/scaffold/agentRoles.js` y añade el rol con su prompt.
2. Si necesita nuevos outputs: añade el schema zod en `src/config/schema.js` y el path en `getOutputPath()` de `src/state/progress.js`.
3. Si necesita ejecutarse en un gate: intégralo en `src/commands/approve.js` o donde corresponda.
4. Regenera: `harness regenerate-agents`.
5. Añade la receta de sesión correspondiente en `src/scaffold/sessionCommands.js` y regenera.

---

## 8. Máquina de estados de un feature

Definida en `src/state/featureList.js` (`VALID_TRANSITIONS`):

```
                   ┌──────────────┐
        pending ──→│ discovering  │──→ spec_ready ──→ in_progress ──→ done
                   └──────┬───────┘         │ ↑
                          ↓                 │ │
                        blocked ←───────────┘ │ (unblock)
                                          paused (→ in_progress / blocked)
```

### Transiciones válidas

| De | A | Quién |
|---|---|---|
| `pending` | `discovering` | `start` (al lanzar discovery) |
| `pending` | `spec_ready` | `start` (post-discovery legacy) |
| `pending` | `blocked` | rechazo arquitectural pre-impl |
| `discovering` | `spec_ready` | `start` (post-discovery) |
| `discovering` | `blocked` | rechazo arquitectural |
| `spec_ready` | `in_progress` | `approve docs` |
| `spec_ready` | `blocked` | rechazo arquitectural |
| `in_progress` | `done` | `approve merge` |
| `in_progress` | `paused` | `harness pause` |
| `in_progress` | `blocked` | `harness fail` |
| `paused` | `in_progress` | `harness resume` |
| `paused` | `blocked` | `harness fail` |
| `blocked` | `in_progress` | `harness unblock` |
| `done` | (terminal) | — |

### Reglas duras

- **Un ticket activo a la vez:** `in_progress` o `discovering`. `start`/`run` bloquean otro ticket activo; `transition` a `in_progress` también bloquea si hay otro `discovering`.
- `upsertFeature` **nunca pisa** el `status` local: el CLI respeta el flujo. Solo actualiza metadata que viene de Jira (`jira_status`, `harness_labels`).
- `blockFeature` es **idempotente**: si ya está `blocked` por el mismo bug, no falla.

### `jira_bug_id`

Cuando `fail` registra un fallo, se guarda el `key` del Bug en el feature. Esto:

- Permite reusar el bug en re-runs (no duplica).
- Permite al reviewer y al merge saber qué se cerró.
- Permite a `blockFeature` re-apuntar al nuevo bug si cambia.

---

## 8. Catálogo de comandos CLI

> Los comandos se exponen como `harness <cmd>`. Los marcados con 🎯 son **los que el agente invoca con `/harness-*` en la sesión** (los "_hidden" siguen funcionando desde la terminal).

### Comandos principales

| Comando | Descripción | Notas |
|---|---|---|
| `init` | Bootstrap del proyecto | Acepta `--remote <url>`, `--oss <url>`, `--retrofit` |
| `start <TICKET>` | Discovery + specs | 🎯. Opciones: `--timeout <min>`, `--no-wait`, `--yes`, `--non-interactive`, `--arch`, `--arch-final`, `--child`, `--blocked-action`, `--integrations`, `--planning`, `--proposals` |
| `approve docs` | Gate 1: docs/entorno (sin matriz ni TCs si `qa.post_impl_matrix=true`; legacy: matriz QA + impl) | 🎯. Opciones: `[TICKET]`, `--timeout`, `--no-wait`, `--yes`, `--non-interactive`, `--approve-matrix` (fallback legacy) |
| `approve tests` | Gate 2: matriz/suite/TCs post-impl + validación máquina + review | 🎯. Mismas opciones + `--exempt-tests`, `--exempt-reason`, `--full` (ignora el mapa de impacto), `--accept-not-run "<motivo>"`; en post-impl valida/aprueba matriz y reconcilia TCs antes de ejecutar; `tests_run` se deriva de QA |
| `approve merge` | Gate 3: PR + squash + tag; confirmación por menú OpenCode o `--confirm-merge` | `[TICKET]`, `--target <nombre>`, `--pull-first <y|n>`, `--manual-done`, `--promote-core <y|n>`, `--applies-to <scope>`, `--confirm-merge`, `--resume-closure`, `--accept-off-map`, `--proceed-anyway` |
| `run <TICKET>` | Pipeline start→docs→tests→merge; se detiene en checkpoints humanos | 🎯. `--timeout <min>` + las flags de `start` y `approve merge` |
| `fail [TC]` | Gestionar un TC en Fail | 🎯. Con menú `question` muestra las preguntas; con `--non-interactive` usa flags o `progress/fail_<TC>.draft.json` |
| `promote <path>` | Promover un artefacto con su `.core.md` hermano (o el `.core.md` directo) al core global | `--category component|lesson|guideline|decision`; menú A/E/X por question de OpenCode |
| `core-template` | Generar plantilla `.core.md` | `--category <tipo>`, `--name`, `--output` |
| `list` | Tickets accionables asignados a ti | `--all` para todo el proyecto |
| `status` | Estado del feature activo | `--json` (sobre estable) |
| `sync` | Reconciliar estado local ↔ Jira | — |
| `scan <TICKET>` | Incorporar hijos manuales Jira (label `harness:ready`). No crea el ticket padre: la creación es externa. | — |
| `pause` / `resume` | Pausar / reanudar feature | — |
| `unblock <FEATURE>` | Verificar fix con tests y retomar (o re-bloquear) | — |
| `roast <feedback>` | Inyectar prioridad en el ciclo del agente activo | — |
| `deploy` | Desplegar a producción | `--env prod\|staging`, `--target <nombre>` |
| `rollback <tag>` | Revertir código/contenedor a una versión | `--target <nombre>`, `--restore-confirmed`, `--backup <id>` |
| `regenerate-agents` | Regenera `.harness/`, prompts, `/harness-*` | — |
| `graphify-index` | Indexar proyecto en ChromaDB | `--level <n>` (default 2); `--check`, `--verify`, `--reindex`, `--generation <n>`, `--rollback`, `--purge <n>`, `--prune`, `--all`, `--json`. Lo corren los git hooks |
| `graphify-query <text>` | Consultar ChromaDB por relevancia | — |
| `review-decisions` | Listar decisiones del core con `review_after` vencido | — |
| `migrate` | Migra layout/config/perfil legacy a v2 | `--check`, `--apply`, `--dry-run`, `--only <id>`, `--json`, `--allow-dirty` (sin flags: layout) |
| `doctor [TICKET]` | Diagnóstico de estado/deriva/perfil/graphify/capabilities | `--fix`, `--json`, `--force-prompts` |
| `stash ...` | Recupera stashes auto del CLI sin destruir trabajo | `list`, `show <ref>`, `apply <ref>`, `prune` |
| `base commit <archivos...>` | Integra SOLO esos cambios de proyecto en la rama base (cualquier archivo) | `--message <msg>` |
| `qa-validate [TICKET]` | Valida la matriz de checks | `--check`, `--self-test`, `--probe`, `--plan`, `--json`, `--status`, `--affected`, `--test <name>`, `--full`, `--force` |
| `setup` | Reconfigura/reconcilia drift | `--check`, `--apply`, `--classification <ruta>`, `--non-interactive`, `--allow-dirty` |

### Modo no interactivo (agentes y CI)

Cada decisión tiene una flag explícita y una variable de entorno equivalente (`HARNESS_ARCH`, `HARNESS_APPROVE_MATRIX`, `HARNESS_CONFIRM_MERGE`, …).

La decisión humana se toma en el menú `question` de OpenCode. El CLI recibe la respuesta por flag o variable de entorno y re-ejecuta el comando. El detalle del artefacto no se imprime en el chat: la ficha muestra resumen, ruta y opciones. `--no-wait` significa “no esperar agentes”, no “no preguntar”.
- En modo agente (`HARNESS_NO_SPAWN=1`, `HARNESS_AGENT_RUN=1`, `CLAUDECODE=1`) el CLI no llama a `inquirer`: emite `HARNESS_HUMAN_CHECKPOINT` y sale 3. En terminal real exige `stdin.isTTY` + `stdout.isTTY`. `HARNESS_PROMPT_TIMEOUT_MS` es una red de seguridad (30s–300s, default 120s; `0` no desactiva).

| Flag | Decide | Default seguro |
|---|---|---|
| `--yes` | Acepta defaults seguros fuera de gates (integraciones S, planificación M, traer main) | Nunca aprueba matriz, TCs ni merge |
| `--non-interactive` | No abre prompts; exige flag/env para cada decisión | — |
| `--no-wait` | No espera agentes; prepara instrucciones y sale. No decide gates | En `start` aplica integraciones S y planificación M |
| `--arch <A|R|X>` | Diff arquitectural | Sin default: hay que elegir |
| `--arch-final <A|X>` | Decisión final tras revisar el diff | Sin default |
| `--child <KEY>` | Hijo de épica a trabajar | Sin default |
| `--blocked-action <E|S|I>` | Hijo bloqueado: esperar/saltar/ignorar | Sin default |
| `--integrations <C|S|X>` | Integraciones no configuradas | Sin default; `--yes`/`--no-wait` usan S |
| `--planning <A|M|H>` | Planificación de épica sin hijos | Sin default; `--yes`/`--no-wait` usan M |
| `--proposals <ids>` | Propuestas a crear en modo híbrido | Sin default |
| `--approve-matrix` | Aprobar la QA matrix tras el menú OpenCode (en post-impl: valida/aprueba en Gate 2 y reconcilia TCs); fallback explícito | Sin default |
| `--applies-to <scope>` | Alcance del artefacto al promover al core (`any|object|field|project`); guideline sin flag queda `project` (P-8) | Sin default |
| `--test-command <cmd>` | Override del comando de tests | Sin default: flag > config > `package.json` |
| `--exempt-tests` + `--exempt-reason` | Exención de matriz vacía | Sin default |
| `--pull-first <y|n>` | Traer main antes del merge | `y` |
| `--manual-done` | Tests manuales completados | Sin default: nunca se asume |
| `--confirm-merge` | Confirmar el merge final tras el menú OpenCode; fallback explícito | Sin default: `--yes` no mergea |
| `--accept-off-map` | Aceptar archivos fuera del Mapa de código | Sin default |
| `--proceed-anyway` | Aceptar archivos extra en el squash | Sin default |

`harness run` (CLI) usa `--no-wait` solo en `approve docs`/`approve tests`, pero **no pasa `--approve-matrix` ni `--non-interactive` por su cuenta**: si falta la confirmación de la matriz (o de una matriz cambiada, o del merge), el pipeline se detiene con exit 3. En la receta `/harness-run` el **leader toma el rol del humano**: revisa el artefacto, elige la misma opción que elegiría el humano y re-corre el gate con la flag correspondiente; la única excepción son los tests manuales, que ejecuta y confirma el humano. En modo post-impl (`qa.post_impl_matrix=true`) la matriz y los TCs se validan/aprueban/reconcilian en Gate 2; en legacy se crean en Gate 1.

### Comandos ocultos (funcionan, no se anuncian)

`start`, `approve`, `run`, `fail`, `promote`, `core-template` se marcan `_hidden` para evitar invocación directa desde la sesión. La sesión los invoca vía `/harness-*` que es la receta completa con checkpoints.

---

## 9. Comandos de sesión

- `harness pause [TICKET-ID]` pausa el activo (o el ticket indicado) desde `in_progress` o `discovering` usando la transición oficial. `harness start` con otro ticket en `discovering` lo pausa automáticamente (no editar `feature_list.json` a mano).
- `harness doctor --hook` es el modo para hooks `pre-commit`: solo valida integridad local (JSON/estado/conflictos/doble `in_progress`) sin resolver ticket por proyección local ni consultar Jira/red. El hook instala `harness doctor --hook`.
- `harness mcp list|tools|call|exec` es el broker MCP (ver sección 5).
- `harness approve tests`/`merge` usan sello semántico de contratos: cambiar `core_review.promotion_decision`/timestamps/cycles después de Gate 2 no re-ejecuta tests; cambiar una decisión contractual sí re-evalúa. `harness approve merge` cierra post-merge de forma transaccional: si el bookkeeping falla, restaura el árbol previo (sin staged), guarda journal local en `.harness/closure/<ticket>.json`, devuelve exit ≠ 0 y permite rerun con `--resume-closure`.

Viven en `.opencode/commands/` o `.claude/commands/` (generados por `scaffold` y regenerables con `harness regenerate-agents`).

| Slash command | Equivale a | Checkpoint humano |
|---|---|---|
| `/harness-start <TICKET>` | `harness start` | Spec review |
| `/harness-docs [TICKET]` | `harness approve docs` | En post-impl: implementación + QA matriz/suite post-impl; aprobación de matriz se mueve a Gate 2 (legacy: aprobar QA matrix) |
| `/harness-tests [TICKET]` | `harness approve tests` | Matriz/aprobación/TCs en Gate 2 (post-impl), preflight `testMatch`, review con snapshot `review_input.json`; ver bugs creados |
| `/harness-run <TICKET>` | `/harness-start` + `harness run` | El **leader** actúa como humano en todos los checkpoints (spec review, arch_diff, matriz QA, re-aprobación, merge, versión, preguntas); única excepción: tests manuales los ejecuta y confirma el humano |
| `/harness-fail <TC>` | `harness fail` | TC/evidencia y verificación manual en Jira; si la evidencia ya está en draft, usa `--non-interactive` |
| `/harness-core-template <path>` | `harness core-template` + `harness promote` | Aprobar contenido del `.core.md` |

> Estas recetas viven en `.opencode/commands/` y `.claude/commands/`. Tras actualizar el CLI, corre `harness regenerate-agents` en el proyecto para refrescarlas. El comando reescribe también `.harness/agents/prompts/` y los wrappers de agentes: guarda un único snapshot en `.harness/agents/backup/latest` (se sobrescribe en cada corrida).

**Regla clave:** en las recetas humanas (`/harness-start`, `/harness-docs`, `/harness-tests`, etc.) la sesión NUNCA elige por el humano. Si la receta detecta ambigüedad (hijo de Epic, decisión arquitectural, regression confirmada, review rechazada), **se detiene y pregunta en lenguaje natural**. En `/harness-run` el leader ocupa el rol del humano (revisa y elige entre las mismas opciones existentes) salvo **tests manuales**, que siguen siendo ejecutados y confirmados por el humano.

**Checkpoints del pipeline:** el CLI `harness run` no autoaprueba la matriz QA, no re-aprueba una matriz cambiada y no confirma el merge; devuelve exit 3 como señal de checkpoint. La receta `/harness-run` interpreta ese checkpoint con el leader en rol humano y reanuda con los mismos comandos/flags; para tests manuales se detiene y pide confirmación al humano. No requiere abrir una terminal. Orden único: `docs → implementation → QA matrix/suite post-impl → review → Gate 2 tests → merge`; en post-impl los TCs se reconcilian en Gate 2 al validar/aprobar la matriz.

---

## 10. Flujo 1 — `init`

`harness init` (o `harness init --remote <url>` / `--oss <url>` / `--retrofit`)

### Pasos

1. **Jira credentials** → escribe `mcp.config.json` y lo añade a `.gitignore`.
2. **Ping Jira** (`ping()`). Si falla, sale.
3. **Project key** (ej. `PROJ`).
4. **Graphify global config** (ChromaDB + Ollama, opcional).
5. **Jira excluded statuses** (lista interactiva).
6. **Jira transitions** (wizard que mapea desde un ticket existente o default `null`).
7. **GitHub** (repo + token PAT o SSH).
8. **Modo:**
   - `--remote <url>`: clona el repo (con wizard de auth si falla).
   - `--oss <url>`: clona + corre `scanProject` (retrofit).
   - `--retrofit`: corre `scanProject` en el cwd.
9. **Architecture Epic** (busca `harness:architecture`, la crea si no existe).
10. **Deployment wizard** (opcional, uno o varios targets).
10-bis. **Credenciales/APIs y servidores MCP** (wizards genéricos, opcionales): editar cualquier sección de `mcp.config.json` y agregar/editar/eliminar servidores en `harness.config.json → mcp.servers`.
11. **Save** `harness.config.json`.
12. **Scaffold** (genera `.harness/`, `docs/`, `progress/`, `specs/`, `CHECKPOINTS.md`, `feature_list.json`).
13. **Architecture doc** (desde la Epic si tiene ≥200 chars; si no, entrevista de 6 preguntas).
14. **Environment check** (Node, git, Jira, Playwright, ChromaDB).
15. **Historial** (`harness init completed`).

### Salida esperada

```
✓ Harness initialized successfully!

Next: harness list — to see your tickets
```

### Verificar

```bash
cat harness.config.json      # tiene project, jira, deploy, etc.
cat docs/architecture.md     # arquitectura documentada
ls .harness/agents/prompts/  # discovery.md, spec_author.md, qa.md, …
ls .opencode/commands/       # /harness-*
```

---

## 11. Flujo 2 — `start`

`harness start <TICKET>` → 🎯 `/harness-start <TICKET>`

### Modos de entrada (resume)

Antes de hacer nada, el CLI mira:

1. **Estado local**: `getByJiraId(ticket)` → ¿ya está `spec_ready` o `in_progress`?
2. **Archivos en disco**:
   - Si `progress/discovery_<T>.md` + `.json` existen → **resume post-discovery**.
   - Si solo `.md` → **descubrimiento incompleto** (espera `.json` o lo pide).
   - Si nada → **fresh**.

Esto significa que `harness start <T>` es **idempotente hacia adelante**: re-invocarlo jamás duplica trabajo.

### Pasos del fresh

1. **Carga config** (auto-resuelve raíz del proyecto subiendo directorios hasta encontrar `harness.config.json`).
2. **Crea/usa branch** `<TICKET>` desde `main` (o `master`). Si ya existe, checkout. Si no puede (dirty tree), sale.
3. **Upsert feature** en `feature_list.json` (preserva estado).
4. **Cleanup** de `harness:blocked` stale en Jira.
5. **Valida estructura** del ticket (EARS, hijos, labels).
6. **Context tree** → `progress/context_<T>.md` con la descripción ADF completa (párrafos preservados, sin truncado silencioso).
7. **Si Epic sin hijos** → `runPlanningMode` (pide al agente descomposición).
8. **Si Epic con hijos** → `handleCoordinationMode` (muestra árbol con dependencias, humano elige).
9. **Si tipo regular** → corre `runDiscovery` (prepara handoff en `current.md`).
10. **Inyecta Graphify context** si está habilitado.
11. **Espera archivos** del agente:
    - `progress/discovery_<T>.md` y `progress/discovery_<T>.json` (schema en `DiscoveryOutputSchema`).
12. **Tickets propuestos por discovery**:
    - Cada item de `tickets_to_create` debe traer `create` y `harness_ready`.
    - Si falta la decisión, el CLI se detiene y el leader pregunta con `question`: ¿crear? ¿harness:ready?
    - Las respuestas se guardan en el mismo `discovery.json`; el CLI crea solo `create: true` y agrega `harness:ready` solo si se aprobó.
13. **Maneja impacto arquitectural**:
    - Si `arch_signals` presentes y no hay `arch_diff_<T>.md` → pide al arquitecto el diff.
    - El arquitecto puede proponer un work item en el bloque `harness:arch-work-item` con `create: null` y `harness_ready: null`.
    - Si hay work item pendiente, el CLI se detiene y el leader pregunta con `question`; el leader actualiza el bloque en `arch_diff.md`.
    - Si se aprueba el diff: aplica, commitea (`arch(T): ...`) y registra un comentario. Solo crea el work item si `create: true`; lo vincula a `related_ticket` y `parent_feature`.
    - Si rechaza: bloquea el feature.
14. **Transición Jira** a `In Review`.
15. **Mark discovery done** en `feature_list.json`.
16. **Genera specs** (vía `src/specs/generator.js`):
    - Lee discovery.md + .json + descripción Jira.
    - Produce `specs/<T>/requirements.md`, `design.md`, `tasks.md`.
    - **No inventa**: si falta dato, escribe "Open question: …".
17. **Verificación post-escritura** (lee de disco y falla claro si falta).
18. **Escribe handoff** en `current.md` apuntando a `harness approve docs`.

### Salida esperada

```
✓ Discovery complete for PROJ-54

→ Specs listos en specs/PROJ-54/ — revisa y corre: harness approve docs
```

### Archivos generados

```
specs/PROJ-54/requirements.md
specs/PROJ-54/design.md
specs/PROJ-54/tasks.md
progress/discovery_PROJ-54.md
progress/discovery_PROJ-54.json
progress/context_PROJ-54.md
```

### Discovery output schema

```json
{
  "feature": "PROJ-54",
  "arch_impact": true,
  "arch_signals": ["new_service:auth"],
  "new_integrations_detected": [{ "system": "stripe", "reason": "..." }],
  "tickets_to_create": [{
    "type": "Sub-task",
    "summary": "...",
    "labels": ["harness:dev"],
    "create": null,
    "harness_ready": null
  }],
  "fields": [{ "name": "email", "type": "string", "notes": "único" }],
  "functions": [{ "name": "createUser", "signature": "createUser(input): User" }],
  "contracts": [{ "name": "POST /users", "description": "201 + {id,email}" }],
  "behavior": ["WHEN falta email THE SYSTEM SHALL responder 400"],
  "tasks": [{ "title": "Crear endpoint", "files": ["src/users.js"], "requirements": ["R1"] }]
}
```

`fields`, `functions`, `contracts`, `behavior` y `tasks` son el contrato máquina
del generador de specs. El `.md` es narrativa y no se usa para inferir archivos.

---

## 12. Flujo 3 — `approve docs`

`harness approve docs` (o `harness approve docs <TICKET>`) → 🎯 `/harness-docs [TICKET]`

> Este es el **Gate 1**: specs OK + entorno + implementación lista.
> **`qa.post_impl_matrix` (default `false`):** con `false` se conserva el flujo legacy (matriz/TCs en Gate 1). Con `true`, Gate 1 **no** exige matriz ni crea TCs: la QA matrix/suite se escribe **después** de implementar y se valida/aprueba con reconciliación de TCs en Gate 2 (`docs → implementation → QA matrix/suite post-impl → review → Gate 2 tests → merge`).

### Pasos

1. **Auto-checkout** a la branch del ticket. Si dirty, sale.
2. **`checkDocsGate`** (verifica specs en disco).
3. **Detección de nuevas integraciones** (chromaDB).
4. **Solo flujo legacy (`post_impl_matrix=false`) — QA matrix** (si no existe → handoff al agente qa; espera `progress/qa_matrix_<T>.json`; el CLI genera el `.md`).
5. **Solo flujo legacy — Validar y aprobar la matriz**: `validateQaMatrix` exige `artifact`/`covers` explícitos, cobertura completa de `R{n}` y consolidación por `artifact`; luego muestra un resumen (tests, checks, TCs) y la ruta de `qa_matrix.md` → menú humano. El detalle no se imprime. Sin decisión, el comando se detiene antes de tocar Jira y el líder pregunta con `question`; re-corre con `--approve-matrix`.
6. **Solo flujo legacy — Reconciliar TCs** (solo después de la aprobación): crear faltantes, actualizar los que cambiaron y retirar huérfanos gestionados (deslinkear + label `harness:retired`, sin borrar el issue). Anotar `qa_matrix.json` con `jira_test_case_id`. En modo post-impl todo esto ocurre en Gate 2 antes de ejecutar checks.
7. **Transición de estado**: `pending` → `spec_ready` → `in_progress`.
8. **Jira**: transición `in_progress`.
9. **Append history**.
10. **Handoff al programador** (`current.md` con specs/discovery/architecture; en modo post-impl sin matriz ni `tests_run` obligatorio; `impl_<T>.json` por escribir).
11. **Espera** `progress/impl_<T>.json` del programador. En modo post-impl el siguiente paso es QA post-impl (matriz/suite) y luego Gate 2.

### QA matrix schema

```json
{
  "feature": "PROJ-54",
  "automated_tests": [
    { "name": "AT-CheckoutContract", "artifact": "POST /api/checkout",
      "covers": ["R1.1", "R1.2"], "ui": false, "description": "...", "steps": "...",
      "expected": "...", "granularity": ["unit"],
      "checks": ["npm test -- --grep 'X'", "curl -sf http://localhost:3000/health"] }
  ],
  "manual_tests": [
    { "name": "MT-UX", "artifact": "checkout UI", "covers": ["R2.1"],
      "description": "...", "steps": "...", "expected": "...", "granularity": ["e2e"] }
  ],
  "n8n_workflows": []
}
```

- `artifact` agrupa por archivo/endpoint/flujo y es obligatorio en tests automatizados. `covers` declara los R que valida el test y también es obligatorio; el texto libre ya no sustituye la trazabilidad. Gate 1 exige que todo R esté cubierto.
- `ui: true` marca un test automatizado de UI: QA debe entregar la suite Playwright antes de Gate 1.
- `check`/`checks` = comandos de shell que Gate 2 ejecuta. **Exit ≠ 0 = fail.** Varios `checks` dentro de un test siguen siendo un solo TC. Vacío = test solo manual (el humano lo verifica en Jira).
- Máximo 3 tests automatizados por `artifact`; si hay más, consolida asserts en `checks`.
- `n8n_workflows` solo se usa si la integración está habilitada.

### Salida esperada

```
✓ Gate 1 aprobado
→ Impl lista — corre: harness approve tests
```

### Checkpoint humano

La aprobación de la matriz es obligatoria. El CLI te muestra un resumen (tests, checks, TCs) y la ruta de `qa_matrix.md`; el detalle de los `check` vive en el artefacto y no se imprime en el chat. Si dices "no", sales sin mover estado. Gate 1 corre el preflight estático de `expected`/`cleanup` antes de pedir la aprobación: un contrato inválido no llega a implementación.

`checkDocsGate` valida además la forma de los specs: `requirements.md` con al menos un bloque `R{n}` y un requisito real; `design.md` sin archivos “no tocar”/fuera de alcance; `tasks.md` con tasks y traza `R{n}`.

---

## 13. Flujo 4 — `approve tests`

`harness approve tests` (o `<TICKET>`) → 🎯 `/harness-tests [TICKET]`

> **Gate 2**: matriz/suite/TCs post-impl + validación máquina en verde + review cerrada.
> En modo `qa.post_impl_matrix=true` la matriz se valida aquí (criterio §4.5): `covers` obligatorio hacia R existente, prohibido regex/grep sobre tokens/comentarios/código, `static` solo contratos reales, umbrales con `source`+`measured_at`, `live-db` con probe/plan de schema.

### Pasos

1. **Auto-checkout** a la branch.
2. **Modo post-impl sin `qa_matrix.json`:** escribe el handoff `QA Matrix (post-implementation)` en `progress/current.md` (impl/specs/discovery/entorno + §4.5), sale 2 y espera al agente QA. Si falta `impl.json`, pide implementación.
3. **Validar/aprobar matriz + reconciliar TCs:** en modo post-impl valida la matriz antes de tocar Jira; si cambió o no hay aprobación, muestra resumen y re-aprueba con `--approve-matrix`. Los TCs se crean/actualizan/retiran en Gate 2 antes de ejecutar checks (`jira_test_case_id` en `qa_matrix.json`).
4. **`checkTestsGate`** (impl_<T>.json existe + status; en modo post-impl `tests_run` se deriva de la evidencia QA y un `impl.tests_run` legacy se acepta con warning).
5. **Preflight Playwright/testMatch (CLI-3/P-4):** si la matriz tiene suite UI, valida `playwright.config.ts` con `validatePlaywrightTestMatch` (`progress/<ticket>/playwright/**/*.spec.ts` o glob general `progress/*/playwright/**/*.spec.ts`). QA es dueño de la config; Gate 2 no genera scaffolds TODO.
6. **Review + snapshot `review_input.json` (CLI-2):** el CLI genera el snapshot en el handoff QA→reviewer antes del reviewer; si falta review o está viejo, sale 2 y espera `progress/review_<T>.json`.
7. **Loop de retry** (`gates/retryLoop.js`, máx 5 intentos) que ejecuta en paralelo:
   - **Playwright** (`runPlaywrightTests`) si `progress/playwright_<T>/` existe.
   - **n8n workflows** (`testWorkflow`) si hay `integrations.n8n.workflows`.
   - **`qa.test_command`** (`runShellCommand`).
   - **Matrix checks** (`runMatrixChecks`) por cada test con `check`/`checks`; se ejecutan todos y el test pasa solo si todos salen 0.
8. **Marcado de TCs automáticos** que pasaron en Jira (con evidencia, aunque otros fallen).
9. **Cruce impl↔matrix:** detecta `tests_run` legacy fuera de la matriz (aviso, no bloqueo).
10. **Append history**, `updateCheckpoints('tests')`, sello de Gate 2 y `gates.review` aprobado.

**Revisión de matriz:** si `qa_matrix.json` o la suite Playwright cambiaron desde la última aprobación, Gate 2 muestra el diff de TCs (`create/update/retire`); el líder pregunta con `question` y re-corre con `--approve-matrix` antes de reanudar. Después reconcilia antes de validar `impl.json` y ejecutar checks: un test nuevo crea TC, uno modificado actualiza summary/steps/expected, uno retirado se deslinkea y se etiqueta `harness:retired`. Gate 3 exige que el hash de la matriz coincida con el aprobado en Gate 2.

`checkTestsGate` valida que el 100% de `automated_tests` tenga `check`/`checks` no vacío y no sea placeholder/no-op (`true`, `exit 0`, `|| true`, `TODO`, `...`). También exige que cada test trace al menos un R y que todos los requisitos de `specs/requirements.md` estén cubiertos por algún `covers`; en flujo post-impl la validación §4.5 se aplica en Gate 2.

### Salida esperada

```
✓ Gate 2 aprobado
→ Review listo — corre: harness approve merge
```

### Si MAX_REACHED (5 intentos)

El CLI:

1. Bloquea el ticket en Jira (`harness:blocked`).
2. Crea un **Bug** con stack trace + labels `harness:ready`, `harness:dev`.
3. Linkea el Bug al ticket con `relates to`.
4. Comenta el ticket con referencia al Bug.
5. Sale con código 1.

Tú decides: ajustar el código, cerrar el Bug si es inválido, o pedir un intento dirigido.

### Si `updateCheckpoints` no actualiza fechas

Si tu `CHECKPOINTS.md` no tiene el formato exacto `| <Gate> | harness approve <gate> | YYYY-MM-DD | user |`, no actualizará. Verifica manualmente.

### Defectos con dueño y validación de instrumentos

Antes de implementar, corré `harness qa-validate <ticket>`: si no existe
`impl.json`, todo check que falle se clasifica como `instrument_suspect`
(instrumento/entorno), no como producto. Gate 2 reutiliza esa clasificación y
trata esos comandos como `check_defect`.

Cada defecto se registra en `progress/<ticket>/defects.json` con:

```text
kind: check_defect | instrument_suspect | artifact_invalid | environment_blocked | not_run | product_failed
owner: qa | implementer | human | <rol>
command/artifact, evidence, next_action
```

Reglas:

- `check_defect`/`instrument_suspect` → QA corrige la matriz.
- `product_failed` → implementer corrige el código.
- `artifact_invalid` → el rol que produjo el artefacto corrige el schema.
- `environment_blocked`/`not_run` → humano/entorno.
- El CLI no lanza un agente de producto para un defecto de instrumento.
- `harness doctor` muestra los defectos abiertos; no los resuelve solo.

Taxonomía de review:

- `severity`: `blocking|risk` (compatibilidad y gate).
- `object`: `product|process|contract|tooling`.
- `impact`: `blocks_verdict|conditions_interpretation|informational`.
- Los límites del propio reviewer van en `limitations[]`, no en `findings[]`.
- `open_questions[]` usa `impact` y `owner`; no se mezcla con findings.
- Reuso/refactor es review-only: `impl.reused` faltante no bloquea por sí solo; solo un defecto funcional demostrable.

---

## 14. Flujo 5 — `approve merge`

`harness approve merge` (o `<TICKET>`) → 🎯 (sin receta, checkpoint explícito)

> **Gate 3**: PR + squash + tag.

### Pasos

**Antes de la lista:** si `qa_matrix.json` no coincide con el hash aprobado en Gate 2, bloquea y pide re-correr `harness approve tests` (menú humano; `--approve-matrix` solo tras el sí explícito). Gate 3 no re-ejecuta tests ni reconcilia TCs por su cuenta. La validación solo cuenta los TCs de la matriz; un test sin TC bloquea y los links históricos fuera de la matriz se advierten pero no bloquean. El cierre no declara mergeada una branch por `git branch --merged`: exige un PR mergeado o un commit de la base que mencione el ticket y haya cambiado al menos un entregable (no solo `progress/`).

**Preflight de cierre:** antes de mergear se verifica que el workspace pueda volver a la rama base (tooling protegido/untracked que la base trackea) y que `feature_list.json`/`package.json` sean legibles. Si falla, el merge **no se inicia**. Tras el merge, el estado queda en `progress/<TICKET>/merge_state.json` (`merged`, `tag`, `release_skipped`, `done`, `bookkeeping`, `closure_pending`). Si el cierre queda pendiente, el comando sale con código 1; `harness approve merge <TICKET> --resume-closure` completa tag/Done/bookkeeping sin repetir el squash.

1. **Verifica** que el feature NO está `paused`.
2. **`checkMergeGate`**: todos los TCs automáticos en Pass, todos los manuales marcados.
3. **Muestra diff** (primeros 3000 chars).
4. **Muestra resumen de tests** (passed/failed/skipped).
5. **Muestra findings del reviewer**.
6. **Transición Jira** a QA status.
7. **Confirma manuales** (`inquirer confirm`: "Have you completed all manual TCs?").
   - Si no → sale.
   - Si alguno falló → sugiere `harness fail`.
8. **Confirma merge** (`inquirer confirm`).
9. **Si hay GitHub** (PAT + repo):
   - Auto-commit (excluye `.env` secretos, `.env.local` e `index-queue.json`; las plantillas `.env.example/.sample/.template` sí se commitean).
   - Push de la branch a `origin` (recupera si el PR ya estaba mergeado).
   - Crea PR (recupera PR existente si lo hay).
   - **Squash merge** (recupera si ya está mergeado).
   - Checkout a `main`, pull, delete local branch.
   - **Tag de versión** (si hay fuente de versión): lee `discovery.json.release` y, si existe, `review.json.release`; aplica bump/tag. Sin decisión, no hay release. Es idempotente y no publica tags por debajo del último release.
10. **Si no hay GitHub**: fallback a `git merge` local.
11. **Activa workflows n8n** permanentemente.
12. **Transición Jira** a `Done`.
13. **Transición local** a `done`.
14. **Historial + checkpoint**.

### Salida esperada

```
✓ Gate 3 aprobado
✓ PROJ-54 is Done! 🎉
```

### Cuidado con el auto-commit

El CLI hace commit solo si hay cambios. Excluye explícitamente:

- `.env`, `.env.local` y variantes secretas (`.env.production`, etc.)
- `index-queue\.json$` (ruido local)

Las plantillas `.env.example`, `.env.sample` y `.env.template` **sí** se commitean.
El mensaje es `feat(<TICKET>): <summary>`. Si falla el commit, sale sin marcar Done.

### Política de release

La decisión de tag no es automática por “hay un PR”. Se resuelve al cerrar:

La decisión de release no se toma en el merge:

- `discovery.json.release.bump` (`none|patch|minor|major`) es la decisión inicial del ticket.
- `review.json.release` puede corregirla con `reason`; tiene precedencia.
- Si no hay decisión, no hay release (`release_skipped`).
- El CLI valida, ejecuta el bump y crea el tag.
- Para corregir solo la decisión, actualiza discovery/review y re-corre `harness approve merge`; si el cierre ya estaba completo sin tag, usa `harness approve merge <TICKET> --resume-closure`. No hace falta rehacer discovery, specs, tests ni review.
- No hay labels, `--release`, `--no-release` ni `--bump`.

---

## 15. Flujo 6 — `fail`

`harness fail [TC]` → 🎯 `/harness-fail <TC>`

> Gestionar un TC en Fail hasta cerrar.

### Modos de entrada

`decideFailEntry({ recordExists, tcPass })`:

| Registro | TC en Jira | Modo |
|---|---|---|
| No | No (Fail) | `fresh` — primer registro |
| No | Sí (Pass/Done) | `fresh-regresion` — confirma con humano o `proceed:true` en draft |
| Sí | No | `continue-open` — sigue el bug existente |
| Sí | Sí | `validate-only` — solo validar (no crea bug, no bloquea) |

### Menú OpenCode vs flags/draft

- **Menú de OpenCode**: el líder pregunta TC/evidencia con `question`; con la respuesta escribe el draft o pasa las flags.
- **Sin pregunta previa**: el CLI no inventa; exige TC/evidencia explícitos.
- **Flags/draft (agente o CI)**: lee flags o `progress/fail_<TC>.draft.json`:
  ```json
  { "reason": "obligatorio", "actual": "opcional", "environment": "opcional",
    "proceed": true }
  ```
  Si no existe y el registro tampoco, aborta con mensaje accionable.

### Pasos

1. **Resuelve TC + padre**: si no das TC, el líder pregunta con `question` cuál de los linkeados usar; el comando exige TC explícito.
2. **Auto-checkout** a la branch del padre.
3. **Verifica TC en Jira** (404 si fue borrado → aborta claro).
4. **Modo de entrada** (decide flujo).
5. **Marca Fail en Jira** (best-effort: si tu workflow no tiene transición a Fail, sigue con Bug + comentario + registro).
6. **Resuelve Bug** (jerarquía):
   1. Bug bloqueante activo del padre (reutiliza).
   2. Bugs abiertos linkeados a este TC.
   3. Bug del registro (si abierto → reutiliza; si resuelto → recurrencia = nuevo).
   4. Si nada y modo ≠ `validate-only` → crea.
7. **Escribe registro** `progress/fail_<TC>.md` con cabecera `Padre / Bug / Motivo / Actual / Entorno`.
8. **Bloquea el feature** (idempotente, re-apunta si cambia el bug).
9. **Handoff** al programador (`current.md` con bugKey + criterios de listo).
10. **Espera el fix** (con heartbeat, timeout 30min):
    - **Manual + auto-detect**: `waitForRepoChange` por fingerprint del `git status`.
    - **Auto-fase rápida (sin menú interactivo con `--non-interactive`, sin worker)**: persiste baseline, valida con máquina + Jira directo.
11. **Validación máquina** (3 checks: Playwright, `qa.test_command`, matrix checks).
12. **Si TC manual**: `finishManual` (sin espera de Pass en Jira, devuelve al humano para verificar en pgAdmin/etc.).
13. **Si TC automático**:
    - Espera que `bugKey` Done o `tcId` Pass en Jira.
    - **Hasta 3 rondas** de: máquina → reviewer → (si rechaza) programador.
    - Marca TC en Jira con `markTcValidated` cuando valida.
14. **Cierre del loop**: instrucciones para `harness unblock <padre>` → `harness approve merge`.

### Cierre

```bash
harness unblock PROJ-54   # status: blocked → in_progress
harness approve merge     # Gate 3
```

### Búsqueda de bug

`resolveBugReuse` decide:

- `action: 'reuse'` → bug sigue abierto, no duplicar.
- `action: 'deleted'` → bug borrado, crear nuevo (verifica que nada lo trackee).
- `action: 'recurrence'` → bug cerrado pero TC en Fail, es recurrencia → crear nuevo.
- `action: 'skip'` (en `validate-only`) → no crear.

---

## 16. Flujo 7 — `run`

`harness run <TICKET>` → 🎯 `/harness-run <TICKET>`

> Pipeline continuo. Encadena `start` → `approve docs` → `approve tests` → `approve merge` con **12 etapas máximo** (corta-guardas).

### Cómo funciona

Es un loop que, en cada vuelta, mira qué falta:

| Falta | Ejecuta | Espera |
|---|---|---|
| `progress/discovery_<T>.{md,json}` | `start` (fresh o resume) | agente discovery |
| `specs/<T>/{requirements,design,tasks}.md` | `start` (resume post-discovery) | agente spec_author |
| `progress/qa_matrix_<T>.json` | `approve docs` (primer paso) | agente qa; el `.md` lo renderiza el CLI |
| `progress/impl_<T>.json` | `approve docs` (tras aprobar matrix) | agente programador |
| `progress/review_<T>.json` | `approve tests` (con `--no-wait`) | agente reviewer |
| Nada | `approve merge` | confirmación humana |

`approve docs` y `approve tests` se invocan con `--no-wait` para que run orqueste las esperas; **no** reciben `--approve-matrix` ni `--non-interactive` automáticamente. Si falta la confirmación de la matriz o de una matriz cambiada, `run` CLI se detiene con exit 3; en `/harness-run` el leader revisa el artefacto y reanuda con la opción/flag que corresponda como humano. Los TCs se crean recién en Gate 1. El merge **no** lleva `--no-wait`: conserva sus confirmaciones (en `/harness-run` las decide el leader; `--manual-done` solo tras confirmación humana de manuales). El propio `run` gestiona las esperas entre etapas con `waitForAgentFilesLoop`.

`harness run` **no** incluye el checkpoint de spec review (no se detiene a que el humano lea los specs). En `/harness-run` el leader hace esa revisión de specs en el paso 1 antes de `harness run`. En modo humano, para conservar el checkpoint corre primero `/harness-start` y luego `harness run`: como discovery y specs ya existen, el pipeline empieza en `approve docs`.

### Etapas y por qué 12

Cada transición de estado + espera de agente = 1 etapa. Si en 12 vueltas no llega a `done`, se rinde con mensaje accionable. Esto evita loops infinitos por un agente stuck.

### Salida esperada

```
── harness run PROJ-54 (pipeline continuo) ──────

[stage 1] start → discovery
[stage 2] start → specs
[stage 3] approve docs → qa
[stage 4] approve docs → impl
[stage 5] approve tests → review
[stage 6] approve merge
✓ PROJ-54 is Done! 🎉
```

### Cuándo usar `run` vs los gates manuales

- **Usa `run`** cuando tienes los agentes ya spawneados (modo `agents.runner` configurado) y quieres ir de un ticket a `done` sin pausas.
- **Usa los gates manuales** (`start` / `approve docs` / `approve tests` / `approve merge`) cuando quieres checkpoints explícitos entre fases (recomendado para features grandes o con cambios arquitecturales).

---

## 17. Flujo 8 — Promoción al core global

`harness core-template` + `harness promote <path>` → 🎯 `/harness-core-template`

### Categorías

- `component` — un módulo / servicio / librería reutilizable.
- `lesson` — aprendizaje concreto con contexto + regla generalizable.
- `guideline` — cómo hacer algo en el proyecto.
- `decision` — decisión arquitectural (DA-NNN) con `review_after`.

### `core-template`

Genera `.core.md` con las secciones requeridas según categoría:

```bash
harness core-template --category decision --name auth-strategy --output .core.md
```

Luego el agente (o tú, fuera de sesión) rellena cada sección. **No debe haber headers vacíos.**

### `promote`

Contrato: el **artefacto** es el entregable; su `.core.md` hermano es la metadata. Se acepta también pasar el `.core.md` directamente.

```bash
harness promote auth.md --category decision          # busca auth.core.md
harness promote auth.core.md --category decision     # alias directo
```

Valida por ejecución:

- Cada sección con contenido real (no vacía, no placeholder).
- Categoría correcta.
- Si pasa: muestra un resumen del `.core.md` (secciones y ruta) y el líder presenta `[A] aprobar · [E] editar · [X] cancelar` con question de OpenCode. Con el sí se re-corre `harness promote ... --non-interactive --approve`; no exige abrir una terminal.
- Al aprobar: copia a `~/.harness_core/<category>/` con timestamp y nombre.
- Indexa en Graphify.
- Si es `decision`, agenda review según `review_after` (consultable con `harness review-decisions`).

### Cuándo promover

R18.13: el CLI te avisa al cerrar `approve tests` si el programador dejó un `.core.md` nuevo. Con tu sí, ejecuta `/harness-core-template`. Con tu no, registra la decisión y no vuelve a preguntar por ese ticket.

---

## 18. Deploy, rollback y adapters

### `harness deploy`

```bash
harness deploy --env prod              # primer target con adapter != n8n
harness deploy --env staging --target prod-2
harness deploy --env prod --dry-run    # preflight real, sin desplegar
```

`--dry-run` no es una simulación cosmética: imprime todos los campos del target
y valida en **solo lectura** lo que rompe el deploy real. Devuelve exit ≠ 0 si
algo falla (sirve en CI).

Los targets viven en `harness.config.local.json` por defecto (host, usuario y
path son de máquina). `harness deploy-config --add --shared` los publica en
`harness.config.json`; la passphrase/password SSH siempre va a
`mcp.config.json`.

| Check | Qué valida |
|---|---|
| `config` | campos requeridos del adapter (`host`, `user`, `path`) y coherencia de `env` |
| `ssh_key` | la llave privada existe y es archivo (no directorio) |
| `github` | token + repo vía API, distinguiendo **401** (token vencido), **403** (permisos/rate limit) y **404** (repo invisible) |
| `ssh` | handshake real contra el VPS, con passphrase/password de `mcp.config.json` |
| `path` / `git` | ruta y repo git en el servidor (si no existe, avisa que el deploy haría clone) |
| `vps → github` | `git ls-remote` desde el VPS: detecta el repo privado sin acceso **antes** de tocar nada |
| `docker` / `compose` | `docker compose` disponible y compose file presente |
| `disco` | espacio libre en la ruta del target |
| `health` | HTTP actual de `health_url` (aviso, no bloquea) |

`--offline` omite los checks de red (SSH, GitHub, health) y lo marca como aviso:
solo valida lo local.

Acciones por adapter:

| Adapter | Acción |
|---|---|
| `root` | SSH + `docker compose -f <compose_file> up -d` |
| `panel` | SSH + upload vía panel (CloudPanel) |
| `restricted` | SFTP/FTP a hosting compartido |
| `n8n` | Activa workflows vía MCP n8n |
| `gcp` | `gcloud run deploy` |
| `aws` | `aws ecs update-service` o SSH + deploy |
| `azure` | `az webapp deploy` |

### `harness rollback <tag>`

Revierte el **código/contenedor** a la versión tagueada. No revierte migraciones
ni restaura datos: eso es responsabilidad del operador o del runbook del proyecto.
El tag debe existir en `origin` (lo crea `approve merge`).

Si un target declara `requires_data_restore: true`, el comando bloquea hasta que
confirmes explícitamente que los datos ya fueron restaurados:

```bash
harness rollback v1.2.3
harness rollback v1.2.3 --target prod-2
harness rollback v1.2.3 --restore-confirmed
harness rollback v1.2.3 --backup bkp-2026-11-15
```

### `harness stash`

El CLI guarda el árbol sucio (`harness-auto-stash`) antes de cambiar de rama y
lo restaura solo al volver a la rama de **ticket**. Los stashes creados sobre la
rama base quedaban huérfanos: trabajo invisible. Este comando los expone y los
devuelve sin destruir nada.

```bash
harness stash                          # lista refs, fecha y rama de origen
harness stash show 'stash@{1}'         # archivos + patch completo
harness stash apply 'stash@{1}' --dry-run
harness stash apply 'stash@{1}'        # apply no borra; el stash se conserva
harness stash prune --dry-run          # muestra qué stashes redundantes borraría
harness stash prune                    # borra solo redundantes (contenido en HEAD o duplicados)
```

`prune` **nunca aplica, reemplaza ni borra archivos del working tree**. Si el árbol está sucio o el stash contiene untracked, lo conserva. `doctor --fix` y el cierre de `approve merge` ejecutan la limpieza segura cuando el árbol está limpio.

### `harness base commit`

Integra en la rama base un conjunto **explícito** de cambios de proyecto —cualquier archivo: `harness.config.json`, `docker-compose.yml`, docs, dependencias, código compartido— antes de crear/reanudar la rama de un ticket. No hay nombres de archivo exentos ni auto-commit del resto del árbol sucio.

```bash
harness base commit harness.config.json --message "chore(project): config MCP"
harness base commit package.json yarn.lock
```

- Debe correrse en la rama base configurada (`project.base_branch`). Si el cambio pertenece al ticket, se declara en su contrato/impl y se revisa en su rama.
- Rechaza tooling generado, archivos excluidos/secretos y rutas fuera de la frontera source/no-source.
- En `approve merge`, un archivo del PR fuera de scope mantiene el aviso (ya no atado a config): la salida indica si pertenece al ticket (declararlo y re-revisar), a proyecto/base (integrarlo con `harness base`) o a otro ticket (sacarlo).

### `qa-validate --self-test`

Además de `--check` (preflight estático sin ejecutar comandos), `--self-test` corre el preflight estático y luego los checks/probes read-only (omite mutantes) y deja evidencia no certificable en `execution.jsonl`. No es aceptación. Los defectos de instrumento se declaran con `exit 79` o JSON `{"harness":"check_defect","error":"..."}` (owner QA), separados de `exit 78`/`not_run` (precondición real).

### Configuración típica

```json
"deploy": {
  "targets": [
    {
      "name": "prod",
      "adapter": "root",
      "host": "1.2.3.4",
      "user": "deploy",
      "path": "/srv/app",
      "compose_file": "docker-compose.yml",
      "health_url": "https://app.example.com/health"
    }
  ]
}
```

---

## 19. Graphify (ChromaDB + Ollama)

### Qué hace

- Indexa el proyecto en ChromaDB al hacer `git commit` (hook instalado por `init`).
- En `harness start`, **inyecta contexto relevante en `current.md`** según el summary del ticket (búsqueda semántica con Ollama embeddings).
- En `harness graphify-query <text>`: consulta los componentes más relevantes.

### Setup

1. Levanta ChromaDB: `docker run -p 8000:8000 chromadb/chroma` o binario nativo.
2. Levanta Ollama: `ollama serve` y `ollama pull nomic-embed-text`.
3. En `init`, acepta los defaults o personaliza las URLs.

### Uso

```bash
harness graphify-index --level 2       # incremental: solo archivos nuevos/modificados
harness graphify-query "auth flow"     # top-K componentes
harness graphify-query "auth flow" --json
```

### Estados y falsos negativos

`harness status` no usa un heartbeat aislado: prueba Chroma, Ollama, el modelo de
embeddings y la colección del proyecto.

| Estado | Significado |
|---|---|
| `ready` | consulta ejecutable y con resultados |
| `empty` | consulta ejecutada, cero resultados |
| `partial` | resultados, pero algún nivel falló |
| `degraded` | Chroma responde, pero falta Ollama/modelo/colección |
| `unavailable` | Chroma no responde |
| `disabled` | `graphify.enabled=false`; no se consulta |
| `not_indexed` | la colección existe pero está vacía |

Reglas:

- Un error de consulta **no** se reporta como “no hay contexto”.
- `graphify_context.md` incluye el estado (`READY`, `EMPTY`, `DEGRADED`,
  `UNAVAILABLE`) y `graphify_context.status.json` guarda intentos y errores.
- Los errores transitorios (timeout/connection) se reintentan con backoff; una
  colección o modelo faltante no se reintenta: requiere indexar/configurar.
- `graphify-query` sale con 1 si la consulta no se pudo ejecutar; `empty` sale 0.
- Graphify sigue siendo best-effort: el flujo continúa, pero el agente sabe si
  el contexto es “vacío” o “no verificable”.

### Presupuesto de contexto

El contexto inline no se recorta por ítem. Se aplica un presupuesto de pack y
lo que no entra completo se difiere a un archivo legible por `Read`:

```json
"graphify": {
  "enabled": true,
  "context": {
    "context_window_tokens": 250000,
    "max_context_fraction": 0.15,
    "max_items": 12,
    "order": [2, 3, 4],
    "defer_dir": ".harness/graphify"
  }
}
```

- `max_context_fraction`: 15 %–20 % de la ventana. Default 15 %.
- Si no se conoce la ventana, se asume **250 000 tokens**: 15 % = 37 500
  tokens / 150 000 chars.
- `max_tokens`/`max_chars` pueden sobrescribir el cálculo.
- Un ítem lógico completo (decisión, componente, patrón, lección) entra inline
  o se difiere **completo**; nunca se corta.
- Los diferidos se escriben en `.harness/graphify/<ticket>/level-<n>/` y
  `graphify_context.md` lista el path. roles sin shell los leen con `Read`.
- `graphify_context.status.json` guarda `budget`, `included`, `deferred`,
  `totals` y `errors`.

### Hook de git

`init` instala `post-commit` y `post-merge` que ejecutan `harness graphify-index --level 2 --background`. El CLI hace `spawn detached`, así que no depende de que el shell soporte `&` (cmd, PowerShell, sh) y el commit no espera a Chroma/Ollama. El índice es incremental: `.harness/graphify-index.json` guarda el hash de cada archivo y solo se re-embeben los nuevos/modificados; los borrados se purgan. Un lock `.harness/graphify-index.lock` evita indexaciones concurrentes. Si quieres saltarlo: `git commit --no-verify`.

---

## 20. Integraciones

### n8n

Configurar:

```json
"integrations": {
  "n8n": { "enabled": true, "workflows": ["wf_123", "wf_456"] }
}
```

- En `approve tests`: ejecuta cada workflow y compara `expected` vs `actual`. Sin ejecución nueva en 60s (manual/schedule) → no bloquea, avisa.
- En `approve merge`: activa workflows permanentemente en prod.

### GitHub

PAT (en `mcp.config.json`) o SSH key path. El adapter usa `@octokit/rest`:

- `createPR`, `mergePR` (squash), `createTag`, `getLatestCommitSha`, `findPRByHead`, `findMergedPR`, `tagExists`.
- Si el push falla: busca PR mergeado antes de morir (rerun con bookkeeping incompleto).
- `project.merge_policy` controla el cierre: `pr` exige GitHub y nunca cae a merge local; `local` no abre PR; ausente mantiene el comportamiento histórico con aviso.

### Arquitectura

- `architecture_epic_id` (en `jira.*`) → Epic padre de las Dev Tasks de impacto.
- `arch_diff_<T>.md` → racional del cambio arquitectural (no es un parche).
- El arquitecto edita `docs/architecture.md` directamente en la branch del ticket; el CLI valida el cambio real, lo commitea y registra el comentario/work item.

### Nuevas integraciones (auto-detección)

`integrations/detector.js` corre después de discovery y en cada gate. Si el discovery (o `qa_matrix`) menciona un sistema no configurado (ej. "stripe", "supabase"), el CLI te avisa con un wizard para configurarlo. Si lo rechazas (`X`), el flujo se cancela hasta que actualices el ticket en Jira.

### Retrofits (`--oss` / `--retrofit`)

`retrofit/scanner.js` analiza el repo y propone la configuración mínima:

- Detecta stack (Node/Python/Go/etc.).
- Sugiere `qa.test_command` correcto.
- Sugiere scopes Jira según nombres de carpetas.
- Sugiere adapters de deploy según la presencia de `Dockerfile`, `docker-compose.yml`, etc.

---

## 22. Mecanismo de spawn de agentes

Esta sección explica **cómo** el CLI lanza a los agentes (la parte mecánica). Para entender **qué** hace cada agente, ver [sección 7](#7-los-7-agentes-y-cómo-se-conectan).

### El switch `agents.runner`

En `harness.config.json`:

```json
"agents": { "runner": "opencode" }   // "opencode" | "claude" | ""
```

| Valor | Comportamiento |
|---|---|
| `""` (default) | El CLI **NO** spawnea. Espera a un agente externo (TUI abierto en otra terminal, o un humano siguiendo las recetas). |
| `"opencode"` | Spawnea `opencode run <prompt>` no-interactivo. |
| `"claude"` | Spawnea `claude -p <prompt> --output-format text` no-interactivo. |

`resolveAgentRunner()` decide el modo. Si el valor es inválido (typo), el CLI avisa y sigue a espera externa — no aborta el gate.

### Detección de sesión anidada

`detectAgentSession(env)` evita el spawn recursivo (el CLI no debe lanzarse a sí mismo):

| Variable | Significado |
|---|---|
| `HARNESS_AGENT_RUN=1` | Lo inyecta el CLI en subprocesos que spawnea → **no spawnea** (es hijo propio). |
| `CLAUDECODE=1` | Lo pone Claude Code → **no spawnea**, espera archivos. |
| `HARNESS_NO_SPAWN=1` | Opt-out explícito → **no spawnea** (modo agent-led de opencode, que no publica marcador oficial). |

**No se inventa ningún marcador para opencode** (no documenta uno oficial). Si usas opencode-led, exporta `HARNESS_NO_SPAWN=1`.

### argv exactos (sin shell quoting)

```js
// opencode
opencode run "<prompt>"

// claude
claude -p "<prompt>" --output-format text
```

`spawn()` se llama con `shell: false` (argv literal). El prompt puede contener comillas, paths con espacios, caracteres especiales — se pasa tal cual, sin riesgo de inyección o parsing.

### Punto de cableado: `maybeSpawnAgent`

Llamado por `start`, `approve docs`, `approve tests`, `fail`, `run` tras cada `writeCurrent`. Lee el handoff recién escrito y lanza el runner configurado.

```js
maybeSpawnAgent({
  cwd,                          // raíz del proyecto
  timeoutMs,                    // budget del comando (default 30 min)
  allowSpawn = true,            // false en --no-wait
  expectFiles = null,           // si nada falta (re-run) ni siquiera spawnea
  ticketId = null,              // ticket activo (lease/state.runs/timeline)
  role = null,                  // rol del agente para agent.* (p. ej. programador/qa)
  phase = null,                 // fase del pipeline (discovery/docs/implementation/qa/review/merge)
})
```

Retorna `{ spawned, reason }`. Razones por las que **no** spawnea:

- `no-wait` — el comando se llamó con `--no-wait` (solo preparar y salir).
- `disabled` — `HARNESS_NO_SPAWN=1`.
- `nested` — `HARNESS_AGENT_RUN=1` (hijo del propio CLI).
- `in-agent-session` — sesión de Claude Code detectada.
- `already-done` — los `expectFiles` ya existen.
- `no-config` — no se pudo cargar `harness.config.json`.
- `unconfigured` — `agents.runner` está vacío.
- `invalid` — `agents.runner` tiene un valor desconocido.
- `no-handoff` — no hay `progress/current.md` que pasar como prompt.
- `empty-handoff` — `current.md` está vacío.

### Contrato: prompt entra, archivos salen

```
CLI escribe progress/current.md (handoff)
   ↓
runner lanza agente con current.md como prompt
   ↓
agente trabaja con sus herramientas
   ↓
agente escribe sus outputs en disco
   ↓
CLI verifica que los outputs existen y cumplen el schema zod
   ↓
CLI ejecuta validaciones máquina y avanza al siguiente gate
```

### Cuando el runner falla

| Código | Significado | Acción del CLI |
|---|---|---|
| 0 | Agente terminó OK | Continúa a verificar archivos. |
| 127 | Binario no está en PATH | Avisa y sigue a espera externa. |
| 124 | Timeout (proceso matado) | Avisa. Sube `--timeout` o re-corre. |
| Otro | Agente terminó con error | Continúa esperando archivos. No aborta el flujo. |

Si el código es 127, el CLI imprime `¿Instalado y en el PATH? Con runner caído solo queda el agente externo.`

### Por qué NO usar `runShellCommand` para el agente

`qa/shell.js` pasa por `shell:true` (necesario para comandos con quoting del usuario). Un prompt largo con comillas, paths con espacios, etc. es frágil ahí. `spawnAgentCommand` usa `shell:false` y argv literal — determinístico cross-platform.

### Tabla de spawn por comando

| Comando CLI | ¿Spawnea? | Modo |
|---|---|---|
| `harness start` | Sí, tras `writeCurrent` del handoff discovery | Espera `progress/discovery_<T>.{md,json}` |
| `harness start` (resumes) | Sí, tras `writeCurrent` del handoff arquitecto (si arch_impact) | Espera `progress/arch_diff_<T>.md` |
| `harness approve docs` | Sí, tras `writeCurrent` del handoff qa | Espera `progress/qa_matrix_<T>.json`; el `.md` se genera |
| `harness approve docs` (continuación) | Sí, tras `writeCurrent` del handoff programador | Espera `progress/impl_<T>.json` |
| `harness approve tests` | Indirecto: el loop de retry spawnea programador en `gates/retryLoop.js` | Espera fixes |
| `harness approve tests` (continuación) | Sí, tras `writeCurrent` del handoff reviewer | Espera `progress/review_<T>.json` |
| `harness fail` | Sí, tras `writeCurrent` del handoff bugfix | Espera cambios en el repo |
| `harness fail` (validación) | Sí, tras `writeCurrent` del handoff reviewer | Espera `progress/review_<T>.json` |
| `harness run` | Encadena todo lo anterior | Cada sub-comando con su `--no-wait` y espera |

---

## 22. Gates, retry loop y checkpoints

### Tres gates

| Gate | Quién lo ejecuta | Criterio de paso |
|---|---|---|
| docs | humano aprueba QA matrix | specs en disco + matrix aprobada + impl_*.json |
| tests | máquina + humano | tests automáticos verdes (retry 5x) + manual TCs marcados + review_*.json con `approved:true` |
| merge | humano confirma | todos los TCs Pass, diff OK, manuales OK |

### `gates/checkpoint.js`

- `checkDocsGate(featureId, cwd)` → verifica specs.
- `checkTestsGate(featureId, cwd)` → verifica impl + que no esté paused.
- `checkMergeGate(featureId, ticketId, cwd)` → TCs en Jira (Pass/Done) + review aprobado.

### `gates/retryLoop.js`

5 intentos como máximo. Polling cada 8s. Si falla:

1. Inyecta stack trace en `current.md` (formato `## [HARNESS RETRY n/5]`).
2. Archiva el `roast_<T>.md` del ciclo anterior.
3. Espera **cambios en el repo** (fingerprint de `git status`).
4. Si no hay cambios en 30 min, pregunta al humano si seguir.
5. Si MAX_REACHED (5): crea Bug, bloquea el ticket, comenta, label `harness:blocked`.

### `gates/agentWait.js`

- `waitForAgentFilesLoop(paths, cwd, timeoutMs, name, opts)` → polling hasta que existan los archivos. Si no, devuelve `false`.
- Soporta `workerSpawned` (si el CLI spawneó un runner, las esperas usan el budget del comando).

### Checkpoints humanos (intocables)

- Aprobar QA matrix.
- Aprobar manuales y merge en Gate 3.
- Decisión arquitectural (A/R/X).
- Confirmar regresión de un TC en Pass.
- Elegir ticket en Epic con múltiples hijos.
- Aprobar contenido de un `.core.md` antes de promover.

El CLI **nunca cruza un checkpoint por ti**. Si la sesión lo intenta, falla.

---

## 23. QA: Playwright, test_command, matrix checks

### Tres capas de verificación máquina

| Capa | Cuándo se ejecuta | Quién la define |
|---|---|---|
| **Playwright** | Si la matriz tiene tests automatizados con `ui: true` / `harness:tc-ui`; Gate 1 exige la suite y Gate 2 la ejecuta | agente qa (dueño único; el programador no la escribe) |
| **`qa.test_command`** | Flag `--test-command`, `harness.config.json → qa.test_command` o `package.json` (`harness:test` / `test`), ejecutado como `npm run <script>` | flag/config/package.json |
| **Matrix checks** | Si la matriz tiene tests con `check`/`checks` no vacío | agente qa |

Si el `test_command` resuelto es Playwright (directo o a través de scripts npm encadenados) y este ticket no tiene suite, se omite para no ejecutar la suite de otro ticket ni fallar con `No tests found`; los matrix checks siguen siendo la verificación.

### Preflight de checks

Antes de Gate 2, `validateQaMatrix` y `runMatrixChecks` validan la forma del check: sintaxis JS de `node -e` y archivos `.js`, aridad de `gate()`, SQL de `psql/mysql/sqlite` (`undefined`, comillas, paréntesis), `bash/sh -c` con `-n` cuando hay bash, `cmd /c` de forma conservadora en Windows y PowerShell con parse-only (`pwsh`/`powershell`). Si el parser del shell no está disponible, se reporta `preflight omitido` y el check se ejecuta con el watchdog normal. Un check inválido se rechaza en Gate 1 o se marca como `check inválido` sin ejecutarse; nunca se confunde con un fallo del producto.

### Precondiciones y `not_run`

Un test puede declarar `precondition` (string o `{ command, reason }`). Si el comando sale ≠ 0, el check no se ejecuta y se reporta `not_run`: no es fallo del producto, el gate no se pone verde y no se lanza agente. Un check también puede declarar la misma condición saliendo con código `78` y `{"harness":"not_run","reason":"..."}`.

Gate 2 exige una decisión humana con `--accept-not-run "<motivo>"` para aceptar la excepción; queda registrada en `history.md`. Sin `precondition`, todo se comporta como antes.

### Impact map y duplicados

Gate 2 compara los archivos cambiados contra la base y ejecuta solo los matrix checks cuyo `artifact` coincide. Los tests sin `artifact` o con flujo/endpoint se consideran globales y se ejecutan siempre. Si un `artifact` parece ruta pero no existe en el repo, se ejecuta igual (fail-open) para no omitir cobertura. Cambiar solo `progress/`, `feature_list.json` o `.harness/` no dispara la matriz; `--full` fuerza todos. Excepción opt-in: `qa.impact.include_ticket_artifacts=true` selecciona un test cuyo `artifact` esté bajo `progress/<ticket>/` cuando cambia ese path exacto. La selección por inputs se controla con `qa.impact.mode` (`declared|full`) + `qa.impact.select.by_name/by_file` + `coverage_file` (no `include[]/exclude[]`). En un retry solo se re-ejecutan los tests fallidos/afectados, conservando los verdes cuyo `input_hash`+`impl_hash` no cambiaron (`--resume`); un cambio de la matriz obliga a re-aprobar (hash), no a re-ejecutar todo el suite.

Gate 1 detecta comandos idénticos y near-duplicates (Jaccard ≥ 0.8) y los muestra como aviso. No borra ni consolida checks automáticamente: dos tests con comandos parecidos pueden validar contratos distintos.

### Cobertura por tipo

Cada test puede declarar `type`: `static`, `live-db`, `live-api`, `live-ui` o `manual`. Si falta, el CLI lo infiere por comando/artifact. `qa_matrix.md` muestra el tipo por test y una tabla por categoría; Gate 1 avisa si un requisito solo tiene cobertura estática. Un manual nunca cuenta como cobertura automatizada viva.
- Con `qa.acceptance_contract: "strict"`, Gate 1 exige `basis` y `static_reason` con contenido, y bloquea un requisito de comportamiento cubierto solo por estáticos sin justificación. Los estáticos `security|invariant` siguen válidos. El default es `legacy` para matrices existentes.

### Telemetría de ejecución y eventos de agente

Con `HARNESS_TELEMETRY=1`, cada comando/agente escribe en `.harness/telemetry/tools.jsonl`: `queued_at`, `spawned_at`, `first_output_at`, `finished_at`, `exit_code`, PID, hijos, `queue_ms`, `exec_ms`, `model_ms` y `failureKind`. `harness status` resume cola, ejecución, modelo y bloqueos de entorno. Un `tool_timeout`/`tool_queue_timeout`/`environment_blocked` no lanza agente de corrección.

El contrato genérico de eventos de agente (`src/runtime/agentEvents.js`) usa `ts`, `ticket`, `role`, `phase`, `session_id`, `parent_session_id`, `event` (`agent.start|agent.end|agent.error|agent.continue_failed`), `outcome` (`ok|failed|timeout|blocked|no_worker`), `reason`, `duration_ms` y `source` (`cli-worker|cli-observer|external-hook`). El runner y `agentWait` registran `agent.*` y completan `state.runs` con `session_id`, `run_id`, `outcome` y `reason`. Los adaptadores de plataforma (plugin/hook de scaffold) emiten `agent.*` cuando exponen lifecycle de subagentes; si no lo exponen, degradan a `tool.*` con `session_id`/`role` y marcan la actividad como `external_untracked` (sin inventar lifecycle). `harness status` y la lectura de telemetría/timeline incluyen esos eventos externos y muestran explícitamente `subagentes sin lifecycle reportado (external_untracked)` cuando aplica.

Además, `progress/<ticket>/timeline.jsonl` guarda metadata durable por ticket: comando/agente, fase, rol, sesión, duración, outcome y razón. No incluye prompts, outputs ni secretos, y se commitea con la carpeta del ticket. En agentes spawneados el span va del proceso a su exit; en agentes externos, del handoff a la aparición de los archivos esperados (o al timeout). Es un span **observado por el CLI**, no tiempo de CPU del agente. `harness status` muestra el resumen de la timeline activa (incluidos eventos `agent.*` externos si existen).

Si una delegación a subagente falla, vuelve vacía o no puede continuar una sesión hija (`agent.continue_failed`), el leader no reintenta la misma sesión rota: abre/re-delega una sesión nueva con contexto mínimo, registra el motivo y valida el resultado por los archivos/salida esperados, no por el retorno de la herramienta.

### Suite Playwright

- QA es el dueño único de `progress/playwright_<T>/` cuando hay tests automatizados de UI.
- Debe existir **antes de Gate 2**; Gate 1 falla si falta, no tiene specs, contiene TODOs, un test está vacío/skip/only, usa `expect()` sin matcher, no tiene aserciones o usa una tautología. Se aceptan aserciones inline `expect(...).matcher(...)`, `assert.*` o helpers locales del mismo archivo; los helpers importados/page objects externos no se infieren y deben usar una aserción inline.
- La suite aprobada se hashea en Gate 1; Gate 2 y Gate 3 comparan el hash. Cualquier cambio en la suite exige re-aprobación humana en terminal.
- El programador implementa el código para que la suite pase; no escribe ni modifica los tests.
- Los tests manuales de UI no exigen Playwright: siguen siendo verificación humana.
- El CLI ya no crea scaffolds TODO que el programador pueda rellenar; evita test theater.

### `qa/shell.js`

`runShellCommand(cmd, cwd, timeoutMs)` con `shell:true` (cross-platform). Retorna `{ code, output }`. Código 124 = timeout (proceso matado), 127 = binario no encontrado, 0 = pass.

### `qa/playwright.js`

`runPlaywrightTests(featureId, opts, cwd)`:

- Si no hay `progress/playwright_<T>/` → `{ skipped: true, reason: '...' }`.
- Lanza `npx playwright test "<filtro-relativo-posix>" --reporter=json` con `--headless` o `--headed`.
- El filtro se calcula con `path.relative(cwd, testDir)`, se normaliza a `/` y se escapa como regex: Playwright trata los posicionales como regex contra la ruta del archivo, y una ruta absoluta de Windows con backslashes produce `No tests found`.
- Parsea el JSON, aplana suites anidadas y cuenta passed/failed. Falla si `exitCode ≠ 0`, `errors` no está vacío o no hay specs.
- Si exit ≠ 0, abre `npx playwright show-report` en background (detached, unref).
- **Importante (Windows)**: usa `shell:true` para que `npx` (`.cmd`) sea localizable. Sin `shell:true` da ENOENT.

### `qa/n8n.js`

- `testWorkflow(workflowId, payload, mcp)` → ejecuta y compara `expected` vs `actual`.
- `activateWorkflowPermanently(workflowId, mcp)` → activa tras merge.

### `qa/matrixChecks.js`

Por cada test con `check` no vacío, ejecuta el comando. Exit ≠ 0 = fail con nombre del test. La salida completa va al contexto del retry loop.

### Prácticas agentes/QA recientes (PRYE9Q2-26)

- **healthcheck declarativo:** `environment.services[].healthcheck` acepta comando string, `{ kind: "command", command, timeout_ms? }` o `{ kind: "mcp", server, tool, args? }`. Los placeholders `<...>`/prosa se rechazan en discovery/preflight.
- **Schema real antes de aseverar:** QA debe confirmar campos/claves/estado con MCP read-only (`harness mcp tools|call`) o probe/introspección del proyecto (`harness qa-validate --probe` o probe/comando read-only declarado en `discovery.environment`); si no hay dato confirmado es Open question. Los checks `live-*` sin probe ejecutado requieren `probe_plan`.
- **Umbrales medidos:** los umbrales destructivos (volumen/carga/tiempo) deben citar `source`+`measured_at` o ser Open question; no hay valores universales hardcodeados.
- **Símbolos/tipos:** el programador puede leer manifiestos/superficies de tipos (solo lectura) y debe declarar en `impl.gates[]` un gate de build/typecheck/compile verde; si discovery declara `environment.commands.build/typecheck/compile`, Gate 2 exige el gate correspondiente.
- **Scope documental unificado:** `commitScope` y `reviewScope` = `impl.files_modified` + `progress/<ticket>/` + docs declarados en `doc_review`/`doc_impact` (y paths de `lessons[]`). El reviewer revisa ese scope; docs de `tasks.md` modificados fuera de scope bloquean el merge.
- **Lecciones:** si el proyecto declara un doc de lecciones con owner/trigger y el ticket dejó defectos, algún output técnico debe declarar `lessons[]` (`documented` con `path` o `waiver` con `reason`). El doc se incorpora al scope.
- **Especificaciones:** `arch_diff` se recorta de forma segura; `start` preserva specs refinados y marca `state.specs.stale` (forzar con `--force-specs`).

---

## 24. Modo agent-led vs CLI-driven

### CLI-driven (default)

El CLI lanza el runner (`agents.runner`) tras cada handoff. Las esperas usan el budget del comando.

```bash
export HARNESS_NO_SPAWN=    # vacío → CLI spawnea
harness start PROJ-54
```

### Agent-led (opencode/Claude en sesión)

La sesión presente hace el leaf work. El CLI solo prepara el handoff y espera archivos.

```bash
# Dentro de opencode/Claude
/harness-start PROJ-54    # el slash command invoca harness start
                          # → el CLI detecta CLAUDECODE o HARNESS_NO_SPAWN=1
                          # → NO spawnea otro runner
                          # → escribe current.md y espera a que la sesión haga el trabajo
```

### Cómo lo detecta

`src/agents/runner.js` → `detectAgentSession(env)`:

```js
if (env.HARNESS_AGENT_RUN) return { nested: true }   // hijo del propio CLI
if (env.CLAUDECODE === '1') return { marker: 'CLAUDECODE' }  // sesión Claude
if (env.HARNESS_NO_SPAWN === '1') return { ... }    // opt-out explícito
return { inSession: false }
```

Si `inSession`, el CLI NO spawnea. Mensaje: "el agente presente trabaja, solo espero sus archivos".

### Auto-fase rápida (sin menú interactivo + sin worker)

En `fail` y `retryLoop`: si no hay menú interactivo y no se pudo spawnear runner, **fases rápidas encadenadas por re-runs**, nunca retener (los waits matarían al runner externo).

---

## 25. Variables de entorno y flags

### Variables de entorno

| Var | Significado |
|---|---|
| `HARNESS_AGENT_RUN=1` | Lo inyecta el CLI en subprocesos que spawnea. Evita spawn recursivo. |
| `HARNESS_NO_SPAWN=1` | Opt-out explícito. El CLI nunca spawnea. |
| `CLAUDECODE=1` | Lo pone Claude Code. El CLI lo detecta. |
| `USER` / `USERNAME` | Se registra en el historial y los checkpoints. |
| `GIT_SSH_COMMAND` | Para `init --remote` con llave SSH específica. |

### Flags globales

| Flag | Aplica a | Default |
|---|---|---|
| `--timeout <min>` | `start`, `approve docs`, `approve tests`, `run` | 30 min |
| `--no-wait` | `start`, `approve docs`, `approve tests` | espera activa |
| `--target <nombre>` | `deploy`, `rollback` | primer target |
| `--env <ambiente>` | `deploy` | `prod` |
| `--all` | `list` | solo mis tickets |
| `--level <n>` | `graphify-index` | `2` |
| `--category <tipo>` | `promote`, `core-template` | requerido |
| `--remote <url>` | `init` | — |
| `--oss <url>` | `init` | — |
| `--retrofit` | `init` | — |

### Modo debug

- `console.log` verbose: en los `print` con `chalk.gray('  [harness] ...')`. Busca `[harness]`, `[git]`, `[Graphify]`, `[resume]`.
- `progress/history.md` → bitácora completa de eventos.
- `feature_list.json` → estado vivo.

---

## 26. Manejo de errores y casos borde

### Conflictos de estado

- **Más de 1 `in_progress` simultáneo**: `getActive` lanza `Error: Data corruption`. Abrir `feature_list.json` y dejar solo uno.
- **`approve merge` con feature `paused`**: sale con error claro. `harness resume` primero.
- **`start` con feature `in_progress` activo distinto**: sale con `harness pause` como sugerencia.

### Errores Jira

- **TC borrado en Jira (`fail` con TC fantasma)**: el CLI detecta 404 y aborta con instrucción de limpiar `progress/fail_<TC>.md` y `test_cases`.
- **Workflow sin transición a Fail**: `updateTestCaseStatus('Fail')` retorna `transitioned: false`. El CLI sigue con Bug + comentario + registro (no aborta).
- **Ping falla en `init`**: sale. Revisar `mcp.config.json`.

### Errores Git

- **Push fallido en `approve merge`**: busca PR mergeado antes de morir. Si no hay, sugiere `git push -u origin <T>`.
- **Branch sin commits sobre main**: aborta claro con `git add -A; git commit -m "..."` sugerido.
- **PR ya existe (re-run)**: lo recupera y sigue.
- **Dirty tree al cambiar de branch**: `checkoutTicketBranch` aborta. Sugiere commit o stash.

### Errores Graphify

- ChromaDB caído: el CLI avisa en `init` y sigue. `harness start` no inyecta contexto pero genera specs igual.
- Ollama sin embedding model: misma política.

### Errores de specs

- **Discovery sin archivo**: `start` re-prepara (fresh).
- **Discovery con `.md` pero sin `.json`**: el CLI espera el `.json` o lo pide (modo `--no-wait`).
- **Specs vacíos tras generar**: el CLI re-verifica en disco y aborta con la lista de paths faltantes. **No avanza a `approve docs`**.

### `assertNoCredentials`

Si commiteas accidentalmente un PAT en un `.json` o `.md` que no sea `mcp.config.json`, el loader falla. **No bypassees**: rota el token.

---

## 27. Solución de problemas frecuentes

### `harness` no se reconoce como comando

```bash
# Verificar instalación
which harness
npm link                 # desde el repo del CLI
# o
npx harness --version
```

### `ENOENT` en `npx playwright` (Windows)

Estás ejecutando sin `shell:true` sobre `npx` (que es `.cmd`). Solución: actualizar a versión con el fix (1.35.4+) o usar PowerShell con el `npx` global:

```powershell
npx.cmd playwright test
```

### `playwright: 1 test(s) fallaron` sin causa real

Suele ser `pw.error` no propagado (versión <1.35.4). Revisa:

```bash
npx playwright test "progress/playwright_PROJ-X" --reporter=json
```

Si funciona manual, es el bug. Upgrade.

### Jira: 401 / 403

Token revocado. `harness init` de nuevo o edita `mcp.config.json`.

### Jira: project not found

`jira_project` en `harness.config.json` ≠ el key real. Verifica con:

```bash
curl -u email:token https://yourcompany.atlassian.net/rest/api/3/project/PROJ
```

### `discovery_<T>.json` nunca aparece

El agente discovery está fallando o no se está ejecutando. Mira `progress/current.md` y `progress/history.md`. Si tienes `agents.runner` configurado, revisa el output del runner.

### Specs con "Open question" en todo

El discovery no contenía paths, funciones, ni `arch_signals`. Pide al agente discovery que profundice (o ejecuta el tuyo con más contexto).

### `harness approve tests` se queda en retry infinito

Si el `qa.test_command` o Playwright pasa pero `progress/impl_<T>.json` no se actualiza, el CLI nunca lo detecta como cambio. **El programador debe actualizar `impl_<T>.json`** además del código.

### `git push` falla con 403

El PAT no tiene scope `repo`. Genera uno con `repo` + `workflow` (si necesitas CI).

### Branch no existe en origin

`start` solo crea la branch en local. `approve merge` la pushea (necesario para que GitHub acepte el PR).

### Tag de versión no se crea

Si no hay `package.json` en el proyecto, se omite (correcto). Si lo hay pero no se crea, mira `.gitignore` (puede estar bloqueando el push del `package.json` con el bump).

---

## 28. Buenas prácticas del día a día

### Antes de empezar el día

```bash
harness status            # ¿hay algo paused?
harness list --all        # tickets accionables
```

### Por ticket

1. `harness start <T>` o `/harness-start <T>`.
2. **Checkpoint: spec review.** Lee `specs/<T>/*.md`. Si pides cambios, delega al `spec_author` (refina, no reescribe).
3. `harness approve docs` o `/harness-docs <T>`.
4. **Checkpoint: aprobar matriz QA.** Resumen + ruta de `qa_matrix.md`; el detalle de `check` no se imprime. Cambios → re-aprobación.
5. `harness approve tests` o `/harness-tests <T>`.
6. **Checkpoint: ver bugs creados.** Si el CLI creó un Bug con tu texto, valida o ajusta en Jira.
7. `harness approve merge` o el último paso manual.
8. **Checkpoint: confirmar merge.**

### Cuando un TC falla

```bash
harness fail PRYE9Q2-187             # interactivo
# o
echo '{"reason":"...","proceed":true}' > progress/fail_PRYE9Q2-187.draft.json
harness fail PRYE9Q2-187 --non-interactive   # entrada explícita
```

Tras el fix:

```bash
# Tras verificar el TC manual en Jira → Pass:
harness unblock PRYE9Q2-54
harness approve merge
```

### Para inyectar feedback urgente

```bash
harness roast "URGENTE: prioriza el endpoint POST /api/v2/auth. El cliente está bloqueado."
```

El programador en curso lo lee PRIMERO (es contexto prioritario). Se archiva automáticamente tras un ciclo de retry.

### Para pausar y volver mañana

```bash
harness pause      # status: in_progress → paused
git checkout main
# mañana:
git checkout <TICKET>
harness resume
```

### Para promover al core

Solo cuando tienes un `.core.md` con contenido real (no placeholders):

```bash
harness core-template --category decision --name auth-flow
# (rellenar con el agente o a mano)
harness promote .core.md --category decision
```

---

## 29. Glosario de etiquetas Jira

| Label | Significado |
|---|---|
| `harness:ready` | Ticket listo para que `harness start` lo procese |
| `harness:dev` | Dev Task / trabajo de desarrollo (si el proyecto lo usa) |
| `harness:arch` | Work item arquitectural opcional creado por el CLI |
| `harness:architecture` | Epic raíz de la arquitectura del proyecto |
| `harness:blocked` | El CLI añadió esta label tras 5 retries fallidos |
| `harness:tc-automated` | TC creado por la matriz, ejecución máquina |
| `harness:tc-manual` | TC creado por la matriz, ejecución humana |

---

## 30. Referencia rápida

### Setup

```bash
npm install -g harness-sdd-cli    # o npm link local
harness init
harness setup                     # frontera + capacidades opcionales
```

### Loop principal

```bash
harness start <T>              # → specs OK
harness approve docs           # → matriz OK + impl OK
harness approve tests          # → máquina verde + review OK
harness approve merge          # → PR + squash + tag
```

### Atajos

```bash
harness run <T>                # encadena los 4 anteriores
harness status                 # feature activo
harness list                   # mis tickets
harness list --all             # todos
harness sync                   # reconcilia con Jira
harness pause / resume         # pausar
harness fail <TC>              # gestionar TC en Fail
harness unblock <T>            # desbloquear
harness roast "feedback"       # inyectar prioridad
harness roast --archive <T>    # archivar roast consumido
```

### Core

```bash
harness core-template --category <tipo>
harness promote <artefacto> --category <tipo>       # busca <artefacto>.core.md
harness promote <artefacto>.core.md --category <tipo>  # alias directo
harness review-decisions       # decisiones con review_after vencido
```

### Deploy

```bash
harness deploy --env prod
harness deploy --env staging --target <name>
harness rollback <tag>
```

### Graphify

```bash
harness graphify-index --level 2
harness graphify-query "auth flow"
```

### Mantenimiento

```bash
harness regenerate-agents      # regenera .harness/, /harness-*, prompts
harness scan <T>               # incorporar hijos manuales (no crea tickets: la creación es externa)
```

### Variables de entorno

```bash
HARNESS_NO_SPAWN=1             # opt-out de spawn (modo agent-led)
GIT_SSH_COMMAND="ssh -i ~/.ssh/id_work"   # SSH específica
```

### Paths críticos

```
harness.config.json     # config del proyecto
mcp.config.json         # credenciales (NO commitear)
~/.harness/config.json  # config global (ChromaDB/Ollama)
~/.harness_core/        # artefactos promovidos al core
feature_list.json       # estado de cada feature
progress/               # trabajo en curso
specs/<TICKET>/         # requirements / design / tasks
docs/architecture.md    # doc de arquitectura
CHECKPOINTS.md          # tabla de gates
```

---

## Anexo: orden de checks del CLI (en orden de invocación)

`preAction` (en cada comando excepto `init`):

1. `resolveProjectRoot(cwd)` — sube directorios hasta `harness.config.json`.
2. Si encontró raíz distinta del cwd, hace `chdir(root)`.
3. Anuncia el proyecto activo.

`init`:

1. Credenciales Jira → ping.
2. Project key.
3. Config global (Graphify).
4. Excluded statuses.
5. Transitions.
6. GitHub.
7. Modo (remote/oss/retrofit).
8. Architecture Epic.
9. Deploy targets.
10. Save config.
11. Scaffold.
12. Architecture doc.
13. Environment check.
14. Historial.

`start`:

1. Resume check (estado local + archivos en disco).
2. Auto-resolve root.
3. Load config + init Jira.
4. Active feature guard.
5. Create/uso branch.
6. Upsert feature.
7. Validate tickets.
8. Context tree.
9. Planning o Coordination o Discovery.
10. Graphify context.
11. Wait agent (discovery files).
12. Handle architectural impact.
13. Generate specs (deterministic).
14. Verify specs on disk.
15. Write handoff to current.md.

`approve docs`:

1. Auto-checkout.
2. checkDocsGate.
3. New integrations detect.
4. QA matrix handoff (if missing).
5. Wait qa files.
6. Human approval.
7. State transitions (pending → spec_ready → in_progress).
8. Jira transition.
9. History + checkpoint update.
10. Programmer handoff.
11. Wait impl_*.json.

`approve tests`:

1. Auto-checkout.
2. checkTestsGate (incluye suite Playwright de UI).
3. New integrations detect.
4. TCs ya creados en Gate 1; no se crean aquí.
5. retryLoop (5x):
   - Playwright.
   - n8n.
   - test_command.
   - Matrix checks.
6. Mark automated TCs.
7. Orphan tests check.
8. History + checkpoint.
9. Reviewer handoff.
10. Wait review_*.json.

`approve merge`:

1. Active check (not paused).
2. checkMergeGate.
3. Show diff + test summary + reviewer notes.
4. Jira → QA status.
5. Confirm manual TCs.
6. Confirm merge.
7. (If GitHub): commit → push → PR → squash → cleanup → tag.
8. (If local): git merge.
9. Activate n8n workflows.
10. Jira → done.
11. State → done.
12. History + checkpoint.

`fail`:

1. Checkpoint + draft load.
2. Resolve TC + parent.
3. Auto-checkout.
4. TC exists check.
5. Mode of entry.
6. Evidence (interactive or draft).
7. Mark Fail in Jira (best-effort).
8. Resolve bug (reuse or create).
9. Write fail_<TC>.md.
10. Block feature (idempotent).
11. Handoff to programador.
12. Wait for repo change.
13. Machine validation.
14. (Manual) finish.
15. (Auto) Wait Jira pass + reviewer (3 rounds).
16. Mark TC validated.

---

## Anexo: schemas de salida de agentes (zod)

`DiscoveryOutputSchema` — `progress/discovery_<T>.json`:

```json
{
  "feature": "PROJ-54",
  "release": { "bump": "minor", "reason": "nuevo endpoint compatible" },
  "arch_impact": true,
  "arch_signals": ["new_service:auth"],
  "new_integrations_detected": [{ "system": "stripe", "reason": "..." }],
  "tickets_to_create": [{
    "type": "Sub-task",
    "summary": "...",
    "labels": ["harness:dev"],
    "create": null,
    "harness_ready": null
  }]
}
```

`ReviewOutputSchema` — `progress/review_<T>.json`:

```json
{
  "feature": "PROJ-54",
  "approved": true,
  "findings": [],
  "release": { "bump": "minor", "reason": "confirma discovery" }
}
```

`SpecOutputSchema` — `progress/spec_<T>.json` (legacy):

```json
{ "feature": "PROJ-54", "requirements": "...", "design": "...", "tasks": "...",
  "completed_at": "2026-..." }
```

`ImplOutputSchema` — `progress/impl_<T>.json`:

```json
{
  "feature": "PROJ-54",
  "files_modified": ["src/auth/login.ts"],
  "tests_run": [
    { "name": "login ok", "status": "passed", "jira_test_case_id": "PROJ-187" }
  ]
}
```

`QAMatrixSchema` — `progress/qa_matrix_<T>.json`:

```json
{
  "feature": "PROJ-54",
  "automated_tests": [{ "name": "...", "artifact": "src/x.ts",
    "covers": ["R1.1"], "ui": false, "description": "...", "steps": "...",
    "expected": "...", "granularity": ["unit"],
    "checks": ["npm test -- --grep X"] }],
  "manual_tests":   [{ "name": "...", "artifact": "UI x", "covers": ["R2.1"],
    "description": "...", "steps": "...", "expected": "...",
    "granularity": ["e2e"] }],
  "n8n_workflows": []
}
```

`ReviewOutputSchema` — `progress/review_<T>.json`:

```json
{ "feature": "PROJ-54", "approved": true,
  "findings": [],
  "architecture_compliance": { "DA-001": true } }
```

---

## Anexo: comandos de git hooks

`init` instala:

- `post-commit` y `post-merge` → `harness graphify-index --level 2 --background` (spawn detached, incremental, no bloquea el commit).
- (Opcional) `pre-push` → recordatorio de `harness sync` (off por default).

Para saltar: `git commit --no-verify`.

---

## Anexo: tests

```bash
npm test                # jest
npm run test:integration
```

Tests relevantes a leer:

- `src/specs/generator.js` (extractPaths, extractFunctions, generateSpecs).
- `src/commands/start.js` (sanitizeTicketDef, filterNewTickets).
- `src/commands/fail.js` (decideFailEntry, decidePhase2Outcome, findMatrixTestForTC).
- `src/agents/runner.js` (detectAgentSession, buildOpencodeArgs, buildClaudeArgs).
- `src/qa/playwright.js` (buildPlaywrightArgs, parsePlaywrightOutput).

---

**Fin del manual.** Para dudas concretas, ejecuta `harness <cmd> --help` o mira el comando de sesión `/harness-<x>` correspondiente en `.opencode/commands/`.




## Contratos de ejecuci?n, evidencia y preguntas

- QA validation ejecuta una vez por gate y Gate 2 consume la evidencia del mismo `gate_run_id`; el retry solo repite fallidos.
- `impl.tests_run[]` es para TCs; `impl.gates[]` es para build/apply/upgrade y no invalida el review de producto.
- `impl` puede declarar `gates[]`; el resumen de merge muestra su estado.
- `qa.execution` define defaults de timeout por tipo y pol?ticas de presupuesto. Los checks `live-*`/`mutating` deben declarar `timeout_ms` o usar un default aprobado.
- Las preguntas de etapa viven en `open_questions[]` del artefacto. Las preguntas cross-sesi?n viven en `state.json.questions`; no hay archivo `questions.json`.
- `harness status` y `history.md` muestran las preguntas; el leader consume respuestas antes de preguntar.
- `discovery.decisions[]` referencia decisiones con `source`; la prosa no las aplica. Solo pasan las decisiones `applies` activas y con precondiciones satisfechas.
- `discovery.version_decisions[]` y `project.versioning.targets` describen cambios de versi?n con operaciones expl?citas; no se infiere nada por la palabra release ni por el tipo de cambio.
- `docs/architecture.md` entra en el scope de review solo si el ticket declara `arch_impact`.
- `CHECKPOINTS.md` usa fecha local; el estado durable sigue en UTC ISO.
- Los prompts base no mencionan productos concretos; las reglas espec?ficas del proyecto viven en sus overrides versionados.
