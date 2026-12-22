# Design — Phase 1: Core Orchestrator
> Versión 4 — spec final para implementación.

---

### D1 — Stack y estructura

**Node.js 20 LTS, ESM nativo. Dependencias instaladas automáticamente con `npm install -g harness-sdd-cli`.**

```
harness-sdd-cli/
├── bin/harness.js
├── src/
│   ├── commands/
│   │   ├── init.js          # 4 modos + wizards Jira + GitHub + arquitectura
│   │   ├── start.js         # validación → Discovery → arch check → Jira in_review
│   │   ├── status.js
│   │   ├── list.js          # JQL filtrada + tabla
│   │   ├── sync.js          # diff Jira vs local
│   │   ├── approve.js       # docs | tests | merge
│   │   ├── roast.js
│   │   ├── pause.js
│   │   ├── resume.js
│   │   ├── unblock.js
│   │   └── scan.js          # incorpora tickets creados manualmente
│   ├── architecture/
│   │   ├── detector.js      # detecta impacto en docs/architecture.md
│   │   ├── diff.js          # genera progress/arch_diff_<ticket>.md
│   │   └── wizard.js        # entrevista para proyecto desde cero
│   ├── discovery/
│   │   ├── runner.js        # profundidad por tipo + labels
│   │   ├── validator.js     # valida secciones de discovery_<f>.md
│   │   └── planning.js      # modos [A]/[M]/[H] para Epic/Feature sin hijos
│   ├── jira/
│   │   ├── client.js        # wrapper axios Jira REST v3
│   │   ├── validator.js     # validación estructura por tipo
│   │   ├── diff.js          # comparación estado local vs Jira
│   │   ├── testCases.js     # CRUD test cases + validación pre-merge
│   │   ├── labels.js        # harness:blocked cycle
│   │   └── transitions.js   # ejecuta transiciones con fallback a comment
│   ├── github/
│   │   └── client.js        # auth + clone + PR + polling
│   ├── state/
│   │   ├── featureList.js   # CRUD + máquina de estados
│   │   └── progress.js      # current, history, proposals, roast, blocked, arch_diff
│   ├── scaffold/
│   │   ├── generator.js
│   │   ├── templates.js
│   │   └── agentRoles.js    # 6 prompts puros sin modelo
│   ├── gates/
│   │   └── checkpoint.js    # compuertas + schema validation + bloqueo merge
│   ├── retrofit/
│   │   └── scanner.js       # ADAPTATION.md con semáforo
│   └── config/
│       ├── loader.js
│       └── schema.js        # schemas Zod para configs y outputs
└── package.json
```

---

### D2 — Dependencias

| Paquete | Uso |
|---|---|
| `commander` | Parsing de comandos |
| `axios` | Jira REST API + GitHub REST API |
| `zod` | Validación de schemas |
| `chalk` | Color en terminal |
| `ora` | Spinners async |
| `simple-git` | Clone, merge, diff, pull |
| `fs-extra` | Operaciones de archivo |
| `inquirer` | Prompts interactivos (todos los wizards) |
| `systeminformation` | RAM disponible (Phase 3 Graphify únicamente) |

---

### D3 — Arquitectura de agentes: tres capas sin modelo

```
.harness/agents/prompts/     ← fuente única, sin modelo, sin plataforma
.claude/agents/              ← wrappers Claude Code
.opencode/agents/            ← wrappers OpenCode con frontmatter YAML sin model
CLAUDE.md / AGENTS.md        ← instrucciones de proyecto por plataforma
```

Formato wrapper OpenCode:
```markdown
---
description: {descripción del rol}
mode: subagent
permission:
  edit: ask
  bash: ask
---
{file:.harness/agents/prompts/{rol}.md}
```

---

### D4 — Discovery por tipo

