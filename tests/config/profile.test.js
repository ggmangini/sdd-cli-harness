import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  resolveProfileField,
  entryExpired,
  emptyProfile,
  readProfile,
  writeProfile,
  getPath,
  profilePath,
} from '../../src/config/profile.js'
import {
  isKnownField,
  isTicketOverridable,
  isSecurityField,
} from '../../src/config/profileFields.js'

describe('registro de campos de perfil', () => {
  test('conoce campos del runner/impacto/cierre', () => {
    expect(isKnownField('qa.runner.command')).toBe(true)
    expect(isKnownField('qa.impact.mode')).toBe(true)
    expect(isKnownField('closure.require_remote')).toBe(true)
    expect(isKnownField('no.existe')).toBe(false)
  })

  test('solo los campos allowlisted son ticket-overridable', () => {
    expect(isTicketOverridable('qa.runner.timeout_ms')).toBe(true)
    expect(isTicketOverridable('qa.impact.mode')).toBe(true)
    expect(isTicketOverridable('qa.runner.command')).toBe(false)
    expect(isTicketOverridable('closure.require_remote')).toBe(false)
  })

  test('marca de seguridad en cierre/frontera', () => {
    expect(isSecurityField('closure.require_tag')).toBe(true)
    expect(isSecurityField('project.source_paths')).toBe(true)
    expect(isSecurityField('qa.runner.command')).toBe(false)
  })
})

describe('resolveProfileField (precedencia 18.3)', () => {
  const profile = {
    entries: {
      'qa.runner.command': { value: 'npm test', mode: 'detected', source: 'package.json#scripts.test', confidence: 'high', detected_at: '2026-01-01T00:00:00.000Z', expires_at: null, evidence: [], candidates: [] },
      'qa.runner.timeout_ms': { value: 42000, mode: 'measured', source: 'last 20 runs', confidence: 'high', expires_at: '2099-01-01T00:00:00.000Z' },
    },
  }

  test('override de ticket gana sobre config y perfil', () => {
    const r = resolveProfileField('qa.runner.timeout_ms', {
      ticket: { qa: { runner: { timeout_ms: 999 } } },
      config: { qa: { runner: { timeout_ms: 30000 } } },
      profile,
    })
    expect(r).toMatchObject({ value: 999, resolved: true, mode: 'override', source: 'ticket' })
  })

  test('config explícita gana sobre perfil', () => {
    const r = resolveProfileField('qa.runner.command', {
      config: { qa: { runner: { command: 'pnpm test' } } },
      profile,
    })
    expect(r).toMatchObject({ value: 'pnpm test', resolved: true, mode: 'override', source: 'harness.config.json' })
  })

  test('perfil vigente gana sobre fallback', () => {
    const r = resolveProfileField('qa.runner.command', { config: {}, profile, fallback: 'npm test' })
    expect(r).toMatchObject({ value: 'npm test', resolved: true, mode: 'detected', source: 'package.json#scripts.test' })
  })

  test('null en config = usar capa inferior (perfil)', () => {
    const r = resolveProfileField('qa.runner.command', {
      config: { qa: { runner: { command: null } } },
      profile,
      fallback: 'npm test',
    })
    expect(r.value).toBe('npm test')
    expect(r.mode).toBe('detected')
  })

  test('fallback solo si no hay config ni perfil', () => {
    const r = resolveProfileField('qa.runner.command', { config: {}, profile: { entries: {} }, fallback: 'npm test' })
    expect(r).toMatchObject({ value: 'npm test', resolved: true, mode: 'fallback', confidence: 'low' })
  })

  test('ambiguous no resuelve', () => {
    const r = resolveProfileField('qa.runner.command', {
      config: {},
      profile: { entries: { 'qa.runner.command': { mode: 'ambiguous', source: 'monorepo', confidence: 'low', candidates: [] } } },
      fallback: 'npm test',
    })
    expect(r.resolved).toBe(false)
    expect(r.mode).toBe('ambiguous')
  })

  test('entrada expirada → stale, no resuelve', () => {
    const r = resolveProfileField('qa.runner.timeout_ms', {
      config: {},
      profile: { entries: { 'qa.runner.timeout_ms': { value: 42000, mode: 'measured', source: 'runs', expires_at: '2020-01-01T00:00:00.000Z' } } },
      now: Date.parse('2026-01-01T00:00:00.000Z'),
    })
    expect(r.resolved).toBe(false)
    expect(r.stale).toBe(true)
  })

  test('un campo de seguridad no es overrideable por ticket', () => {
    const r = resolveProfileField('closure.require_remote', {
      ticket: { closure: { require_remote: false } },
      config: { closure: { require_remote: true } },
    })
    expect(r.value).toBe(true) // gana config; el override de ticket se ignora
  })
})

