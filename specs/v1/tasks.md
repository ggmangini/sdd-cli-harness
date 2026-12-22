# Tasks — harness-sdd-cli v1
> Versión 5. Bloques 0–12 vigentes de v4. Bloques 13–20 son nuevos.
> Agente marca [x] al completar. Cada tarea referencia sus requisitos.

---

## Bloque 13 — Graphify Core

- [ ] **T13.1** Crear `src/config/global.js`: `loadGlobalConfig()`, `saveGlobalConfig()`, constantes `HARNESS_CORE_PATH`. Crea `~/.harness/config.json` con defaults si no existe. `[R21.1, R21.2, D18]`

- [ ] **T13.2** Crear `src/graphify/client.js`: `getChromaClient()`, `embedText()`, `queryCollection()`, `addToCollection()`. Usar ChromaDB JS client + Ollama fetch para embeddings con `nomic-embed-text`. `[R18.2, D15]`

- [ ] **T13.3** Crear `src/graphify/taxonomy.js`: `queryLevel2(queryText, projectId)`, `queryLevel3(queryText)`, `queryLevel4(queryText)`, `getQueryDepth(ticketType, labels)`. `[R18.3, R18.7, D15]`

- [ ] **T13.4** Crear `src/graphify/context.js`: `buildGraphifyContext(ticketId, ticketType, labels)` → string con bloque `[GRAPHIFY CONTEXT]` formateado. `[R18.5, R18.6, D15]`

- [ ] **T13.5** Actualizar `src/commands/start.js`: llamar `buildGraphifyContext()` e inyectar al final de `progress/current.md` antes de escribirlo para el agente. `[R18.5]`

- [ ] **T13.6** Crear `src/graphify/hooks.js`: `installGitHooks(cwd)` que escribe `.git/hooks/post-commit` y `.git/hooks/post-merge` con `harness graphify-index --level 2` y los hace ejecutables. `[R18.4, D15]`

- [ ] **T13.7** Añadir subcomando `harness graphify-index --level <2|3>` en `bin/harness.js` que indexa el código del proyecto en la colección ChromaDB del nivel especificado. `[R18.4]`

- [ ] **T13.8** Crear `src/graphify/validator.js`: `validateCoreMd(content, category)` que verifica que el `.core.md` tenga todas las secciones requeridas según la categoría. `[R18.9, R18.10, D15]`

- [ ] **T13.9** Crear `src/graphify/templates.js`: `getCoreMdTemplate(category)` que retorna la plantilla vacía estructurada para cada categoría (`component`, `lesson`, `guideline`, `decision`). `[R18.10, D15]`

- [ ] **T13.10** Crear `src/graphify/promote.js`: flujo completo `promoteToCore(filePath, category)`: validar `.core.md` → mostrar al humano → `[A]/[E]/[X]` → copiar a `~/.harness_core/` → versionar sin borrar → marcar `superseded` versión anterior → indexar en ChromaDB Nivel 3 → crear ticket Jira. `[R18.8, R18.9, R18.11, D15]`

- [ ] **T13.11** Crear `src/commands/promote.js` y registrar `harness promote <path> --category <tipo>` en `bin/harness.js`. `[R18.8]`

- [ ] **T13.12** Crear `src/commands/review.js` e implementar `harness review-decisions`: leer todos los `.core.md` de `~/.harness_core/decisions/`, filtrar `review_after < hoy`, mostrar tabla con nombre/proyecto/fecha/trade-off. `[R18.12]`

- [ ] **T13.13** Actualizar `src/scaffold/agentRoles.js` — prompt `programador.md`: añadir sección de `.core.md` como output obligatorio cuando el agente modifica componentes reutilizables. `[R18.13]`

- [ ] **T13.14** Actualizar `src/scaffold/agentRoles.js` — prompt `qa.md`: añadir secciones de matriz destructiva (Fuzzing, Volumen 100MB, Caos/Timeout, Seguridad), tests Playwright, y tests de workflow n8n. `[R19.1, D17]`

- [ ] **T13.15** Actualizar `harness init` (todos los modos): llamar `installGitHooks(cwd)` al finalizar el scaffold. Verificar Ollama y ChromaDB disponibles — incluir en checklist de entorno. `[R18.4, R21.1]`

---

## Bloque 14 — GitHub Client

- [ ] **T14.1** Crear `src/github/client.js`:
  - `initGitHubClient(token)` — inicializa con token PAT
  - `createPR({ title, head, base, body })` → retorna PR con número
  - `mergePR(prNumber, method = 'squash')` → squash merge
  - `getRepo(owner, repo)` → metadata del repo
  - `createTag(tag, sha)` → crea tag de versión
  - `pushTag(tag)` → push del tag al remoto
  `[R20.6, R20.7, R20.8, D16]`

