import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  captureClosureSnapshot,
  restoreClosureSnapshot,
  diffClosureStates,
  writeClosureJournal,
  readClosureJournal,
  applyClosureResume,
  clearClosureJournal,
  closureJournalPath,
} from '../../src/state/closureJournal.js'
import { markLastCommandOutcome } from '../../src/runtime/ticketTimeline.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'closure-journal-'))
  mkdirSync(join(dir, 'progress', 'T-1'), { recursive: true })
  return dir
}

describe('closure journal (CLI-01/CLI-06)', () => {
  test('snapshot + restore devuelve el árbol al estado previo y borra archivos nuevos del intento', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'feature_list.json'), '[{"jira_id":"T-1","status":"in_progress"}]\n')
      writeFileSync(join(dir, 'progress', 'history.md'), 'hist\n')
      writeFileSync(join(dir, 'progress', 'T-1', 'state.json'), '{"gates":{"merge":{"merged":false}}}\n')

      const snap = await captureClosureSnapshot(dir, 'T-1')
      writeFileSync(join(dir, 'feature_list.json'), '[{"jira_id":"T-1","status":"done"}]\n')
      writeFileSync(join(dir, 'progress', 'history.md'), 'hist\nextra\n')
      writeFileSync(join(dir, 'progress', 'T-1', 'merge_state.json'), '{"merged":true}\n')
      writeFileSync(join(dir, 'progress', 'T-1', 'new-artifact.txt'), 'nuevo\n')

      await restoreClosureSnapshot(dir, 'T-1', snap)
      expect(readFileSync(join(dir, 'feature_list.json'), 'utf8')).toContain('in_progress')
      expect(readFileSync(join(dir, 'progress', 'history.md'), 'utf8')).toBe('hist\n')
      expect(existsSync(join(dir, 'progress', 'T-1', 'merge_state.json'))).toBe(false)
      expect(existsSync(join(dir, 'progress', 'T-1', 'new-artifact.txt'))).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('journal guarda resume tras fallo y el rerun lo rehidrata; al éxito se limpia', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'feature_list.json'), 'before\n')
      writeFileSync(join(dir, 'progress', 'T-1', 'merge_state.json'), '{"merged":false}\n')
      const before = await captureClosureSnapshot(dir, 'T-1')
      writeFileSync(join(dir, 'feature_list.json'), 'after\n')
      writeFileSync(join(dir, 'progress', 'T-1', 'merge_state.json'), '{"merged":true}\n')
      writeFileSync(join(dir, 'progress', 'T-1', 'timeline.jsonl'), JSON.stringify({
        event: 'command.end', outcome: 'ok', command: 'approve merge',
      }) + '\n')
      markLastCommandOutcome(dir, 'T-1', 'closure_failed')
      expect(readFileSync(join(dir, 'progress', 'T-1', 'timeline.jsonl'), 'utf8')).toContain('closure_failed')

      const after = await captureClosureSnapshot(dir, 'T-1')
      const resume = diffClosureStates(before, after)
      await writeClosureJournal(dir, 'T-1', { phase: 'failed', error: 'hook', resume: { entries: resume } })
      expect(existsSync(closureJournalPath(dir, 'T-1'))).toBe(true)
      await restoreClosureSnapshot(dir, 'T-1', before)
      expect(readFileSync(join(dir, 'feature_list.json'), 'utf8')).toBe('before\n')

      const journal = await readClosureJournal(dir, 'T-1')
      expect(journal.phase).toBe('failed')
      await applyClosureResume(dir, journal)
      expect(readFileSync(join(dir, 'feature_list.json'), 'utf8')).toBe('after\n')
      expect(readFileSync(join(dir, 'progress', 'T-1', 'merge_state.json'), 'utf8')).toBe('{"merged":true}\n')
      expect(readFileSync(join(dir, 'progress', 'T-1', 'timeline.jsonl'), 'utf8')).toContain('closure_failed')

      await clearClosureJournal(dir, 'T-1')
      expect(await readClosureJournal(dir, 'T-1')).toBeNull()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
