import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildDoctorJson } from '../../src/commands/doctorJson.js'

function makeDir({ discovery }) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-doctor-versioning-'))
  mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
  writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
    project: {
      name: 'demo',
      versioning: {
        targets: {
          'app-x': { owner: 'project', executor: 'task:app-x' },
          'platform-y': { owner: 'external', source: 'https://vendor.example/versions' },
        },
      },
    },
    jira: {},
  }), 'utf8')
  writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
    id: 'id-1', name: 'Ticket', status: 'in_progress', jira_id: 'P-1',
    jira_status: 'In Progress', ticket_type: 'Story',
  }]), 'utf8')
  writeFileSync(join(dir, 'progress', 'P-1', 'discovery.json'), JSON.stringify(discovery), 'utf8')
  return dir
}

describe('doctor version targets', () => {
  test('reporta targets, decisiones e issues del ticket activo', async () => {
    const dir = makeDir({
      discovery: {
        release: { bump: 'minor', reason: 'lote' },
        version_decisions: [
          { target: 'app-x', operation: 'set', value: '1.2.3', reason: 'task' },
          { target: 'platform-y', operation: 'external_upgrade', reason: 'vendor' },
        ],
      },
    })
    try {
      const { data, errors } = await buildDoctorJson(dir)
      expect(data.versioning.active_ticket).toBe('P-1')
      expect(data.versioning.decisions.map(d => [d.target, d.operation])).toContainEqual(['repo-release', 'increment'])
      expect(data.versioning.decisions.map(d => d.target)).toContain('app-x')
      expect(data.versioning.issues).toEqual([])
      expect(errors.some(e => e.code === 'version_decision_invalid')).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('un target project sin executor/source aparece como error', async () => {
    const dir = makeDir({
      discovery: {
        version_decisions: [
          { target: 'app-x', operation: 'set', value: '1.2.3', reason: 'task' },
        ],
      },
    })
    try {
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
        project: { name: 'demo', versioning: { targets: { 'app-x': { owner: 'project' } } } },
        jira: {},
      }), 'utf8')
      const { data, errors } = await buildDoctorJson(dir)
      expect(data.versioning.issues.join(' ')).toContain('requiere executor o source')
      expect(errors.some(e => e.code === 'version_decision_invalid')).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
