import { normalizeVersionDecisions, versionChangeIssues } from '../../src/project/versioning.js'

describe('version decisions', () => {
  test('mapea release y decisiones explícitas a operaciones', () => {
    const result = normalizeVersionDecisions({
      release: { bump: 'minor', reason: 'lote' },
      version_decisions: [
        { target: 'app-x', operation: 'set', value: '1.2.3', reason: 'task' },
        { target: 'platform-y', operation: 'external_upgrade', reason: 'upgrade' },
      ],
    }, {
      'app-x': { owner: 'project', executor: 'task:app-x' },
      'platform-y': { owner: 'external', source: 'https://vendor.example/versions' },
    })
    expect(result.issues).toEqual([])
    expect(result.decisions.map(d => [d.target, d.operation])).toEqual([
      ['repo-release', 'increment'],
      ['app-x', 'set'],
      ['platform-y', 'external_upgrade'],
    ])
  })

  test('marca target/operación inválidos sin inventar', () => {
    const result = normalizeVersionDecisions({
      version_decisions: [
        { target: 'unknown', operation: 'set', value: '1', reason: 'x' },
        { target: 'app-x', operation: 'increment', reason: 'x' },
      ],
    }, { 'app-x': { owner: 'project', executor: 'task:app-x' } })
    expect(result.decisions.map(d => d.target)).toEqual(['repo-release'])
    expect(result.issues.join(' ')).toContain('target desconocido')
    expect(result.issues.join(' ')).toContain('increment requiere part')
  })

  test('repo-release explícito soporta set/no_change y detecta conflicto con release', () => {
    const set = normalizeVersionDecisions({
      version_decisions: [
        { target: 'repo-release', operation: 'set', value: '2.0.0', reason: 'major release' },
      ],
    })
    expect(set.issues).toEqual([])
    expect(set.repoRelease).toMatchObject({ operation: 'set', value: '2.0.0' })

    const conflict = normalizeVersionDecisions({
      release: { bump: 'minor' },
      version_decisions: [
        { target: 'repo-release', operation: 'set', value: '2.0.0', reason: 'major release' },
      ],
    })
    expect(conflict.issues.join(' ')).toContain('difieren')
  })

  test('target project sin executor/source y target duplicado son issues', () => {
    const result = normalizeVersionDecisions({
      version_decisions: [
        { target: 'app-x', operation: 'set', value: '1.2.3', reason: 'x' },
        { target: 'app-x', operation: 'set', value: '1.2.4', reason: 'y' },
      ],
    }, { 'app-x': { owner: 'project' } })
    expect(result.issues.join(' ')).toContain('requiere executor o source')
  })

  test('versionChangeIssues bloquea archivos de versión sin decisión', () => {
    const targets = {
      'app-x': { owner: 'project', source: 'apps/x/VERSION', executor: 'task:app-x' },
    }
    expect(versionChangeIssues({
      files: ['package.json'],
      discovery: {},
      versioning: {},
      targets,
    }).join(' ')).toContain('package.json')
    expect(versionChangeIssues({
      files: ['apps/x/VERSION'],
      discovery: { version_decisions: [{ target: 'app-x', operation: 'increment', part: 'patch', reason: 'x' }] },
      targets,
      versioning: { file: 'VERSION' },
    })).toEqual([])
  })
})