- [ ] **T14.2** Actualizar `src/commands/approve.js` — gate merge:
  1. `githubClient.createPR()` con título `<TICKET>: <summary>`
  2. `githubClient.mergePR(pr.number, 'squash')`
  3. `git checkout main && git pull`
  4. `git branch -d <TICKET>` (solo local)
  5. Crear y pushear tag de versión
  `[R20.6, R20.7, R20.8]`

---

## Bloque 15 — QA Real Simulation

- [ ] **T15.1** Crear `src/qa/playwright.js`:
  - `runPlaywrightTests(featureId, options)` — ejecuta `npx playwright test` en `progress/playwright_<featureId>/`
  - Modo headed por default, `--headless` como flag
  - Si hay fallos: ejecuta `npx playwright show-report` automáticamente
  - Retorna resultados parseados para actualizar Jira TC
  `[R19.2, R19.3, D17]`

- [ ] **T15.2** Crear `src/qa/n8n.js`:
  - `testWorkflow(workflowId, payload, mcp)` — activa temp → ejecuta → polling Active Executions → desactiva → retorna Pass/Fail
  - `activateWorkflow(workflowId, mcp)` — activación definitiva en approve merge
  - `createOrUpdateWorkflow(workflowData, mcp)` — crea o actualiza workflow en n8n
  `[R19.5, R19.6, D16]`

- [ ] **T15.3** Actualizar `src/commands/approve.js` — gate tests:
  - Detectar si existen tests Playwright en `progress/playwright_<featureId>/`
  - Si existen: ejecutar `runPlaywrightTests(featureId)`
  - Detectar si el feature tiene workflows n8n en config
  - Si tiene: ejecutar `testWorkflow()` por cada workflow
  - Resultados actualizan TC en Jira
  `[R19.2, R19.5]`

- [ ] **T15.4** Actualizar `src/commands/approve.js` — gate merge:
  - Para cada workflow n8n del feature: `activateWorkflow(workflowId, mcp)`
  `[R19.6]`

- [ ] **T15.5** Actualizar `harness init`: verificar `npx playwright --version`. Si no está disponible, añadir al checklist de entorno: `npm install -g playwright && npx playwright install chromium`. `[R19.4]`

---

## Bloque 16 — Deploy Adapters

- [ ] **T16.1** Instalar dependencias nuevas: `node-ssh` (SSH), `rsync` wrapper. `[D16]`

- [ ] **T16.2** Crear `src/deploy/adapters/root.js`:
  - `deploy(target, env, cwd)` — SSH → git pull → docker compose up --build
  - `rollback(target, tag, cwd)` — SSH → git checkout tag → docker compose up
  - Health check post-deploy
  `[R20.2, R20.4, R20.5, D16]`

- [ ] **T16.3** Crear `src/deploy/adapters/panel.js`:
  - `deploy(target, env, cwd)` — SSH + git pull + docker compose (CloudPanel)
  - Detección del tipo de panel por `target.panel_type`
  `[R20.2, D16]`

- [ ] **T16.4** Crear `src/deploy/adapters/restricted.js`:
  - `deploy(target, env, cwd)` — build del proyecto → rsync/SFTP al servidor
  - `detectBuildCommand(cwd)` — detecta `npm run build`, `composer install`, etc.
  - Verifica respuesta HTTP 200 post-deploy
  `[R20.2, D16]`

- [ ] **T16.5** Crear `src/deploy/adapters/n8n.js`:
  - `deploy(target, env, cwd)` — activa workflows via MCP
  - Reutiliza `src/qa/n8n.js` para las llamadas
  - Sin rollback (workflows se gestionan en la UI de n8n)
  `[R20.2, R20.11, D16]`

- [ ] **T16.6** Crear `src/deploy/adapters/gcp.js`: detecta `gcloud` CLI, ejecuta `gcloud run deploy` con el servicio configurado. `[R20.2, R20.10]`

- [ ] **T16.7** Crear `src/deploy/adapters/aws.js`: detecta `aws` CLI, ejecuta según tipo de target (`ecs` o `ec2`). `[R20.2, R20.10]`

- [ ] **T16.8** Crear `src/deploy/adapters/azure.js`: detecta `az` CLI, ejecuta según tipo de target. `[R20.2, R20.10]`

- [ ] **T16.9** Crear `src/deploy/index.js`: `deployAll(env, cwd)`, `loadAdapter(type)`, tabla de resultados. `[R20.1, D16]`

- [ ] **T16.10** Crear `src/commands/deploy.js` e implementar `harness deploy [--env prod|staging] [--target nombre]`. `[R20.1]`

- [ ] **T16.11** Crear `src/commands/rollback.js` e implementar `harness rollback <tag> [--target nombre]`. `[R20.5]`

