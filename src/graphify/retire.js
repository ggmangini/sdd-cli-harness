import fsExtra from 'fs-extra'
import { join } from 'path'
import { HARNESS_CORE_PATH } from '../config/global.js'
import { listCoreArtifacts } from './core.js'
import { rebuildGraph } from './graph.js'
import { updateCollectionMetadataByBaseId } from './client.js'

const { readFile, writeFile } = fsExtra

// Retiro lógico del core: no borra archivos ni versiones. Mantiene historia y
// permite que promote cree una versión nueva activa más adelante.
export async function retireCoreArtifact(name, {
  category = null,
  version = null,
  reason,
  root = HARNESS_CORE_PATH,
  retiredBy = null,
} = {}) {
  const text = String(name ?? '').trim()
  if (!text) throw new Error('Falta el nombre del artefacto.')
  if (!String(reason ?? '').trim()) throw new Error('Retirar un artefacto requiere --reason.')

  const entries = await listCoreArtifacts({ root, category })
  const matches = entries.filter(entry => entry.name === text)
  if (matches.length === 0) throw new Error(`Artefacto no encontrado en el core: ${text}`)

  const chosen = version
    ? matches.find(entry => entry.version === version)
    : matches.find(entry => entry.status === 'active')

  if (!chosen) {
    if (!version) {
      const alreadyRetired = matches.find(entry => entry.status === 'retired')
      if (alreadyRetired) return { noop: true, artifact: alreadyRetired, updatedChunks: 0 }
    }
    throw new Error(
      version
        ? `Versión no encontrada para ${text}: ${version}`
        : `No hay versión activa para retirar en ${text}.`
    )
  }
  if (chosen.status === 'retired') return { noop: true, artifact: chosen, updatedChunks: 0 }

  const metaPath = join(chosen.path, 'meta.json')
  const meta = JSON.parse(await readFile(metaPath, 'utf8').catch(() => '{}'))
  const nextMeta = {
    ...meta,
    status: 'retired',
    retired_at: new Date().toISOString(),
    retired_reason: String(reason).trim(),
    retired_by: retiredBy ?? process.env.USER ?? process.env.USERNAME ?? 'unknown',
  }
  await writeFile(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', 'utf8')

  let updatedChunks = 0
  updatedChunks += await updateCollectionMetadataByBaseId(
    'harness_core', `${chosen.name}_${chosen.version}_core`, { status: 'retired' }
  )
  updatedChunks += await updateCollectionMetadataByBaseId(
    'harness_core', `${chosen.name}_${chosen.version}_artifact`, { status: 'retired' }
  )
  await rebuildGraph({ root }).catch(() => {})

  return {
    noop: false,
    artifact: { ...chosen, ...nextMeta },
    updatedChunks,
  }
}
