import fsExtra from 'fs-extra'
import { join } from 'path'
import { readRawJson, writeRawJson, backupFile } from './base.js'
import { planProjectDocContracts } from '../scaffold/docDiscovery.js'

const { pathExists } = fsExtra

const CONFIG = 'harness.config.json'

async function projectFrom(cwd) {
  if (!await pathExists(join(cwd, CONFIG))) return null
  const config = await readRawJson(cwd, CONFIG)
  return config?.project ?? {}
}

export const docContractsSync = {
  id: 'doc-contracts-sync',
  reversible: true,

  async detect(cwd) {
    const project = await projectFrom(cwd)
    if (!project) return false
    const plan = await planProjectDocContracts(cwd, project)
    return Object.keys(plan.missing ?? {}).length > 0
  },

  async plan(cwd) {
    const project = await projectFrom(cwd)
    if (!project) return { actions: [], warnings: ['sin harness.config.json'], files: [] }
    const plan = await planProjectDocContracts(cwd, project)
    const missing = Object.keys(plan.missing ?? {})
    return {
      actions: [`agregar ${missing.length} contrato(s) de docs a project.doc_contracts`],
      warnings: [],
      files: missing.length > 0 ? [CONFIG] : [],
      missing,
    }
  },

  async apply(cwd) {
    if (!await pathExists(join(cwd, CONFIG))) return { applied: false, added: 0 }
    const config = await readRawJson(cwd, CONFIG)
    const project = config?.project ?? {}
    const plan = await planProjectDocContracts(cwd, project)
    const missing = Object.keys(plan.missing ?? {})
    if (missing.length === 0) return { applied: false, added: 0 }
    const backup = await backupFile(cwd, CONFIG)
    const next = structuredClone(config)
    next.project = next.project ?? {}
    next.project.doc_contracts = {
      ...(next.project.doc_contracts ?? {}),
      ...plan.missing,
    }
    await writeRawJson(cwd, CONFIG, next)
    return { applied: true, added: missing.length, added_docs: missing, backup }
  },

  async verify(cwd) {
    const project = await projectFrom(cwd)
    if (!project) return true
    const plan = await planProjectDocContracts(cwd, project)
    return Object.keys(plan.missing ?? {}).length === 0
  },
}
