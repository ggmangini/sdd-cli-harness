import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  EXCLUDED_RE,
  isExcluded,
  listFilesRecursive,
  computeScopedPaths,
  partitionDirty,
  summarizeCommitPlan,
  verifyCommitPaths,
  orphanTaskDocs,
} from '../../src/commands/mergeScope.js'

describe('mergeScope', () => {
  describe('EXCLUDED_RE + isExcluded', () => {
    test('B-13 orphanTaskDocs detecta docs de tasks.md modificados fuera de scope', () => {
      expect(orphanTaskDocs({
        unscopedDirty: ['docs/conventions.md', 'docs/architecture.md', 'src/a.js'],
        tasksText: '- [ ] Actualizar docs/conventions.md\n',
        declaredDocs: [],
      })).toEqual(['docs/conventions.md'])
      expect(orphanTaskDocs({
        unscopedDirty: ['docs/conventions.md'],
        tasksText: '- [ ] Actualizar docs/conventions.md\n',
        declaredDocs: ['docs/conventions.md'],
      })).toEqual([])
    })
    test('node_modules siempre excluidos', () => {
      expect(isExcluded('node_modules/foo/bar.js')).toBe(true)
      expect(isExcluded('src/node_modules/foo.js')).toBe(true)
    })
    test('.env y variantes secretas excluidos', () => {
      expect(isExcluded('.env')).toBe(true)
      expect(isExcluded('.env.local')).toBe(true)
      expect(isExcluded('config/.env.production')).toBe(true)
    })
    test('plantillas .env no se excluyen (A-43)', () => {
      expect(isExcluded('.env.example')).toBe(false)
      expect(isExcluded('.env.sample')).toBe(false)
      expect(isExcluded('config/.env.template')).toBe(false)
    })
    test('index-queue.json excluido (en cualquier path)', () => {
      expect(isExcluded('.harness/index-queue.json')).toBe(true)
      expect(isExcluded('index-queue.json')).toBe(true)
    })
    test('paths normales NO excluidos', () => {
      expect(isExcluded('src/index.ts')).toBe(false)
      expect(isExcluded('progress/discovery_PROJ-1.md')).toBe(false)
      expect(isExcluded('specs/PROJ-1/requirements.md')).toBe(false)
      expect(isExcluded('package.json')).toBe(false)
    })
  })

  describe('listFilesRecursive', () => {
    let dir
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'list-test-'))
    })
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true })
    })

    test('devuelve [] si el dir no existe', () => {
      expect(listFilesRecursive(join(dir, 'nope'))).toEqual([])
    })

    test('lista archivos planos', () => {
      writeFileSync(join(dir, 'a.md'), '')
      writeFileSync(join(dir, 'b.md'), '')
      const files = listFilesRecursive(dir)
      expect(files.sort()).toEqual(['a.md', 'b.md'])
    })

    test('lista recursivamente con paths relativos (POSIX)', () => {
      mkdirSync(join(dir, 'sub', 'sub2'), { recursive: true })
      writeFileSync(join(dir, 'a.md'), '')
      writeFileSync(join(dir, 'sub', 'b.md'), '')
      writeFileSync(join(dir, 'sub', 'sub2', 'c.md'), '')
      const files = listFilesRecursive(dir)
      expect(files.sort()).toEqual([
        'a.md',
        'sub/b.md',
        'sub/sub2/c.md',
      ])
    })
  })

  describe('computeScopedPaths', () => {
    let dir, ticketDir, cwd
    beforeEach(() => {
      cwd = mkdtempSync(join(tmpdir(), 'scope-test-'))
      ticketDir = join(cwd, 'progress', 'PROJ-1')
      mkdirSync(join(ticketDir, 'specs', 'sub'), { recursive: true })
      mkdirSync(join(ticketDir, 'playwright'), { recursive: true })
      mkdirSync(join(ticketDir, 'fails'), { recursive: true })
      writeFileSync(join(ticketDir, 'specs', 'requirements.md'), '# req')
      writeFileSync(join(ticketDir, 'specs', 'design.md'), '# design')
      writeFileSync(join(ticketDir, 'specs', 'sub', 'notes.md'), 'notes')
      writeFileSync(join(ticketDir, 'playwright', 'matrix.spec.ts'), '// test')
      writeFileSync(join(ticketDir, 'impl.json'), '{}')
      writeFileSync(join(ticketDir, 'fails', 'TC-1.md'), 'evidencia')
      writeFileSync(join(ticketDir, 'fails', 'TC-1.draft.json'), '{"reason":"x"}')
      dir = cwd
    })
    afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

    test('con impl vacío: toda la carpeta del ticket salvo drafts', () => {
      const set = computeScopedPaths({ impl: null, ticketDir, cwd })
      expect([...set].sort()).toEqual([
        'progress/PROJ-1/specs/requirements.md',
        'progress/PROJ-1/specs/design.md',
        'progress/PROJ-1/specs/sub/notes.md',
        'progress/PROJ-1/playwright/matrix.spec.ts',
        'progress/PROJ-1/impl.json',
        'progress/PROJ-1/fails/TC-1.md',
      ].sort())
    })

    test('con files_modified: une impl + carpeta (drafts fuera)', () => {
      const set = computeScopedPaths({
        impl: { files_modified: ['src/api/auth.ts', 'src/db/migrations/001.sql'] },
        ticketDir, cwd,
      })
      expect(set.has('src/api/auth.ts')).toBe(true)
      expect(set.has('src/db/migrations/001.sql')).toBe(true)
      expect(set.has('progress/PROJ-1/specs/requirements.md')).toBe(true)
      expect(set.has('progress/PROJ-1/playwright/matrix.spec.ts')).toBe(true)
      expect(set.has('progress/PROJ-1/fails/TC-1.draft.json')).toBe(false)
    })

    test('ignora files_modified si no es array', () => {
      const set = computeScopedPaths({
        impl: { files_modified: 'not-an-array' },
        ticketDir, cwd,
      })
      // Solo carpeta del ticket
      expect([...set].every(p => p.startsWith('progress/PROJ-1/'))).toBe(true)
    })

    test('dir inexistente: solo declarados', () => {
      const set = computeScopedPaths({
        impl: { files_modified: ['src/a.ts'] },
        ticketDir: join(cwd, 'progress', 'NOPE'), cwd,
      })
      expect([...set]).toEqual(['src/a.ts'])
    })
  })

  describe('partitionDirty', () => {
    const scope = new Set([
      'src/auth.ts',
      'specs/PROJ-1/requirements.md',
      'progress/playwright_PROJ-1/matrix.spec.ts',
    ])

    test('separa scoped / excluded / unscoped correctamente', () => {
      const dirty = [
        'src/auth.ts',                                    // scoped
        'specs/PROJ-1/requirements.md',                  // scoped
        'progress/playwright_PROJ-1/matrix.spec.ts',      // scoped
        'node_modules/foo/bar.js',                        // excluded
        '.env.local',                                     // excluded
        '.harness/index-queue.json',                      // excluded
        'specs/PROJ-54/requirements.md',                  // unscoped (otro ticket)
        'progress/discovery_PROJ-54.md',                  // unscoped
        'random-file.md',                                 // unscoped
      ]
      const { scoped, excluded, unscoped } = partitionDirty(dirty, scope)
      expect(scoped.sort()).toEqual([
        'progress/playwright_PROJ-1/matrix.spec.ts',
        'specs/PROJ-1/requirements.md',
        'src/auth.ts',
      ])
      expect(excluded.sort()).toEqual([
        '.env.local',
        '.harness/index-queue.json',
        'node_modules/foo/bar.js',
      ])
      expect(unscoped.sort()).toEqual([
        'progress/discovery_PROJ-54.md',
        'random-file.md',
        'specs/PROJ-54/requirements.md',
      ])
    })

    test('normaliza backslashes a forward slashes (Windows)', () => {
      const dirty = [
        'src\\auth.ts',
        'node_modules\\foo\\bar.js',
      ]
      const { scoped, excluded, unscoped } = partitionDirty(dirty, scope)
      expect(scoped).toEqual(['src/auth.ts'])
      expect(excluded).toEqual(['node_modules/foo/bar.js'])
      expect(unscoped).toEqual([])
    })

    test('normaliza ./ prefijo', () => {
      const dirty = ['./src/auth.ts', './specs/PROJ-1/requirements.md']
      const { scoped, excluded, unscoped } = partitionDirty(dirty, scope)
      expect(scoped.sort()).toEqual(['specs/PROJ-1/requirements.md', 'src/auth.ts'])
      expect(excluded).toEqual([])
      expect(unscoped).toEqual([])
    })

    test('scope vacío: todo va a excluded o unscoped, scoped queda vacío', () => {
      const dirty = ['src/auth.ts', 'node_modules/foo.js', '.env']
      const { scoped, excluded, unscoped } = partitionDirty(dirty, new Set())
      expect(scoped).toEqual([])
      expect(excluded.sort()).toEqual(['.env', 'node_modules/foo.js'])
      expect(unscoped).toEqual(['src/auth.ts'])
    })

    test('dirty vacío: todo vacío', () => {
      const { scoped, excluded, unscoped } = partitionDirty([], scope)
      expect({ scoped, excluded, unscoped }).toEqual({ scoped: [], excluded: [], unscoped: [] })
    })

    test('manifest de tooling: protegido y excluido, nunca unscoped', () => {
      const boundary = {
        sourcePaths: ['src/'],
        sourceExceptions: [],
        nonSourcePaths: ['node_modules/'],
        toolingPaths: ['.generated/tooling.md'],
      }
      const set = new Set(['src/a.ts', '.generated/tooling.md'])
      const { scoped, excluded, unscoped } = partitionDirty(
        ['src/a.ts', '.generated/tooling.md'],
        set,
        '.',
        { boundary, ticketId: 'P-1' }
      )
      expect(scoped).toEqual(['src/a.ts'])
      expect(excluded).toContain('.generated/tooling.md')
      expect(unscoped).toEqual([])
    })
  })

  describe('A-42/A-43: plan y verificación de commit', () => {
    test('resume exactamente el conjunto scoped', () => {
      expect(summarizeCommitPlan({
        scoped: ['a', 'b'], excluded: ['c'], unscoped: ['d', 'e', 'f'],
      })).toEqual({ willCommit: 2, excluded: 1, outOfScope: 3 })
    })

    test('detecta paths scoped ausentes del commit', () => {
      expect(verifyCommitPaths({
        expected: ['a', 'b'],
        committed: ['a', 'b', 'extra'],
      })).toMatchObject({ ok: true, missing: [], extra: ['extra'] })

      const bad = verifyCommitPaths({
        expected: ['a', 'b'],
        committed: ['a'],
      })
      expect(bad.ok).toBe(false)
      expect(bad.missing).toEqual(['b'])
    })

    test('.env.example es commitables y .env.production no', () => {
      const scope = new Set(['.env.example'])
      const { scoped, excluded } = partitionDirty(
        ['.env.example', '.env.production'],
        scope
      )
      expect(scoped).toEqual(['.env.example'])
      expect(excluded).toEqual(['.env.production'])
    })

    test('el bookkeeping del CLI no se reporta como fuera de scope', () => {
      const { excluded, unscoped } = partitionDirty(
        ['CHECKPOINTS.md', 'progress/history.md'],
        new Set()
      )
      expect(unscoped).toEqual([])
      expect(excluded).toEqual(['CHECKPOINTS.md', 'progress/history.md'])
    })
  })
})
