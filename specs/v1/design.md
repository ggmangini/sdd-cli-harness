# Design — harness-sdd-cli v1
> Versión 5 — extiende v4 (D1–D14 vigentes) con D15–D19.

---

### D15 — Graphify / Context Engine

**Stack:**
```
Ollama (local)          → sirve nomic-embed-text en http://localhost:11434
ChromaDB (local)        → puerto configurable, default 8000
~/.harness/config.json  → configuración global compartida
```

**Estructura de directorios:**
```
~/.harness/
  config.json                    ← config global (puerto, modelo)

~/.harness_core/
  components/
    <nombre>/
      v1/
        <archivo>
        .core.md
        meta.json                ← { status, version, promoted_at, superseded_by? }
      v2/  ← active
  lessons/
  guidelines/
  decisions/
  corporate/                     ← Nivel 4, solo escritura manual humana

.harness/graphify/               ← Nivel 2, por proyecto, gitignoreado
  chroma/                        ← ChromaDB collections del proyecto
```

**Módulos nuevos:**
```
src/graphify/
  client.js       ← wrapper ChromaDB + Ollama embeddings
  taxonomy.js     ← query por nivel y tipo de ticket
  context.js      ← construye e inyecta bloque [GRAPHIFY CONTEXT]
  hooks.js        ← instala/actualiza git hooks
  promote.js      ← flujo completo de promote-to-core
  validator.js    ← valida .core.md por categoría
  templates.js    ← plantillas .core.md por categoría
  index.js        ← exports
```

**`src/graphify/client.js`:**
```js
import { ChromaClient } from 'chromadb'
import { loadGlobalConfig } from '../config/global.js'

export async function getChromaClient() {
  const config = await loadGlobalConfig()
  return new ChromaClient({
    path: `http://${config.chromadb.host}:${config.chromadb.port}`
  })
}

export async function embedText(text) {
  const config = await loadGlobalConfig()
  // Ollama embedding via fetch
  const res = await fetch(`${config.graphify.ollama_url}/api/embeddings`, {
    method: 'POST',
    body: JSON.stringify({ model: config.graphify.embedding_model, prompt: text })
  })
  const data = await res.json()
  return data.embedding
}

export async function queryCollection(collectionName, queryText, nResults = 5) {
  const client = await getChromaClient()
  const embedding = await embedText(queryText)
  try {
    const collection = await client.getCollection({ name: collectionName })
    return await collection.query({ queryEmbeddings: [embedding], nResults })
  } catch {
    return { documents: [[]], metadatas: [[]] }
  }
}

