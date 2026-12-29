import fsExtra from 'fs-extra'
const { readFile, writeFile, pathExists, ensureDir, copyFile } = fsExtra
import { join, basename, extname, dirname } from 'path'
import inquirer from 'inquirer'
import chalk from 'chalk'
import { createHash } from 'crypto'
import { validateCoreMd } from './validator.js'
import { addChunksToCollection, updateCollectionMetadataByBaseId } from './client.js'
import { HARNESS_CORE_PATH } from '../config/global.js'
import { rebuildGraph } from './graph.js'
import { sectionHash } from './audit.js'
import { hasInteractiveTTY, InteractiveRequiredError } from '../cli/prompt.js'
import { PROMOTE_USAGE, PROMOTE_ALIAS, PROMOTE_CONTRACT } from './promoteContract.js'

function splitSource(source) {
  const text = String(source ?? '').trim()
  const index = text.indexOf('#')
  if (index === -1) return { file: text, anchor: null }
  return { file: text.slice(0, index), anchor: text.slice(index + 1) || null }
}

// P-8: el alcance de un guideline nunca se asume genérico sin declararlo.
export function resolveAppliesTo(category, appliesTo) {
  const explicit = String(appliesTo ?? '').trim()
  if (explicit) return explicit
  return category === 'guideline' ? 'project' : null
}

export function resolvePromoteAction({
  approve = false,
  interactive = hasInteractiveTTY(),
  nonInteractive = false,
} = {}) {
  if (approve) return 'A'
  if (nonInteractive) {
    throw new Error('promote requiere --approve en modo no interactivo.')
  }
  if (!interactive) {
    throw new InteractiveRequiredError(
      '--approve',
      'Aprobar el artefacto para promoverlo al core',
      {
        choices: [
          { value: 'A', label: '[A] Aprobar y promover al core' },
          { value: 'E', label: '[E] Editar metadata primero' },
          { value: 'X', label: '[X] Cancelar' },
        ],
        kind: 'choice',
        checkpoint: { decision: 'promote' },
      }
    )
  }
  return null
}

