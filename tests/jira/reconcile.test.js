import os from 'os'
import { join } from 'path'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import {
  matrixHash,
  reconcileTestCases,
  isHarnessManaged,
  formatReconciliationPlan,
  writeMatrixApproval,
  readMatrixApproval,
} from '../../src/jira/reconcile.js'
import { testCaseContent } from '../../src/jira/testCases.js'

const matrix = {
  automated_tests: [{
    name: 'AT-1',
    description: 'test uno',
    steps: 'paso',
    expected: 'ok',
    granularity: ['unit'],
    check: 'npm test',
  }],
  manual_tests: [],
}

function linkedFrom(test, category = 'automated', extra = {}) {
  const content = testCaseContent(test, category)
  return {
    id: 'PROJ-10',
    summary: content.summary,
    description: content.description,
    labels: content.labels,
    status: 'To Do',
    ...extra,
  }
}

describe('reconcileTestCases', () => {
  test('crea los tests que no tienen TC', () => {
    const plan = reconcileTestCases(matrix, [])
    expect(plan.create).toHaveLength(1)
    expect(plan.missing).toEqual(['AT-1'])
    expect(plan.update).toHaveLength(0)
    expect(plan.retire).toHaveLength(0)
  })

  test('no toca un TC que ya coincide', () => {
    const plan = reconcileTestCases(matrix, [linkedFrom(matrix.automated_tests[0])])
    expect(plan.create).toHaveLength(0)
    expect(plan.update).toHaveLength(0)
    expect(plan.active).toHaveLength(1)
    expect(plan.missing).toEqual([])
  })

  test('detecta cambios de steps/expected para actualizar el TC', () => {
    const tc = linkedFrom(matrix.automated_tests[0])
    tc.description = {
      type: 'doc', version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'viejo' }] }],
    }
    const plan = reconcileTestCases(matrix, [tc])
    expect(plan.update).toHaveLength(1)
    expect(plan.update[0].tc.id).toBe('PROJ-10')
  })

  test('retira huérfanos gestionados y respeta manuales', () => {
    const active = linkedFrom(matrix.automated_tests[0])
    const managedOrphan = {
      id: 'PROJ-11',
      summary: '[AUTOMATED] AT-VIEJO',
      labels: ['harness:ready', 'harness:tc-automated'],
      status: 'To Do',
    }
    const manualOrphan = {
      id: 'PROJ-12',
      summary: 'Manual suelto',
      labels: [],
      status: 'To Do',
    }
    const plan = reconcileTestCases(matrix, [active, managedOrphan, manualOrphan])
    expect(plan.retire.map(tc => tc.id)).toEqual(['PROJ-11'])
    expect(plan.manualOrphans.map(tc => tc.id)).toEqual(['PROJ-12'])
    expect(isHarnessManaged(managedOrphan)).toBe(true)
    expect(isHarnessManaged(manualOrphan)).toBe(false)
  })

  test('formatea el plan con create/update/retire/manual', () => {
    const plan = reconcileTestCases(matrix, [{
      id: 'PROJ-11',
      summary: '[AUTOMATED] AT-VIEJO',
      labels: ['harness:ready', 'harness:tc-automated'],
      status: 'To Do',
    }])
    const lines = formatReconciliationPlan(plan).join('\n')
    expect(lines).toContain('Crear: "AT-1"')
    expect(lines).toContain('Retirar: PROJ-11')
  })
})

describe('matrixHash', () => {
  test('es estable ante reordenamientos', () => {
    const reordered = {
      automated_tests: [
        ...matrix.automated_tests,
        { name: 'AT-0', description: '', steps: '', expected: '', granularity: [], check: 'true' },
      ],
      manual_tests: [],
    }
    const shuffled = {
      manual_tests: [],
      automated_tests: [...reordered.automated_tests].reverse(),
    }
    expect(matrixHash(reordered)).toBe(matrixHash(shuffled))
  })

  test('cambia si cambia el check', () => {
    const changed = {
      ...matrix,
      automated_tests: [{ ...matrix.automated_tests[0], check: 'npm test -- --runInBand' }],
    }
    expect(matrixHash(changed)).not.toBe(matrixHash(matrix))
  })

  test('CLI-4: cambiar solo description no cambia matrixHash', () => {
    const same = {
      ...matrix,
      automated_tests: [{ ...matrix.automated_tests[0], description: 'nota de higiene actualizada' }],
    }
    expect(matrixHash(same)).toBe(matrixHash(matrix))
  })
})

describe('matriz aprobada', () => {
  test('persiste y lee el hash', async () => {
    const cwd = await mkdtemp(join(os.tmpdir(), 'harness-reconcile-'))
    try {
      await writeFile(join(cwd, 'feature_list.json'), JSON.stringify([{
        id: 'PROJ-1', name: 'one', status: 'in_progress',
        jira_id: 'PROJ-1', jira_status: 'In Progress', ticket_type: 'Story',
      }]))
      await writeMatrixApproval('PROJ-1', matrix, cwd)
      const approval = await readMatrixApproval('PROJ-1', cwd)
      expect(approval.hash).toBe(matrixHash(matrix))
      expect(approval.counts).toEqual({ automated: 1, manual: 0 })
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
