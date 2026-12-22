import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { readList, upsertFeature, transition, getActive } from '../../src/state/featureList.js'

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'featurelist-test-'))
}

describe('readList', () => {
  test('JSON corrupto con marcadores: backup + error accionable (no SyntaxError crudo)', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'feature_list.json'),
        '[\n<<<<<<< Updated upstream\n{"id":"A"}\n=======\n{"id":"B"}\n>>>>>>> Stashed changes\n]\n')
      let err = null
      try {
        await readList(dir)
      } catch (e) { err = e }
      expect(err).not.toBeNull()
      expect(err.message).toMatch(/ilegible/)
      expect(err.message).toMatch(/marcadores de conflicto/)
      expect(err.message).toMatch(/\.bak/)
      expect(err.message).not.toMatch(/SyntaxError/)
      const bak = readdirSync(dir).find(f => f.startsWith('feature_list.json.corrupt-'))
      expect(bak).toBeTruthy()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('JSON válido: parsea normal', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([
        { id: 'A', name: 'n', status: 'pending', jira_id: 'A', jira_status: 'To Do', ticket_type: 'Story' },
      ]))
      const list = await readList(dir)
      expect(list.length).toBe(1)
      expect(list[0].impl_done).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sin archivo: []', async () => {
    const dir = makeDir()
    try {
      expect(await readList(dir)).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('discovering es un estado activo y transiciona a spec_ready', async () => {
    const dir = makeDir()
    try {
      await upsertFeature({
        id: 'P-1', name: 'n', status: 'pending', jira_id: 'P-1',
        jira_status: 'To Do', ticket_type: 'Story',
      }, dir)
      await transition('P-1', 'discovering', dir)
      expect((await getActive(dir))?.status).toBe('discovering')
      await transition('P-1', 'spec_ready', dir)
      expect((await getActive(dir))?.status).toBe('spec_ready')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-02: discovering → paused es una transición oficial y paused no es activo', async () => {
    const dir = makeDir()
    try {
      await upsertFeature({
        id: 'P-2', name: 'n', status: 'pending', jira_id: 'P-2',
        jira_status: 'To Do', ticket_type: 'Story',
      }, dir)
      await transition('P-2', 'discovering', dir)
      await expect(transition('P-2', 'paused', dir)).resolves.toMatchObject({ status: 'paused' })
      expect(await getActive(dir)).toBeNull()
      expect((await getActive(dir, { includePaused: true }))?.jira_id).toBe('P-2')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
