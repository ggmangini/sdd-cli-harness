import chalk from 'chalk'
import { promoteToCore } from '../graphify/promote.js'
import { VALID_CATEGORIES } from '../graphify/validator.js'
import { getCoreMdTemplate } from '../graphify/templates.js'
import { promoteUsage, PROMOTE_CONTRACT } from '../graphify/promoteContract.js'
import { mkdir, writeFile } from 'fs/promises'
import { dirname } from 'path'
import { printCheckpointFromError } from '../cli/prompt.js'

export async function promoteCommand(filePath, options) {
  const { category } = options
  if (!VALID_CATEGORIES.includes(category)) {
    console.log(chalk.red(`\nCategoría inválida: "${category}". Válidas: ${VALID_CATEGORIES.join(', ')}\n`))
    process.exit(1)
  }
  if (options.nonInteractive === true && options.approve !== true) {
    console.log(chalk.red('\n✗ Modo no interactivo: falta --approve para promover.\n'))
    process.exit(1)
  }
  try {
    await promoteToCore(filePath, category, process.cwd(), {
      approve: options.approve === true,
      nonInteractive: options.nonInteractive === true,
      name: options.name,
      appliesTo: options.appliesTo,
      related: options.related,
      sourceVersion: options.sourceVersion,
      source: options.source,
    })
  } catch (err) {
    if (err?.name === 'InteractiveRequiredError') {
      printCheckpointFromError(err, {
        gate: 'Promote',
        artifact: filePath,
        summary: 'Aprobar, editar metadata o cancelar la promoción al core.',
      })
      process.exit(3)
    }
    console.log(chalk.red(`\nError: ${err.message}\n`))
    process.exit(1)
  }
}

export async function coreTemplateCommand(options) {
  const { category, name = 'mi-componente', output } = options
  if (!VALID_CATEGORIES.includes(category)) {
    console.log(chalk.red(`Categoría inválida. Válidas: ${VALID_CATEGORIES.join(', ')}`))
    process.exit(1)
  }
  const template = getCoreMdTemplate(category, name)
  const outPath  = output ?? `.core.md`
  await mkdir(dirname(outPath), { recursive: true })
  await writeFile(outPath, template, 'utf8')
  console.log(chalk.green(`\n✓ Plantilla .core.md creada: ${outPath}\n`))
  console.log(chalk.gray('  Rellena todas las secciones y luego ejecuta:'))
  console.log(chalk.cyan(`  ${promoteUsage(category)}\n`))
  console.log(chalk.gray(`  ${PROMOTE_CONTRACT}\n`))
}
