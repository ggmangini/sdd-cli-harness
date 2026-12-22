import { execSync } from 'child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, readdirSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join, dirname } from 'path'
import { jest } from '@jest/globals'
import { getAgentRoles } from '../../src/scaffold/agentRoles.js'
import { contentHash } from '../../src/project/tooling.js'

// Los tests crean repos git reales: en Windows cada uno tarda 2-5s y el default
// de 5s hace fallar la suite por carga de la máquina, no por el código.
jest.setTimeout(30000)
import {
  detectDefaultBranch,
  detectRemoteDefaultBranch,
  compareBaseBranch,
  checkBaseBranch,
  isTicketBranch,
  checkoutTicketBranch,
  restoreStashOnReturnForBranch,
  stashDirtyTree,
  restoreStashOnReturn,
  restoreCurrentBranchStash,
  findConflictMarkers,
  autoResolveStashPopConflicts,
  parseStashOriginBranch,
  isAutoMergeableState,
  filesWithConflictMarkers,
  isProtectedTooling,
  resolveBaseBranch,
  isAutoStashExcluded,
  findBaseCheckoutBlockers,
  preflightMergeClosure,
  resolveBranchSource,
  STASH_SESSION_ID,
} from '../../src/git/branches.js'

// Helper: normaliza line endings a LF para comparación
const normalizeLF = (s) => s.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

