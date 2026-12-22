import { resolveApplicableDecisions, normalizeDecisionRecord } from '../../src/specs/decisions.js'

describe('decisiones aplicables', () => {
  test('solo applies con source vigente pasa', () => {
    const result = resolveApplicableDecisions([
      { id: 'DA-1', source: 'docs/architecture.md#DA-1', relationship: 'applies' },
      { id: 'DA-2', source: 'docs/architecture.md#DA-2', relationship: 'context' },
      { id: 'DA-3', source: 'docs/architecture.md#DA-3', relationship: 'applies', status: 'superseded' },
      { id: 'DA-4', source: 'docs/architecture.md#DA-4', relationship: 'applies', applies_when: [false] },
      { id: 'DA-5', source: 'docs/architecture.md#DA-5', relationship: 'applies', valid_until: '2020-01-01T00:00:00Z' },
    ], { now: Date.parse('2026-01-01T00:00:00Z') })
    expect(result.applicable.map(d => d.id)).toEqual(['DA-1'])
    expect(result.ignored.map(d => d.id)).toEqual(['DA-2', 'DA-3', 'DA-4', 'DA-5'])
  })

  test('source inexistente queda fuera', () => {
    const result = resolveApplicableDecisions([
      { id: 'DA-X', source: '', relationship: 'applies' },
      { id: 'DA-Y', source: 'docs/architecture.md#DA-Y', relationship: 'applies' },
    ], { architecture: '## DA-Y\n' })
    expect(result.applicable.map(d => d.id)).toEqual(['DA-Y'])
    expect(result.ignored[0].reason).toContain('missing source')
    expect(result.invalid.map(d => d.id)).toContain('DA-X')
  })

  test('status propuesto/desconocido no aplica; activo/aprobado sí', () => {
    const result = resolveApplicableDecisions([
      { id: 'DA-1', source: 'docs/architecture.md#DA-1', relationship: 'applies', status: 'proposed' },
      { id: 'DA-2', source: 'docs/architecture.md#DA-2', relationship: 'applies', status: 'active' },
      { id: 'DA-3', source: 'docs/architecture.md#DA-3', relationship: 'applies', status: 'approved' },
      { id: 'DA-4', source: 'docs/architecture.md#DA-4', relationship: 'applies', status: 'weird' },
      { id: 'DA-5', source: 'docs/architecture.md#DA-5', relationship: 'applies' },
    ])
    expect(result.applicable.map(d => d.id)).toEqual(['DA-2', 'DA-3', 'DA-5'])
    expect(result.ignored.find(d => d.id === 'DA-1').reason).toBe('status proposed')
    expect(result.invalid.find(d => d.id === 'DA-4').reason).toContain('unknown status')
  })

  test('vigencia: valid_from futuro y valid_to vencido no aplican', () => {
    const now = Date.parse('2026-06-01T00:00:00Z')
    const result = resolveApplicableDecisions([
      { id: 'FUTURE', source: 'docs/architecture.md#FUTURE', relationship: 'applies', valid_from: '2027-01-01' },
      { id: 'EXPIRED', source: 'docs/architecture.md#EXPIRED', relationship: 'applies', valid_to: '2025-01-01' },
      { id: 'BAD', source: 'docs/architecture.md#BAD', relationship: 'applies', valid_to: 'no-es-fecha' },
      { id: 'OK', source: 'docs/architecture.md#OK', relationship: 'applies', valid_from: '2025-01-01', valid_to: '2027-01-01' },
    ], { now })
    expect(result.applicable.map(d => d.id)).toEqual(['OK'])
    expect(result.ignored.find(d => d.id === 'FUTURE').reason).toContain('not valid yet')
    expect(result.ignored.find(d => d.id === 'EXPIRED').reason).toContain('expired')
    expect(result.invalid.find(d => d.id === 'BAD').reason).toContain('invalid valid_to')
  })

  test('supersedes saca a la decisión vieja aunque siga active', () => {
    const result = resolveApplicableDecisions([
      { id: 'OLD', source: 'docs/architecture.md#OLD', relationship: 'applies', status: 'active' },
      { id: 'NEW', source: 'docs/architecture.md#NEW', relationship: 'applies', status: 'active', supersedes: ['OLD'] },
    ])
    expect(result.applicable.map(d => d.id)).toEqual(['NEW'])
    expect(result.ignored.find(d => d.id === 'OLD').reason).toBe('superseded by NEW')
  })

  test('una decisión superseded no apaga la vieja si ella misma no aplica', () => {
    const result = resolveApplicableDecisions([
      { id: 'OLD', source: 'docs/architecture.md#OLD', relationship: 'applies', status: 'active' },
      {
        id: 'NEW', source: 'docs/architecture.md#NEW', relationship: 'applies',
        status: 'active', supersedes: ['OLD'], valid_to: '2020-01-01',
      },
    ], { now: Date.parse('2026-01-01T00:00:00Z') })
    expect(result.applicable.map(d => d.id)).toEqual(['OLD'])
    expect(result.ignored.find(d => d.id === 'NEW').reason).toContain('expired')
  })

  test('scope ticket/file filtra sin romper global/project', () => {
    const result = resolveApplicableDecisions([
      { id: 'GLOBAL', source: 'docs/architecture.md#GLOBAL', relationship: 'applies', scope: 'global' },
      { id: 'TICKET', source: 'docs/architecture.md#TICKET', relationship: 'applies', scope: 'ticket:P-1' },
      { id: 'OTHER', source: 'docs/architecture.md#OTHER', relationship: 'applies', scope: 'ticket:P-2' },
      { id: 'FILE', source: 'docs/architecture.md#FILE', relationship: 'applies', scope: 'file:src/a.js' },
      { id: 'NOFILE', source: 'docs/architecture.md#NOFILE', relationship: 'applies', scope: ['file:src/b.js'] },
    ], { ticketId: 'P-1', files: ['src/a.js'] })
    expect(result.applicable.map(d => d.id)).toEqual(['GLOBAL', 'TICKET', 'FILE'])
    expect(result.ignored.find(d => d.id === 'OTHER').reason).toContain('does not match')
    expect(result.ignored.find(d => d.id === 'NOFILE').reason).toContain('not in the ticket')
  })

  test('la fuente architecture matchea el ID completo, no un substring', () => {
    const result = resolveApplicableDecisions([
      { id: 'DA-1', source: 'docs/architecture.md#DA-1', relationship: 'applies' },
      { id: 'DA-10', source: 'docs/architecture.md#DA-10', relationship: 'applies' },
    ], { architecture: '## DA-10\n' })
    expect(result.applicable.map(d => d.id)).toEqual(['DA-10'])
    expect(result.ignored.find(d => d.id === 'DA-1').reason).toContain('not found')
  })

  test('sources verifica archivos de decisión no-architecture', () => {
    const result = resolveApplicableDecisions([
      { id: 'ADR-1', source: 'docs/adr/0001.md#ADR-1', relationship: 'applies' },
      { id: 'ADR-2', source: 'docs/adr/0002.md#ADR-2', relationship: 'applies' },
      { id: 'ADR-3', source: 'docs/adr/0003.md#ADR-3', relationship: 'applies' },
    ], {
      sources: {
        'docs/adr/0001.md': '# ADR-1\nUsar cola.',
        'docs/adr/0002.md': '# Otra decisión\n',
        'docs/adr/0003.md': null,
      },
    })
    expect(result.applicable.map(d => d.id)).toEqual(['ADR-1'])
    expect(result.invalid.find(d => d.id === 'ADR-2').reason).toContain('not found in source')
    expect(result.invalid.find(d => d.id === 'ADR-3').reason).toBe('source file not found')
  })

  test('normaliza valid_until legacy y status ausente', () => {
    expect(normalizeDecisionRecord({
      id: ' DA-1 ', source: 'docs/architecture.md#DA-1', valid_until: '2020-01-01',
    })).toMatchObject({
      id: 'DA-1', status: 'active', valid_to: '2020-01-01',
    })
  })
})