export async function addToCollection(collectionName, id, text, metadata) {
  const client = await getChromaClient()
  const embedding = await embedText(text)
  let collection
  try {
    collection = await client.getCollection({ name: collectionName })
  } catch {
    collection = await client.createCollection({ name: collectionName })
  }
  await collection.add({ ids: [id], embeddings: [embedding], documents: [text], metadatas: [metadata] })
}
```

**`src/graphify/context.js` — inyección en current.md:**
```js
export async function buildGraphifyContext(ticketId, ticketType, labels) {
  const depth = getQueryDepth(ticketType, labels)
  const queryText = await readDiscoverySummary(ticketId) ?? ticketId

  const sections = []

  if (depth.includes(4)) {
    const corporate = await queryCorporate(queryText)
    if (corporate.length) sections.push(formatSection('Nivel 4 — Lineamientos corporativos', corporate))
  }
  if (depth.includes(3)) {
    const core = await queryCore(queryText)
    if (core.length) sections.push(formatSection('Nivel 3 — Lecciones y componentes globales', core))
  }
  if (depth.includes(2)) {
    const project = await queryProject(queryText)
    if (project.length) sections.push(formatSection('Nivel 2 — Componentes del proyecto', project))
  }

  return sections.length
    ? `\n\n## [GRAPHIFY CONTEXT]\n\n${sections.join('\n\n')}`
    : ''
}
```

**`src/graphify/promote.js` — flujo completo:**
```js
export async function promoteToCore(filePath, category) {
  // 1. Verificar .core.md existe junto al archivo
  const coreMdPath = filePath.replace(/\.[^.]+$/, '.core.md')
  if (!exists(coreMdPath)) throw new Error(`Falta .core.md en ${coreMdPath}`)

  // 2. Validar secciones requeridas por categoría
  const coreMd = await readFile(coreMdPath)
  validateCoreMd(coreMd, category)

  // 3. Mostrar al humano y pedir confirmación
  console.log(coreMd)
  const { action } = await inquirer.prompt([{ type: 'list', name: 'action',
    message: '¿Aprobar promote?',
    choices: ['[A] Aprobar y promover', '[E] Editar metadata primero', '[X] Cancelar']
  }])
  if (action !== '[A] Aprobar y promover') return

  // 4. Versionar en ~/.harness_core/
  const name = basename(filePath, extname(filePath))
  const targetDir = join(HARNESS_CORE, `${category}s`, name)
  const version = await getNextVersion(targetDir)

  await ensureDir(join(targetDir, version))
  await copyFile(filePath, join(targetDir, version, basename(filePath)))
  await copyFile(coreMdPath, join(targetDir, version, '.core.md'))
  await writeFile(join(targetDir, version, 'meta.json'), JSON.stringify({
    status: 'active', version, promoted_at: new Date().toISOString()
  }))

  // Marcar versión anterior como superseded
  await supersedePrevious(targetDir, version)

  // 5. Indexar en ChromaDB Nivel 3
  const content = await readFile(coreMdPath)
  await addToCollection(`core_${category}s`, `${name}_${version}`, content, {
    name, version, category, promoted_at: new Date().toISOString()
  })

  // 6. Crear ticket en Jira bajo Epic de Arquitectura
  await createPromoteTicket(name, category, version)
}
```

**Git hooks instalados por `harness init`:**
```bash
# .git/hooks/post-commit
#!/bin/sh
harness graphify-index --level 2

# .git/hooks/post-merge
#!/bin/sh
harness graphify-index --level 2
```

---

### D16 — Deployment Multi-target

**Estructura de módulos:**
```
src/deploy/
  index.js              ← orquestador de targets
  secrets.js            ← sustitución dev→prod
  adapters/
    root.js             ← SSH + Docker Compose
    panel.js            ← CloudPanel API u otro panel
    restricted.js       ← rsync/SFTP
    n8n.js              ← MCP directo
    gcp.js              ← gcloud CLI
    aws.js              ← aws CLI
    azure.js            ← az CLI
src/commands/
  deploy.js
  rollback.js
```

**`src/deploy/index.js` — orquestador:**
```js
export async function deployAll(env = 'prod', cwd = process.cwd()) {
  const { harness } = await loadConfig(cwd)
  const targets = harness.deploy?.targets ?? []

  if (!targets.length) {
    throw new Error('No deploy targets configured. Add "deploy.targets" to harness.config.json')
  }

  const results = []
  for (const target of targets) {
    const spinner = ora(`Deploying ${target.name} via ${target.adapter}...`).start()
    try {
      const adapter = await loadAdapter(target.adapter)
      await adapter.deploy(target, env, cwd)
      spinner.succeed(`${target.name} deployed`)
      results.push({ name: target.name, status: 'ok' })
    } catch (err) {
      spinner.fail(`${target.name} failed: ${err.message}`)
      results.push({ name: target.name, status: 'error', error: err.message })
    }
  }
  return results
}
```

**`src/deploy/adapters/root.js` — SSH + Docker Compose:**
```js
import { NodeSSH } from 'node-ssh'

export async function deploy(target, env, cwd) {
  const { mcp } = await loadConfig(cwd)
  const ssh = new NodeSSH()

  await ssh.connect({
    host: target.host,
    username: target.user,
    privateKeyPath: mcp.deploy?.ssh_key ?? '~/.ssh/id_rsa'
  })

  // git pull
  await ssh.execCommand('git pull origin main', { cwd: target.path })

  // docker compose up (sin tocar volúmenes)
  await ssh.execCommand(
    `docker compose -f ${target.compose_file ?? 'docker-compose.yml'} up -d --build`,
    { cwd: target.path }
  )

  // health check
  await waitForHealthy(ssh, target)
  ssh.dispose()
}