```js
const DISCOVERY_DEPTH = {
  Epic: {
    noChildren: 'planning',    // propone Features
    withChildren: 'coordination'
  },
  Feature: {
    noChildren: 'planning',    // propone Stories + Tasks
    withChildren: 'coordination'
  },
  Story:   { sections: ['files_impacted', 'functions_impacted', 'tests_impacted', 'graphify_context'] },
  Bug:     { sections: ['stack_trace_analysis', 'environment', 'minimal_reproduction', 'red_test'] },
  Task: {
    dev:    { sections: ['affected_node', 'architecture_context', 'do_not_rewrite'] },
    design: { sections: ['visual_components', 'design_specs', 'assets_affected', 'tokens'] },
    spike:  { sections: ['research_scope', 'findings', 'risks', 'recommendation', 'effort_estimate'], readOnly: true },
  },
}
```

---

### D5 — Módulo de arquitectura (`src/architecture/`)

**`detector.js`** — analiza el ticket y `docs/architecture.md` y determina si hay impacto:
```js
async function detectArchitecturalImpact(ticket, architectureDoc) {
  // Señales de impacto:
  // - Nueva integración externa no documentada
  // - Cambio de interfaz entre módulos
  // - Nuevo patrón no presente en architecture.md
  // - Nueva capa o servicio al sistema
  return { hasImpact: boolean, signals: string[], proposedDiff: string }
}
```

**`diff.js`** — genera `progress/arch_diff_<ticket>.md` con el cambio propuesto por el Arquitecto.

**`wizard.js`** — entrevista para proyecto desde cero:
```js
const ARCHITECTURE_QUESTIONS = [
  'Stack tecnológico principal (lenguajes, frameworks)',
  'Patrón arquitectural (MVC, Clean, Hexagonal, etc.)',
  'Integraciones externas conocidas desde el inicio',
  'Base de datos y estrategia de persistencia',
  'Restricciones de infraestructura o despliegue',
]
```

**Flujo de aprobación de cambio arquitectural:**
```js
// [A] Aprobar → crea Dev Task en EPIC-01 → aplica diff → commit → reanuda
// [R] Revisar → abre Modo A con Arquitecto → loop hasta [A] o [X]
// [X] Rechazar → descarta diff → bloquea ticket → harness scan cuando corrijan
```

---

### D6 — Planning mode (Epic/Feature sin hijos)

```js
// [A] Agente propone → CLI crea en Jira todos los aprobados
// [M] Manual → CLI espera → usuario crea en Jira → harness scan
// [H] Híbrido → agente propone → usuario selecciona cuáles → CLI crea solo esos

async function createProposedTickets(proposals, parentId, approved) {
  for (const ticket of proposals.filter(t => approved.includes(t.id))) {
    await jira.createIssue({
      ...ticket,
      parent: { key: parentId },
      labels: ['harness:ready', ticket.harness_label],
    })
  }
}
```

**Modo Coordinación (con hijos):** CLI construye árbol desde `issuelinks`, detecta dependencias `blocks`/`is blocked by` y sugiere siguiente ticket con advertencia si hay dependencias no resueltas.

---

### D7 — Contrato agente ↔ CLI

```
progress/discovery_<f>.md       ← discovery (secciones validadas por tipo)
progress/context_<f>.md         ← árbol de jerarquía construido por CLI
progress/arch_diff_<f>.md       ← diff arquitectural propuesto por Arquitecto
progress/spec_<f>.json          ← spec_author
progress/impl_<f>.json          ← implementer / programador
progress/qa_matrix_<f>.md       ← qa
progress/review_<f>.json        ← reviewer
progress/proposals_<f>.md       ← agente cuando ofrece alternativas
progress/roast_<f>.md           ← humano vía harness roast
progress/blocked_<f>.md         ← detalle completo de bloqueo
```

**Schema `impl_<f>.json`:**
```js
z.object({
  feature: z.string(),
  files_modified: z.array(z.string()),
  tests_run: z.array(z.object({
    name: z.string(),
    status: z.enum(['passed', 'failed', 'skipped']),
    jira_test_case_id: z.string(),
  })),
  requirements_trace: z.record(z.string(), z.string()),
  notes: z.string().optional(),
})
```

---

### D8 — Test Cases (`src/jira/testCases.js`)

