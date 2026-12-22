# Bloque 18 — Infraestructura Global y Tests

Lee: specs/v1/requirements.md R21, specs/v1/tasks.md Bloques 18-19.

## T18.1-18.3 — Infraestructura global

`src/config/global.js` ya fue creado en el Bloque 13 (T13.1). Verifica que existe y está correcto.

Actualiza `harness init` para preguntar configuración global en la primera ejecución:

```js
// En src/commands/init.js, al inicio del wizard:
import { loadGlobalConfig, saveGlobalConfig } from '../config/global.js'

const globalConfig = await loadGlobalConfig()

// Si el puerto de ChromaDB está en default, preguntar
const { customizeGlobal } = await inquirer.prompt([{
  type: 'confirm', name: 'customizeGlobal',
  message: `ChromaDB en localhost:${globalConfig.chromadb.port}. ¿Personalizar?`,
  default: false
}])

if (customizeGlobal) {
  const { port, ollamaUrl } = await inquirer.prompt([
    { type: 'input', name: 'port', message: 'Puerto ChromaDB:', default: String(globalConfig.chromadb.port) },
    { type: 'input', name: 'ollamaUrl', message: 'URL Ollama:', default: globalConfig.graphify.ollama_url },
  ])
  globalConfig.chromadb.port = parseInt(port)
  globalConfig.graphify.ollama_url = ollamaUrl
  await saveGlobalConfig(globalConfig)
}
```

## T19 — Tests de integración nuevos módulos

Crea `tests/integration_v1.js` con los siguientes tests:

```js
import { strict as assert } from 'assert'
import { validateCoreMd } from '../src/graphify/validator.js'
import { getCoreMdTemplate } from '../src/graphify/templates.js'
import { checkNewIntegrations } from '../src/integrations/detector.js'
import { writeFile, mkdir, rm } from 'fs/promises'
import { join } from 'path'
import os from 'os'
import { randomUUID } from 'crypto'

const tmpDir = join(os.tmpdir(), 'harness-v1-test-' + randomUUID().slice(0,8))
await mkdir(tmpDir, { recursive: true })
await mkdir(join(tmpDir, 'progress'), { recursive: true })
await writeFile(join(tmpDir, 'feature_list.json'), '[]')

let passed = 0
let failed = 0

async function test(name, fn) {
  try { await fn(); console.log(`  ✓ ${name}`); passed++ }
  catch(e) { console.log(`  ✗ ${name}: ${e.message}`); failed++ }
}

// --- Graphify validator ---
await test('validateCoreMd component — pasa con secciones completas', () => {
  const tpl = getCoreMdTemplate('component', 'TestService')
  const full = tpl + 'contenido en cada sección\n'
  // Añadir contenido a cada sección requerida
  const withContent = full
    .replace('## Descripción\n', '## Descripción\nEs un servicio de prueba.\n')
    .replace('## Cómo instanciar\n', '## Cómo instanciar\nnew TestService()\n')
    .replace('## Dependencias\n', '## Dependencias\nninguna\n')
    .replace('## Zonas mutables\n', '## Zonas mutables\nconfig\n')
    .replace('## Zonas estables\n', '## Zonas estables\ninterface\n')
    .replace('## Contexto de origen\n', '## Contexto de origen\nprimer proyecto\n')
  assert.doesNotThrow(() => validateCoreMd(withContent, 'component'))
})

await test('validateCoreMd component — falla con secciones faltantes', () => {
  assert.throws(
    () => validateCoreMd('# Component: Test\ncategory: component\n## Descripción\nAlgo\n', 'component'),
    /Secciones faltantes/
  )
})

await test('validateCoreMd lesson — pasa con todas las secciones', () => {
  const tpl = getCoreMdTemplate('lesson', 'Stripe webhook')
  const withContent = tpl
    .replace('## Qué pasó\n', '## Qué pasó\nFalló silenciosamente\n')
    .replace('## Contexto\n', '## Contexto\nProducción\n')
    .replace('## Qué se intentó antes\n', '## Qué se intentó antes\nNada\n')
    .replace('## Qué resolvió el problema\n', '## Qué resolvió el problema\nValidar signature\n')
    .replace('## Señales de alerta\n', '## Señales de alerta\nSilencio\n')
    .replace('## Aplica a\n', '## Aplica a\nWebhooks\n')
  assert.doesNotThrow(() => validateCoreMd(withContent, 'lesson'))
})

await test('getCoreMdTemplate genera todas las categorías', () => {
  for (const cat of ['component','lesson','guideline','decision']) {
    const t = getCoreMdTemplate(cat, 'Test')
    assert(t.length > 50, `Template ${cat} muy corto`)
    assert(t.includes(cat), `Template ${cat} no incluye category`)
  }
})

// --- Integrations detector ---
await test('checkNewIntegrations — sin integraciones retorna hasNew:false', async () => {
  // Mock mcp.config.json
  await writeFile(join(tmpDir, 'mcp.config.json'), JSON.stringify({
    jira: { base_url: 'https://test.atlassian.net', email: 'test@test.com', token: 'token' }
  }))
  const result = await checkNewIntegrations({ new_integrations_detected: [] }, tmpDir)
  assert.equal(result.hasNew, false)
})

await test('checkNewIntegrations — detecta sistema no configurado', async () => {
  const result = await checkNewIntegrations({
    new_integrations_detected: [{ system: 'stripe', reason: 'flujo de pago' }]
  }, tmpDir)
  assert.equal(result.hasNew, true)
  assert.equal(result.unconfigured[0].system, 'stripe')
})

await test('checkNewIntegrations — sistema ya configurado no aparece', async () => {
  await writeFile(join(tmpDir, 'mcp.config.json'), JSON.stringify({
    jira: { base_url: 'https://test.atlassian.net', email: 'test@test.com', token: 'token' },
    stripe: { api_key_test: 'sk_test_xxx', api_key_prod: 'sk_live_xxx' }
  }))
  const result = await checkNewIntegrations({
    new_integrations_detected: [{ system: 'stripe', reason: 'flujo de pago' }]
  }, tmpDir)
  assert.equal(result.hasNew, false)
})

// Cleanup
await rm(tmpDir, { recursive: true, force: true })

console.log(`\nResultados: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
```

Ejecuta con:
```bash
node tests/integration_v1.js
```

## Verificación final completa del proyecto

```bash
# 1. Todos los módulos nuevos cargan
node --input-type=module << 'EOF'
import './src/config/global.js'
import './src/graphify/client.js'
import './src/graphify/taxonomy.js'
import './src/graphify/context.js'
import './src/graphify/hooks.js'
import './src/graphify/promote.js'
import './src/graphify/validator.js'
import './src/graphify/templates.js'
import './src/graphify/indexer.js'
import './src/github/client.js'
import './src/qa/playwright.js'
import './src/qa/n8n.js'
import './src/deploy/index.js'
import './src/integrations/detector.js'
import './src/integrations/wizard.js'
import './src/commands/deploy.js'
import './src/commands/rollback.js'
import './src/commands/promote.js'
import './src/commands/review.js'
console.log('\n✓ Todos los módulos v1 cargan sin errores')
EOF

# 2. CLI completo
node bin/harness.js --version
node bin/harness.js --help

# 3. Tests de integración
node tests/integration_v1.js

# 4. Verificar que ningún archivo de agente tiene campo model
grep -r "^model:" .harness/agents/ .claude/agents/ .opencode/agents/ 2>/dev/null && echo "✗ model field encontrado" || echo "✓ Ningún campo model en agentes"
```
