# Tasks — Phase 1: Core Orchestrator
> Versión 4 — spec final para implementación.
> Agente marca [x] al completar. Cada tarea referencia sus requisitos.

---

## Bloque 0 — Setup

- [ ] **T0.1** Crear `package.json`: nombre `harness-sdd-cli`, ESM, bin `harness`, versión `0.1.0`. `[R1.1]`
- [ ] **T0.2** Crear `bin/harness.js` con shebang, commander, `--version` y ayuda. `[R1.1–R1.3]`
- [ ] **T0.3** Instalar dependencias: `commander`, `axios`, `zod`, `chalk`, `ora`, `simple-git`, `fs-extra`, `inquirer`, `systeminformation`. `[D2]`
- [ ] **T0.4** Crear `src/config/schema.js`: schemas Zod para `harness.config.json`, `mcp.config.json`, `feature_list.json`, outputs de agentes (`discovery`, `spec`, `impl`, `qa_matrix`, `review`, `proposals`, `arch_diff`). `[D7, R15.1]`
- [ ] **T0.5** Crear `src/config/loader.js`: carga y valida configs, verifica `mcp.config.json` en `.gitignore`. `[R17.1, R17.3]`

---

## Bloque 1 — Máquina de estados

- [ ] **T1.1** Crear `src/state/featureList.js`: `readList()`, `writeList()`, `getActive()`, `transition()`, `blockFeature()`, `unblockFeature()`, `pauseFeature()`, `resumeFeature()`. `[R10.1, D11]`
- [ ] **T1.2** Tabla de transiciones válidas con error descriptivo. `[R10.2, D11]`
- [ ] **T1.3** `getActive()`: error si hay feature en `in_progress` o `paused`. `[R10.3]`
- [ ] **T1.4** Crear `src/state/progress.js`: `appendHistory()`, `readCurrent()`, `writeCurrent()`, `writeRoast()`, `archiveRoast()`, `writeProposals()`, `readProposals()`, `writeBlocked()`, `writeArchDiff()`. `[R12.5, R14.2]`

---

## Bloque 2 — Integración Jira

- [ ] **T2.1** Crear `src/jira/client.js`: `getTicket()`, `getChildren()`, `createIssue()`, `addComment()`, `doTransition()`, `getTransitions()`, `getAllStatuses()`, `getLinkedIssues()`, `getMyself()`. `[R6.1–R6.7]`
- [ ] **T2.2** Crear `src/jira/validator.js`: `validateUS()`, `validateBug()`, `validateEpic()`, `validateTask()`. `[R7.1, R7.2]`
- [ ] **T2.3** Crear `src/jira/diff.js`: comparación `feature_list.json` vs Jira. `[R4.3]`
- [ ] **T2.4** Crear `src/jira/labels.js`: `addLabel()`, `removeLabel()`, `getTicketLabels()`, `blockTicket()`, `unblockTicket()`, `cleanStaleBlockedLabel()`. `[R10.4, R10.5, R10.7, D10]`
- [ ] **T2.5** Crear `src/jira/transitions.js`: `transition(ticketId, slot, comment)` con fallback a comment si `null`. `[R11.1, R11.2, D9]`
- [ ] **T2.6** Crear `src/jira/testCases.js`: `createTestCase()`, `updateTestCaseStatus()`, `getLinkedTestCases()`, `validateAllTestCasesPassed()`. `[R9.1–R9.4, D8]`
- [ ] **T2.7** Implementar `harness list`: JQL de D12 + tabla con ID/tipo/título/status Jira/status local/labels. Flag `--all`. `[R4.3]`
- [ ] **T2.8** Implementar `harness sync`: diff, tabla de discrepancias, prompts `[L]/[J]/[M]`, aplica en Jira o local, registra en history. `[R4.3]`

---

## Bloque 3 — GitHub

- [ ] **T3.1** Crear `src/github/client.js`: detección auth (PAT→SSH→wizard), `cloneRepo()`, `createPR()`, `getPRStatus()`, `pollPRMerged()`. `[R2.2, R2.3, R2.8]`
- [ ] **T3.2** Convención de commits en templates de rol: `PROJ-42: descripción`. `[D3]`

---

## Bloque 4 — Módulo de Arquitectura

