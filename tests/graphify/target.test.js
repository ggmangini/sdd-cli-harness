import {
  resolveProjectIdentity,
  resolveGraphifyTarget,
} from '../../src/graphify/target.js'

describe('Graphify target: identidad y colección', () => {
  test('precedencia graphify_id → jira_project → name', () => {
    expect(resolveProjectIdentity({
      project: { graphify_id: 'core-x', jira_project: 'JIRA', name: 'Nombre' },
    })).toEqual({ projectId: 'core-x', source: 'graphify_id' })
    expect(resolveProjectIdentity({ project: { jira_project: 'JIRA', name: 'Nombre' } }))
      .toEqual({ projectId: 'JIRA', source: 'jira_project' })
    expect(resolveProjectIdentity({ project: { name: 'Nombre' } }))
      .toEqual({ projectId: 'Nombre', source: 'name' })
    expect(resolveProjectIdentity({ project: {} })).toEqual({ projectId: null, source: null })
  })

  test('sin identidad no usa project_default', async () => {
    const target = await resolveGraphifyTarget({ config: { project: {} }, state: null })
    expect(target.status).toBe('not_configured')
    expect(target.collections).toBeNull()
  })

  test('usa la generación activa y core global', async () => {
    const target = await resolveGraphifyTarget({
      config: { project: { jira_project: 'ABC' } },
      state: {
        project: 'ABC',
        active_generation: 2,
        generations: {
          '2': { project_collection: 'project_abc__gen2', core_collection: 'harness_core__gen2' },
        },
      },
    })
    expect(target.status).toBe('ready')
    expect(target.collections).toMatchObject({
      project: 'project_abc__gen2',
      core: 'harness_core',
      corporate: 'harness_corporate',
      generation: 2,
    })
  })

  test('detecta project mismatch y no usa generaciones ajenas', async () => {
    const target = await resolveGraphifyTarget({
      config: { project: { jira_project: 'NUEVO' } },
      state: {
        project: 'VIEJO',
        active_generation: 4,
        generations: { '4': { project_collection: 'project_viejo__gen4' } },
      },
    })
    expect(target.status).toBe('project_mismatch')
    expect(target.collections.project).toBe('project_nuevo')
  })

  test('detecta generación faltante y colección inesperada', async () => {
    const missing = await resolveGraphifyTarget({
      config: { project: { jira_project: 'ABC' } },
      state: { project: 'ABC', active_generation: 3, generations: {} },
    })
    expect(missing.status).toBe('generation_missing')

    const mismatch = await resolveGraphifyTarget({
      config: { project: { jira_project: 'ABC' } },
      state: {
        project: 'ABC',
        active_generation: 2,
        generations: { '2': { project_collection: 'project_otro__gen2' } },
      },
    })
    expect(mismatch.status).toBe('collection_mismatch')
  })

  test('sin estado es legacy del proyecto', async () => {
    const target = await resolveGraphifyTarget({
      config: { project: { jira_project: 'ABC' } },
      state: null,
    })
    expect(target.status).toBe('legacy')
    expect(target.collections.project).toBe('project_abc')
    expect(target.generation).toBe(1)
  })
})