export async function promoteToCore(filePath, category, cwd = process.cwd(), options = {}) {
  // 1. Verificar que el archivo existe
  if (!await pathExists(filePath)) throw new Error(`Archivo no encontrado: ${filePath}`)

  // 2. Verificar .core.md junto al archivo o en el árbol canónico docs/core/.
  // Aceptamos tanto el artefacto (`X.md` → `X.core.md`) como el `.core.md`
  // directo (`X.core.md`), sin duplicar la extensión.
  const ext = extname(filePath)
  const isCoreFile = String(filePath).toLowerCase().endsWith('.core.md')
  const sibling = isCoreFile
    ? filePath
    : filePath.replace(new RegExp(`\\${ext}$`), '.core.md')
  const staging = join(cwd, 'docs', 'core', `${basename(filePath, ext)}.core.md`)
  const coreMdPath = await pathExists(sibling)
    ? sibling
    : (await pathExists(staging) ? staging : sibling)
  if (!await pathExists(coreMdPath)) {
    throw new Error(
      `Falta .core.md en: ${sibling}\n` +
      `o en el árbol canónico: ${staging}\n` +
      `${PROMOTE_CONTRACT}\n` +
      `Canónico: ${PROMOTE_USAGE.replace('<tipo>', category)}\n` +
      `Alias:    ${PROMOTE_ALIAS.replace('<tipo>', category)}\n` +
      `Crea el archivo con: harness core-template --category ${category}`
    )
  }

  // 3. Validar secciones requeridas
  const coreMd = await readFile(coreMdPath, 'utf8')
  validateCoreMd(coreMd, category) // lanza si falta algo

  // 4. Resumen compacto: el contenido completo vive en el .core.md.
  const sectionCount = (coreMd.match(/^##\s+/gm) ?? []).length
  console.log(chalk.cyan('\n── .core.md — resumen ─────────────────────────────\n'))
  console.log(`  Secciones: ${sectionCount}`)
  console.log(`  Artefacto: ${coreMdPath}`)
  console.log('  Detalle en el archivo; no se imprime completo.\n')

  const forced = resolvePromoteAction({
    approve: options.approve === true,
    interactive: hasInteractiveTTY(),
    nonInteractive: options.nonInteractive === true,
  })
  let action = forced
  if (!action) {
    const answer = await inquirer.prompt([{
      type: 'list', name: 'action',
      message: '¿Qué deseas hacer?',
      choices: [
        { name: '[A] Aprobar y promover al core', value: 'A' },
        { name: '[E] Editar metadata primero', value: 'E' },
        { name: '[X] Cancelar', value: 'X' },
      ],
    }])
    action = answer.action
  }

  if (action === 'E') {
    console.log(chalk.yellow(`\nEdita: ${coreMdPath}\nLuego vuelve a ejecutar harness promote\n`))
    return
  }
  if (action === 'X') {
    console.log(chalk.yellow('\nCancelado.\n'))
    return
  }

  // 5. Determinar identidad y versión. `--name` permite publicar un patrón
  // general sin heredar el nombre del archivo/campo de origen.
  const defaultName = basename(filePath, ext)
  const name = String(options.name ?? defaultName).trim() || defaultName
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new Error(`Nombre de artefacto inválido: "${name}". Usa letras, números, punto, guion o guion bajo.`)
  }
  // P-8: un guideline sin --applies-to no se asume genérico/corporate: queda
  // marcado con scope proyecto para no contaminar el core reusable.
  const appliesTo = resolveAppliesTo(category, options.appliesTo)
  const sourceVersion = String(options.sourceVersion ?? '').trim() || null
  const related = String(options.related ?? '')
    .split(',').map(s => s.trim()).filter(Boolean)
  const artifactBytes = await readFile(filePath)
  const artifactSha = createHash('sha256').update(artifactBytes).digest('hex')
  const sourceRef = String(options.source ?? filePath).trim() || filePath
  const { file: sourceFile, anchor } = splitSource(sourceRef)
  const sourceBytes = sourceFile === filePath
    ? artifactBytes
    : await readFile(sourceFile).catch(() => null)
  const sourceSha = sourceBytes
    ? createHash('sha256').update(sourceBytes).digest('hex')
    : null
  const sourceSectionHash = sourceBytes && anchor
    ? sectionHash(sourceBytes.toString('utf8'), anchor)
    : null
  const targetDir = join(HARNESS_CORE_PATH, `${category}s`, name)
  const version   = await getNextVersion(targetDir)
  const versionDir = join(targetDir, version)

  await ensureDir(versionDir)

  // 6. Copiar archivos
  await copyFile(filePath, join(versionDir, basename(filePath)))
  await copyFile(coreMdPath, join(versionDir, '.core.md'))
  await writeFile(join(versionDir, 'meta.json'), JSON.stringify({
    status:         'active',
    version,
    category,
    name,
    applies_to:     appliesTo,
    source_version: sourceVersion,
    artifact_sha256: artifactSha,
    artifact_size:  artifactBytes.length,
    related,
    source:         sourceRef,
    source_sha256:  sourceSha,
    source_section_hash: sourceSectionHash,
    promoted_at:    new Date().toISOString(),
  }, null, 2))

  // 7. Marcar versión anterior como superseded y reconstruir el grafo
  await supersedePrevious(targetDir, version)
  await rebuildGraph({ root: HARNESS_CORE_PATH }).catch(() => {})

  // Antes de agregar chunks con status active, reparar metadata legacy del
  // core: si quedan chunks sin status, queryLevel3 dejaria de verlos.
  try {
    const { repairLegacyCoreMetadata } = await import('../migrations/graphify-legacy-metadata.js')
    const repaired = await repairLegacyCoreMetadata()
    if (repaired.updated > 0) {
      console.log(chalk.gray(`  [Graphify] Metadata legacy reparada: ${repaired.updated} chunk(s)`))
    }
  } catch { /* best-effort: si Chroma no responde, el indexado de abajo falla visiblemente */ }

  // 8. Indexar ficha y artefacto en ChromaDB Nivel 3. El artefacto también
  // entra a la búsqueda: una ficha corta no debe ocultar el código real.
  try {
    const metadata = {
      name, version, category, applies_to: appliesTo,
      source_version: sourceVersion, related,
      status: 'active',
      promoted_at: new Date().toISOString(),
    }
    const coreChunks = await addChunksToCollection('harness_core', `${name}_${version}_core`, coreMd, {
      ...metadata, kind: 'core',
    })
    let artifactChunks = 0
    try {
      artifactChunks = await addChunksToCollection(
        'harness_core',
        `${name}_${version}_artifact`,
        artifactBytes.toString('utf8'),
        { ...metadata, kind: 'artifact' }
      )
    } catch { /* binario/ilegible: la ficha igual queda indexada */ }
    console.log(chalk.gray(
      `  [Graphify] Indexado en Nivel 3 (${coreChunks} ficha, ${artifactChunks} artefacto)`
    ))
  } catch (err) {
    console.log(chalk.yellow(`  [Graphify] No se pudo indexar: ${err.message}`))
  }

  console.log(chalk.green(`\n✓ ${name} (${version}) promovido a ~/.harness_core/${category}s/\n`))
}

async function getNextVersion(targetDir) {
  if (!await pathExists(targetDir)) return 'v1'
  const fsModule = await import('fs/promises')
  const entries  = await fsModule.readdir(targetDir).catch(() => [])
  const versions = entries.filter(e => /^v\d+$/.test(e)).map(e => parseInt(e.slice(1)))
  return versions.length ? `v${Math.max(...versions) + 1}` : 'v1'
}

async function supersedePrevious(targetDir, currentVersion) {
  const fsModule   = await import('fs/promises')
  const entries    = await fsModule.readdir(targetDir).catch(() => [])
  const prevVersions = entries.filter(e => /^v\d+$/.test(e) && e !== currentVersion)
  for (const ver of prevVersions) {
    const metaPath = join(targetDir, ver, 'meta.json')
    if (!await pathExists(metaPath)) continue
    const meta = JSON.parse(await readFile(metaPath, 'utf8'))
    if (meta.status === 'active') {
      meta.status        = 'superseded'
      meta.superseded_by = currentVersion
      await writeFile(metaPath, JSON.stringify(meta, null, 2))
      const name = basename(targetDir)
      await updateCollectionMetadataByBaseId('harness_core', `${name}_${ver}_core`, { status: 'superseded' })
      await updateCollectionMetadataByBaseId('harness_core', `${name}_${ver}_artifact`, { status: 'superseded' })
    }
  }
}
