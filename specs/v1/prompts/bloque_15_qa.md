# Bloque 15 — QA Real Simulation

Lee: specs/v1/requirements.md R19, specs/v1/design.md D17.

## Dependencias
```bash
npm install playwright
npx playwright install chromium
```

## T15.1 — src/qa/playwright.js

```js
import { spawn } from 'child_process'
import fsExtra from 'fs-extra'
const { pathExists, readFile } = fsExtra
import { join } from 'path'
import chalk from 'chalk'

export async function runPlaywrightTests(featureId, options = {}) {
  const { headless = false } = options
  const testDir = join(process.cwd(), 'progress', `playwright_${featureId}`)

  if (!await pathExists(testDir)) {
    return { skipped: true, reason: 'No hay tests Playwright para este feature' }
  }

  const args = ['playwright', 'test', testDir, '--reporter=json']
  if (headless) args.push('--headless')

  return new Promise((resolve) => {
    const proc = spawn('npx', args, { stdio: ['inherit', 'pipe', 'pipe'] })
    let output = ''
    proc.stdout.on('data', d => output += d)
    proc.stderr.on('data', d => process.stderr.write(d))

    proc.on('close', async (code) => {
      const results = parsePlaywrightOutput(output)

      if (code !== 0) {
        // Abrir reporte automáticamente si hay fallos
        console.log(chalk.yellow('\n  Abriendo reporte visual...'))
        spawn('npx', ['playwright', 'show-report'], { detached: true, stdio: 'ignore' }).unref()
        console.log(chalk.gray('  Reporte en http://localhost:9323\n'))
      }

      resolve({ ...results, exitCode: code, skipped: false })
    })
  })
}

function parsePlaywrightOutput(output) {
  try {
    const json = JSON.parse(output)
    const passed  = json.suites?.flatMap(s => s.specs).filter(s => s.ok).length ?? 0
    const failed  = json.suites?.flatMap(s => s.specs).filter(s => !s.ok).length ?? 0
    const tests   = json.suites?.flatMap(s => s.specs).map(s => ({
      name: s.title, status: s.ok ? 'passed' : 'failed'
    })) ?? []
    return { passed, failed, tests }
  } catch {
    return { passed: 0, failed: 0, tests: [], parseError: true }
  }
}
```

## T15.2 — src/qa/n8n.js

```js
import chalk from 'chalk'

export function createN8nClient(n8nConfig) {
  const { url, api_key } = n8nConfig
  const headers = { 'X-N8N-API-KEY': api_key, 'Content-Type': 'application/json' }

  return {
    getWorkflow:       (id) => fetch(`${url}/api/v1/workflows/${id}`, { headers }).then(r => r.json()),
    activateWorkflow:  (id) => fetch(`${url}/api/v1/workflows/${id}/activate`, { method: 'POST', headers }).then(r => r.json()),
    deactivateWorkflow:(id) => fetch(`${url}/api/v1/workflows/${id}/deactivate`, { method: 'POST', headers }).then(r => r.json()),
    getExecution:      (id) => fetch(`${url}/api/v1/executions/${id}`, { headers }).then(r => r.json()),
    listExecutions:    (wfId) => fetch(`${url}/api/v1/executions?workflowId=${wfId}&limit=1`, { headers }).then(r => r.json()),
  }
}

export async function testWorkflow(workflowId, testPayload, mcp) {
  if (!mcp.n8n?.url || !mcp.n8n?.api_key) {
    throw new Error('n8n no configurado en mcp.config.json')
  }

  const client = createN8nClient(mcp.n8n)

  // Activar temporalmente
  await client.activateWorkflow(workflowId)
  console.log(chalk.gray(`  [n8n] Workflow ${workflowId} activado para prueba`))

  // Esperar ejecución (polling)
  await new Promise(r => setTimeout(r, 3000))
  const executions = await client.listExecutions(workflowId)
  const lastExec   = executions.data?.[0]

  // Desactivar
  await client.deactivateWorkflow(workflowId)
  console.log(chalk.gray(`  [n8n] Workflow ${workflowId} desactivado`))

  const success = lastExec?.status === 'success' || lastExec?.finished === true
  return {
    workflowId,
    passed: success,
    executionId: lastExec?.id,
    status: lastExec?.status ?? 'unknown'
  }
}

export async function activateWorkflowPermanently(workflowId, mcp) {
  const client = createN8nClient(mcp.n8n)
  await client.activateWorkflow(workflowId)
  console.log(chalk.green(`  ✓ Workflow ${workflowId} activado en producción`))
}
```

## T15.3 — Actualizar approve.js gate tests

En `approveTests`, antes de crear test cases en Jira, añadir:

```js
// Tests Playwright
const pwResult = await runPlaywrightTests(featureId)
if (!pwResult.skipped) {
  console.log(chalk.cyan(`\n── Playwright ──`))
  console.log(`  Passed: ${chalk.green(pwResult.passed)}  Failed: ${chalk.red(pwResult.failed)}`)
  if (pwResult.failed > 0) {
    console.log(chalk.red('\n  Hay tests fallidos. Resuelve antes de aprobar.\n'))
    process.exit(1)
  }
}

// Tests n8n
const n8nWorkflows = harness.integrations?.n8n?.workflows ?? []
for (const wfId of n8nWorkflows) {
  const result = await testWorkflow(wfId, {}, mcp)
  const icon   = result.passed ? chalk.green('✓') : chalk.red('✗')
  console.log(`  ${icon} Workflow ${wfId}: ${result.status}`)
}
```

## T15.4-15.5 — approve merge + init

En approve merge, para cada workflow n8n:
```js
for (const wfId of n8nWorkflows) {
  await activateWorkflowPermanently(wfId, mcp)
}
```

En init checklist:
```js
// Playwright
try {
  const { execSync } = await import('child_process')
  execSync('npx playwright --version', { stdio: 'pipe' })
  checks.push({ name: 'Playwright', ok: true, detail: 'disponible' })
} catch {
  checks.push({ name: 'Playwright', ok: false, detail: 'npm install -g playwright && npx playwright install chromium' })
}
```

## Verificación

```bash
node --input-type=module << 'EOF'
import './src/qa/playwright.js'
import './src/qa/n8n.js'
console.log('Bloque 15 — QA módulos cargan sin errores ✓')
EOF
```
