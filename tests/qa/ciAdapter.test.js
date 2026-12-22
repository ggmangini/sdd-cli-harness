import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { detectCi, readCiChecks, extractRunCommands } from '../../src/qa/ciAdapter.js'

function tmp() {
  return mkdtempSync(join(tmpdir(), 'harness-ci-'))
}

describe('detectCi (M20.1)', () => {
  test('github workflows', async () => {
    const dir = tmp()
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true })
      writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), 'on: [pull_request]\njobs: {}')
      const d = await detectCi(dir)
      expect(d.provider).toBe('github')
      expect(d.files).toContain('.github/workflows/ci.yml')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('gitlab y none', async () => {
    const dir = tmp()
    try {
      expect((await detectCi(dir)).provider).toBe('none')
      writeFileSync(join(dir, '.gitlab-ci.yml'), 'stages: [test]')
      expect((await detectCi(dir)).provider).toBe('gitlab')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('extractRunCommands', () => {
  test('run: simple y bloque escalar', () => {
    const yml = [
      'jobs:',
      '  a:',
      '    steps:',
      '      - run: npm run lint',
      '      - run: |',
      '          npm run typecheck',
      '          echo done',
    ].join('\n')
    expect(extractRunCommands(yml)).toEqual(['npm run lint', 'npm run typecheck\necho done'])
  })
})

describe('readCiChecks (M20.1)', () => {
  test('github con pull_request: extrae comandos; sin token → no_token', async () => {
    const dir = tmp()
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true })
      writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), [
        'on: [pull_request]',
        'jobs:',
        '  a:',
        '    steps:',
        '      - run: npm run lint',
        '      - run: npm run build',
      ].join('\n'))
      const r = await readCiChecks({ cwd: dir })
      expect(r.status).toBe('no_token')
      expect(r.checks.map(c => c.command)).toContain('npm run lint')
      expect(r.checks.every(c => c.required === false)).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('requiredChecks inyectado marca required y status ok', async () => {
    const dir = tmp()
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true })
      writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), [
        'on: [pull_request]',
        'jobs:',
        '  a:',
        '    steps:',
        '      - run: npm run lint',
      ].join('\n'))
      const r = await readCiChecks({ cwd: dir, requiredChecks: ['npm run lint'] })
      expect(r.status).toBe('ok')
      expect(r.checks.find(c => c.command === 'npm run lint').required).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sin disparador pull_request no extrae checks', async () => {
    const dir = tmp()
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true })
      writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), 'on: [push]\njobs:\n  a:\n    steps:\n      - run: npm run lint')
      const r = await readCiChecks({ cwd: dir })
      expect(r.checks).toHaveLength(0)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sin CI → no_ci', async () => {
    const dir = tmp()
    try {
      const r = await readCiChecks({ cwd: dir })
      expect(r.status).toBe('no_ci')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