- [ ] **T16.12** Registrar `harness deploy` y `harness rollback` en `bin/harness.js`. `[R20.1]`

- [ ] **T16.13** Actualizar wizard de `harness init`: añadir sección de deployment al final del wizard, campo por campo, con detección automática de CLIs de cloud disponibles. `[R20.9, R20.10]`

- [ ] **T16.14** Actualizar wizard de `harness init`: añadir sección de n8n si el proyecto lo requiere (URL + API key). Detectar si es Community Edition (no tiene variables de entorno, usa sección Credentials de UI). `[R20.9]`

---

## Bloque 17 — Detección de Integraciones

- [ ] **T17.1** Crear `src/integrations/detector.js`: `checkNewIntegrations(discoveryOutput, cwd)`. `[R22.2, D19]`

- [ ] **T17.2** Crear `src/integrations/wizard.js`: `runIntegrationWizard(integration, cwd)` con schemas para `stripe`, `sendgrid`, `n8n`, `supabase` y genérico para sistemas desconocidos. `[R22.3, D19]`

- [ ] **T17.3** Actualizar `src/config/schema.js`: añadir `new_integrations_detected` al `DiscoveryOutputSchema`. `[R22.1, D19]`

- [ ] **T17.4** Actualizar `src/commands/start.js`: después de validar Discovery output, llamar `checkNewIntegrations()` y si hay sin configurar, mostrar menú `[C]/[S]/[X]` y ejecutar wizard si corresponde. `[R22.2, R22.3]`

- [ ] **T17.5** Actualizar `src/commands/approve.js`: verificar integraciones en gates docs, tests y merge. `[R22.4]`

---

## Bloque 18 — Infraestructura Global

- [ ] **T18.1** Crear `src/config/global.js` completo con `loadGlobalConfig()`, `saveGlobalConfig()`, constantes de paths. `[R21.1, R21.2, D18]`

- [ ] **T18.2** Actualizar `harness init` (todos los modos): crear `~/.harness/config.json` con defaults si no existe. Preguntar al humano si quiere personalizar puerto ChromaDB y URL Ollama. `[R21.1, R21.2]`

- [ ] **T18.3** Actualizar checklist de entorno en `harness init`: verificar Ollama disponible (`ollama list`), verificar ChromaDB disponible (ping al puerto configurado), verificar que `nomic-embed-text` está descargado en Ollama. `[R18.2]`

---

## Bloque 19 — Tests de integración nuevos módulos

- [ ] **T19.1** Tests: `buildGraphifyContext()` con ticket tipo Story retorna secciones Nivel 2+3+4; con Epic retorna solo 3+4. `[R18.7]`

- [ ] **T19.2** Tests: `validateCoreMd()` pasa con secciones completas por categoría; falla con secciones faltantes. `[R18.10]`

- [ ] **T19.3** Tests: `promoteToCore()` — versioning sin borrar versiones anteriores; versión anterior marcada `superseded`. `[R18.11]`

- [ ] **T19.4** Tests: `harness review-decisions` lista solo decisiones con `review_after` pasada. `[R18.12]`

- [ ] **T19.5** Tests: `checkNewIntegrations()` detecta sistema no configurado en `mcp.config.json`. `[R22.2]`

- [ ] **T19.6** Tests: `deployAll()` con mock SSH ejecuta los targets en orden. `[R20.1]`

- [ ] **T19.7** Tests: `testWorkflow()` activa → ejecuta → desactiva (mocks de n8n API). `[R19.5]`

- [ ] **T19.8** Tests: `createPR()` y `mergePR()` con mock GitHub API. `[R20.7, R20.8]`

- [ ] **T19.9** Tests: branch local eliminada después de merge; rama remota NOT eliminada. `[R20.6]`

- [ ] **T19.10** Tests: `runPlaywrightTests()` headed por default; retorna resultados parseados. `[R19.2]`

---

## Criterios de done para v1

- Todos los requisitos R1–R22 tienen test o verificación documentada.
- `harness promote` requiere `[A]` explícito — nunca hace promote silencioso.
- Bloque `[GRAPHIFY CONTEXT]` presente en `progress/current.md` en toda ejecución de `harness start`.
- `harness deploy` ejecuta targets en orden, reporta cada uno independientemente.
- `harness approve merge` crea PR, hace squash merge, elimina branch local, preserva remota.
- Playwright corre en headed por default, abre reporte automáticamente si hay fallos.
- Workflows n8n inactivos durante testing, activos solo tras `harness approve merge`.
- Wizard de integraciones se dispara automáticamente en cualquier punto del flujo.
- `harness review-decisions` lista solo decisiones con `review_after` pasado.
- Ningún archivo de agente contiene campo `model`.
- Zero-Data Loss: volúmenes jamás tocados en redeploy.