describe('entryExpired', () => {
  test('override/fallback nunca expiran; null = revalidar, no expirado', () => {
    expect(entryExpired({ mode: 'override' }, 0)).toBe(false)
    expect(entryExpired({ mode: 'fallback' }, 0)).toBe(false)
    expect(entryExpired({ mode: 'detected', expires_at: null }, 0)).toBe(false)
  })

  test('expires_at en el pasado expira', () => {
    expect(entryExpired({ mode: 'detected', expires_at: '2020-01-01T00:00:00.000Z' }, Date.parse('2026-01-01T00:00:00.000Z'))).toBe(true)
  })
})

describe('readProfile / writeProfile (atómico + backup)', () => {
  test('roundtrip y backup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-profile-'))
    try {
      const p = emptyProfile({ shared_sha256: 'sha256:abc' })
      p.entries['qa.runner.command'] = { value: 'npm test', mode: 'detected', source: 'package.json#scripts.test', confidence: 'high' }
      await writeProfile(dir, p)
      const read = await readProfile(dir)
      expect(read.entries['qa.runner.command']).toMatchObject({ value: 'npm test', mode: 'detected' })
      expect(read.shared_sha256).toBe('sha256:abc')

      // Segunda escritura crea backup.
      await writeProfile(dir, emptyProfile({ shared_sha256: 'sha256:def' }))
      const { readdirSync, existsSync } = await import('fs')
      const backups = join(dir, '.harness', 'backups')
      expect(existsSync(backups)).toBe(true)
      expect(readdirSync(backups).length).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('readProfile devuelve null si no existe', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-profile-'))
    try {
      expect(await readProfile(dir)).toBeNull()
      expect(profilePath(dir)).toContain('project-profile.json')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('checkProfileHealth reporta presencia, ambiguous y stale', async () => {
    const { checkProfileHealth } = await import('../../src/config/profile.js')
    const dir = mkdtempSync(join(tmpdir(), 'harness-profile-'))
    try {
      expect((await checkProfileHealth(dir)).present).toBe(false)
      const p = emptyProfile({ shared_sha256: 'sha256:abc' })
      p.entries['qa.runner.command'] = { value: null, mode: 'ambiguous', source: 'no-test-script' }
      p.entries['qa.runner.timeout_ms'] = { value: 1, mode: 'detected', source: 'x', expires_at: '2020-01-01T00:00:00.000Z' }
      await writeProfile(dir, p)
      const health = await checkProfileHealth(dir)
      expect(health.present).toBe(true)
      expect(health.entries).toBe(2)
      expect(health.ambiguous).toContain('qa.runner.command')
      expect(health.stale).toContain('qa.runner.timeout_ms')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('getPath', () => {
  test('navega paths anidados y devuelve undefined en ausencia', () => {
    const obj = { qa: { runner: { command: 'npm test' } } }
    expect(getPath(obj, 'qa.runner.command')).toBe('npm test')
    expect(getPath(obj, 'qa.runner.timeout_ms')).toBeUndefined()
    expect(getPath(null, 'a.b')).toBeUndefined()
  })
})
