import { parseArchResolutions, reconcileContracts, contractReconciliationHandoff } from '../../src/specs/contracts.js'

describe('reconciliación de contratos de discovery (CLI-34-03)', () => {
  const base = {
    contracts: [
      { id: 'C1', name: 'Conversión', status: 'pending', description: 'pendiente', pending_owner: 'arquitecto' },
      { id: 'C2', name: 'Mapeo', status: 'final', description: 'mapeo final' },
    ],
  }

  test('sin resoluciones mantiene pending y reporta owner', () => {
    const state = reconcileContracts(base, '')
    expect(state.errors).toEqual([])
    expect(state.pending).toEqual([{ id: 'C1', name: 'Conversión', pending_owner: 'arquitecto' }])
  })

  test('resolución válida marca final y actualiza descripción/evidencia', () => {
    const arch = `
<!-- harness:arch-resolutions
{ "contracts": [{
  "id": "C1", "status": "final",
  "description": "Al convertir Lead se crea Opportunity.",
  "decision_ref": "DA-026", "evidence": ["arch_diff.md#Decision"]
}] }
-->
`
    const state = reconcileContracts(base, arch)
    expect(state.errors).toEqual([])
    expect(state.pending).toEqual([])
    expect(state.contracts[0]).toMatchObject({
      status: 'final',
      description: 'Al convertir Lead se crea Opportunity.',
      decision_ref: 'DA-026',
      evidence: ['arch_diff.md#Decision'],
    })
  })

  test('id inexistente, status inválido y JSON roto son errores', () => {
    const missing = reconcileContracts(base, '<!-- harness:arch-resolutions {"contracts":[{"id":"NOPE","status":"final"}]} -->')
    expect(missing.errors.join(' ')).toContain('no existe contrato')

    const invalid = reconcileContracts(base, '<!-- harness:arch-resolutions {"contracts":[{"id":"C1","status":"pending"}]} -->')
    expect(invalid.errors.join(' ')).toContain('status final')

    const broken = parseArchResolutions('<!-- harness:arch-resolutions { mal -->')
    expect(broken.error).toContain('inválido')
  })

  test('handoff persistente: arquitecto usa arch_diff; discovery actualiza discovery.json', () => {
    const arch = contractReconciliationHandoff({
      ticketId: 'T-1',
      pending: [{ id: 'C1', pending_owner: 'arquitecto' }],
      archImpact: true,
    })
    expect(arch.owner).toBe('arquitecto')
    expect(arch.artifact).toBe('progress/T-1/arch_diff.md')
    expect(arch.instructions).toContain('harness:arch-resolutions')
    expect(arch.instructions).toContain('harness start T-1')

    const disc = contractReconciliationHandoff({
      ticketId: 'T-1',
      pending: [{ id: 'C2', pending_owner: 'discovery' }],
      archImpact: false,
    })
    expect(disc.owner).toBe('discovery')
    expect(disc.artifact).toBe('progress/T-1/discovery.json')
    expect(disc.instructions).toContain('discovery.json')
    expect(disc.instructions).toContain('"status": "final"')
    expect(disc.instructions).not.toContain('harness:arch-resolutions')
  })
})