// Helper: ejecuta un comando en un cwd dado, capturando stdout/stderr.
const run = (cmd, cwd) => normalizeLF(execSync(cmd, { cwd, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8' }))
const setCfg = (cwd) => {
  run('git config user.email t@t', cwd)
  run('git config user.name t', cwd)
}

// Crea un repo temporal con main + branch opcional + archivos sucios opcionales.
//   options = { main: bool, branches: [name, ...], dirtyOn: { branch: [files] }, untracked: [files] }
function makeRepo(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'branches-test-'))
  const remoteDir = join(dir, 'remote')
  mkdirSync(remoteDir, { recursive: true })
  run('git init -q --bare', remoteDir)

  const work = join(dir, 'work')
  mkdirSync(work, { recursive: true })
  run('git clone -q ' + remoteDir + ' ' + work)
  setCfg(work)
  run('git checkout -q -b main', work)
  writeFileSync(join(work, 'README.md'), '# test\n')
  run('git add .', work)
  run('git commit -q -m "init"', work)
  run('git push -q origin main', work)

  for (const b of options.branches ?? []) {
    run(`git checkout -q -b ${b}`, work)
    writeFileSync(join(work, `${b}.txt`), `${b} content\n`)
    run('git add .', work)
    run(`git commit -q -m "feat ${b}"`, work)
    run(`git push -q origin ${b}`, work)
  }

  // Check out target branch (default: main)
  run(`git checkout -q ${options.checkout ?? 'main'}`, work)

  // Add dirty files (modifications + untracked)
  if (options.dirtyOn) {
    for (const [branch, files] of Object.entries(options.dirtyOn)) {
      // We are already on this branch (caller checks out first)
      for (const [relPath, content] of Object.entries(files)) {
        const p = join(work, relPath)
        mkdirSync(join(p, '..'), { recursive: true })
        writeFileSync(p, content)
      }
    }
  }
  if (options.untracked) {
    for (const relPath of options.untracked) {
      const p = join(work, relPath)
      mkdirSync(join(p, '..'), { recursive: true })
      writeFileSync(p, 'untracked\n')
    }
  }
  if (options.staged) {
    for (const relPath of options.staged) {
      const p = join(work, relPath)
      mkdirSync(join(p, '..'), { recursive: true })
      writeFileSync(p, 'staged\n')
      run(`git add ${relPath}`, work)
    }
  }
  return { dir, work, remote: remoteDir }
}

function cleanup(repo) {
  rmSync(repo.dir, { recursive: true, force: true })
}

// Simula el registro de operación que crea `stashDirtyTree` para stashes
// manuales legacy usados en tests de A-14.
function recordStashForTest(dir, branch, id, sessionId = STASH_SESSION_ID) {
  const commit = run('git rev-parse --verify stash@{0}', dir).trim()
  const statePath = join(dir, run('git rev-parse --git-path harness-stash-state.json', dir).trim())
  mkdirSync(dirname(statePath), { recursive: true })
  writeFileSync(statePath, JSON.stringify({
    [branch]: {
      id,
      message: `harness-auto-stash:${id}: dirty on ${branch} before checkout`,
      commit,
      session_id: sessionId,
      created_at: new Date().toISOString(),
    },
  }, null, 2) + '\n')
}

describe('branches.js', () => {
  describe('detectDefaultBranch', () => {
    test('prefers origin/main over origin/master over local main over master', () => {
      expect(detectDefaultBranch({ all: ['origin/main', 'origin/master', 'main', 'master'] })).toBe('main')
      expect(detectDefaultBranch({ all: ['origin/master', 'main', 'master'] })).toBe('master')
      expect(detectDefaultBranch({ all: ['main', 'master'] })).toBe('main')
      expect(detectDefaultBranch({ all: ['master'] })).toBe('master')
    })
    test('resolveBaseBranch respeta la config y detecta master', () => {
      expect(resolveBaseBranch({ all: ['origin/master', 'master'] }, 'release')).toBe('release')
      expect(resolveBaseBranch({ all: ['origin/master', 'master'] })).toBe('master')
    })
  })

  describe('validación de base_branch (A-02)', () => {
    test('compareBaseBranch detecta mismatch, missing y missing-ref', () => {
      expect(compareBaseBranch({
        configured: 'master', remoteDefault: 'main',
        localBranches: ['main', 'master'], remoteBranches: ['origin/main'],
      })).toMatchObject({ ok: false, kind: 'mismatch' })
      expect(compareBaseBranch({ configured: '', remoteDefault: 'main' }))
        .toMatchObject({ ok: false, kind: 'missing' })
      expect(compareBaseBranch({
        configured: 'release', remoteDefault: null,
        localBranches: ['main'], remoteBranches: ['origin/main'],
      })).toMatchObject({ ok: false, kind: 'missing-ref' })
      expect(compareBaseBranch({
        configured: 'main', remoteDefault: 'main',
        localBranches: ['main'], remoteBranches: ['origin/main'],
      })).toMatchObject({ ok: true, kind: 'ok' })
    })

    test('detectRemoteDefaultBranch lee origin/HEAD', async () => {
      const repo = makeRepo()
      try {
        expect(await detectRemoteDefaultBranch(repo.work)).toBe('main')
        expect(await checkBaseBranch(repo.work, 'main')).toMatchObject({ ok: true })
        expect(await checkBaseBranch(repo.work, 'master')).toMatchObject({
          ok: false, kind: 'mismatch', remoteDefault: 'main',
        })
      } finally {
        cleanup(repo)
      }
    })
  })

  describe('resolveBranchSource (HC-15)', () => {
    test('origin bloquea si la base local tiene commits no pusheados', () => {
      const res = resolveBranchSource({
        baseBranch: 'main',
        configured: 'origin',
        localAhead: 2,
        hasOrigin: true,
        requireCleanBase: true,
      })
      expect(res.source).toBe('origin')
      expect(res.blocked).toBe(true)
      expect(res.reason).toContain('no pusheado')
    })

    test('local incluye commits locales y avisa si está detrás', () => {
      const res = resolveBranchSource({
        baseBranch: 'main',
        configured: 'local',
        localAhead: 2,
        localBehind: 3,
        hasOrigin: true,
      })
      expect(res.source).toBe('local')
      expect(res.blocked).toBe(false)
      expect(res.warning).toContain('detrás')
    })

    test('sin origin cae a local sin bloquear', () => {
      const res = resolveBranchSource({ configured: 'origin', hasOrigin: false })
      expect(res.source).toBe('local')
      expect(res.blocked).toBe(false)
    })
  })

  describe('protected tooling', () => {
    test('reconoce prompts, comandos y config', () => {
      expect(isProtectedTooling('.harness/agents/prompts/leader.md')).toBe(true)
      expect(isProtectedTooling('.opencode/commands/harness-docs.md')).toBe(true)
      expect(isProtectedTooling('harness.config.json')).toBe(true)
      expect(isProtectedTooling('src/foo.js')).toBe(false)
    })

    test('stashDirtyTree no saca prompts del working tree', async () => {
      const repo = makeRepo()
      try {
        const dir = join(repo.work, '.harness', 'agents', 'prompts')
        mkdirSync(dir, { recursive: true })
        const file = join(dir, 'leader.md')
        writeFileSync(file, 'old\n')
        run('git add .', repo.work)
        run('git commit -q -m "prompt"', repo.work)
        writeFileSync(file, 'new\n')

        const res = await stashDirtyTree('main', repo.work)
        expect(res.keptTooling).toBe(true)
        expect(readFileSync(file, 'utf8')).toBe('new\n')
      } finally {
        cleanup(repo)
      }
    })
  })

  describe('artefactos generados y dependencias', () => {
    test('reconoce node_modules y artefactos como excluidos del stash', () => {
      expect(isAutoStashExcluded('node_modules/pkg/index.js')).toBe(true)
      expect(isAutoStashExcluded('test-results/run.json')).toBe(true)
      // Un output de un vendor concreto no es default del CLI: se declara en
      // project.non_source_paths (genericidad).
      expect(isAutoStashExcluded('.twenty/output/dump.txt')).toBe(false)
      expect(isAutoStashExcluded('vendor/output/dump.txt')).toBe(false)
      expect(isAutoStashExcluded('src/foo.js')).toBe(false)
    })

    test('stashDirtyTree respeta project.non_source_paths', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        writeFileSync(join(repo.work, 'harness.config.json'), JSON.stringify({
          project: { non_source_paths: ['vendor/output/'] },
        }))
        mkdirSync(join(repo.work, 'node_modules', 'pkg'), { recursive: true })
        writeFileSync(join(repo.work, 'node_modules', 'pkg', 'index.js'), 'v1\n')
        mkdirSync(join(repo.work, 'vendor', 'output'), { recursive: true })
        writeFileSync(join(repo.work, 'vendor', 'output', 'dump.txt'), 'v1\n')
        run('git add -f node_modules vendor harness.config.json', repo.work)
        run('git commit -q -m "deps and artifacts"', repo.work)

        // Se modifican las dependencias/artefactos y también trabajo del ticket.
        writeFileSync(join(repo.work, 'node_modules', 'pkg', 'index.js'), 'v2\n')
        writeFileSync(join(repo.work, 'vendor', 'output', 'dump.txt'), 'v2\n')
        writeFileSync(join(repo.work, 'README.md'), 'ticket work\n')

        const res = await stashDirtyTree('main', repo.work)
        expect(res.stashed).toBe(true)
        // Dependencias y artefactos siguen en el árbol, no en el stash.
        expect(normalizeLF(readFileSync(join(repo.work, 'node_modules', 'pkg', 'index.js'), 'utf8'))).toBe('v2\n')
        expect(normalizeLF(readFileSync(join(repo.work, 'vendor', 'output', 'dump.txt'), 'utf8'))).toBe('v2\n')
        const patch = run('git stash show -p stash@{0}', repo.work)
        expect(patch).not.toContain('node_modules')
        expect(patch).not.toContain('vendor/output')
        // El trabajo del ticket sí se stasheó.
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('# test\n')
      } finally { cleanup(repo) }
    })
    test('stash respeta paths del manifest de tooling aunque no sean canónicos', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        mkdirSync(join(repo.work, '.harness'), { recursive: true })
        mkdirSync(join(repo.work, '.generated'), { recursive: true })
        writeFileSync(join(repo.work, '.harness', 'tooling.json'), JSON.stringify({
          version: 1,
          paths: ['.generated/tooling.md'],
        }))
        writeFileSync(join(repo.work, '.generated', 'tooling.md'), 'v1\n')
        run('git add .', repo.work)
        run('git commit -q -m "custom tooling"', repo.work)

        writeFileSync(join(repo.work, '.generated', 'tooling.md'), 'v2\n')
        writeFileSync(join(repo.work, 'README.md'), 'ticket work\n')

        const res = await stashDirtyTree('main', repo.work)
        expect(res.stashed).toBe(true)
        expect(res.keptTooling).toBe(true)
        expect(normalizeLF(readFileSync(join(repo.work, '.generated', 'tooling.md'), 'utf8'))).toBe('v2\n')
        const patch = run('git stash show -p stash@{0}', repo.work)
        expect(patch).not.toContain('.generated')
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('# test\n')
      } finally { cleanup(repo) }
    })
  })

  describe('preflight de cierre de merge', () => {
    test('bloquea un untracked protegido que la rama base trackea', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        writeFileSync(join(repo.work, 'opencode.json'), '{ "base": true }\n')
        writeFileSync(join(repo.work, 'feature_list.json'), '[]\n')
        run('git add opencode.json feature_list.json', repo.work)
        run('git commit -q -m "base state"', repo.work)

        // La branch del ticket eliminó opencode.json; al volver a main, un
        // archivo untracked con ese nombre bloquearía el checkout.
        run('git checkout -q -b PROJ-1', repo.work)
        run('git rm -q opencode.json', repo.work)
        run('git commit -q -m "sin opencode"', repo.work)
        writeFileSync(join(repo.work, 'opencode.json'), '{ "untracked": true }\n')

        const res = await preflightMergeClosure('main', repo.work)
        expect(res.ok).toBe(false)
        expect(res.blockers.some(b => b.path === 'opencode.json')).toBe(true)
      } finally { cleanup(repo) }
    })

    test('pasa en un repo limpio con feature_list válido', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'PROJ-1' })
      try {
        writeFileSync(join(repo.work, 'feature_list.json'), '[]\n')
        run('git add feature_list.json', repo.work)
        run('git commit -q -m "state"', repo.work)

        const res = await preflightMergeClosure('main', repo.work)
        expect(res.ok).toBe(true)
        expect(res.blockers).toEqual([])
      } finally { cleanup(repo) }
    })

    test('bloquea feature_list ausente o package.json inválido', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'PROJ-1' })
      try {
        const missing = await preflightMergeClosure('main', repo.work)
        expect(missing.ok).toBe(false)
        expect(missing.blockers.some(b => b.path === 'feature_list.json')).toBe(true)

        writeFileSync(join(repo.work, 'feature_list.json'), '[]\n')
        writeFileSync(join(repo.work, 'package.json'), '{ roto\n')
        const broken = await preflightMergeClosure('main', repo.work)
        expect(broken.ok).toBe(false)
        expect(broken.blockers.some(b => b.path === 'package.json')).toBe(true)
      } finally { cleanup(repo) }
    })

    test('con ticketId exige state.json y feature_list fuera del índice', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'PROJ-1' })
      try {
        writeFileSync(join(repo.work, 'feature_list.json'), '[]\n')
        mkdirSync(join(repo.work, 'progress', 'PROJ-1'), { recursive: true })
        writeFileSync(join(repo.work, 'progress', 'PROJ-1', 'state.json'), JSON.stringify({
          ticket: 'PROJ-1', version: 1, status: 'in_progress',
          gates: { docs: { status: 'approved' }, qa: { status: 'approved' }, tests: { status: 'approved' }, review: { status: 'approved' }, merge: { phase: 'pending' } },
        }))
        run('git add feature_list.json progress', repo.work)
        run('git commit -q -m "state"', repo.work)

        const tracked = await preflightMergeClosure('main', repo.work, { ticketId: 'PROJ-1' })
        expect(tracked.ok).toBe(false)
        expect(tracked.blockers.some(b => b.path === 'feature_list.json')).toBe(true)

        run('git rm --cached -q feature_list.json', repo.work)
        const clean = await preflightMergeClosure('main', repo.work, { ticketId: 'PROJ-1' })
        expect(clean.ok).toBe(true)
      } finally { cleanup(repo) }
    })

    test('findBaseCheckoutBlockers no bloquea trabajo normal que el stash puede guardar', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'PROJ-1' })
      try {
        writeFileSync(join(repo.work, 'README.md'), 'ticket work\n')
        writeFileSync(join(repo.work, 'notes.md'), 'untracked work\n')
        const res = await findBaseCheckoutBlockers('main', repo.work)
        expect(res.ok).toBe(true)
      } finally { cleanup(repo) }
    })

    test('findBaseCheckoutBlockers trata project.non_source_paths como protegido', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'PROJ-1' })
      try {
        writeFileSync(join(repo.work, 'harness.config.json'), JSON.stringify({
          project: { non_source_paths: ['vendor/output/'] },
        }))
        mkdirSync(join(repo.work, 'vendor', 'output'), { recursive: true })
        writeFileSync(join(repo.work, 'vendor', 'output', 'dump.txt'), 'v1\n')
        run('git add harness.config.json vendor', repo.work)
        run('git commit -q -m "config and output"', repo.work)
        run('git checkout -q main', repo.work)
        run('git merge -q --no-ff PROJ-1 -m "merge PROJ-1"', repo.work)
        run('git checkout -q PROJ-1', repo.work)
        writeFileSync(join(repo.work, 'vendor', 'output', 'dump.txt'), 'v2\n')
        run('git add vendor/output/dump.txt', repo.work)
        run('git commit -q -m "update output"', repo.work)
        // Dirty posterior: el preflight solo mira archivos sucios, pero el
        // path debe diferir de la base (HEAD ya tiene v2, main tiene v1).
        writeFileSync(join(repo.work, 'vendor', 'output', 'dump.txt'), 'v3\n')

        const res = await findBaseCheckoutBlockers('main', repo.work)
        expect(res.ok).toBe(false)
        expect(res.blockers.some(b => b.path === 'vendor/output/dump.txt')).toBe(true)
      } finally { cleanup(repo) }
    })
  })

  describe('isTicketBranch', () => {
    test('true when on the ticket branch, false otherwise', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'PROJ-1' })
      try {
        expect(await isTicketBranch('PROJ-1', repo.work)).toBe(true)
        expect(await isTicketBranch('main', repo.work)).toBe(false)
      } finally { cleanup(repo) }
    })

    test('false on non-repo dir', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'norepo-'))
      try {
        expect(await isTicketBranch('whatever', dir)).toBe(false)
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })
  })

  describe('stashDirtyTree + restoreStashOnReturn', () => {
    test('no-op on clean tree', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        const res = await stashDirtyTree('main', repo.work)
        expect(res.stashed).toBe(false)
      } finally { cleanup(repo) }
    })

    test('no-op on non-repo dir', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'norepo-'))
      try {
        const res = await stashDirtyTree('main', dir)
        expect(res.stashed).toBe(false)
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })

    test('stashes tracked-modified files and restore brings them back', async () => {
      const repo = makeRepo({
        checkout: 'main',
        dirtyOn: { main: { 'README.md': 'modified content\n' } },
      })
      try {
        const statusBefore = run('git status --short', repo.work)
        expect(statusBefore).toMatch(/M README\.md/)

        const res = await stashDirtyTree('main', repo.work)
        expect(res.stashed).toBe(true)
        expect(res.branch).toBe('main')
        expect(res.message).toMatch(/harness-auto-stash/)

        // Working tree is now clean
        const statusAfter = run('git status --short', repo.work)
        expect(statusAfter).toBe('')

        // Stash is present with the marker
        const stashList = run('git stash list', repo.work)
        expect(stashList).toMatch(/harness-auto-stash/)

        // Restoring brings the modification back
        const restore = await restoreStashOnReturn('main', repo.work)
        expect(restore.restored).toBe(true)
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('modified content\n')

        // Stash is gone after pop
        expect(run('git stash list', repo.work)).toBe('')
      } finally { cleanup(repo) }
    })

    test('stashes untracked files too (--include-untracked)', async () => {
      const repo = makeRepo({
        checkout: 'main',
        untracked: ['notes.md'],
      })
      try {
        const statusBefore = run('git status --short', repo.work)
        expect(statusBefore).toMatch(/\?\? notes\.md/)

        const res = await stashDirtyTree('main', repo.work)
        expect(res.stashed).toBe(true)

        // notes.md is no longer in working tree
        expect(run('git status --short', repo.work)).toBe('')
        expect(() => readFileSync(join(repo.work, 'notes.md'), 'utf8')).toThrow()

        // Restore brings it back
        await restoreStashOnReturn('main', repo.work)
        expect(normalizeLF(readFileSync(join(repo.work, 'notes.md'), 'utf8'))).toBe('untracked\n')
      } finally { cleanup(repo) }
    })

    test('stashes staged files', async () => {
      const repo = makeRepo({
        checkout: 'main',
        staged: ['newfile.md'],
      })
      try {
        const statusBefore = run('git status --short', repo.work)
        expect(statusBefore).toMatch(/A  newfile\.md/)

        const res = await stashDirtyTree('main', repo.work)
        expect(res.stashed).toBe(true)

        expect(run('git status --short', repo.work)).toBe('')

        await restoreStashOnReturn('main', repo.work)
        expect(normalizeLF(readFileSync(join(repo.work, 'newfile.md'), 'utf8'))).toBe('staged\n')
      } finally { cleanup(repo) }
    })

    test('deja harness.config.json en el árbol y stashea solo el trabajo de ticket', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        writeFileSync(join(repo.work, 'harness.config.json'), '{}\n')
        run('git add harness.config.json', repo.work)
        run('git commit -q -m "config base"', repo.work)
        // Infra modificada + trabajo de ticket sucio a la vez
        writeFileSync(join(repo.work, 'harness.config.json'), '{ "deploy": { "targets": [] } }\n')
        writeFileSync(join(repo.work, 'README.md'), 'ticket work\n')

        const res = await stashDirtyTree('main', repo.work)
        expect(res.stashed).toBe(true)
        expect(res.keptInfra).toBe(true)
        // La infra NO se fue al stash: sigue en el árbol
        expect(normalizeLF(readFileSync(join(repo.work, 'harness.config.json'), 'utf8'))).toContain('deploy')
        // El trabajo de ticket sí
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('# test\n')
      } finally { cleanup(repo) }
    })

    test('A-14: no stashea feature_list.json ni progress/current.md', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        writeFileSync(join(repo.work, 'feature_list.json'), '[{"jira_id":"PROJ-1"}]\n')
        mkdirSync(join(repo.work, 'progress'), { recursive: true })
        writeFileSync(join(repo.work, 'progress', 'current.md'), '# PROJ-1\n')
        writeFileSync(join(repo.work, 'README.md'), 'ticket work\n')

        const res = await stashDirtyTree('main', repo.work)
        expect(res.stashed).toBe(true)
        expect(res.keptState).toBe(true)
        // El estado local sigue intacto en el working tree.
        expect(readFileSync(join(repo.work, 'feature_list.json'), 'utf8')).toContain('PROJ-1')
        expect(readFileSync(join(repo.work, 'progress', 'current.md'), 'utf8')).toBe('# PROJ-1\n')
        const patch = run('git stash show -p stash@{0}', repo.work)
        expect(patch).not.toContain('feature_list.json')
        expect(patch).not.toContain('progress/current.md')
      } finally { cleanup(repo) }
    })

    test('A-14: checkout con estado local untracked no choca ni lo altera', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'main' })
      try {
        // Frontera aplicada: estado local fuera del índice e ignorado.
        writeFileSync(join(repo.work, '.gitignore'), 'feature_list.json\nprogress/current.md\n')
        writeFileSync(join(repo.work, 'feature_list.json'), '[{"jira_id":"PROJ-1"}]\n')
        mkdirSync(join(repo.work, 'progress'), { recursive: true })
        writeFileSync(join(repo.work, 'progress', 'current.md'), '# PROJ-1\n')
        writeFileSync(join(repo.work, 'README.md'), 'dirty work\n')

        const res = await checkoutTicketBranch('PROJ-1', repo.work)
        expect(res.action).toBe('checkout')
        expect(readFileSync(join(repo.work, 'feature_list.json'), 'utf8')).toContain('PROJ-1')
        expect(readFileSync(join(repo.work, 'progress', 'current.md'), 'utf8')).toBe('# PROJ-1\n')
        expect(await findConflictMarkers(repo.work)).toEqual([])
      } finally { cleanup(repo) }
    })

    test('checkoutTicketBranch no pierde harness.config.json cuando la rama destino lo cambia', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        writeFileSync(join(repo.work, 'harness.config.json'), '{ "base": true }\n')
        run('git add harness.config.json', repo.work)
        run('git commit -q -m "config base"', repo.work)
        // La rama del ticket tiene OTRA config: el checkout chocaría
        run('git checkout -q -b PROJ-9', repo.work)
        writeFileSync(join(repo.work, 'harness.config.json'), '{ "base": false }\n')
        run('git add harness.config.json', repo.work)
        run('git commit -q -m "config ticket"', repo.work)
        run('git checkout -q main', repo.work)
        // Trabajo vivo: config con deploy + README
        writeFileSync(join(repo.work, 'harness.config.json'), '{ "deploy": { "targets": [{ "name": "vps" }] } }\n')
        writeFileSync(join(repo.work, 'README.md'), 'ticket work\n')

        // La config NUNCA se stashea: si la rama destino trae otra versión,
        // el checkout falla claro y el working tree conserva deploy.targets.
        await expect(checkoutTicketBranch('PROJ-9', repo.work)).rejects.toThrow(/harness\.config\.json/)
        expect(readFileSync(join(repo.work, 'harness.config.json'), 'utf8')).toContain('vps')
        expect(run('git stash list', repo.work)).toBe('')
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('ticket work\n')
      } finally { cleanup(repo) }
    })

    test('restoreCurrentBranchStash recupera el stash de la rama base', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        writeFileSync(join(repo.work, 'README.md'), 'main work\n')
        await stashDirtyTree('main', repo.work)
        expect(run('git stash list', repo.work)).toMatch(/dirty on main/)

        const res = await restoreCurrentBranchStash(repo.work)
        expect(res.restored).toBe(true)
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('main work\n')
        expect(run('git stash list', repo.work)).toBe('')
      } finally { cleanup(repo) }
    })

    test('checkoutTicketBranch restaura el stash de la rama destino DESPUÉS del checkout', async () => {
      const repo = makeRepo({ branches: ['PROJ-2'], checkout: 'PROJ-2' })
      try {
        // Trabajo vivo del ticket, guardado al salir de la rama
        writeFileSync(join(repo.work, 'README.md'), 'ticket live work\n')
        const st = await stashDirtyTree('PROJ-2', repo.work)
        expect(st.stashed).toBe(true)
        run('git checkout -q main', repo.work)

        // Volver al ticket con el CLI: el trabajo debe reaparecer en SU rama
        const res = await checkoutTicketBranch('PROJ-2', repo.work)
        expect(res.action).toBe('checkout')
        expect(res.restored).toBe(true)
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('ticket live work\n')
        expect(run('git stash list', repo.work)).toBe('')
      } finally { cleanup(repo) }
    })

    test('A-15: no restaura un stash legacy sin registro de operación', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        writeFileSync(join(repo.work, 'README.md'), 'legacy work\n')
        run('git stash push -u -m "harness-auto-stash: dirty on main before checkout"', repo.work)
        const res = await restoreStashOnReturn('main', repo.work)
        expect(res.restored).toBe(false)
        expect(run('git stash list', repo.work)).toContain('harness-auto-stash')
      } finally { cleanup(repo) }
    })

    test('A-15: no restaura un registro de otra sesión CLI', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        writeFileSync(join(repo.work, 'README.md'), 'otra sesión\n')
        run('git stash push -u -m "harness-auto-stash:otra: dirty on main before checkout"', repo.work)
        recordStashForTest(repo.work, 'main', 'otra', 'sesion-anterior')
        const res = await restoreStashOnReturn('main', repo.work)
        expect(res.restored).toBe(false)
        expect(run('git stash list', repo.work)).toContain('harness-auto-stash')
      } finally { cleanup(repo) }
    })

    test('A-15: restaura el stash registrado de un ticket paused en otra sesión', async () => {
      const repo = makeRepo({ branches: ['PROJ-A'], checkout: 'PROJ-A' })
      try {
        writeFileSync(join(repo.work, 'feature_list.json'), JSON.stringify([{
          id: 'PROJ-A',
          name: 'Ticket A',
          status: 'paused',
          jira_id: 'PROJ-A',
          jira_status: 'In Progress',
          ticket_type: 'Story',
        }], null, 2) + '\n')
        writeFileSync(join(repo.work, 'README.md'), 'trabajo de A\n')
        run('git stash push -u -m "harness-auto-stash:paused-a: dirty on PROJ-A before checkout" -- README.md', repo.work)
        recordStashForTest(repo.work, 'PROJ-A', 'paused-a', 'sesion-anterior')

        const res = await restoreStashOnReturn('PROJ-A', repo.work)
        expect(res.restored).toBe(true)
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('trabajo de A\n')
      } finally { cleanup(repo) }
    })

    test('A-15: restaura solo el stash registrado, no el legacy más viejo', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        // Stash legacy sin registro (mismo texto, sesión anterior).
        writeFileSync(join(repo.work, 'README.md'), 'legacy work\n')
        run('git stash push -u -m "harness-auto-stash: dirty on main before checkout"', repo.work)

        // Stash actual, registrado por stashDirtyTree.
        writeFileSync(join(repo.work, 'README.md'), 'current work\n')
        const st = await stashDirtyTree('main', repo.work)
        expect(st.stashed).toBe(true)
        expect(st.id).toBeTruthy()

        const res = await restoreStashOnReturn('main', repo.work)
        expect(res.restored).toBe(true)
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('current work\n')
        // El stash legacy sigue ahí; no se consumió por error.
        expect(run('git stash list', repo.work)).toContain('harness-auto-stash')
      } finally { cleanup(repo) }
    })

    test('restoreStashOnReturn is a no-op when no matching stash exists', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        const res = await restoreStashOnReturn('main', repo.work)
        expect(res.restored).toBe(false)
      } finally { cleanup(repo) }
    })

    test('restoreStashOnReturn only restores OUR marker, not other stashes', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        // Create a manual stash with a different message
        writeFileSync(join(repo.work, 'README.md'), 'manual change\n')
        run('git stash push -u -m "user stash: not ours"', repo.work)
        // Create a harness stash
        writeFileSync(join(repo.work, 'README.md'), 'harness change\n')
        await stashDirtyTree('main', repo.work)

        // Try to restore for a branch that has no harness stash
        const noMatch = await restoreStashOnReturn('other-branch', repo.work)
        expect(noMatch.restored).toBe(false)
        // The user stash is still there
        const list = run('git stash list', repo.work)
        expect(list).toMatch(/user stash: not ours/)
        expect(list).toMatch(/harness-auto-stash/)

        // Restoring for main picks up the harness one
        const match = await restoreStashOnReturn('main', repo.work)
        expect(match.restored).toBe(true)
        const listAfter = run('git stash list', repo.work)
        expect(listAfter).toMatch(/user stash: not ours/)
        expect(listAfter).not.toMatch(/harness-auto-stash/)
      } finally { cleanup(repo) }
    })
  })

  describe('checkoutTicketBranch', () => {
    test('regenera tooling desde el manifest al cambiar de branch', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        mkdirSync(join(repo.work, '.harness', 'agents', 'prompts'), { recursive: true })
        writeFileSync(join(repo.work, '.harness', 'tooling.json'), JSON.stringify({
          version: 1,
          paths: ['.harness/agents/prompts', '.harness/tooling.json'],
          // Huella de la versión que el CLI escribió: el prompt es viejo,
          // no personalizado, así que el checkout puede actualizarlo.
          hashes: { '.harness/agents/prompts/leader.md': contentHash('prompt viejo\n') },
        }))
        writeFileSync(join(repo.work, '.harness', 'agents', 'prompts', 'leader.md'), 'prompt viejo\n')
        run('git add .', repo.work)
        run('git commit -q -m "tooling viejo"', repo.work)
        run('git checkout -q -b PROJ-1', repo.work)
        run('git checkout -q main', repo.work)

        const res = await checkoutTicketBranch('PROJ-1', repo.work)
        expect(res.action).toBe('checkout')
        expect(normalizeLF(readFileSync(
          join(repo.work, '.harness', 'agents', 'prompts', 'leader.md'), 'utf8'
        ))).toBe(normalizeLF(getAgentRoles().leader.prompt))
      } finally { cleanup(repo) }
    })

    test('norepo: returns norepo, no error', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'norepo-'))
      try {
        const res = await checkoutTicketBranch('PROJ-1', dir)
        expect(res.action).toBe('norepo')
        expect(res.branch).toBe('PROJ-1')
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })

    test('already: no-op when on the same branch', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'PROJ-1' })
      try {
        const res = await checkoutTicketBranch('PROJ-1', repo.work)
        expect(res.action).toBe('already')
        expect(res.branch).toBe('PROJ-1')
      } finally { cleanup(repo) }
    })

    test('checkout: dirty tree triggers stash, checkout succeeds', async () => {
      const repo = makeRepo({
        branches: ['PROJ-1'],
        checkout: 'main',
        dirtyOn: { main: { 'README.md': 'bookkeeping on main\n' } },
      })
      try {
        const res = await checkoutTicketBranch('PROJ-1', repo.work)
        expect(res.action).toBe('checkout')
        expect(res.branch).toBe('PROJ-1')
        expect(res.from).toBe('main')
        expect(res.stashed).toBe(true)
        expect(res.stashedMessage).toMatch(/harness-auto-stash:.*dirty on main before checkout/)

        // We are on PROJ-1 and the dirty file is gone (was stashed)
        const cur = run('git rev-parse --abbrev-ref HEAD', repo.work)
        expect(cur.trim()).toBe('PROJ-1')
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('# test\n')
        expect(run('git status --short', repo.work)).toBe('')
      } finally { cleanup(repo) }
    })

    test('created: dirty tree on main, target branch does not exist', async () => {
      const repo = makeRepo({
        checkout: 'main',
        dirtyOn: { main: { 'README.md': 'bookkeeping on main\n' } },
      })
      try {
        const res = await checkoutTicketBranch('PROJ-NEW', repo.work)
        expect(res.action).toBe('created')
        expect(res.branch).toBe('PROJ-NEW')
        expect(res.from).toBe('main')
        expect(res.base).toBe('main')
        expect(res.stashed).toBe(true)

        const cur = run('git rev-parse --abbrev-ref HEAD', repo.work)
        expect(cur.trim()).toBe('PROJ-NEW')
      } finally { cleanup(repo) }
    })

    test('created: clean tree, no stash', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        const res = await checkoutTicketBranch('PROJ-NEW', repo.work)
        expect(res.action).toBe('created')
        expect(res.stashed).toBe(false)
      } finally { cleanup(repo) }
    })

    test('created: fromRef fresco (origin/main adelantado) manda sobre base local', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        // Adelantar origin/main sin mover main local (segundo clon).
        const other = join(repo.dir, 'other')
        mkdirSync(other, { recursive: true })
        run('git clone -q ' + repo.remote + ' ' + other)
        setCfg(other)
        run('git checkout -q main', other)
        writeFileSync(join(other, 'REMOTE.md'), 'remote-only\n')
        run('git add .', other)
        run('git commit -q -m "remote advance"', other)
        run('git push -q origin main', other)
        rmSync(other, { recursive: true, force: true })
        run('git fetch -q origin', repo.work)

        const res = await checkoutTicketBranch('PROJ-NEW', repo.work, 'origin/main')
        expect(res.action).toBe('created')
        expect(res.base).toBe('origin/main')
        expect(normalizeLF(readFileSync(join(repo.work, 'REMOTE.md'), 'utf8'))).toBe('remote-only\n')
      } finally { cleanup(repo) }
    })

    test('created: fromRef inválido cae a base local sin reventar', async () => {
      const repo = makeRepo({ checkout: 'main' })
      try {
        const res = await checkoutTicketBranch('PROJ-NEW', repo.work, 'origin/nope')
        expect(res.action).toBe('created')
        expect(res.base).toBe('main')
      } finally { cleanup(repo) }
    })

    test('restoreStashOnReturnForBranch: brings back the bookkeeping', async () => {
      const repo = makeRepo({
        branches: ['PROJ-1'],
        checkout: 'main',
        dirtyOn: { main: { 'README.md': 'bookkeeping on main\n' } },
      })
      try {
        // Move to PROJ-1 with stash
        await checkoutTicketBranch('PROJ-1', repo.work)
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('# test\n')

        // Manually checkout back to main (dirty is in stash)
        run('git checkout -q main', repo.work)
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('# test\n')

        // Restore brings it back
        const restore = await restoreStashOnReturnForBranch('main', repo.work)
        expect(restore.restored).toBe(true)
        expect(normalizeLF(readFileSync(join(repo.work, 'README.md'), 'utf8'))).toBe('bookkeeping on main\n')
      } finally { cleanup(repo) }
    })
  })

  describe('findConflictMarkers', () => {
    test('repo limpio: []', async () => {
      const repo = makeRepo()
      try {
        expect(await findConflictMarkers(repo.work)).toEqual([])
      } finally { cleanup(repo) }
    })

    test('archivo con marcadores: lo nombra', async () => {
      const repo = makeRepo()
      try {
        writeFileSync(join(repo.work, 'README.md'),
          '# test\n<<<<<<< Updated upstream\nmain-side\n=======\nstash-side\n>>>>>>> Stashed changes\n')
        const hits = await findConflictMarkers(repo.work)
        expect(hits).toEqual(['README.md'])
      } finally { cleanup(repo) }
    })

    test('fuera de repo: [] sin reventar', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nomark-'))
      try {
        expect(await findConflictMarkers(dir)).toEqual([])
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })
  })

  describe('stash pop auto-resolve (estado CLI)', () => {    const fl = (ids) => JSON.stringify(ids.map(id => ({
      id, name: id, status: 'done', jira_id: id, jira_status: 'To Do',
      ticket_type: 'Story', harness_labels: [], last_synced: null,
      discovery_done: true, impl_done: true, review_done: true,
      blocked_reason: null, jira_bug_id: null, test_cases: [],
    })), null, 2) + '\n'

    test('parseStashOriginBranch extrae la branch origen', () => {
      expect(parseStashOriginBranch('harness-auto-stash: dirty on PROJ-9 before checkout')).toBe('PROJ-9')
      expect(parseStashOriginBranch('harness-auto-stash:abc123: dirty on PROJ-1 before checkout')).toBe('PROJ-1')
      expect(parseStashOriginBranch('otra cosa')).toBe(null)
    })

    test('isAutoMergeableState cubre estado y excluye código', () => {
      expect(isAutoMergeableState('feature_list.json')).toBe(true)
      expect(isAutoMergeableState('progress/history.md')).toBe(true)
      expect(isAutoMergeableState('CHECKPOINTS.md')).toBe(true)
      expect(isAutoMergeableState('progress/current.md')).toBe(true)
      expect(isAutoMergeableState('src/index.ts')).toBe(false)
    })

    test('A-14: un stash legacy conserva la proyección actual (237 vs 258)', async () => {
      const repo = makeRepo({ branches: ['PROJ-258'], checkout: 'PROJ-258' })
      try {
        // Base comprometida vacía en la branch del ticket.
        writeFileSync(join(repo.work, 'feature_list.json'), fl([]))
        run('git add feature_list.json', repo.work)
        run('git commit -q -m "base"', repo.work)
        // Stash legacy (versiones anteriores stasheaban el estado local).
        writeFileSync(join(repo.work, 'feature_list.json'), fl(['PRYE9Q2-258']))
        run('git stash push -u -m "harness-auto-stash:legacy-258: dirty on PROJ-258 before checkout" -- feature_list.json', repo.work)
        recordStashForTest(repo.work, 'PROJ-258', 'legacy-258')
        // La proyección local actual ya tiene el ticket 237.
        writeFileSync(join(repo.work, 'feature_list.json'), fl(['PRYE9Q2-237']))
        run('git add feature_list.json', repo.work)
        run('git commit -q -m "237"', repo.work)
        const res = await restoreStashOnReturn('PROJ-258', repo.work)
        expect(res.restored).toBe(true)
        const merged = JSON.parse(readFileSync(join(repo.work, 'feature_list.json'), 'utf8'))
        // La proyección actual manda: el stash viejo no la revierte.
        expect(merged.map(f => f.jira_id).sort()).toEqual(['PRYE9Q2-237'])
        expect(run('git ls-files feature_list.json', repo.work)).toBe('')
        // Sin marcadores y sin stash colgado.
        expect(await findConflictMarkers(repo.work)).toEqual([])
        expect(run('git stash list', repo.work)).toBe('')
      } finally { cleanup(repo) }
    })

    test('A-14: un stash legacy no revierte ni reinyecta feature_list', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'PROJ-1' })
      try {
        const current = fl(['PROJ-1', 'PROJ-2', 'PROJ-3'])
        writeFileSync(join(repo.work, 'feature_list.json'), current)
        run('git add feature_list.json', repo.work)
        run('git commit -q -m "proyección actual"', repo.work)

        // Stash legacy con una versión vieja (2 entradas).
        writeFileSync(join(repo.work, 'feature_list.json'), fl(['PROJ-1', 'PROJ-2']))
        run('git stash push -u -m "harness-auto-stash:legacy-feature: dirty on PROJ-1 before checkout" -- feature_list.json', repo.work)
        recordStashForTest(repo.work, 'PROJ-1', 'legacy-feature')

        // El pop choca: HEAD tiene la proyección actual, el stash la vieja.
        const res = await restoreStashOnReturn('PROJ-1', repo.work)
        expect(res.restored).toBe(true)

        const after = JSON.parse(readFileSync(join(repo.work, 'feature_list.json'), 'utf8'))
        expect(after.map(f => f.jira_id).sort()).toEqual(['PROJ-1', 'PROJ-2', 'PROJ-3'])
        // El estado local no queda en el índice (A).
        expect(run('git ls-files feature_list.json', repo.work)).toBe('')
        expect(run('git stash list', repo.work)).toBe('')
        expect(await findConflictMarkers(repo.work)).toEqual([])
      } finally { cleanup(repo) }
    })

    test('A-14: un DU en feature_list se resuelve sin pisar la proyección local', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'PROJ-1' })
      try {
        writeFileSync(join(repo.work, 'feature_list.json'), fl([]))
        run('git add feature_list.json', repo.work)
        run('git commit -q -m "base"', repo.work)

        // Stash legacy con el estado del ticket.
        writeFileSync(join(repo.work, 'feature_list.json'), fl(['PROJ-1']))
        run('git stash push -u -m "harness-auto-stash: dirty on PROJ-1 before checkout" -- feature_list.json', repo.work)

        // La rama elimina el archivo del índice (frontera) y el pop deja DU.
        run('git rm -q feature_list.json', repo.work)
        run('git commit -q -m "frontera"', repo.work)
        try { run('git stash pop', repo.work) } catch { /* conflicto esperado */ }
        expect(run('git diff --name-only --diff-filter=U', repo.work)).toContain('feature_list.json')

        // La proyección local actual (la que no debe perderse) está en disco.
        writeFileSync(join(repo.work, 'feature_list.json'), fl(['PROJ-1', 'PROJ-2']))
        const resolved = await autoResolveStashPopConflicts(repo.work)
        expect(resolved.resolved).toContain('feature_list.json')
        const current = JSON.parse(readFileSync(join(repo.work, 'feature_list.json'), 'utf8'))
        expect(current.map(f => f.jira_id).sort()).toEqual(['PROJ-1', 'PROJ-2'])
        expect(run('git diff --name-only --diff-filter=U', repo.work)).toBe('')
        expect(await findConflictMarkers(repo.work)).toEqual([])
      } finally { cleanup(repo) }
    })

    test('checkout se niega si ya hay marcadores sin resolver', async () => {
      const repo = makeRepo({ branches: ['PROJ-1'], checkout: 'main' })
      try {
        // Archivo trackeado con marcadores (lo que deja un pop/merge fallido).
        writeFileSync(join(repo.work, 'feature_list.json'), '[]\n')
        run('git add feature_list.json', repo.work)
        run('git commit -q -m "state"', repo.work)
        writeFileSync(join(repo.work, 'feature_list.json'),
          '[\n<<<<<<< Updated upstream\n]\n=======\n]\n>>>>>>> Stashed changes\n')
        await expect(checkoutTicketBranch('PROJ-1', repo.work)).rejects.toThrow(/sin resolver/)
      } finally { cleanup(repo) }
    })

    test('restore auto-resuelve progress/current.md con el trabajo vivo del stash (240 vs 238)', async () => {
      const repo = makeRepo({ branches: ['PROJ-240'], checkout: 'PROJ-240' })
      try {
        // Base comprometida: handoff stale del ticket anterior (lo que el
        // bookkeeping viejo fosilizaba en main).
        mkdirSync(join(repo.work, 'progress'), { recursive: true })
        writeFileSync(join(repo.work, 'progress', 'current.md'), '# Current Task: Code Review\n\n**Ticket:** PRYE9Q2-238\n')
        run('git add progress/current.md', repo.work)
        run('git commit -q -m "base"', repo.work)
        // Stash legacy (versiones anteriores stasheaban el estado local).
        writeFileSync(join(repo.work, 'progress', 'current.md'), '# Current Task: Code Review\n\n**Ticket:** PRYE9Q2-240\n')
        run('git stash push -u -m "harness-auto-stash:legacy-current: dirty on PROJ-240 before checkout" -- progress/current.md', repo.work)
        recordStashForTest(repo.work, 'PROJ-240', 'legacy-current')
        // Mientras tanto la branch avanza con otro contenido en la misma zona.
        writeFileSync(join(repo.work, 'progress', 'current.md'), '# Current Task: Code Review\n\n**Ticket:** PRYE9Q2-238\n\n> nota de main\n')
        run('git add progress/current.md', repo.work)
        run('git commit -q -m "238"', repo.work)
        // El pop chocaría (mismo archivo, ambas versiones distintas) — ahora
        // se auto-resuelve mandando el trabajo vivo, sin marcadores.
        const res = await restoreStashOnReturn('PROJ-240', repo.work)
        expect(res.restored).toBe(true)
        expect(normalizeLF(readFileSync(join(repo.work, 'progress', 'current.md'), 'utf8')))
          .toBe('# Current Task: Code Review\n\n**Ticket:** PRYE9Q2-240\n')
        // El estado local no queda en el índice.
        expect(run('git ls-files progress/current.md', repo.work)).toBe('')
        expect(await findConflictMarkers(repo.work)).toEqual([])
        expect(run('git stash list', repo.work)).toBe('')
      } finally { cleanup(repo) }
    })
  })

  describe('filesWithConflictMarkers (guard pre-commit)', () => {
    test('nombra solo los archivos con marcadores', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'markers-'))
      try {
        writeFileSync(join(dir, 'clean.json'), '[{"a":1}]\n')
        writeFileSync(join(dir, 'dirty.md'), '# ok\n<<<<<<< Updated upstream\nx\n=======\ny\n>>>>>>> Stashed changes\n')
        mkdirSync(join(dir, 'sub'), { recursive: true })
        writeFileSync(join(dir, 'sub', 'dirty2.txt'), '=======\n')
        const hits = await filesWithConflictMarkers(dir, ['clean.json', 'dirty.md', 'sub/dirty2.txt', 'missing.md'])
        expect(hits.sort()).toEqual(['dirty.md', 'sub/dirty2.txt'])
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })

    test('sin marcadores: []', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'markers-'))
      try {
        writeFileSync(join(dir, 'a.md'), '# nada\n')
        expect(await filesWithConflictMarkers(dir, ['a.md'])).toEqual([])
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })
  })
})
