import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildContractsSeal, verifyContractsSeal, pendingContractBlockers } from '../../src/gates/contractsGate.js'
import { updateTicketState, setGate } from '../../src/state/ticketState.js'
import { appendDefect } from '../../src/state/defects.js'

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'harness-contracts-gate-'))
}

const harness = {
  core: { review: 'required' },
  project: { doc_review: 'required' },
}

describe('sello de contratos de Gate 2', () => {
  test('sin sello y modo required falla', async () => {
    const dir = makeDir()
    try {
      const seal = await verifyContractsSeal('P-1', dir, { harness })
      expect(seal.ok).toBe(false)
      expect(seal.errors.join(' ')).toContain('sello')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sello complete y hashes coincidentes pasa', async () => {
    const dir = makeDir()
    try {
      await updateTicketState('P-1', {
        core_review: { status: 'complete' },
        doc_review: { status: 'complete' },
      }, dir)
      const seal = await buildContractsSeal('P-1', dir, { harness })
      await setGate('P-1', 'tests', { status: 'approved', contracts: seal }, dir)
      const check = await verifyContractsSeal('P-1', dir, { harness })
      expect(check.ok).toBe(true)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('hash viejo y defecto abierto fallan', async () => {
    const dir = makeDir()
    try {
      await updateTicketState('P-1', {
        core_review: { status: 'complete' },
        doc_review: { status: 'complete' },
      }, dir)
      const seal = await buildContractsSeal('P-1', dir, { harness })
      await setGate('P-1', 'tests', { status: 'approved', contracts: seal }, dir)

      await updateTicketState('P-1', { core_review: { status: 'pending' } }, dir)
      await appendDefect('P-1', {
        kind: 'instrument_suspect', owner: 'qa', command: 'x', description: 'x',
      }, dir)
      const check = await verifyContractsSeal('P-1', dir, { harness })
      expect(check.ok).toBe(false)
      expect(check.errors.join(' ')).toContain('core_review')
      expect(check.errors.join(' ')).toContain('defectos')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-05: promotion_decision/cycles no invalidan el sello; cambio contractual sí', async () => {
    const dir = makeDir()
    try {
      await updateTicketState('P-1', {
        core_review: { status: 'complete', candidates: [{ id: 'c1', capability: 'x', status: 'confirmed', action: 'new' }] },
        doc_review: { status: 'complete' },
      }, dir)
      const seal = await buildContractsSeal('P-1', dir, { harness })
      await setGate('P-1', 'tests', { status: 'approved', contracts: seal }, dir)

      await updateTicketState('P-1', {
        core_review: {
          status: 'complete',
          candidates: [{ id: 'c1', capability: 'x', status: 'confirmed', action: 'new' }],
          promotion_decision: { accepted: true, promoted: true, decided_at: new Date().toISOString() },
          updated_at: new Date().toISOString(),
          cycles: [{ gate: 'merge', at: new Date().toISOString() }],
        },
      }, dir)
      expect((await verifyContractsSeal('P-1', dir, { harness })).ok).toBe(true)

      await updateTicketState('P-1', {
        core_review: {
          status: 'complete',
          candidates: [{ id: 'c1', capability: 'x', status: 'confirmed', action: 'retire' }],
        },
      }, dir)
      const changed = await verifyContractsSeal('P-1', dir, { harness })
      expect(changed.ok).toBe(false)
      expect(changed.errors.join(' ')).toContain('core_review')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('CLI-3: pendingContractBlockers expone causa, paths/owner y opciones (doc_review y core_review)', () => {
    const blockers = pendingContractBlockers({
      pending: { doc: true, core: true },
      doc: {
        errors: [],
        review: {
          status: 'pending',
          impacts: [{
            role: 'discovery', status: 'open',
            docs: [{ path: 'docs/runbook.md', owner: 'leader', reason: 'desactualizado', evidence: 'docs/x' }],
          }],
        },
      },
      core: {
        errors: [],
        review: {
          status: 'pending',
          conflicts: [{ capability: 'x', positions: [{ role: 'arquitecto', action: 'update' }] }],
          candidates: [],
        },
      },
    })
    expect(blockers.map(blocker => blocker.kind)).toEqual(['doc_review', 'core_review'])
    expect(blockers[0].decision).toBe('doc_review')
    expect(blockers[0].summary).toContain('doc_review pendiente')
    expect(blockers[0].details[0]).toMatchObject({
      path: 'docs/runbook.md', owner: 'leader', reason: 'desactualizado',
    })
    expect(blockers[0].options.length).toBeGreaterThan(0)
    expect(blockers[1].decision).toBe('core_review')
    expect(blockers[1].details[0].capability).toBe('x')
  })
})
