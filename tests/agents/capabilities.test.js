import {
  capabilitiesForRole,
  claudeToolsForRole,
  opencodePermissionsForRole,
  opencodeV2PermissionsForRole,
  capabilityLimitations,
} from '../../src/agents/capabilities.js'

describe('capabilities por rol', () => {
  test('QA tiene run_checks pero Claude no recibe Bash', () => {
    expect(capabilitiesForRole('qa')).toContain('run_checks')
    expect(claudeToolsForRole('qa', ['Read', 'Write', 'Bash'])).toEqual(['Read', 'Write'])
    expect(capabilityLimitations('qa').join(' ')).toContain('Gate 2')
  })

  test('OpenCode limita QA a harness qa-validate', () => {
    const perm = opencodePermissionsForRole('qa')
    expect(perm.bash['*']).toBe('deny')
    expect(perm.bash['harness qa-validate*']).toBe('allow')
    expect(perm.edit).toBe('ask')
  })

  test('el catch-all deny va primero y no eclipsa los allows de QA/discovery/spec_author', () => {
    for (const role of ['qa', 'discovery', 'spec_author']) {
      const bash = opencodePermissionsForRole(role).bash
      const keys = Object.keys(bash)
      expect(keys[0]).toBe('*')
      expect(bash['*']).toBe('deny')
      for (const key of keys.slice(1)) {
        if (key === 'harness questions*') continue
        expect(bash[key]).not.toBe('deny')
      }
    }
    const qa = opencodePermissionsForRole('qa').bash
    expect(Object.keys(qa)[0]).toBe('*')
    expect(Object.keys(qa)).toContain('harness qa-validate*')
    expect(qa['git tag --sort*']).toBe('allow')

    const v2 = opencodeV2PermissionsForRole('qa').filter(rule => rule.action === 'shell')
    expect(v2[0]).toEqual({ action: 'shell', resource: '*', effect: 'deny' })
    expect(v2.findIndex(rule => rule.resource === 'harness qa-validate*')).toBeGreaterThan(0)
  })

  test('discovery no recibe Bash en Claude y OpenCode solo graphify/core', () => {
    expect(claudeToolsForRole('discovery', ['Read', 'Write', 'Bash'])).toEqual(['Read', 'Grep', 'Glob', 'Write'])
    const perm = opencodePermissionsForRole('discovery')
    expect(perm.bash['harness graphify-query*']).toBe('allow')
    expect(perm.bash['harness core show*']).toBe('allow')
  })

  test('discovery y reviewer pueden escribir su propio artefacto', () => {
    expect(opencodePermissionsForRole('discovery').edit).toBe('ask')
    expect(opencodePermissionsForRole('reviewer').edit).toBe('ask')
    const reviewerBash = opencodePermissionsForRole('reviewer').bash
    expect(reviewerBash['*']).toBe('deny')
    expect(reviewerBash['git diff*']).toBe('allow')
    expect(reviewerBash['harness qa-validate --status*']).toBe('allow')
    expect(claudeToolsForRole('reviewer', ['Read', 'Write'])).toContain('Write')
  })

  test('solo leader puede abrir question; subagentes no', () => {
    expect(opencodePermissionsForRole('leader').question).toBe('allow')
    expect(opencodePermissionsForRole('discovery').question).toBe('deny')
    expect(opencodePermissionsForRole('qa').question).toBe('deny')
  })

  test('subagentes no pueden usar el CLI de preguntas; leader sí', () => {
    expect(opencodePermissionsForRole('discovery').bash['harness questions*']).toBe('deny')
    expect(opencodePermissionsForRole('qa').bash['harness questions*']).toBe('deny')
    expect(opencodePermissionsForRole('programador').bash['harness questions*']).toBe('deny')
    expect(opencodePermissionsForRole('leader').bash['harness questions*']).toBeUndefined()
  })

  test('OpenCode V2 expresa question y shell en la lista permissions', () => {
    const leader = opencodeV2PermissionsForRole('leader')
    expect(leader).toContainEqual({ action: 'question', resource: '*', effect: 'allow' })
    expect(leader.some(rule => rule.action === 'shell' && rule.resource === '*')).toBe(true)

    const discovery = opencodeV2PermissionsForRole('discovery')
    expect(discovery).toContainEqual({ action: 'question', resource: '*', effect: 'deny' })
    expect(discovery.some(rule => rule.action === 'question' && rule.effect === 'allow')).toBe(false)
  })

  test('programador conserva Bash pero con broker y test directo deny', () => {
    const perm = opencodePermissionsForRole('programador', ['npm test*'])
    expect(perm.bash['harness qa-validate*']).toBe('allow')
    expect(perm.bash['npm test*']).toBe('deny')
  })

  test('core: lectura y template explícitos, sin wildcard core*', () => {
    const qa = opencodePermissionsForRole('qa').bash
    expect(qa['harness core list*']).toBe('allow')
    expect(qa['harness core show*']).toBe('allow')
    expect(qa['harness core-template*']).toBe('allow')
    expect(qa['harness core*']).toBeUndefined()
    expect(qa['harness promote*']).toBeUndefined()
    expect(qa['harness core retire*']).toBeUndefined()
    expect(qa['harness core relate*']).toBeUndefined()
  })

  test('reviewer lee core pero no crea plantillas', () => {
    const reviewer = opencodePermissionsForRole('reviewer').bash
    expect(reviewer['harness core list*']).toBe('allow')
    expect(reviewer['harness core show*']).toBe('allow')
    expect(reviewer['harness core-template*']).toBeUndefined()
  })

  test('solo los roles con autoridad pueden escribir .core.md', () => {
    for (const role of ['arquitecto', 'programador', 'implementer', 'qa']) {
      expect(opencodePermissionsForRole(role).bash['harness core-template*']).toBe('allow')
    }
    for (const role of ['discovery', 'spec_author', 'reviewer']) {
      expect(opencodePermissionsForRole(role).bash['harness core-template*']).toBeUndefined()
    }
  })

  test('MCP: mcp_read da broker read-only a roles técnicos y QA además tiene mcp_write', () => {
    for (const role of ['discovery', 'spec_author', 'arquitecto', 'implementer', 'programador', 'qa', 'reviewer']) {
      expect(capabilitiesForRole(role)).toContain('mcp_read')
      const bash = opencodePermissionsForRole(role).bash
      expect(bash['harness mcp list*']).toBe('allow')
      expect(bash['harness mcp tools*']).toBe('allow')
      expect(bash['harness mcp call*']).toBe('allow')
      if (role === 'qa') {
        expect(capabilitiesForRole(role)).toContain('mcp_write')
        expect(bash['harness mcp exec*']).toBe('allow')
      } else {
        expect(bash['harness mcp exec*']).toBeUndefined()
        expect(capabilitiesForRole(role)).not.toContain('mcp_write')
      }
    }
    // leader no tiene MCP directo: delega la verificación.
    expect(capabilitiesForRole('leader')).not.toContain('mcp_read')
    // Un proyecto puede grant-ear mcp_write vía config (capability conocida)
    // y revocársela a QA con deny.
    const granted = opencodePermissionsForRole('programador', [], {
      agents: { capabilities: { programador: { grant: ['mcp_write'], deny: [] } } },
    })
    expect(granted.bash['harness mcp exec*']).toBe('allow')
    const revokedQa = opencodePermissionsForRole('qa', [], {
      agents: { capabilities: { qa: { grant: [], deny: ['mcp_write'] } } },
    })
    expect(revokedQa.bash['harness mcp exec*']).toBeUndefined()
  })

  test('P-1: arquitecto tiene core_template (write_core_artifact) + mcp_read y solo comandos harness listados', () => {
    const caps = capabilitiesForRole('arquitecto')
    expect(caps).toContain('write_core_artifact')
    expect(caps).toContain('mcp_read')
    const bash = opencodePermissionsForRole('arquitecto').bash
    expect(bash['*']).toBe('deny')
    expect(bash['harness core-template*']).toBe('allow')
    expect(bash['harness core list*']).toBe('allow')
    expect(bash['harness core show*']).toBe('allow')
    expect(bash['harness graphify-query*']).toBe('allow')
    expect(bash['harness mcp list*']).toBe('allow')
    expect(bash['harness mcp tools*']).toBe('allow')
    expect(bash['harness mcp call*']).toBe('allow')
    expect(bash['harness mcp exec*']).toBeUndefined()
    expect(bash['npm *']).toBeUndefined()
    expect(bash['git status*']).toBeUndefined()
  })
})
