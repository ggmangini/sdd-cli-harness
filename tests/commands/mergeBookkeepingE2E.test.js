import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import http from 'http'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const gitModule = await import('simple-git')
const simpleGit = gitModule.simpleGit ?? gitModule.default?.simpleGit ?? gitModule.default

const { approveCommand } = await import('../../src/commands/approve.js')
const { updateTicketState, setGate } = await import('../../src/state/ticketState.js')
const { buildContractsSeal } = await import('../../src/gates/contractsGate.js')
const { writeMatrixApproval } = await import('../../src/jira/reconcile.js')
const { readClosureJournal, closureJournalPath } = await import('../../src/state/closureJournal.js')
const { loadHarnessConfig } = await import('../../src/config/loader.js')
const { writeMergeState } = await import('../../src/state/mergeState.js')

function startFakeJira() {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ method: req.method, url: req.url, body })
      const send = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(payload === undefined ? '' : JSON.stringify(payload))
      }
      const url = String(req.url)
      if (req.method === 'GET' && /\/issue\/T-1(\?|$)/.test(url)) {
        return send(200, {
          key: 'T-1',
          fields: {
            summary: 'E2E merge rollback',
            status: { name: 'In Progress' },
            labels: [],
            issuetype: { name: 'Story' },
            issuelinks: [],
            description: null,
            parent: null,
            subtasks: [],
          },
        })
      }
      if (req.method === 'POST' && /\/issue\/T-1\/transitions/.test(url)) {
        res.writeHead(204)
        return res.end()
      }
      if (req.method === 'POST' && /\/issue\/T-1\/comment/.test(url)) {
        return send(201, { id: 'comment-1' })
      }
      return send(200, {})
    })
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({ server, port, requests })
    })
  })
}