export async function rollback(target, tag, cwd) {
  const ssh = await connectSSH(target, cwd)
  await ssh.execCommand(`git checkout ${tag}`, { cwd: target.path })
  await ssh.execCommand('docker compose up -d --build', { cwd: target.path })
  ssh.dispose()
}
```

**`src/deploy/adapters/n8n.js` — MCP directo:**
```js
export async function deploy(target, env, cwd) {
  const { mcp } = await loadConfig(cwd)
  const n8nClient = createN8nClient(mcp.n8n)

  for (const workflowId of target.workflows) {
    // Obtener workflow actual
    const workflow = await n8nClient.getWorkflow(workflowId)

    // Activar definitivamente
    await n8nClient.activateWorkflow(workflowId)
    console.log(chalk.green(`  ✓ Workflow ${workflow.name} activado en n8n`))
  }
}

export async function testWorkflow(workflowId, testPayload, mcp) {
  const client = createN8nClient(mcp.n8n)

  // Activar temporalmente
  await client.activateWorkflow(workflowId)

  // Ejecutar y esperar resultado
  const execution = await client.executeWorkflow(workflowId, testPayload)
  const result = await pollExecution(client, execution.id)

  // Desactivar
  await client.deactivateWorkflow(workflowId)

  return result
}

function createN8nClient(n8nConfig) {
  return {
    getWorkflow: (id) => fetch(`${n8nConfig.url}/api/v1/workflows/${id}`,
      { headers: { 'X-N8N-API-KEY': n8nConfig.api_key } }).then(r => r.json()),
    activateWorkflow: (id) => fetch(`${n8nConfig.url}/api/v1/workflows/${id}/activate`,
      { method: 'POST', headers: { 'X-N8N-API-KEY': n8nConfig.api_key } }),
    deactivateWorkflow: (id) => fetch(`${n8nConfig.url}/api/v1/workflows/${id}/deactivate`,
      { method: 'POST', headers: { 'X-N8N-API-KEY': n8nConfig.api_key } }),
    executeWorkflow: (id, payload) => fetch(`${n8nConfig.url}/api/v1/workflows/${id}/execute`,
      { method: 'POST', headers: { 'X-N8N-API-KEY': n8nConfig.api_key },
        body: JSON.stringify(payload) }).then(r => r.json()),
    getExecution: (id) => fetch(`${n8nConfig.url}/api/v1/executions/${id}`,
      { headers: { 'X-N8N-API-KEY': n8nConfig.api_key } }).then(r => r.json()),
  }
}
```

**`src/deploy/adapters/panel.js` — CloudPanel:**
```js
// CloudPanel API: https://www.cloudpanel.io/docs/v2/api/
export async function deploy(target, env, cwd) {
  const { mcp } = await loadConfig(cwd)
  const apiKey = mcp.deploy?.panel_token

  // Pull via SSH (CloudPanel expone SSH)
  const ssh = new NodeSSH()
  await ssh.connect({ host: target.host, username: target.user,
    privateKeyPath: mcp.deploy?.ssh_key })
  await ssh.execCommand('git pull origin main', { cwd: target.path })

  // Si hay docker-compose en el proyecto
  if (target.compose_file) {
    await ssh.execCommand(`docker compose up -d --build`, { cwd: target.path })
  }
  ssh.dispose()
}
```

**`harness deploy` command flow:**
```
harness deploy [--env prod|staging] [--target <nombre>]

1. Lee harness.config.json → targets[]
2. Si --target: ejecuta solo ese target
3. Si no: ejecuta todos en orden
4. Cada target: adapter.deploy(target, env, cwd)
5. Reporte final: tabla de resultados por target
6. Comenta en Jira: deploy completado (o fallido)
```

**`harness rollback <tag>` command flow:**
```
harness rollback v1.2.0 [--target <nombre>]

1. Verifica que el tag existe en git remoto
2. Para cada target (o el especificado):
   adapter.rollback(target, tag, cwd)
3. n8n target: no tiene rollback de workflows (solo deploy)
4. Comenta en Jira: rollback a v1.2.0 ejecutado
```

**Branch management en `harness approve merge`:**
```js
// src/commands/approve.js — gate merge

// 1. Crea PR via GitHub API
const pr = await githubClient.createPR({
  title: `${featureId}: ${ticket.fields.summary}`,
  head: featureId,
  base: 'main',
  body: buildPRBody(featureId, ticket, review)
})

