import { readGraphifyState } from './migrationState.js'
import { legacyCollections, generationCollections } from './generations.js'

export function resolveProjectIdentity(config = {}) {
  const candidates = [
    ['graphify_id', config?.project?.graphify_id],
    ['jira_project', config?.project?.jira_project],
    ['name', config?.project?.name],
  ]
  for (const [source, value] of candidates) {
    const projectId = String(value ?? '').trim()
    if (projectId) return { projectId, source }
  }
  return { projectId: null, source: null }
}

function baseTarget(identity, state) {
  return {
    projectId: identity.projectId,
    projectSource: identity.source,
    stateProject: state?.project ?? null,
    stateMatches: false,
    generation: null,
    collections: null,
    status: 'not_configured',
    warnings: [],
  }
}

// Fuente única de verdad para el proyecto Graphify y su colección activa.
// No inventa un projectId: si no hay graphify_id/jira_project/name, el caller
// debe reportar not_configured, nunca leer/escribir `project_default`.
export async function resolveGraphifyTarget({
  cwd = process.cwd(),
  config = {},
  state = undefined,
} = {}) {
  const identity = resolveProjectIdentity(config)
  const indexState = state === undefined ? await readGraphifyState(cwd).catch(() => null) : state
  const base = baseTarget(identity, indexState)
  if (!identity.projectId) {
    return {
      ...base,
      warnings: ['Falta project.graphify_id, project.jira_project o project.name.'],
    }
  }

  const stateProject = indexState?.project ?? null
  const stateMatches = !stateProject || stateProject === identity.projectId
  if (!stateMatches) {
    return {
      ...base,
      stateMatches: false,
      generation: 1,
      collections: legacyCollections(identity.projectId),
      status: 'project_mismatch',
      warnings: [
        `El índice Graphify pertenece a "${stateProject}", no a "${identity.projectId}".`,
      ],
    }
  }

  const active = Number(indexState?.active_generation ?? 1)
  const gen = indexState?.generations?.[String(active)] ?? null
  if (active > 1 && !gen) {
    return {
      ...base,
      stateMatches: true,
      generation: active,
      collections: legacyCollections(identity.projectId),
      status: 'generation_missing',
      warnings: [`La generación activa ${active} no existe en el estado.`],
    }
  }

  if (gen?.project_collection) {
    const expected = generationCollections(identity.projectId, active).project
    const collections = {
      project: gen.project_collection,
      core: 'harness_core',
      corporate: 'harness_corporate',
      generation: active,
    }
    if (gen.project_collection !== expected) {
      return {
        ...base,
        stateMatches: true,
        generation: active,
        collections,
        status: 'collection_mismatch',
        warnings: [
          `La generación ${active} apunta a "${gen.project_collection}", esperaba "${expected}".`,
        ],
      }
    }
    return {
      ...base,
      stateMatches: true,
      generation: active,
      collections,
      status: 'ready',
    }
  }

  return {
    ...base,
    stateMatches: true,
    generation: 1,
    collections: legacyCollections(identity.projectId),
    status: indexState ? 'legacy' : 'legacy',
  }
}

export function targetCollection(target, level = 2) {
  const value = Number(level)
  if (!target?.collections) return null
  if (value === 4) return target.collections.corporate
  if (value === 3) return target.collections.core
  return target.collections.project
}
