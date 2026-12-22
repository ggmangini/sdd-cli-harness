import inquirer from 'inquirer'
import chalk from 'chalk'
import { loadConfig, saveMcpConfig } from '../config/loader.js'
import { askChoice } from '../cli/prompt.js'

const INTEGRATION_SCHEMAS = {
  stripe:     [{ key: 'api_key_test',      label: 'API Key (test)',             secret: true  },
               { key: 'api_key_prod',      label: 'API Key (prod)',             secret: true  },
               { key: 'webhook_secret',    label: 'Webhook secret',             secret: true  }],
  sendgrid:   [{ key: 'api_key',           label: 'API Key',                    secret: true  },
               { key: 'sender_email',      label: 'Sender email verificado',    secret: false }],
  n8n:        [{ key: 'url',               label: 'URL instancia n8n',          secret: false },
               { key: 'api_key',           label: 'API Key n8n',               secret: true  }],
  supabase:   [{ key: 'url',               label: 'Supabase URL',               secret: false },
               { key: 'anon_key',          label: 'Anon key',                   secret: true  },
               { key: 'service_role_key',  label: 'Service role key',           secret: true  }],
  cloudinary: [{ key: 'cloud_name',        label: 'Cloud name',                 secret: false },
               { key: 'api_key',           label: 'API Key',                    secret: true  },
               { key: 'api_secret',        label: 'API Secret',                 secret: true  }],
}

export async function runIntegrationWizard(integration, cwd = process.cwd()) {
  const key    = integration.system.toLowerCase()
  const schema = INTEGRATION_SCHEMAS[key]
  const { mcp } = await loadConfig(cwd)

  if (!schema) {
    console.log(chalk.yellow(`\n  Sin wizard para "${integration.system}". Añade manualmente en mcp.config.json\n`))
    return
  }

  console.log(chalk.cyan(`\nConfigurando ${integration.system}:\n`))
  const values = {}
  for (const field of schema) {
    const { value } = await inquirer.prompt([{
      type:    field.secret ? 'password' : 'input',
      name:    'value',
      message: `${field.label}:`,
      mask:    field.secret ? '*' : undefined,
    }])
    values[field.key] = value
  }

  mcp[key] = values
  await saveMcpConfig(mcp, cwd)
  console.log(chalk.green(`  ✓ ${integration.system} configurado\n`))
}

export async function promptIntegrationAction(unconfigured, options = {}) {
  console.log(chalk.yellow('\n⚠ Discovery detectó integraciones no configuradas:\n'))
  unconfigured.forEach((i, idx) =>
    console.log(`  [${idx + 1}] ${i.system} — ${i.reason}`)
  )
  console.log()

  // En modo no interactivo se salta por defecto (S): no configura nada y no
  // bloquea; configurar credenciales requiere TTY o editar mcp.config.json.
  return await askChoice('integrations', {
    message: '¿Cómo deseas proceder?',
    choices: [
      { name: '[C] Configurar ahora', value: 'C' },
      { name: '[S] Saltar — configuraré manualmente antes de implementar', value: 'S' },
      { name: '[X] Cancelar — replantear el ticket', value: 'X' },
    ],
    options,
    flag: '--integrations <C|S|X>',
    checkpoint: {
      artifact: 'mcp.config.json',
      summary: `${unconfigured.length} integración(es) sin configurar: ${unconfigured.map(i => i.system).join(', ')}.`,
    },
  })
}
