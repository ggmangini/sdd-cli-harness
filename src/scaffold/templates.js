export function getBaseTemplates(projectKey = '') {
  return {
    'CLAUDE.md': `# Project Instructions for Claude Code

This project uses harness-sdd-cli for Spec Driven Development.

## Agent Roles
@.harness/agents/prompts/leader.md

## Flow
1. Always read \`progress/current.md\` before starting any task
2. Write outputs to the files specified in your role instructions
3. Never transition state directly — the CLI manages state
4. Follow the schema exactly for your output files
5. Never run destructive git (reset --hard, checkout -- ., clean, stash drop, push --force): git is owned by the CLI; a dirty tree is live work from another ticket — report it, never clean it
6. Only files under project.source_paths, project.source_exceptions or progress/<ticket>/ are ticket work; never declare node_modules, dist, build, tooling generado, feature_list.json or config local
7. progress/<ticket>/ is mandatory and always committed; feature_list.json is a local projection, never committed
8. Run /harness-setup once per project to declare the source/no-source boundary; the CLI applies it in commit, impact and stash
9. Version changes: read the project structured version contract. Default no change.
   Only a target explicitly named by the ticket may change; a release mention in prose does not authorize a change.
   External/system targets are never changed automatically. The CLI applies only what the project delegates.
10. To correct only the release decision, update discovery/review and re-run \`harness approve merge\`; do not redo the whole flow
11. Tickets proposed in \`discovery.json.tickets_to_create\` or \`arch_diff.md\` need \`create\`/\`harness_ready\` decided by the human via \`question\`; never create tickets or labels without that decision
12. Questions: only the leader may ask; subagents write open_questions and stop.
13. Execution evidence: tests_run is for TCs; gates is for build/apply/upgrade. Gate 2 executes once and consumes QA evidence.
14. Background: do not end a turn with live children; use the supervised broker.

## Project: ${projectKey}
`,

    'AGENTS.md': `# Project Instructions for OpenCode

This project uses harness-sdd-cli for Spec Driven Development.

## Agent Roles
@.harness/agents/prompts/leader.md

## Flow
1. Always read \`progress/current.md\` before starting any task
2. Write outputs to the files specified in your role instructions
3. Never transition state directly — the CLI manages state
4. Follow the schema exactly for your output files
5. Never run destructive git (reset --hard, checkout -- ., clean, stash drop, push --force): git is owned by the CLI; a dirty tree is live work from another ticket — report it, never clean it
6. Only files under project.source_paths, project.source_exceptions or progress/<ticket>/ are ticket work; never declare node_modules, dist, build, tooling generado, feature_list.json or config local
7. progress/<ticket>/ is mandatory and always committed; feature_list.json is a local projection, never committed
8. Run /harness-setup once per project to declare the source/no-source boundary; the CLI applies it in commit, impact and stash
9. Version changes: read the project structured version contract. Default no change.
   Only a target explicitly named by the ticket may change; a release mention in prose does not authorize a change.
   External/system targets are never changed automatically. The CLI applies only what the project delegates.
10. To correct only the release decision, update discovery/review and re-run \`harness approve merge\`; do not redo the whole flow
11. Tickets proposed in \`discovery.json.tickets_to_create\` or \`arch_diff.md\` need \`create\`/\`harness_ready\` decided by the human via \`question\`; never create tickets or labels without that decision

## Project: ${projectKey}
`,

    'CHECKPOINTS.md': `# Checkpoints

Tracks human approvals in the SDD flow.

| Gate | Command | Date | Approved By |
|------|---------|------|-------------|
| Docs | harness approve docs | — | — |
| Tests | harness approve tests | — | — |
| Merge | harness approve merge | — | — |
`,

    'feature_list.json': '[\n]\n',

    'progress/current.md': `# Current Task

_No active task. Run: harness start <TICKET-ID>_
`,

    'progress/history.md': `# History

`,

    'docs/conventions.md': `<!-- harness-doc: docs/conventions.md v1 -->
# Conventions

## Naming Convention for Jira Tickets (Guide — not restrictive)

| Type | Structure | Example |
|------|-----------|---------|
| Epic | \`{Área}: {Objetivo macro}\` | \`Autenticación: Sistema de login multi-factor\` |
| Feature | \`{Módulo}: {Capacidad que habilita}\` | \`Pagos: Suscripciones recurrentes con Stripe\` |
| Story/US | \`{Funcionalidad}: {Resultado esperado}\` | \`Recuperación de contraseña: Restablecimiento via email\` |
| Bug | \`{Componente}: {Qué falla} en {contexto}\` | \`Login: Token expira antes de tiempo en Safari móvil\` |
| Dev Task | \`{Módulo}: {Acción técnica concreta}\` | \`Auth: Implementar refresh token con rotación automática\` |
| Design Task | \`{Componente}: {Entregable visual}\` | \`DatePicker: Soporte para rangos de fecha y estado disabled\` |
| Spike | \`{Tema}: {Pregunta a responder}\` | \`Fetch API: ¿Podemos reemplazar Axios sin romper interceptors?\` |

## Harness Labels

| Label | Purpose |
|-------|---------|
| \`harness:ready\` | Ticket is ready to be processed by the CLI |
| \`harness:dev\` | Development task behavior |
| \`harness:design\` | Design task behavior |
| \`harness:spike\` | Read-only investigation |
| \`harness:architecture\` | Architecture Base Epic marker |
| \`harness:blocked\` | Managed by CLI only |

## Test Case Labels

| Label | Purpose |
|-------|---------|
| \`harness:tc-automated\` | Executed by agent |
| \`harness:tc-manual\` | Executed by human |
| \`harness:tc-unit\` | Unit test |
| \`harness:tc-integration\` | Integration test |
| \`harness:tc-e2e\` | End-to-end test |
| \`harness:tc-security\` | Security test |
| \`harness:tc-volume\` | Volume/load test |
`,

    'docs/specs.md': `<!-- harness-doc: docs/specs.md v2 -->
# Specs Reference

EARS notation guide for acceptance criteria:

- \`THE SYSTEM SHALL {action}\`
- \`THE <subject> SHALL {action}\`
- \`WHEN {trigger} THE SYSTEM SHALL {action}\`
- \`IF {condition} THEN THE SYSTEM SHALL {action}\`
- \`WHERE {feature} IS PRESENT THE SYSTEM SHALL {action}\`
- \`WHILE {state} THE SYSTEM SHALL {action}\`

## Contracts
- requirements.md incluye description/request/response/errors/invariantes del contrato, no solo el nombre.
- A task that modifies a path that does not exist must start with "Crear <path>"; a later task may modify a file created earlier.
`,

    'docs/verification.md': `<!-- harness-doc: docs/verification.md v1 -->
# Verification

## Test Traceability
Every requirement R{n} must map to at least one test case.

| Requirement | Test Case | Status |
|-------------|-----------|--------|

## Evidence
- tests_run: TC evidence; requires jira_test_case_id.
- gates: build/apply/upgrade evidence; requires command/status/run_id.
- Execution evidence is not product scope for review.

## Execution budget
- live-* and mutating checks declare timeout_ms or use the project type default.
| — | — | — |
`,

    'docs/core/README.md': `# Core staging

Artefactos listos para promover al core global:

- Un \`<artefacto>.core.md\` por artefacto.
- El artefacto original puede vivir en \`src/\`, \`scripts/\` o \`docs/\`.
- \`harness promote <ruta> --category <tipo>\` busca la ficha junto al artefacto
  o en este directorio.
- Declara identidad/alcance con \`--name\`, \`--applies-to\`,
  \`--source-version\` y relaciones con \`--related\`.
`,
  }
}

export function getGitignoreContent() {
  return [
    'mcp.config.json',
    'harness.config.local.json',
    'feature_list.json',
    'progress/current.md',
    'progress/*/fails/*.draft.json',
    '.harness/',
    '.harness/tooling.json',
    '.claude/',
    '.opencode/',
    'AGENTS.md',
    'CLAUDE.md',
    '.harness/graphify/',
    '.harness/graphify-index.json',
    '.harness/telemetry/',
    '.harness/index-queue.json',
    '.harness/agents/backup/',
    'node_modules/',
    '.env',
    '.env.local',
  ]
}
