import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { readSuiteResults, suiteRunId, globFiles, findTestResult } from '../../src/qa/suiteResults.js'

function junit(name, status = 'passed') {
  const body = status === 'failed' ? '<failure>x</failure>' : ''
  return `<testsuite><testcase name="${name}">${body}</testcase></testsuite>`
}

describe('suiteRunId', () => {
  test('determinista y distinto por entrada', () => {
    const a = suiteRunId({ ticket: 'T', command: 'npm test', startedAt: 'x', implHash: 'h' })
    const b = suiteRunId({ ticket: 'T', command: 'npm test', startedAt: 'x', implHash: 'h' })
    expect(a).toBe(b)
    expect(suiteRunId({ ticket: 'T', command: 'y', startedAt: 'x', implHash: 'h' })).not.toBe(a)
  })
})

describe('globFiles', () => {
  test('archivo único y patrón *', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-suite-'))
    try {
      mkdirSync(join(dir, 'test-results'), { recursive: true })
      writeFileSync(join(dir, 'test-results', 'a.xml'), 'x')
      writeFileSync(join(dir, 'test-results', 'b.xml'), 'x')
      expect(await globFiles(dir, 'test-results/a.xml')).toEqual(['test-results/a.xml'])
      const all = await globFiles(dir, 'test-results/*.xml')
      expect(all.sort()).toEqual(['test-results/a.xml', 'test-results/b.xml'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('readSuiteResults', () => {
  test('fresh cuando mtime >= startedAt - 2s; viejo no certifica', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-suite-'))
    try {
      const file = join(dir, 'junit.xml')
      writeFileSync(file, junit('a'))
      const now = Date.now()
      const fresh = await readSuiteResults({ cwd: dir, file: 'junit.xml', format: 'junit', startedAt: new Date(now - 1000).toISOString() })
      expect(fresh.fresh).toBe(true)
      expect(fresh.counts.passed).toBe(1)

      // startedAt futuro → archivo viejo.
      const old = await readSuiteResults({ cwd: dir, file: 'junit.xml', format: 'junit', startedAt: new Date(now + 10 * 60 * 1000).toISOString() })
      expect(old.fresh).toBe(false)
      expect(old.tests).toHaveLength(0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('fusiona varios archivos por name (gana el último)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-suite-'))
    try {
      mkdirSync(join(dir, 'r'))
      writeFileSync(join(dir, 'r', '1.xml'), junit('dup', 'failed'))
      writeFileSync(join(dir, 'r', '2.xml'), junit('dup', 'passed'))
      const res = await readSuiteResults({ cwd: dir, files: ['r/*.xml'], format: 'junit' })
      expect(res.tests).toHaveLength(1)
      expect(res.tests[0].status).toBe('passed')
      expect(res.warnings.some(w => /duplicado/.test(w))).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('findTestResult busca por nombre exacto/normalizado/file+name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-suite-'))
    try {
      writeFileSync(join(dir, 'j.xml'), `<testsuite><testcase name="My Test" file="t.js"/></testsuite>`)
      const res = await readSuiteResults({ cwd: dir, file: 'j.xml', format: 'junit' })
      expect(findTestResult(res, { name: 'My Test' })?.status).toBe('passed')
      expect(findTestResult(res, { name: 'my test' })?.name).toBe('My Test')
      expect(findTestResult(res, { name: 'nope' })).toBeNull()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