- [ ] **T4.1** Crear `src/architecture/detector.js`: `detectArchitecturalImpact(ticket, architectureDoc)` → `{ hasImpact, signals, proposedDiff }`. `[R8.3, D5]`
- [ ] **T4.2** Crear `src/architecture/diff.js`: genera `progress/arch_diff_<ticket>.md` con cambio propuesto por el Arquitecto. `[R8.3, D5]`
- [ ] **T4.3** Crear `src/architecture/wizard.js`: entrevista con `ARCHITECTURE_QUESTIONS` para proyecto desde cero. `[R2.11, D5]`
- [ ] **T4.4** Implementar flujo de aprobación arquitectural en `src/commands/start.js`:
  - `[A]` → crea Dev Task en Epic Arquitectura → aplica diff → commit → reanuda. `[R8.4]`
  - `[R]` → Modo A con Arquitecto → loop hasta `[A]` o `[X]`. `[R8.5]`
  - `[X]` → descarta diff → bloquea ticket → instruye `harness scan`. `[R8.6]`

---

## Bloque 5 — Discovery

- [ ] **T5.1** Crear `src/discovery/runner.js`: `runDiscovery(ticketType, labels, feature)` usando `DISCOVERY_DEPTH`. `[R8.1, R8.2, D4]`
- [ ] **T5.2** Crear `src/discovery/validator.js`: `validateDiscovery(feature, ticketType, labels)`. `[R8.1]`
- [ ] **T5.3** Crear `src/discovery/planning.js`: modos `[A]/[M]/[H]` para Epic/Feature sin hijos, `createProposedTickets()`. `[R8.7–R8.10, D6]`
- [ ] **T5.4** Implementar modo Coordinación en `runner.js`: árbol de hijos, detección de dependencias `blocks`/`is blocked by`, advertencia con `[E]/[S]/[I]`. `[R8.11, D6]`
- [ ] **T5.5** Construir Context Tree en `src/commands/start.js`: escribe `progress/context_<feature>.md`. `[R6.7]`

---

## Bloque 6 — Scaffold

- [ ] **T6.1** Crear `src/scaffold/templates.js`: todos los archivos base incluyendo `harness.config.json` de D11 con `jira.architecture_epic_id: null`. `[R3.1, R3.7]`
- [ ] **T6.2** Crear `src/scaffold/agentRoles.js`: 6 prompts puros sin modelo, con schemas de output embebidos. `[R3.2, D3, D7]`
- [ ] **T6.3** Wrappers Claude Code en `.claude/agents/`. `[R3.3]`
- [ ] **T6.4** Wrappers OpenCode en `.opencode/agents/` con frontmatter YAML sin `model`. `[R3.4]`
- [ ] **T6.5** Crear `src/scaffold/generator.js`: `generateScaffold()`, pregunta antes de sobreescribir, detecta `docker-compose.yml`. `[R3.1–R3.6]`

---

## Bloque 7 — Wizards de init

- [ ] **T7.1** Wizard de statuses Jira: consulta, muestra tabla con categorías, pregunta exclusiones, guarda en `jira.excluded_statuses`. `[R4.4]`
- [ ] **T7.2** Wizard de transiciones: consulta todas las transiciones disponibles, mapea a los 5 slots de `jira.transitions`, guarda IDs. `[R4.5, R11.1]`
- [ ] **T7.3** Wizard de GitHub: `[S]/[N]` + auth `[T]/[K]/[M]`. `[R2.8]`
- [ ] **T7.4** Wizard de Epic Arquitectura Base: busca `harness:architecture` en Jira → si existe guarda ID → si no: `[C]/[M]`. Si `[C]` crea Epic + guarda en config. `[R2.10]`
- [ ] **T7.5** Implementar `harness init` (Desde Cero): orden obligatorio de R2.1. `[R2.1]`
- [ ] **T7.6** Implementar `harness init --remote`. `[R2.2, R2.3]`
- [ ] **T7.7** Implementar `harness init --oss`. `[R2.4]`
- [ ] **T7.8** Implementar `harness init --retrofit`. `[R2.5–R2.7]`
- [ ] **T7.9** Verificación de entorno al final de todos los modos. `[R2.9]`

---

## Bloque 8 — Retrofit Scanner

- [ ] **T8.1** Crear `src/retrofit/scanner.js`: analiza archivos de infraestructura, extrae puertos/servicios/variables/dependencias. `[R2.5, D14]`
- [ ] **T8.2** Generar `ADAPTATION.md` con semáforo 🟢/🟡/🔴. `[R2.5, D14]`
- [ ] **T8.3** Bloqueo en 🔴 con prompt `[A]/[B]`. `[R2.6, R2.7]`

---

## Bloque 9 — harness start y compuertas

