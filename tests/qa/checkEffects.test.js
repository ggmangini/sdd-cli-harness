import {
  entryIsMutating,
  testIsMutating,
  isEffectivelyReadOnly,
} from '../../src/qa/checkEffects.js'

describe('checkEffects — definición única de mutación/read-only', () => {
  test('action/setup/mutates/requires_clean/cleanup/cleanup_mcp/mcp write son mutantes', () => {
    expect(entryIsMutating({ kind: 'action' })).toBe(true)
    expect(entryIsMutating({ kind: 'setup' })).toBe(true)
    expect(entryIsMutating({ kind: 'verify', mutates: true })).toBe(true)
    expect(entryIsMutating({ kind: 'verify', requires_clean: true })).toBe(true)
    expect(entryIsMutating({ kind: 'verify', cleanup: 'echo x' })).toBe(true)
    expect(entryIsMutating({ kind: 'verify', cleanup_mcp: [{ server: 's', tool: 't' }] })).toBe(true)
    expect(entryIsMutating({ kind: 'verify', mcp: { mode: 'write' } })).toBe(true)
    expect(entryIsMutating({ kind: 'verify', mcp: { mode: 'read' } })).toBe(false)
  })

  test('test-level mutante si el test o cualquier entry muta; read-only efectivo solo si nada muta', () => {
    const test = { read_only: true, checks: [{ kind: 'action' }] }
    expect(testIsMutating(test, test.checks)).toBe(true)
    expect(isEffectivelyReadOnly(test, test.checks[0])).toBe(false)
    const ro = { read_only: true, checks: [{ kind: 'verify', read_only: true }] }
    expect(testIsMutating(ro, ro.checks)).toBe(false)
    expect(isEffectivelyReadOnly(ro, ro.checks[0])).toBe(true)
  })
})
