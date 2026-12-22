import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { jsonEnvelope, jsonError, EXIT_CODES } from '../../src/cli/json.js'
import { collectMetrics } from '../../src/runtime/metrics.js'
import { buildDoctorJson } from '../../src/commands/doctorJson.js'

function config(dir, extra = {}) {
  writeFileSync(join(dir, 'harness.config.json'), JSON.stringify({
    project: { name: 'demo', jira_project: 'DEMO', github_repo: '' },
    resources: { min_free_ram_gb: 4 },
    jira: { filter_by_assignee: true, status_map: {}, excluded_statuses: [], architecture_epic_id: null, transitions: { in_review: null, in_progress: null, qa_status: null, reopen: null, done: null } },
    graphify: { enabled: false },
    ...extra,
  }))
}

function jwt(payload) {
  const enc = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc(payload)}.sig`
}

describe('sobre JSON (M27.2)', () => {
  test('jsonEnvelope estable', () => {
    const e = JSON.parse(jsonEnvelope('doctor', { ok: true, exit: 0, data: { a: 1 }, warnings: ['w'], errors: [] }))
    expect(e).toMatchObject({ ok: true, command: 'doctor', exit: 0, data: { a: 1 }, warnings: ['w'], errors: [] })
  })

  test('jsonError con code/message', () => {
    const e = JSON.parse(jsonError('status', 'status_failed', 'boom'))
    expect(e).toMatchObject({ ok: false, command: 'status', exit: EXIT_CODES.FAIL, error: { code: 'status_failed', message: 'boom' } })
  })
})

describe('collectMetrics (M27.3)', () => {
  test('deriva suites/tests/quality del ledger', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-metrics-'))
    try {
      mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
      const lines = [
        { kind: 'suite', status: 'passed', duration_ms: 1000, gate_run_id: 'gate-1' },
        { kind: 'acceptance', test: 'AT-1', status: 'passed', gate_run_id: 'gate-1' },
        { kind: 'quality', test: 'quality:lint', status: 'passed', gate_run_id: 'gate-2' },
      ].map(e => JSON.stringify(e)).join('\n') + '\n'
      writeFileSync(join(dir, 'progress', 'P-1', 'execution.jsonl'), lines)
      const m = await collectMetrics(dir)
      expect(m.suites).toBe(1)
      expect(m.testExecutions).toBe(1)
      expect(m.qualityRuns).toBe(1)
      expect(m.gateRuns).toBe(2)
      expect(m.byTicket['P-1']).toMatchObject({ suites: 1, acceptance: 1, quality: 1, gateRuns: 2 })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('buildDoctorJson (M27.1)', () => {
  test('devuelve secciones Ola 5 sin errores con config válida', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-docjson-'))
    try {
      config(dir)
      const { data, warnings, errors } = await buildDoctorJson(dir)
      expect(errors).toEqual([])
      expect(data).toHaveProperty('profile')
      expect(data).toHaveProperty('graphify')
      expect(data).toHaveProperty('capabilities')
      expect(data.capabilities.qa).toContain('run_checks')
      // Sin índice → reindex pendiente como warning.
      expect(warnings.some(w => w.code === 'needs_reindex')).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('doctor reporta token JWT expirado sin exponer el valor', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-docjson-'))
    try {
      config(dir)
      const expired = jwt({ exp: Math.floor(Date.now() / 1000) - 60 })
      writeFileSync(join(dir, 'mcp.config.json'), JSON.stringify({
        jira: { base_url: 'https://acme.atlassian.net', email: 'dev@acme.com', token: expired },
      }))
      const { data, warnings } = await buildDoctorJson(dir)
      expect(data.tokens.jira.status).toBe('expired')
      expect(warnings.some(w => w.code === 'token_expired' && w.message.includes('jira'))).toBe(true)
      expect(JSON.stringify(data)).not.toContain(expired)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('config inválida → error config_invalid', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-docjson-'))
    try {
      writeFileSync(join(dir, 'harness.config.json'), '{ roto')
      const { errors } = await buildDoctorJson(dir)
      expect(errors[0].code).toBe('config_invalid')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('config ausente ? error config_missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-docjson-'))
    try {
      const { errors } = await buildDoctorJson(dir)
      expect(errors.some(error => error.code === 'config_missing')).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('agents.capabilities inv?lidas ? error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-docjson-'))
    try {
      config(dir, { agents: { capabilities: { qa: { grant: ['nope'] } } } })
      const { errors } = await buildDoctorJson(dir)
      expect(errors.some(error => error.code === 'agents_capabilities_invalid')).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
