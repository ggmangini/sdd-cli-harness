import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  readMatrixApproval,
  writeMatrixApproval,
  qaApprovalPath,
  resolveMatrixApproval,
  matrixHash,
} from '../../src/jira/reconcile.js'
import { matrixCriteriaHash, matrixExecutionHash, matrixTestHashes } from '../../src/qa/matrixDelta.js'
import { readTicketState } from '../../src/state/ticketState.js'

const qa = {
  feature: 'P-1',
  automated_tests: [{ name: 'AT-1' }],
  manual_tests: [],
}

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-qa-approval-'))
  mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
  writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
    id: 'P-1', name: 'one', status: 'in_progress', jira_id: 'P-1',
    jira_status: 'In Progress', ticket_type: 'Story',
  }]))
  return dir
}

describe('qa approval por ticket', () => {
  test('escribe progress/<ticket>/qa_approval.json y no feature_list', async () => {
    const dir = makeDir()
    try {
      const data = await writeMatrixApproval('P-1', qa, dir, { mode: 'test' })
      expect(data.hash).toBeTruthy()
      expect(qaApprovalPath('P-1', dir)).toContain(join('progress', 'P-1', 'qa_approval.json'))
      const onDisk = JSON.parse(readFileSync(qaApprovalPath('P-1', dir), 'utf8'))
      expect(onDisk.hash).toBe(data.hash)
      expect(onDisk.mode).toBe('test')
      expect(onDisk.tests['automated:AT-1']).toBeTruthy()

      const features = JSON.parse(readFileSync(join(dir, 'feature_list.json'), 'utf8'))
      expect(features[0].qa_approval).toBeUndefined()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('un merge de feature_list no invalida la aprobación', async () => {
    const dir = makeDir()
    try {
      const data = await writeMatrixApproval('P-1', qa, dir)
      // Simula un merge que reemplaza feature_list por una versión vieja.
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
        id: 'P-1', name: 'one', status: 'in_progress', jira_id: 'P-1',
        jira_status: 'In Progress', ticket_type: 'Story',
      }]))
      const approval = await readMatrixApproval('P-1', dir)
      expect(approval.hash).toBe(data.hash)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('lee la aprobación legada de feature_list si no hay sidecar', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'feature_list.json'), JSON.stringify([{
        id: 'P-1', name: 'one', status: 'in_progress', jira_id: 'P-1',
        jira_status: 'In Progress', ticket_type: 'Story',
        qa_approval: { hash: 'legacy-hash', approved_by: 'old' },
      }]))
      const approval = await readMatrixApproval('P-1', dir)
      expect(approval.hash).toBe('legacy-hash')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('registra el gate qa en state.json', async () => {
    const dir = makeDir()
    try {
      await writeMatrixApproval('P-1', qa, dir)
      const state = await readTicketState('P-1', dir)
      expect(state.gates.qa.status).toBe('approved')
      expect(state.gates.qa.matrix_hash).toBeTruthy()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('funciona aunque feature_list no exista (sidecar es la fuente)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-qa-approval-'))
    try {
      mkdirSync(join(dir, 'progress', 'P-1'), { recursive: true })
      const data = await writeMatrixApproval('P-1', qa, dir)
      expect((await readMatrixApproval('P-1', dir)).hash).toBe(data.hash)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('resolveMatrixApproval: valida / cambió / no hay registro', () => {
  test('valid: el sidecar coincide con la matriz', async () => {
    const dir = makeDir()
    try {
      await writeMatrixApproval('P-1', qa, dir)
      const r = await resolveMatrixApproval('P-1', qa, dir)
      expect(r.status).toBe('valid')
      expect(r.healed).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('changed: hay registro y no coincide', async () => {
    const dir = makeDir()
    try {
      await writeMatrixApproval('P-1', qa, dir)
      const otra = { ...qa, automated_tests: [{ name: 'AT-1' }, { name: 'AT-2' }] }
      const r = await resolveMatrixApproval('P-1', otra, dir)
      expect(r.status).toBe('changed')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('self-heal: sin sidecar pero con el hash aprobado en state.json', async () => {
    const dir = makeDir()
    try {
      await writeMatrixApproval('P-1', qa, dir)
      rmSync(qaApprovalPath('P-1', dir), { force: true })
      const r = await resolveMatrixApproval('P-1', qa, dir)
      expect(r.status).toBe('valid')
      expect(r.healed).toBe(true)
      // el sidecar se reconstruye en disco
      expect(JSON.parse(readFileSync(qaApprovalPath('P-1', dir), 'utf8')).hash).toBe(r.currentHash)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('missing: sin sidecar, sin legado y sin hash en state.json', async () => {
    const dir = makeDir()
    try {
      const r = await resolveMatrixApproval('P-1', qa, dir)
      expect(r.status).toBe('missing')
      expect(r.recorded).toBe(null)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-4: approval legacy v1 sigue vigente si coincide su hash legacy', async () => {
    const dir = makeDir()
    try {
      const legacy = {
        feature: 'P-1',
        hash: matrixHash(qa, { legacy: true }),
        criteria_hash: matrixCriteriaHash(qa, { legacy: true }),
        execution_hash: matrixExecutionHash(qa),
        tests: matrixTestHashes(qa, { legacy: true }),
        approved_at: new Date().toISOString(),
        approved_by: 'old',
        counts: { automated: 1, manual: 0 },
      }
      writeFileSync(qaApprovalPath('P-1', dir), JSON.stringify(legacy, null, 2), 'utf8')
      const r = await resolveMatrixApproval('P-1', qa, dir)
      expect(r.status).toBe('valid')
      expect(r.legacy).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
