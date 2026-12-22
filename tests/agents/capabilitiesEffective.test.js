import {
  effectiveCapabilities,
  auditCapabilities,
  validateCapabilityOverrides,
  capabilitiesForRole,
} from '../../src/agents/capabilities.js'

describe('effectiveCapabilities (M22.5)', () => {
  test('sin config → base del rol', () => {
    const eff = effectiveCapabilities({ role: 'qa' })
    expect(eff.grant).toEqual(expect.arrayContaining(capabilitiesForRole('qa')))
  })

  test('grant suma; deny quita (deny gana)', () => {
    const added = effectiveCapabilities({ config: { agents: { capabilities: { qa: { grant: ['db_query'] } } } }, role: 'qa' })
    expect(added.grant).toContain('db_query')

    const removed = effectiveCapabilities({ config: { agents: { capabilities: { qa: { deny: ['run_checks'] } } } }, role: 'qa' })
    expect(removed.grant).not.toContain('run_checks')
  })

  test('no se puede conceder una capability prohibida al rol (qa no escribe source)', () => {
    const eff = effectiveCapabilities({ config: { agents: { capabilities: { qa: { grant: ['write_source'] } } } }, role: 'qa' })
    expect(eff.grant).not.toContain('write_source')
  })

  test('capability desconocida → error', () => {
    const eff = effectiveCapabilities({ config: { agents: { capabilities: { qa: { grant: ['nope'] } } } }, role: 'qa' })
    expect(eff.errors.join(' ')).toMatch(/desconocida/)
    expect(eff.grant).not.toContain('nope')
  })

  test('validateCapabilityOverrides separa grant/deny y reporta errores', () => {
    const r = validateCapabilityOverrides({ config: { agents: { capabilities: { qa: { grant: ['run_checks', 'x'], deny: ['db_query'] } } } }, role: 'qa' })
    expect(r.grant).toEqual(['run_checks'])
    expect(r.deny).toEqual(['db_query'])
    expect(r.errors).toHaveLength(1)
  })
})

describe('auditCapabilities (M22.5)', () => {
  test('detecta drift wrappers vs mapa efectivo', () => {
    const config = { agents: { capabilities: { qa: { grant: ['db_query'] } } } }
    const eff = effectiveCapabilities({ config, role: 'qa' })
    const ok = auditCapabilities({ config, wrappers: { qa: { capabilities: eff.grant } } })
    expect(ok).toHaveLength(0)
    const drift = auditCapabilities({ config, wrappers: { qa: { capabilities: ['read_source'] } } })
    expect(drift[0]).toMatchObject({ role: 'qa', hint: 'harness regenerate-agents' })
  })
})
