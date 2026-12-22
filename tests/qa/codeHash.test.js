import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { codeHashForTicket } from '../../src/qa/codeHash.js'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-code-hash-'))
  mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1\n')
  writeFileSync(join(dir, 'progress', 'P-1', 'qa_matrix.json'), '{}\n')
  writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify({
    feature: 'P-1',
    files_modified: ['src/a.js', 'progress/P-1/qa_matrix.json'],
    tests_run: [{ name: 'AT-1', status: 'passed' }],
  }))
  return dir
}

describe('codeHashForTicket', () => {
  test('cambia cuando cambia el contenido del código', async () => {
    const dir = fixture()
    try {
      const before = await codeHashForTicket('P-1', dir)
      writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 2\n')
      const after = await codeHashForTicket('P-1', dir)
      expect(after).not.toBe(before)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('no cambia por qa_matrix ni por tests_run', async () => {
    const dir = fixture()
    try {
      const before = await codeHashForTicket('P-1', dir)
      writeFileSync(join(dir, 'progress', 'P-1', 'qa_matrix.json'), '{ "changed": true }\n')
      const impl = JSON.parse(readFileSync(join(dir, 'progress', 'P-1', 'impl.json'), 'utf8'))
      impl.tests_run = [{ name: 'AT-1', status: 'failed' }]
      writeFileSync(join(dir, 'progress', 'P-1', 'impl.json'), JSON.stringify(impl))
      const after = await codeHashForTicket('P-1', dir)
      expect(after).toBe(before)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('devuelve null si no hay impl.json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-code-hash-'))
    try {
      expect(await codeHashForTicket('P-1', dir)).toBeNull()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
