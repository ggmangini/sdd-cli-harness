# Bloque 13 — Graphify / Context Engine

Lee primero: `specs/v1/requirements.md` secciones R18 y R21. Lee `specs/v1/design.md` sección D15 y D18.

## Dependencias a instalar primero
```bash
npm install chromadb node-fetch
```

## T13.1 — src/config/global.js

Crea este archivo exactamente:

```js
import fsExtra from 'fs-extra'
const { readFile, writeFile, pathExists, ensureDir } = fsExtra
import { join } from 'path'
import os from 'os'

const GLOBAL_DIR       = join(os.homedir(), '.harness')
const GLOBAL_CONFIG    = join(GLOBAL_DIR, 'config.json')
export const HARNESS_CORE_PATH = join(os.homedir(), '.harness_core')

const DEFAULTS = {
  chromadb: { host: 'localhost', port: 8000 },
  graphify:  { embedding_model: 'nomic-embed-text', ollama_url: 'http://localhost:11434' }
}

export async function loadGlobalConfig() {
  if (!await pathExists(GLOBAL_CONFIG)) {
    await ensureDir(GLOBAL_DIR)
    await writeFile(GLOBAL_CONFIG, JSON.stringify(DEFAULTS, null, 2))
    return DEFAULTS
  }
  return JSON.parse(await readFile(GLOBAL_CONFIG, 'utf8'))
}

export async function saveGlobalConfig(config) {
  await ensureDir(GLOBAL_DIR)
  await writeFile(GLOBAL_CONFIG, JSON.stringify(config, null, 2))
}
```

## T13.2 — src/graphify/client.js

```js
import { ChromaClient } from 'chromadb'
import { loadGlobalConfig } from '../config/global.js'

export async function getChromaClient() {
  const config = await loadGlobalConfig()
  return new ChromaClient({ path: `http://${config.chromadb.host}:${config.chromadb.port}` })
}