- [ ] **T9.1** Implementar `harness start` completo: limpieza defensiva `harness:blocked` → descarga ticket → Context Tree → validación estructura → Discovery → check arquitectural (si aplica) → Jira `in_review` → espera confirmación humana. `[R8.1, R8.3, R11.1, R12.1]`
- [ ] **T9.2** Crear `src/gates/checkpoint.js`: `checkGate(gate, feature)`, `validateAgentOutput(role, feature)`. `[R12.2–R12.4, R15.1]`
- [ ] **T9.3** `harness approve docs`: verifica 3 archivos spec → Jira `in_progress`. `[R12.2, R11.1]`
- [ ] **T9.4** `harness approve tests`: verifica `qa_matrix` → crea test cases en Jira (T2.6). `[R12.3, R9.1]`
- [ ] **T9.5** `harness approve merge`:
  1. `validateAllTestCasesPassed()` → bloquea si hay TC pendientes.
  2. Muestra diff git + resumen tests + `review_<f>.json`.
  3. Jira `qa_status` (o comment).
  4. Espera confirmación tests manuales.
  5. `git merge` → Jira `done`. `[R12.4, R9.3, R11.1]`

---

## Bloque 10 — Bucle, feedback, pause, unblock, scan

- [ ] **T10.1** Contador de reintentos en `checkpoint.js`: máx 2 por output de agente, máx 5 en bucle de tests antes de `blockFeature()` + `blockTicket()`. `[R10.4, R15.2]`
- [ ] **T10.2** Detección de `proposals_<f>.md`: muestra opciones, `[D]` vuelve a Modo A. `[R14.1 Modo B]`
- [ ] **T10.3** `harness roast "<feedback>"`. `[R14.1 Modo D, R14.2]`
- [ ] **T10.4** `harness pause` y `harness resume`. `[R10.8, R10.9]`
- [ ] **T10.5** `harness unblock`: ejecuta agente → si pasa: `unblockTicket()` + `in_progress` → si falla: actualiza comment en Jira. `[R10.5, R10.6]`
- [ ] **T10.6** Implementar `harness scan <TICKET-ID>`: descarga hijos, valida, incorpora a `feature_list.json`, muestra árbol. `[R13.1, R13.2, D13]`

---

## Bloque 11 — harness status

- [ ] **T11.1** Implementar `harness status`: feature activa + paso + último agente + modos feedback disponibles + TC pendientes + estado Jira. `[R16.1]`

---

## Bloque 12 — Verificación final

- [ ] **T12.1** Tests: máquina de estados, todas las transiciones válidas e inválidas incluyendo `paused`. `[R10.1, R10.2]`
- [ ] **T12.2** Tests: `validator.js` Jira, válido e inválido por tipo. `[R7.1]`
- [ ] **T12.3** Tests: `diff.js`, sin conflictos y con los 3 tipos, aplicación de `[L]` y `[J]`. `[R4.3]`
- [ ] **T12.4** Tests: Discovery, secciones correctas por tipo incluyendo `harness:design`, `harness:spike`, Epic/Feature planning y coordinación. `[R8.2]`
- [ ] **T12.5** Tests: `validateAllTestCasesPassed()` con TC en Pass y con TC pendientes. `[R9.3]`
- [ ] **T12.6** Tests: `blockTicket()` → label + comment en Jira. `[R10.4]`
- [ ] **T12.7** Tests: `unblockTicket()` → remoción label + comment resolución. `[R10.5]`
- [ ] **T12.8** Tests: limpieza defensiva `harness:blocked` huérfano en `harness start`. `[R10.7]`
- [ ] **T12.9** Tests: `detectArchitecturalImpact()` con impacto y sin impacto. `[R8.3]`
- [ ] **T12.10** Tests: transiciones con `transition()` — slot configurado y slot null (fallback a comment). `[R11.2]`
- [ ] **T12.11** Tests: `harness scan` incorpora tickets válidos e inválidos. `[R13.1]`
- [ ] **T12.12** Verificar `npm install -g .` y `harness --version`. `[R1.1, R1.3]`
- [ ] **T12.13** `harness init` en directorio vacío: verificar todos los archivos R3.1–R3.6, ningún wrapper con campo `model`, `mcp.config.json` en `.gitignore`. `[R3.1–R3.6, R17.1]`
- [ ] **T12.14** Verificar que ningún archivo generado contiene strings de credenciales. `[R17.2]`

---

## Criterios de done para Phase 1

- Todos los requisitos R1–R17 tienen test o verificación documentada en `progress/impl_phase1.json`.
- `harness approve merge` bloqueado con TC pendientes sin excepción ni override.
- `harness:blocked` añadido y removido correctamente en todos los escenarios incluyendo limpieza defensiva.
- Cambio arquitectural pausa el flujo sin excepción y requiere decisión explícita `[A]/[R]/[X]`.
- Ningún archivo de agente contiene campo `model`.
- `harness init` desde cero completa con `docs/architecture.md` aprobado en menos de 5 minutos de interacción humana.
- `harness scan` incorpora correctamente tickets creados manualmente en Jira.