// 2. Squash merge
await githubClient.mergePR(pr.number, 'squash')

// 3. Limpieza local
await git.checkout('main')
await git.pull('origin', 'main')
await git.deleteLocalBranch(featureId)
// NO borrar rama remota — preservar en GitHub

// 4. Crear tag de versión
const tag = await bumpVersion(cwd)
await git.addTag(tag)
await git.pushTags()
```

---

### D17 — QA Actualizado

**Prompt `qa.md` — nuevas secciones obligatorias:**
```
## Matriz Destructiva (obligatoria en todo feature)

### Fuzzing
Tests con inputs malformados, boundary values extremos,
null injection, unicode edge cases, arrays vacíos.

### Volumen
Datasets mínimo 100MB. Stress de endpoints con
carga concurrente (mínimo 50 requests simultáneos).

### Caos / Timeout
Servicios caídos, respuestas lentas (5s+),
conexiones interrumpidas, reintentos fallidos.

### Seguridad
SQL injection, XSS, auth bypass, path traversal,
CSRF, rate limit evasion, IDOR.

## Tests de UI Real (cuando aplica)
Usando Playwright — modo headed por default.
Escribir spec en: progress/playwright_<featureId>/

## Tests de Workflow n8n (cuando aplica)
Definir: workflow_id, trigger_payload, expected_result
El CLI ejecuta la prueba real vía Active Executions API.
```

**Integración Playwright en CLI:**
```js
// src/qa/playwright.js
export async function runPlaywrightTests(featureId, options = {}) {
  const { headless = false } = options
  const testDir = `progress/playwright_${featureId}`

  if (!await pathExists(testDir)) return { skipped: true }

  const args = ['playwright', 'test', testDir]
  if (headless) args.push('--headless')

  const result = await execCommand('npx', args)

  if (result.exitCode !== 0) {
    // Abrir reporte automáticamente si hay fallos
    execCommand('npx', ['playwright', 'show-report'])
  }

  const jsonReport = await readPlaywrightReport(featureId)
  return parsePlaywrightResults(jsonReport)
}
```

---

### D18 — Infraestructura de Capas

**`src/config/global.js`:**
```js
import { readFile, writeFile, pathExists, ensureDir } from 'fs-extra'
import { join } from 'path'
import os from 'os'

const GLOBAL_CONFIG_PATH = join(os.homedir(), '.harness', 'config.json')
const HARNESS_CORE_PATH  = join(os.homedir(), '.harness_core')

const DEFAULT_GLOBAL_CONFIG = {
  chromadb: { host: 'localhost', port: 8000 },
  graphify: {
    embedding_model: 'nomic-embed-text',
    ollama_url: 'http://localhost:11434'
  }
}

export async function loadGlobalConfig() {
  if (!await pathExists(GLOBAL_CONFIG_PATH)) {
    await ensureDir(join(os.homedir(), '.harness'))
    await writeFile(GLOBAL_CONFIG_PATH, JSON.stringify(DEFAULT_GLOBAL_CONFIG, null, 2))
    return DEFAULT_GLOBAL_CONFIG
  }
  return JSON.parse(await readFile(GLOBAL_CONFIG_PATH, 'utf8'))
}

export async function saveGlobalConfig(config) {
  await writeFile(GLOBAL_CONFIG_PATH, JSON.stringify(config, null, 2))
}

export { HARNESS_CORE_PATH }
```

---

### D19 — Detección de Nuevas Integraciones

**Schema actualizado de Discovery output:**
```js
// src/config/schema.js — actualizar DiscoveryOutputSchema
export const DiscoveryOutputSchema = z.object({
  feature:     z.string(),
  ticket_type: z.string(),
  sections:    z.record(z.string()),
  arch_impact: z.boolean().default(false),
  arch_signals: z.array(z.string()).default([]),
  new_integrations_detected: z.array(z.object({
    system: z.string(),
    reason: z.string(),
  })).default([]),
  completed_at: z.string(),
})
```

**`src/integrations/detector.js`:**
```js
export async function checkNewIntegrations(discoveryOutput, cwd) {
  const detected = discoveryOutput.new_integrations_detected ?? []
  if (!detected.length) return { hasNew: false }

  const { mcp } = await loadConfig(cwd)
  const unconfigured = detected.filter(i =>
    !isConfigured(i.system, mcp)
  )

  return { hasNew: unconfigured.length > 0, unconfigured }
}