export async function embedText(text) {
  const config = await loadGlobalConfig()
  const res = await fetch(`${config.graphify.ollama_url}/api/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: config.graphify.embedding_model, prompt: text })
  })
  if (!res.ok) throw new Error(`Ollama embedding failed: ${res.status}`)
  const data = await res.json()
  return data.embedding
}

export async function queryCollection(collectionName, queryText, nResults = 5) {
  try {
    const client  = await getChromaClient()
    const embed   = await embedText(queryText)
    const col     = await client.getCollection({ name: collectionName })
    return col.query({ queryEmbeddings: [embed], nResults })
  } catch {
    return { documents: [[]], metadatas: [[]] }
  }
}

export async function addToCollection(collectionName, id, text, metadata = {}) {
  const client = await getChromaClient()
  const embed  = await embedText(text)
  let col
  try { col = await client.getCollection({ name: collectionName }) }
  catch { col = await client.createCollection({ name: collectionName }) }
  await col.add({ ids: [id], embeddings: [embed], documents: [text], metadatas: [metadata] })
}

export async function pingChroma() {
  try {
    const client = await getChromaClient()
    await client.heartbeat()
    return true
  } catch { return false }
}
```

## T13.3 — src/graphify/taxonomy.js

```js
import { queryCollection } from './client.js'
import os from 'os'
import { join } from 'path'

const CORE = join(os.homedir(), '.harness_core')

// Qué niveles consultar por tipo de ticket
export function getQueryDepth(ticketType, labels = []) {
  const t = ticketType.toLowerCase()
  if (t.includes('epic') || t.includes('feature')) return [3, 4]
  if (t.includes('bug'))                             return [2]
  if (t.includes('spike'))                           return [3, 4]
  return [2, 3, 4] // story, task, dev task, design task
}

export async function queryLevel4(queryText) {
  const results = await queryCollection('harness_corporate', queryText, 3)
  return formatResults(results, 4)
}

export async function queryLevel3(queryText) {
  const results = await queryCollection('harness_core', queryText, 5)
  return formatResults(results, 3)
}

export async function queryLevel2(queryText, projectId) {
  const collName = `project_${projectId.replace(/[^a-z0-9]/gi, '_')}`
  const results  = await queryCollection(collName, queryText, 5)
  return formatResults(results, 2)
}

function formatResults(results, level) {
  const docs  = results.documents?.[0] ?? []
  const metas = results.metadatas?.[0] ?? []
  return docs.map((doc, i) => ({
    level,
    content:  doc,
    metadata: metas[i] ?? {}
  })).filter(r => r.content)
}
```

## T13.4 — src/graphify/context.js

```js
import { getQueryDepth, queryLevel2, queryLevel3, queryLevel4 } from './taxonomy.js'
import chalk from 'chalk'

export async function buildGraphifyContext(ticketId, ticketType, labels = [], projectId = '') {
  const depth    = getQueryDepth(ticketType, labels)
  const sections = []

  try {
    if (depth.includes(4)) {
      const items = await queryLevel4(ticketId)
      if (items.length) sections.push(formatSection('Nivel 4 — Lineamientos corporativos', items))
    }
    if (depth.includes(3)) {
      const items = await queryLevel3(ticketId)
      if (items.length) sections.push(formatSection('Nivel 3 — Lecciones y componentes globales', items))
    }
    if (depth.includes(2) && projectId) {
      const items = await queryLevel2(ticketId, projectId)
      if (items.length) sections.push(formatSection('Nivel 2 — Componentes del proyecto', items))
    }
  } catch (err) {
    // Graphify es best-effort — si no está disponible, el flujo continúa
    console.log(chalk.gray(`  [Graphify] No disponible: ${err.message}`))
    return ''
  }

  if (!sections.length) return ''
  return `\n\n## [GRAPHIFY CONTEXT]\n\n${sections.join('\n\n')}`
}

function formatSection(title, items) {
  const lines = items.map(item => {
    const meta = item.metadata
    const label = meta.name ? `[${meta.category ?? 'item'}] ${meta.name}` : `[item]`
    const preview = item.content.split('\n').slice(0, 3).join(' ').slice(0, 200)
    return `- ${label}: ${preview}`
  })
  return `### ${title}\n${lines.join('\n')}`
}
```

## T13.5 — Actualizar src/commands/start.js

Después de escribir `progress/current.md` con las instrucciones de Discovery, añade:

```js
// Inyectar contexto Graphify
import { buildGraphifyContext } from '../graphify/context.js'

const graphifyContext = await buildGraphifyContext(
  ticketId,
  ticket.fields.issuetype.name,
  ticket.fields.labels ?? [],
  harness.project.jira_project
)

if (graphifyContext) {
  const current = await readCurrent(cwd)
  await writeCurrent(current + graphifyContext, cwd)
  console.log(chalk.gray('  [Graphify] Contexto inyectado en current.md'))
}
```

## T13.6 — src/graphify/hooks.js

```js
import fsExtra from 'fs-extra'
const { writeFile, ensureDir, chmod } = fsExtra
import { join } from 'path'

const HOOK_CONTENT = (level) => `#!/bin/sh\nharness graphify-index --level ${level}\n`

export async function installGitHooks(cwd) {
  const hooksDir = join(cwd, '.git', 'hooks')
  await ensureDir(hooksDir)

  const hooks = [
    { file: 'post-commit', level: 2 },
    { file: 'post-merge',  level: 2 },
  ]

  for (const hook of hooks) {
    const hookPath = join(hooksDir, hook.file)
    await writeFile(hookPath, HOOK_CONTENT(hook.level), 'utf8')
    await chmod(hookPath, '755')
  }
}
```

## T13.7 — Añadir subcomando en bin/harness.js

```js
program
  .command('graphify-index')
  .description('Indexa el proyecto en Graphify (ejecutado por git hooks)')
  .option('--level <n>', 'Nivel de indexación (2)', '2')
  .action(async (options) => {
    const { indexProject } = await import('../src/graphify/indexer.js')
    await indexProject(parseInt(options.level), process.cwd())
  })
```

Crea también `src/graphify/indexer.js`:

```js
import { addToCollection } from './client.js'
import simpleGit from 'simple-git'
import { join } from 'path'
import fsExtra from 'fs-extra'
const { readFile, pathExists } = fsExtra
import chalk from 'chalk'

export async function indexProject(level, cwd) {
  if (level !== 2) { console.log(chalk.yellow('Solo nivel 2 soportado actualmente')); return }

  const git = simpleGit(cwd)
  const log = await git.log(['--name-only', '-10'])

  const files = new Set()
  log.all.forEach(commit => commit.diff?.files?.forEach(f => files.add(f.file)))

  const { harness } = await import('../config/loader.js').then(m => m.loadHarnessConfig(cwd))
    .catch(() => ({ harness: { project: { jira_project: 'unknown' } } }))

  const projectId  = harness?.project?.jira_project ?? 'unknown'
  const collName   = `project_${projectId.replace(/[^a-z0-9]/gi, '_')}`

  let indexed = 0
  for (const file of files) {
    const fullPath = join(cwd, file)
    if (!await pathExists(fullPath)) continue
    if (file.includes('node_modules') || file.includes('.harness')) continue

    try {
      const content = await readFile(fullPath, 'utf8')
      if (content.length > 50000) continue // skip archivos muy grandes
      await addToCollection(collName, file, content, { file, project: projectId })
      indexed++
    } catch { /* best-effort */ }
  }

  console.log(chalk.gray(`  [Graphify] ${indexed} archivo(s) indexado(s) en Nivel 2`))
}
```

## T13.8-13.9 — src/graphify/validator.js y templates.js

```js
// validator.js
const REQUIRED_SECTIONS = {
  component: ['Descripción', 'Cómo instanciar', 'Dependencias', 'Zonas mutables', 'Zonas estables', 'Contexto de origen'],
  lesson:    ['Qué pasó', 'Contexto', 'Qué se intentó antes', 'Qué resolvió el problema', 'Señales de alerta', 'Aplica a'],
  guideline: ['La regla', 'Por qué existe', 'Qué viola esta regla', 'Excepciones conocidas', 'Cómo verificar cumplimiento'],
  decision:  ['El problema que resolvía', 'Alternativas descartadas', 'La decisión tomada', 'Trade-offs aceptados', 'Cuándo revisarla'],
}

export function validateCoreMd(content, category) {
  const required = REQUIRED_SECTIONS[category]
  if (!required) throw new Error(`Categoría desconocida: ${category}`)

  const missing = required.filter(section => !new RegExp(section, 'i').test(content))
  if (missing.length) {
    throw new Error(`Secciones faltantes en .core.md:\n${missing.map(s => `  - ${s}`).join('\n')}`)
  }
  return true
}
```

```js
// templates.js
export function getCoreMdTemplate(category, name = '<nombre>') {
  const templates = {
    component: `# Component: ${name}
category: component
version: 1.0.0
project_origin:
promoted_at:

## Descripción

## Cómo instanciar

## Dependencias

## Zonas mutables

## Zonas estables

## Contexto de origen
`,
    lesson: `# Lesson: ${name}
category: lesson
project_origin:
ticket_origin:
promoted_at:

## Qué pasó

## Contexto

## Qué se intentó antes

## Qué resolvió el problema

## Señales de alerta

## Aplica a
`,
    guideline: `# Guideline: ${name}
category: guideline
scope: corporate
promoted_at:

## La regla

## Por qué existe

## Qué viola esta regla

## Excepciones conocidas

## Cómo verificar cumplimiento
`,
    decision: `# Decision: ${name}
category: decision
project_origin:
ticket_origin:
promoted_at:
review_after:

## El problema que resolvía

## Alternativas descartadas

| Alternativa | Por qué se descartó |
|---|---|
| | |

## La decisión tomada

## Trade-offs aceptados

## Cuándo revisarla
`,
  }
  return templates[category] ?? `# Core: ${name}\ncategory: ${category}\n`
}
```

## T13.10 — src/graphify/promote.js

Implementa el flujo completo descrito en D15. Puntos críticos:
- SIEMPRE requiere `[A]` explícito del humano antes de copiar nada
- Si ya existe versión activa: crear `v{N+1}`, escribir `meta.json` con `status: "superseded"` en la anterior
- Nunca borrar versiones anteriores
- Crear ticket Jira en Epic de Arquitectura Base después del promote

## T13.11-13.12 — Comandos promote y review-decisions

```js
// src/commands/promote.js
import chalk from 'chalk'
import { promoteToCore } from '../graphify/promote.js'

export async function promoteCommand(filePath, options) {
  const { category } = options
  const validCategories = ['component', 'lesson', 'guideline', 'decision']
  if (!validCategories.includes(category)) {
    console.log(chalk.red(`Categoría inválida. Válidas: ${validCategories.join(', ')}`))
    process.exit(1)
  }
  await promoteToCore(filePath, category, process.cwd())
}
```

Registra en bin/harness.js:
```js
program
  .command('promote <path>')
  .description('Promover componente/lección/lineamiento/decisión al core global')
  .requiredOption('--category <tipo>', 'component | lesson | guideline | decision')
  .action(promoteCommand)

program
  .command('review-decisions')
  .description('Listar decisiones cuyo review_after ha pasado')
  .action(reviewDecisionsCommand)
```

## T13.13-13.14 — Actualizar agentRoles.js

En el prompt del rol `programador`, añade al final:

```
## Metadata Wrapper (obligatorio cuando creas componentes reutilizables)
Si el componente que implementas podría ser útil en otros proyectos,
crea `.core.md` junto al archivo con la plantilla correspondiente.
Usa: harness promote <archivo> --category component
para promoverlo al core cuando esté listo.
```

En el prompt del rol `qa`, añade:

```
## Matriz Destructiva (obligatoria en todo feature)

### Fuzzing
Inputs malformados: strings vacíos, null, undefined, números negativos,
unicode extremo (emojis, RTL), SQL injection strings, XSS payloads.
Boundary values: 0, -1, MAX_INT, strings de 10000 caracteres.

### Volumen
Datasets mínimo 100MB. Carga concurrente: mínimo 50 requests simultáneos.
Tiempo de respuesta debe ser < 2s bajo carga.

### Caos / Timeout
Servicios externos caídos (mock de timeout). Respuestas lentas (5s+).
Conexiones interrumpidas a mitad de operación. Reintentos fallidos.

### Seguridad
SQL injection en todos los campos de entrada.
XSS en campos de texto que se renderizan.
Auth bypass intentando acceder sin token o con token inválido.
Path traversal en uploads o rutas de archivo.
Rate limit evasion con requests repetidos.

## Tests de UI Real (cuando el feature tiene interfaz)
Crear scripts Playwright en: progress/playwright_<featureId>/
Modo headed por default. El CLI los ejecuta automáticamente.

## Tests de Workflow n8n (cuando el feature tiene workflows)
Definir por workflow:
  workflow_id: <id del workflow en n8n>
  trigger_payload: <JSON del payload de prueba>
  expected: <resultado esperado>
El CLI activará el workflow temporalmente para ejecutar la prueba.
```

## T13.15 — Actualizar harness init

En la sección de verificación de entorno, añadir:

```js
// Verificar Ollama
try {
  const res = await fetch('http://localhost:11434/api/tags')
  const data = await res.json()
  const hasNomic = data.models?.some(m => m.name.includes('nomic-embed-text'))
  checks.push({ name: 'Ollama disponible', ok: true, detail: 'conectado' })
  checks.push({ name: 'nomic-embed-text', ok: hasNomic, detail: hasNomic ? 'disponible' : 'ejecuta: ollama pull nomic-embed-text' })
} catch {
  checks.push({ name: 'Ollama disponible', ok: false, detail: 'instala Ollama desde https://ollama.com' })
  checks.push({ name: 'nomic-embed-text', ok: false, detail: 'requiere Ollama' })
}

// Verificar ChromaDB
const { pingChroma } = await import('../graphify/client.js')
const chromaOk = await pingChroma()
checks.push({ name: 'ChromaDB disponible', ok: chromaOk, detail: chromaOk ? 'conectado' : 'inicia ChromaDB en el puerto configurado' })
```

También llamar `installGitHooks(cwd)` al final del scaffold.

## Verificación del bloque

```bash
node --input-type=module << 'EOF'
import './src/config/global.js'
import './src/graphify/client.js'
import './src/graphify/taxonomy.js'
import './src/graphify/context.js'
import './src/graphify/hooks.js'
import './src/graphify/validator.js'
import './src/graphify/templates.js'
import './src/graphify/promote.js'
import './src/graphify/indexer.js'
console.log('Bloque 13 — todos los módulos cargan sin errores ✓')
EOF
```

Test rápido de validación:
```bash
node --input-type=module << 'EOF'
import { validateCoreMd } from './src/graphify/validator.js'
import { getCoreMdTemplate } from './src/graphify/templates.js'

// Debe pasar
const template = getCoreMdTemplate('component', 'TestService')
validateCoreMd(template.replace(/\n##/g, '\n## contenido\n##'), 'component')
console.log('validateCoreMd component ✓')

// Debe fallar
try {
  validateCoreMd('# Component: Test\n## Descripción\n', 'component')
  console.log('✗ Debería haber fallado')
} catch(e) {
  console.log('validateCoreMd rechaza secciones faltantes ✓')
}

// Test templates todas las categorías
for (const cat of ['component','lesson','guideline','decision']) {
  const t = getCoreMdTemplate(cat, 'Test')
  if (!t.includes(cat)) throw new Error(`Template ${cat} inválido`)
}
console.log('Todas las templates generadas ✓')
EOF
```
