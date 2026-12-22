# Bloque 17 — Detección de Nuevas Integraciones

Lee: specs/v1/requirements.md R22, specs/v1/design.md D19.

## T17.1 — src/integrations/detector.js

```js
import { loadConfig } from '../config/loader.js'

export async function checkNewIntegrations(discoveryOutput, cwd = process.cwd()) {
  const detected = discoveryOutput.new_integrations_detected ?? []
  if (!detected.length) return { hasNew: false, unconfigured: [] }

  const { mcp } = await loadConfig(cwd)
  const configured = Object.keys(mcp).map(k => k.toLowerCase())

  const unconfigured = detected.filter(i =>
    !configured.some(k => k.includes(i.system.toLowerCase()))
  )

  return { hasNew: unconfigured.length > 0, unconfigured }
}
```

## T17.2 — src/integrations/wizard.js

```js
import inquirer from 'inquirer'
import chalk from 'chalk'
import { loadConfig, saveMcpConfig } from '../config/loader.js'

const INTEGRATION_SCHEMAS = {
  stripe:    [{ key: 'api_key_test', label: 'API Key (test)', secret: true },
              { key: 'api_key_prod', label: 'API Key (prod)', secret: true },
              { key: 'webhook_secret', label: 'Webhook secret', secret: true }],
  sendgrid:  [{ key: 'api_key', label: 'API Key', secret: true },
              { key: 'sender_email', label: 'Sender email verificado', secret: false }],
  n8n:       [{ key: 'url', label: 'URL instancia n8n', secret: false },
              { key: 'api_key', label: 'API Key n8n', secret: true }],
  supabase:  [{ key: 'url', label: 'Supabase URL', secret: false },
              { key: 'anon_key', label: 'Anon key', secret: true },
              { key: 'service_role_key', label: 'Service role key', secret: true }],
  cloudinary:[{ key: 'cloud_name', label: 'Cloud name', secret: false },
              { key: 'api_key', label: 'API Key', secret: true },
              { key: 'api_secret', label: 'API Secret', secret: true }],
}

export async function runIntegrationWizard(integration, cwd = process.cwd()) {
  const schema = INTEGRATION_SCHEMAS[integration.system.toLowerCase()]
  const { mcp } = await loadConfig(cwd)

  if (!schema) {
    console.log(chalk.yellow(`\n  No hay wizard para "${integration.system}".`))
    console.log(chalk.yellow('  Añade manualmente en mcp.config.json\n'))
    return
  }

  console.log(chalk.cyan(`\nConfigurando ${integration.system}:\n`))
  const values = {}
  for (const field of schema) {
    const { value } = await inquirer.prompt([{
      type: field.secret ? 'password' : 'input',
      name: 'value', message: `${field.label}:`,
      mask: field.secret ? '*' : undefined,
    }])
    values[field.key] = value
  }

  mcp[integration.system.toLowerCase()] = values
  await saveMcpConfig(mcp, cwd)
  console.log(chalk.green(`  ✓ ${integration.system} configurado en mcp.config.json\n`))
}

export async function promptIntegrationAction(unconfigured) {
  console.log(chalk.yellow('\n⚠ Discovery detectó integraciones no configuradas:\n'))
  unconfigured.forEach((i, idx) => console.log(`  [${idx + 1}] ${i.system} — ${i.reason}`))
  console.log()

  const { action } = await inquirer.prompt([{
    type: 'list', name: 'action',
    message: '¿Cómo deseas proceder?',
    choices: [
      { name: '[C] Configurar ahora', value: 'C' },
      { name: '[S] Saltar — configuraré manualmente antes de implementar', value: 'S' },
      { name: '[X] Cancelar — replantear el ticket', value: 'X' },
    ]
  }])
  return action
}
```

## T17.3 — Actualizar schema.js

En `DiscoveryOutputSchema`, añadir:
```js
new_integrations_detected: z.array(z.object({
  system: z.string(),
  reason: z.string(),
})).default([]),
```

## T17.4 — Actualizar start.js

Después de validar el discovery output, añadir:
```js
import { checkNewIntegrations } from '../integrations/detector.js'
import { promptIntegrationAction, runIntegrationWizard } from '../integrations/wizard.js'

const summary = await readDiscoverySummary(ticketId, cwd)
if (summary) {
  const { hasNew, unconfigured } = await checkNewIntegrations(summary, cwd)
  if (hasNew) {
    const action = await promptIntegrationAction(unconfigured)
    if (action === 'C') {
      for (const integration of unconfigured) {
        await runIntegrationWizard(integration, cwd)
      }
    } else if (action === 'X') {
      console.log(chalk.yellow('\nFlujo cancelado. Actualiza el ticket en Jira.\n'))
      process.exit(0)
    }
    // [S] continúa sin configurar
  }
}
```

## T17.5 — Actualizar approve.js

En cada gate (docs, tests, merge), verificar integraciones del output del agente correspondiente si está disponible.

## Verificación

```bash
node --input-type=module << 'EOF'
import './src/integrations/detector.js'
import './src/integrations/wizard.js'
console.log('Bloque 17 — integrations módulos cargan sin errores ✓')

import { checkNewIntegrations } from './src/integrations/detector.js'
const result = await checkNewIntegrations({ new_integrations_detected: [] })
console.log('checkNewIntegrations vacío:', !result.hasNew ? '✓' : '✗')
EOF
```
