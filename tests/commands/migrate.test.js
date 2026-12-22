import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { planMigration } from '../../src/commands/migrate.js'

function makeProject() {
  const dir = mkdtempSync(join(tmpdir(), 'migrate-test-'))
  mkdirSync(join(dir, 'progress'), { recursive: true })
  mkdirSync(join(dir, 'specs', 'T-1'), { recursive: true })
  mkdirSync(join(dir, 'progress', 'playwright_T-1'), { recursive: true })
  writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([
    { id: 'T-1', name: 'n', status: 'in_progress', jira_id: 'T-1', jira_status: 'x', ticket_type: 'Story', test_cases: ['TC-9'] },
  ]))
  writeFileSync(join(dir, 'progress', 'discovery_T-1.md'), '# d')
  writeFileSync(join(dir, 'progress', 'discovery_T-1.json'), '{}')
  writeFileSync(join(dir, 'progress', 'qa_matrix_T-1.json'), '{}')
  writeFileSync(join(dir, 'progress', 'impl_T-1.json'), '{}')
  writeFileSync(join(dir, 'progress', 'playwright_T-1', 'matrix.spec.ts'), '// t')
  writeFileSync(join(dir, 'specs', 'T-1', 'requirements.md'), '# r')
  writeFileSync(join(dir, 'progress', 'fail_TC-9.md'), '- **Padre:** T-1\n')
  writeFileSync(join(dir, 'progress', 'fail_TC-orphan.md'), 'sin cabecera ni test_cases\n')
  return dir
}

describe('planMigration', () => {
  test('mapea planos, dirs, specs y fails con padre', async () => {
    const dir = makeProject()
    try {
      const { moves, warnings } = await planMigration(dir)
      const tos = moves.map(m => m.to.replace(/\\/g, '/'))
      expect(tos).toContain('progress/T-1/discovery.md')
      expect(tos).toContain('progress/T-1/discovery.json')
      expect(tos).toContain('progress/T-1/qa_matrix.json')
      expect(tos).toContain('progress/T-1/impl.json')
      expect(tos).toContain('progress/T-1/playwright')
      expect(tos).toContain('progress/T-1/specs')
      expect(tos).toContain('progress/T-1/fails/TC-9.md')
      // Huérfano sin padre: warning, no move.
      expect(tos.some(t => t.includes('orphan'))).toBe(false)
      expect(warnings.some(w => w.includes('orphan'))).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sin archivos: vacío', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'migrate-empty-'))
    try {
      writeFileSync(join(dir, 'feature_list.json'), '[]')
      const { moves, warnings } = await planMigration(dir)
      expect(moves).toEqual([])
      expect(warnings).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