function isConfigured(system, mcp) {
  const known = Object.keys(mcp).map(k => k.toLowerCase())
  return known.some(k => k.includes(system.toLowerCase()))
}
```

**`src/integrations/wizard.js`:**
```js
export async function runIntegrationWizard(integration, cwd) {
  const { mcp } = await loadConfig(cwd)
  const schema = INTEGRATION_SCHEMAS[integration.system]

  if (!schema) {
    console.log(chalk.yellow(`No hay wizard para ${integration.system}. Configura manualmente en mcp.config.json`))
    return
  }

  console.log(chalk.cyan(`\nConfigurando ${integration.system}:\n`))
  const values = {}
  for (const field of schema.fields) {
    const { value } = await inquirer.prompt([{
      type: field.secret ? 'password' : 'input',
      name: 'value',
      message: `${field.label}:`,
      mask: field.secret ? '*' : undefined,
    }])
    values[field.key] = value
  }

  mcp[integration.system] = values
  await saveMcpConfig(mcp, cwd)
  console.log(chalk.green(`  ✓ ${integration.system} configurado\n`))
}

// Schemas de integraciones conocidas
const INTEGRATION_SCHEMAS = {
  stripe:    { fields: [{ key: 'api_key_test', label: 'API Key (test)', secret: true },
                        { key: 'api_key_prod', label: 'API Key (prod)', secret: true },
                        { key: 'webhook_secret', label: 'Webhook secret', secret: true }] },
  sendgrid:  { fields: [{ key: 'api_key', label: 'API Key', secret: true },
                        { key: 'sender_email', label: 'Sender email verificado', secret: false }] },
  n8n:       { fields: [{ key: 'url', label: 'URL instancia n8n', secret: false },
                        { key: 'api_key', label: 'API Key n8n', secret: true }] },
  supabase:  { fields: [{ key: 'url', label: 'Supabase URL', secret: false },
                        { key: 'anon_key', label: 'Anon key', secret: true },
                        { key: 'service_role_key', label: 'Service role key', secret: true }] },
}
```

---

### Estructura de directorios completa v1

```
harness-sdd-cli/
├── bin/harness.js
├── src/
│   ├── commands/
│   │   ├── init.js, start.js, status.js, list.js
│   │   ├── sync.js, approve.js, roast.js
│   │   ├── pause.js, resume.js, unblock.js, scan.js
│   │   ├── deploy.js          ← nuevo
│   │   ├── rollback.js        ← nuevo
│   │   ├── promote.js         ← nuevo
│   │   └── review.js          ← nuevo (harness review-decisions)
│   ├── architecture/
│   │   ├── detector.js, diff.js, wizard.js
│   ├── discovery/
│   │   ├── runner.js, validator.js, planning.js
│   ├── jira/
│   │   ├── client.js, validator.js, diff.js
│   │   ├── testCases.js, labels.js, transitions.js
│   ├── github/
│   │   └── client.js          ← pendiente de implementar
│   ├── graphify/              ← nuevo módulo completo
│   │   ├── client.js, taxonomy.js, context.js
│   │   ├── hooks.js, promote.js, validator.js
│   │   ├── templates.js, index.js
│   ├── deploy/                ← nuevo módulo completo
│   │   ├── index.js, secrets.js
│   │   └── adapters/
│   │       ├── root.js, panel.js, restricted.js
│   │       ├── n8n.js, gcp.js, aws.js, azure.js
│   ├── qa/                    ← nuevo
│   │   ├── playwright.js
│   │   └── n8n.js
│   ├── integrations/          ← nuevo
│   │   ├── detector.js
│   │   └── wizard.js
│   ├── state/
│   │   ├── featureList.js, progress.js
│   ├── scaffold/
│   │   ├── generator.js, templates.js, agentRoles.js
│   ├── gates/
│   │   └── checkpoint.js
│   ├── retrofit/
│   │   └── scanner.js
│   └── config/
│       ├── loader.js, schema.js
│       └── global.js          ← nuevo
└── package.json
```
