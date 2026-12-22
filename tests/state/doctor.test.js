import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { scanProject } from '../../src/git/doctor.js'
import { findDualInProgress, hookDoctorFindings } from '../../src/commands/doctor.js'

function makeDir(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-test-'))
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  return dir
}

describe('scanProject', () => {
  test('proyecto sano: []', async () => {
    const dir = makeDir({
      'feature_list.json': '[]',
      'progress/impl_T.json': '{"feature":"T"}',
      'progress/current.md': '# hola',
    })
    try {
      expect(await scanProject(dir)).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('detecta marcadores y JSON roto, marca reparables', async () => {
    const dir = makeDir({
      'feature_list.json': '[\n<<<<<<< ours\n]\n',
      'progress/history.md': 'ok\n=======\n',
      'progress/impl_T.json': '{incompleto',
      'progress/current.md': 'limpio',
    })
    try {
      const findings = await scanProject(dir)
      const byFile = Object.fromEntries(findings.map(f => [f.file, f]))
      expect(byFile['feature_list.json'].markers).toBe(true)
      expect(byFile['feature_list.json'].repairable).toBe(true)
      expect(byFile['progress/history.md'].markers).toBe(true)
      expect(byFile['progress/impl_T.json'].jsonError).toBeTruthy()
      expect(byFile['progress/impl_T.json'].repairable).toBe(false)
      expect(byFile['progress/current.md']).toBeUndefined()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sin progress/: no revienta', async () => {
    const dir = makeDir({ 'feature_list.json': '[]' })
    try {
      expect(await scanProject(dir)).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('findDualInProgress', () => {
  test('lista solo los in_progress', () => {
    const feats = [
      { jira_id: 'A', status: 'in_progress' },
      { jira_id: 'B', status: 'paused' },
      { jira_id: 'C', status: 'in_progress' },
      { jira_id: 'D', status: 'done' },
    ]
    expect(findDualInProgress(feats).map(f => f.jira_id)).toEqual(['A', 'C'])
  })
  test('uno o ninguno: vacío o único', () => {
    expect(findDualInProgress([{ jira_id: 'A', status: 'in_progress' }]).map(f => f.jira_id)).toEqual(['A'])
    expect(findDualInProgress([{ jira_id: 'A', status: 'done' }])).toEqual([])
    expect(findDualInProgress(null)).toEqual([])
  })
})

describe('doctor --hook', () => {
  const feature = (jira_id, status) => ({
    id: jira_id, name: `Ticket ${jira_id}`, status, jira_id,
    jira_status: 'In Progress', ticket_type: 'Story',
  })

  test('estado local sano con tickets paused ajenos: ok', async () => {
    const dir = makeDir({
      'feature_list.json': JSON.stringify([
        feature('A', 'paused'),
        feature('B', 'done'),
      ]),
    })
    try {
      const res = await hookDoctorFindings(dir)
      expect(res.ok).toBe(true)
      expect(res.dual).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('detecta JSON roto y doble in_progress', async () => {
    const dir = makeDir({
      'feature_list.json': JSON.stringify([
        feature('A', 'in_progress'),
        feature('B', 'in_progress'),
      ]),
      'progress/T-1/state.json': '{roto',
    })
    try {
      const res = await hookDoctorFindings(dir)
      expect(res.ok).toBe(false)
      expect(res.dual).toHaveLength(2)
      expect(res.findings.some(f => f.file.includes('state.json'))).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