describe('E2E approve merge — bookkeeping falla por hook y rollback transaccional', () => {
  test('restaura árbol limpio/journal y el rerun completa el cierre', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-merge-e2e-'))
    const { server, port, requests } = await startFakeJira()
    try {
      mkdirSync(join(dir, 'progress', 'T-1'), { recursive: true })
      mkdirSync(join(dir, 'src'), { recursive: true })
      writeFileSync(join(dir, '.gitignore'), [
        'feature_list.json',
        'progress/current.md',
        'mcp.config.json',
        'harness.config.local.json',
        '.harness/',
      ].join('\n') + '\n')
      writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
        project: {
          name: 'e2e',
          jira_project: 'T',
          base_branch: 'main',
          merge_policy: 'local',
          branch_source: 'local',
          require_clean_base: false,
        },
        jira: { transitions: { done: '31', qa_status: '21' } },
      }, null, 2))
      writeFileSync(join(dir, 'mcp.config.json'), JSON.stringify({
        jira: { base_url: `http://127.0.0.1:${port}`, email: 'e2e@example.com', token: 'fake-token' },
      }))

      const git = simpleGit(dir)
      await git.init()
      await git.addConfig('user.email', 'e2e@example.com')
      await git.addConfig('user.name', 'E2E')
      await git.checkoutLocalBranch('main')

      // Repo ya mergeado en main (caso post-merge PRYE9Q2-26): los artefactos
      // del ticket están en la base y el cierre solo debe hacer bookkeeping.
      writeFileSync(join(dir, 'src', 'feature.js'), 'export const ok = true\n')
      writeFileSync(join(dir, 'progress', 'T-1', 'qa_matrix.json'), JSON.stringify({
        feature: 'T-1', automated_tests: [], manual_tests: [],
      }))
      writeFileSync(join(dir, 'progress', 'T-1', 'impl.json'), JSON.stringify({
        feature: 'T-1', files_modified: ['src/feature.js'], tests_run: [], gates: [],
      }))
      writeFileSync(join(dir, 'progress', 'T-1', 'review.json'), JSON.stringify({
        feature: 'T-1', approved: true, findings: [], limitations: [],
        doc_impact: { status: 'none', docs: [] }, lessons: [],
        release: { bump: 'none', reason: 'e2e' }, architecture_compliance: {},
      }))
      writeFileSync(join(dir, 'progress', 'T-1', 'discovery.json'), JSON.stringify({
        feature: 'T-1',
        release: { bump: 'none', reason: 'e2e' },
        version_decisions: [],
        arch_impact: false, arch_signals: [],
        fields: [], functions: [], contracts: [], behavior: [], tasks: [],
        new_integrations_detected: [], tickets_to_create: [], core_candidates: [],
        doc_impact: { status: 'none', docs: [] }, open_questions: [],
        environment: { not_applicable: true, reason: 'e2e' },
      }))
      writeFileSync(join(dir, 'progress', 'T-1', 'specs.md'), '# E2E\n')
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
        id: 'T-1', name: 'E2E', status: 'in_progress',
        jira_id: 'T-1', jira_status: 'In Progress', ticket_type: 'Story',
        impl_done: true, review_done: true, discovery_done: true,
      }]))

      await writeMatrixApproval('T-1', {
        feature: 'T-1', automated_tests: [], manual_tests: [],
      }, dir, {
        exemption: { reason: 'e2e sin tests', approved_by: 'tester', approved_at: new Date().toISOString() },
      })
      await updateTicketState('T-1', {
        core_review: { status: 'complete', candidates: [], conflicts: [] },
        doc_review: { status: 'complete', impacts: [], resolutions: [] },
      }, dir)
      const harnessCfg = await loadHarnessConfig(dir)
      const seal = await buildContractsSeal('T-1', dir, { harness: harnessCfg })
      await setGate('T-1', 'tests', { status: 'approved', contracts: seal }, dir)
      // Confirmaciones y merge ya persistidos (estado post-merge real)
      await writeMergeState('T-1', {
        merged: true,
        pr: 36,
        base_branch: 'main',
        release_skipped: true,
        tag: null,
        closure_pending: true,
        manual_done: true,
        manual_done_at: new Date().toISOString(),
        confirm_merge: true,
        confirm_merge_at: new Date().toISOString(),
      }, dir)

      await git.add(['.gitignore', 'harness.config.json', 'src/feature.js', 'progress/T-1'])
      await git.commit('feat(T-1): fixture post-merge en main')

      // Hook que bloquea SOLO el commit de bookkeeping (marker file)
      const hook = join(dir, '.git', 'hooks', 'pre-commit')
      writeFileSync(hook, '#!/bin/sh\nif [ -f .git/block-bookkeeping ]; then\n  echo "forced hook failure" >&2\n  exit 1\nfi\nexit 0\n')
      try { chmodSync(hook, 0o755) } catch { /* Windows */ }
      writeFileSync(join(dir, '.git', 'block-bookkeeping'), '1')

      const previousCwd = process.cwd()
      try {
        process.chdir(dir)
        process.exitCode = 0
        await approveCommand('merge', { nonInteractive: true, manualDone: true, confirmMerge: true }, 'T-1')

        // 1) Fallo: exit != 0, árbol limpio, journal pendiente, sin commit mark done
        expect(process.exitCode).toBe(1)
        const statusAfterFail = await git.status()
        expect(statusAfterFail.files).toEqual([])
        const journal = await readClosureJournal(dir, 'T-1')
        expect(journal?.phase).toBe('failed')
        expect(existsSync(closureJournalPath(dir, 'T-1'))).toBe(true)
        expect(journal?.resume?.entries?.['progress/T-1/timeline.jsonl']?.content ?? '').toContain('closure_failed')
        const logAfterFail = await git.log()
        expect(logAfterFail.all.map(c => c.message).join('\n')).not.toContain('mark done')
        // Feature local no quedó done en feature_list (se restauró el snapshot)
        const flAfterFail = JSON.parse(readFileSync(join(dir, 'feature_list.json'), 'utf8'))
        expect(flAfterFail.find(f => f.jira_id === 'T-1').status).toBe('in_progress')
        expect(requests.some(r => /\/transitions/.test(r.url))).toBe(true)

        // 2) Rerun sin blocker: rehidrata journal y completa el cierre
        unlinkSync(join(dir, '.git', 'block-bookkeeping'))
        process.exitCode = 0
        await approveCommand('merge', { nonInteractive: true, manualDone: true, confirmMerge: true, resumeClosure: true }, 'T-1')
        expect(process.exitCode ?? 0).toBe(0)
        const statusAfterOk = await git.status()
        expect(statusAfterOk.files).toEqual([])
        expect(await readClosureJournal(dir, 'T-1')).toBeNull()
        const logAfterOk = await git.log()
        expect(logAfterOk.all.map(c => c.message).join('\n')).toContain('mark done')
        const flAfterOk = JSON.parse(readFileSync(join(dir, 'feature_list.json'), 'utf8'))
        expect(flAfterOk.find(f => f.jira_id === 'T-1').status).toBe('done')
        const mergeState = JSON.parse(readFileSync(join(dir, 'progress', 'T-1', 'merge_state.json'), 'utf8'))
        expect(mergeState).toMatchObject({ merged: true, bookkeeping: true, done: true })
      } finally {
        process.chdir(previousCwd)
      }
    } finally {
      process.exitCode = 0
      server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60000)
})
