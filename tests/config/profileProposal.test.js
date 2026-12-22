import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { validateProfileProposal, ingestProfileProposals, profileHash } from '../../src/config/profileProposal.js'

const profile = {
  shared_sha256: 'sha256:abc',
  config_sha256: 'sha256:abc',
  entries: { 'qa.runner.command': { value: 'npm test', mode: 'detected' } },
}

describe('validateProfileProposal', () => {
  test('campo conocido de bajo riesgo → aplicable', () => {
    const r = validateProfileProposal({
      ticket: 'T-1',
      fields: [{ field: 'qa.runner.command', value: 'pnpm test', reason: 'migró', risk: 'low' }],
    }, { profile, config: {} })
    expect(r.errors).toEqual([])
    expect(r.fields).toHaveLength(1)
    expect(r.fields[0]).toMatchObject({ field: 'qa.runner.command', value: 'pnpm test' })
  })

  test('campo desconocido → error', () => {
    const r = validateProfileProposal({ fields: [{ field: 'nope.x', value: 1 }] }, { profile, config: {} })
    expect(r.errors.join(' ')).toMatch(/desconocido/)
    expect(r.fields).toHaveLength(0)
  })

  test('campo de seguridad → error', () => {
    const r = validateProfileProposal({ fields: [{ field: 'closure.require_remote', value: false }] }, { profile, config: {} })
    expect(r.errors.join(' ')).toMatch(/seguridad/)
  })

  test('risk=high → pending (no aplica)', () => {
    const r = validateProfileProposal({ fields: [{ field: 'qa.runner.command', value: 'x', risk: 'high' }] }, { profile, config: {} })
    expect(r.fields).toHaveLength(0)
    expect(r.pending[0]).toMatchObject({ field: 'qa.runner.command', risk: 'high' })
  })

  test('conflicto con override explícito → conflicto + pending', () => {
    const r = validateProfileProposal(
      { fields: [{ field: 'qa.runner.command', value: 'pnpm test', risk: 'low' }] },
      { profile, config: { qa: { runner: { command: 'npm test' } } } },
    )
    expect(r.conflicts[0]).toMatchObject({ field: 'qa.runner.command', config: 'npm test', proposal: 'pnpm test' })
    expect(r.pending[0].field).toBe('qa.runner.command')
  })

  test('base_profile_hash distinto → stale', () => {
    const r = validateProfileProposal(
      { base_profile_hash: 'sha256:otro', fields: [] },
      { profile, config: {} },
    )
    expect(r.stale).toBe(true)
  })
})

describe('ingestProfileProposals', () => {
  test('agrega propuestas de todos los tickets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ingest-'))
    try {
      mkdirSync(join(dir, 'progress', 'T-1'), { recursive: true })
      mkdirSync(join(dir, 'progress', 'T-2'), { recursive: true })
      writeFileSync(join(dir, 'progress', 'T-1', 'profile_proposal.json'), JSON.stringify({
        base_profile_hash: 'sha256:abc',
        fields: [{ field: 'qa.runner.command', value: 'pnpm test', risk: 'low' }],
      }))
      writeFileSync(join(dir, 'progress', 'T-2', 'profile_proposal.json'), JSON.stringify({
        base_profile_hash: 'sha256:abc',
        fields: [{ field: 'qa.runner.command', value: 'x', risk: 'high' }],
      }))
      const r = await ingestProfileProposals(dir, { profile, config: {} })
      expect(r.fields).toHaveLength(1)
      expect(r.fields[0]).toMatchObject({ ticket: 'T-1', field: 'qa.runner.command' })
      expect(r.pending[0]).toMatchObject({ ticket: 'T-2' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('profileHash', () => {
  test('es estable y depende de las entradas', () => {
    const a = profileHash(profile)
    const b = profileHash({ ...profile, entries: { ...profile.entries } })
    expect(a).toBe(b)
  })
})