```js
// Labels obligatorios (categoría — uno exactamente):
// harness:tc-automated | harness:tc-manual

// Labels opcionales (granularidad — cero o más):
// harness:tc-unit | harness:tc-integration | harness:tc-e2e
// harness:tc-security | harness:tc-volume

async function createTestCase(ticketId, test) {
  return jira.createIssue({
    issuetype: { name: 'Test' },
    summary: test.name,
    description: test.steps,
    labels: [test.category, ...test.granularity],
    parent: { key: ticketId },
  })
}

async function validateAllTestCasesPassed(ticketId) {
  const tcs = await getLinkedTestCases(ticketId)
  const pending = tcs.filter(tc => !['Pass', 'Done'].includes(tc.status))
  return { canMerge: pending.length === 0, pending }
}
```

---

### D9 — Transiciones Jira (`src/jira/transitions.js`)

```js
async function transition(ticketId, slot, comment) {
  const transitionId = config.jira.transitions[slot]
  if (transitionId) {
    await jira.doTransition(ticketId, transitionId)
  } else {
    // Fallback: comentario en Jira documentando el cambio esperado
    await jira.addComment(ticketId, `[harness] Transición esperada: ${slot}. ${comment}`)
    await progress.appendHistory(`Transition fallback: ${slot} on ${ticketId}`)
  }
}
```

---

### D10 — Labels (`src/jira/labels.js`)

```js
const HARNESS_LABELS = {
  READY:        'harness:ready',
  DEV:          'harness:dev',
  DESIGN:       'harness:design',
  SPIKE:        'harness:spike',
  ARCHITECTURE: 'harness:architecture',
  BLOCKED:      'harness:blocked',
}

async function blockTicket(ticketId, reason, bugId) {
  await addLabel(ticketId, HARNESS_LABELS.BLOCKED)
  await addComment(ticketId,
    `[harness:blocked] ${reason}. Referencia: progress/blocked_${ticketId}.md. Bug: ${bugId}`)
}

async function unblockTicket(ticketId, resolution) {
  await removeLabel(ticketId, HARNESS_LABELS.BLOCKED)
  await addComment(ticketId, `[harness:unblocked] ${resolution}`)
}

// Limpieza defensiva al inicio de harness start
async function cleanStaleBlockedLabel(ticketId, localStatus) {
  const labels = await getTicketLabels(ticketId)
  if (labels.includes(HARNESS_LABELS.BLOCKED) && localStatus !== 'blocked') {
    await removeLabel(ticketId, HARNESS_LABELS.BLOCKED)
    await progress.appendHistory(`Stale harness:blocked removed from ${ticketId}`)
  }
}
```

---

### D11 — Máquina de estados

```
pending → spec_ready → in_progress → done
                           ↕    ↕
                        paused  blocked
```

| Transición | Trigger |
|---|---|
| pending → spec_ready | harness approve docs |
| spec_ready → in_progress | inicio implementación |
| in_progress → done | harness approve merge (todos TC en Pass) |
| in_progress ↔ paused | harness pause / resume |
| in_progress → blocked | 5 fallos en bucle o rechazo arquitectural |
| blocked → in_progress | harness unblock (agente confirma fix) |

---

### D12 — JQL base

```js
function buildJQL(config, allFlag = false) {
  const assigneeFilter = config.jira.filter_by_assignee && !allFlag
    ? 'AND assignee = currentUser()'
    : ''
  const excluded = config.jira.excluded_statuses?.length
    ? `AND status not in ("${config.jira.excluded_statuses.join('","')}")`
    : ''
  return `project = "${config.jira.project}"
    AND labels = "harness:ready"
    ${assigneeFilter}
    AND statusCategory != done
    ${excluded}
    ORDER BY priority DESC`
}
```

---

### D13 — harness scan

```js
// src/commands/scan.js
async function scan(ticketId) {
  const children = await jira.getChildren(ticketId)
  const validated = await Promise.all(children.map(validate))
  const errors = validated.filter(v => !v.valid)
  if (errors.length) showValidationErrors(errors)
  await featureList.incorporateChildren(children)
  showTree(ticketId, children)
}
```

---

### D14 — Retrofit Scanner

Analiza: `docker-compose*.yml`, `package.json`, `requirements.txt`, `.env.example`, `Makefile`, `*.yaml` en raíz. Genera `ADAPTATION.md` con secciones: Inventario / Harness necesita / Conflictos (🟢/🟡/🔴). Conflictos 🔴 bloquean init hasta resolución.
