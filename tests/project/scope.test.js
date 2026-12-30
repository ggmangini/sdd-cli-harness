import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  DEFAULT_NON_SOURCE_PATHS,
  classifyPath,
  filterDeclaredPaths,
  isImpactCandidate,
  isNonSource,
  isSourcePath,
  loadProjectBoundary,
  pathMatches,
  workPathBoundaryIssue,
} from '../../src/project/scope.js'

function makeDir(config = null) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-scope-'))
  if (config) writeFileSync(join(dir, 'harness.config.json'), JSON.stringify(config, null, 2))
  return dir
}

describe('project scope', () => {
  test('pathMatches soporta directorios, archivos y raíz', () => {
    expect(pathMatches('src/a.js', 'src/')).toBe(true)
    expect(pathMatches('src', 'src/')).toBe(true)
    expect(pathMatches('package.json', 'package.json')).toBe(true)
    expect(pathMatches('package.json', 'package-lock.json')).toBe(false)
    expect(pathMatches('README.md', '.')).toBe(true)
    expect(pathMatches('src/a.js', '.')).toBe(true)
  })

  test('non-source tiene prioridad y las excepciones se commitean', () => {
    const boundary = {
      sourcePaths: ['src/'],
      sourceExceptions: ['package.json', 'harness.config.json'],
      nonSourcePaths: DEFAULT_NON_SOURCE_PATHS,
      toolingPaths: ['.claude/agents'],
    }
    expect(isNonSource('node_modules/x/index.js', boundary)).toBe(true)
    expect(isNonSource('.harness/agents/prompts/qa.md', boundary)).toBe(true)
    expect(isNonSource('harness.config.json', boundary)).toBe(false)
    expect(isSourcePath('harness.config.json', boundary)).toBe(true)
    expect(isSourcePath('package.json', boundary)).toBe(true)
    expect(isSourcePath('src/a.js', boundary)).toBe(true)
    expect(isSourcePath('README.md', boundary)).toBe(false)
  })

  test('sin source_paths explícitos la frontera es permisiva salvo non-source', async () => {
    const dir = makeDir({ project: {} })
    try {
      const boundary = await loadProjectBoundary(dir)
      expect(boundary.sourcePaths).toBe(null)
      expect(isSourcePath('README.md', boundary)).toBe(true)
      expect(isSourcePath('node_modules/x.js', boundary)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('source_paths explícitos restringen el scope', async () => {
    const dir = makeDir({ project: { source_paths: ['src/', 'db/'] } })
    try {
      const boundary = await loadProjectBoundary(dir)
      expect(isSourcePath('src/a.js', boundary)).toBe(true)
      expect(isSourcePath('db/001.sql', boundary)).toBe(true)
      expect(isSourcePath('README.md', boundary)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('plantillas .env son excepciones de source por defecto', async () => {
    const dir = makeDir({ project: { source_paths: ['src/'] } })
    try {
      const boundary = await loadProjectBoundary(dir)
      expect(isSourcePath('.env.example', boundary)).toBe(true)
      expect(isSourcePath('.env.sample', boundary)).toBe(true)
      expect(isSourcePath('.env.template', boundary)).toBe(true)
      expect(isSourcePath('.env', boundary)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('classifyPath distingue ticket, source, excepción, non-source y tooling', () => {
    const boundary = {
      sourcePaths: ['src/'],
      sourceExceptions: ['harness.config.json'],
      nonSourcePaths: DEFAULT_NON_SOURCE_PATHS,
      toolingPaths: ['.claude/agents'],
    }
    expect(classifyPath('src/a.js', { ticketId: 'P-1', boundary }).category).toBe('source')
    expect(classifyPath('progress/P-1/impl.json', { ticketId: 'P-1', boundary }).category).toBe('ticket')
    expect(classifyPath('progress/P-2/impl.json', { ticketId: 'P-1', boundary }).category).toBe('unscoped')
    expect(classifyPath('progress/history.md', { ticketId: 'P-1', boundary }).category).toBe('source')
    expect(classifyPath('harness.config.json', { ticketId: 'P-1', boundary }).category).toBe('source_exception')
    expect(classifyPath('node_modules/x.js', { ticketId: 'P-1', boundary }).category).toBe('non_source')
    expect(classifyPath('.claude/agents/qa.md', { ticketId: 'P-1', boundary }).category).toBe('tooling')
    expect(classifyPath('progress/P-1/fails/TC.draft.json', { ticketId: 'P-1', boundary }).category).toBe('non_source')
  })

  test('filterDeclaredPaths rechaza lo no commiteable con razón', () => {
    const boundary = {
      sourcePaths: ['src/'],
      sourceExceptions: ['harness.config.json'],
      nonSourcePaths: DEFAULT_NON_SOURCE_PATHS,
      toolingPaths: ['.claude/agents'],
    }
    const { accepted, rejected } = filterDeclaredPaths([
      'src/a.js',
      'harness.config.json',
      'progress/P-1/impl.json',
      'node_modules/x.js',
      '.claude/agents/qa.md',
      'README.md',
      'progress/P-1/fails/TC.draft.json',
    ], { ticketId: 'P-1', boundary })
    expect(accepted.sort()).toEqual([
      'harness.config.json',
      'progress/P-1/impl.json',
      'src/a.js',
    ].sort())
    expect(rejected.map(r => r.path).sort()).toEqual([
      '.claude/agents/qa.md',
      'README.md',
      'node_modules/x.js',
      'progress/P-1/fails/TC.draft.json',
    ].sort())
  })

  test('A-38: .harness nunca es commiteable aunque se declare', () => {
    const boundary = {
      sourcePaths: ['src/'],
      sourceExceptions: [],
      nonSourcePaths: DEFAULT_NON_SOURCE_PATHS,
      toolingPaths: ['.harness/agents/prompts', '.harness/agents/wrappers'],
    }
    const { accepted, rejected } = filterDeclaredPaths([
      '.harness/agents/prompts/qa.md',
      '.harness/agents/wrappers/qa.md',
      '.harness/tooling.json',
    ], { ticketId: 'P-1', boundary })
    expect(accepted).toEqual([])
    expect(rejected).toHaveLength(3)
  })

  test('impact map excluye progress y non-source', () => {
    const boundary = {
      sourcePaths: ['src/'],
      sourceExceptions: ['package.json'],
      nonSourcePaths: DEFAULT_NON_SOURCE_PATHS,
      toolingPaths: [],
    }
    expect(isImpactCandidate('src/a.js', boundary)).toBe(true)
    expect(isImpactCandidate('package.json', boundary)).toBe(true)
    expect(isImpactCandidate('progress/P-1/impl.json', boundary)).toBe(false)
    expect(isImpactCandidate('node_modules/x.js', boundary)).toBe(false)
    expect(isImpactCandidate('.harness/agents/prompts/qa.md', boundary)).toBe(false)
  })

  test('CLI-6: workPathBoundaryIssue rechaza otro ticket y fuera de source_paths; permite docs contractuales', async () => {
    const dir = makeDir({
      project: {
        source_paths: ['src/'],
        doc_contracts: { 'docs/runbook.md': { readers: ['leader'], maintainer: 'leader' } },
      },
    })
    try {
      const boundary = await loadProjectBoundary(dir)
      expect(workPathBoundaryIssue('src/a.js', { ticketId: 'P-1', boundary })).toBe(null)
      expect(workPathBoundaryIssue('progress/P-1/qa_matrix.json', { ticketId: 'P-1', boundary })).toBe(null)
      expect(workPathBoundaryIssue('docs/runbook.md', { ticketId: 'P-1', boundary })).toBe(null)
      expect(workPathBoundaryIssue('progress/OTRO-1/checks/x.cjs', { ticketId: 'P-1', boundary }))
        .toMatch(/otro ticket/)
      expect(workPathBoundaryIssue('db/migrate.sql', { ticketId: 'P-1', boundary }))
        .toMatch(/fuera de source_paths/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
