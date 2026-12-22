import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  parseVersion,
  extractVersion,
  nextPatch,
  nextVersion,
  planBump,
  resolveTicketRelease,
  readVersion,
  bumpVersion,
  setVersion,
} from '../../src/release/versioning.js'

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'harness-versioning-'))
}

describe('versioning adapter', () => {
  test('parsea y bumpea semver patch', () => {
    expect(parseVersion('1.2.3')?.raw).toBe('1.2.3')
    expect(extractVersion('v2.0.7-beta.1')).toBe('2.0.7-beta.1')
    expect(nextPatch('1.2.3')).toBe('1.2.4')
    expect(nextPatch('1.2.3-beta.1')).toBe('1.2.4')
    expect(() => nextPatch('nope')).toThrow(/versión inválida/)
  })

  test('nextVersion soporta patch, minor y major', () => {
    expect(nextVersion('1.2.3', 'patch')).toBe('1.2.4')
    expect(nextVersion('1.2.3', 'minor')).toBe('1.3.0')
    expect(nextVersion('1.2.3', 'major')).toBe('2.0.0')
    expect(nextVersion('1.2.3', 'desconocido')).toBe('1.2.4')
  })

  test('resolveTicketRelease: review > discovery > none', () => {
    expect(resolveTicketRelease({
      discovery: { release: { bump: 'minor' } },
      review: { release: { bump: 'major', reason: 'breaking' } },
    })).toEqual({ bump: 'major', source: 'review', reason: 'breaking' })
    expect(resolveTicketRelease({
      discovery: { release: { bump: 'minor', reason: 'new endpoint' } },
    })).toEqual({ bump: 'minor', source: 'discovery', reason: 'new endpoint' })
    expect(resolveTicketRelease({})).toEqual({ bump: 'none', source: 'none', reason: '' })
    expect(() => resolveTicketRelease({ review: { release: { bump: 'nope' } } }))
      .toThrow(/inválida/)
  })

  test('planBump respeta bump y forceBump', () => {
    expect(planBump('1.2.3', [], { bump: 'minor' }))
      .toEqual({ action: 'bump', from: '1.2.3', to: '1.3.0' })
    expect(planBump('1.2.3', ['v1.2.2'], { bump: 'minor' }))
      .toEqual({ action: 'tag-current', version: '1.2.3' })
    expect(planBump('1.2.3', ['v1.2.3'], { bump: 'patch', forceBump: true }))
      .toEqual({ action: 'bump', from: '1.2.3', to: '1.2.4' })
    expect(planBump('1.0.0', ['v1.2.0'], { bump: 'minor' }))
      .toEqual({ action: 'normalize-up', current: '1.0.0', latest: '1.2.0', version: '1.3.0' })
  })

  test('planBump es idempotente cuando la versión ya se bumpeó a mano', () => {
    expect(planBump('0.0.72', ['v0.0.71'])).toEqual({
      action: 'tag-current', version: '0.0.72',
    })
    expect(planBump('0.0.72', ['v0.0.71', 'v0.0.72'])).toEqual({
      action: 'already-tagged', version: '0.0.72',
    })
    expect(planBump('0.0.71', ['v0.0.71'])).toEqual({
      action: 'already-tagged', version: '0.0.71',
    })
    expect(planBump('0.0.71', [])).toEqual({
      action: 'bump', from: '0.0.71', to: '0.0.72',
    })
    expect(planBump('0.0.71', ['v0.0.72'])).toEqual({
      action: 'normalize-up', current: '0.0.71', latest: '0.0.72', version: '0.0.73',
    })
    expect(planBump('0.0.70', ['v0.0.73'])).toEqual({
      action: 'normalize-up', current: '0.0.70', latest: '0.0.73', version: '0.0.74',
    })
    expect(planBump('0.0.70', ['v0.0.70', 'v0.0.73'])).toEqual({
      action: 'normalize-up', current: '0.0.70', latest: '0.0.73', version: '0.0.74',
    })
  })

  test('normalize-up escribe nextPatch(latest), no nextPatch(current)', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '0.0.70' }, null, 2))
      const current = await readVersion({ cwd: dir })
      const plan = planBump(current.version, ['v0.0.73'])
      expect(plan).toEqual({
        action: 'normalize-up', current: '0.0.70', latest: '0.0.73', version: '0.0.74',
      })
      const bumped = await bumpVersion({
        cwd: dir,
        current: { ...current, version: plan.latest },
      })
      expect(bumped.version).toBe('0.0.74')
      expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version).toBe('0.0.74')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('setVersion escribe una versión exacta sin inventar', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.2.3' }, null, 2))
      const current = await readVersion({ cwd: dir })
      const set = await setVersion({ cwd: dir, current, value: '2.0.0' })
      expect(set).toMatchObject({ available: true, version: '2.0.0', changed: true })
      expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version).toBe('2.0.0')
      await expect(setVersion({ cwd: dir, current, value: 'nope' })).rejects.toThrow(/versión inválida/)

      writeFileSync(join(dir, 'VERSION'), '3.4.5\n')
      const fileVersioning = { provider: 'file', file: 'VERSION' }
      const fileCurrent = await readVersion({ cwd: dir, versioning: fileVersioning })
      await setVersion({ cwd: dir, versioning: fileVersioning, current: fileCurrent, value: '3.9.0' })
      expect(readFileSync(join(dir, 'VERSION'), 'utf8')).toBe('3.9.0\n')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('bumpVersion respeta el tipo minor/major', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.2.3' }, null, 2))
      const current = await readVersion({ cwd: dir })
      expect((await bumpVersion({ cwd: dir, current, bump: 'minor' })).version).toBe('1.3.0')
      expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version).toBe('1.3.0')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('provider package.json: lee y escribe el bump', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '0.0.5' }, null, 2))
      const current = await readVersion({ cwd: dir })
      expect(current).toMatchObject({ available: true, provider: 'package.json', version: '0.0.5' })

      const bumped = await bumpVersion({ cwd: dir, current })
      expect(bumped).toMatchObject({ available: true, version: '0.0.6', files: ['package.json'] })
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      expect(pkg.version).toBe('0.0.6')
      expect(pkg.name).toBe('x')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('provider file: VERSION plano', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'VERSION'), '3.4.5\n')
      const versioning = { provider: 'file', file: 'VERSION' }
      const current = await readVersion({ cwd: dir, versioning })
      expect(current).toMatchObject({ available: true, version: '3.4.5', files: ['VERSION'] })

      const bumped = await bumpVersion({ cwd: dir, versioning, current })
      expect(bumped.version).toBe('3.4.6')
      expect(readFileSync(join(dir, 'VERSION'), 'utf8')).toBe('3.4.6\n')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('infiere provider=file si se declara file sin provider', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'VERSION'), '7.0.0\n')
      const current = await readVersion({ cwd: dir, versioning: { file: 'VERSION' } })
      expect(current).toMatchObject({ available: true, provider: 'file', version: '7.0.0' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('provider file: pyproject.toml con pattern', async () => {
    const dir = makeDir()
    try {
      const raw = '[project]\nname = "demo"\nversion = "1.9.0"\n'
      writeFileSync(join(dir, 'pyproject.toml'), raw)
      const versioning = {
        provider: 'file',
        file: 'pyproject.toml',
        pattern: 'version\\s*=\\s*"(\\d+\\.\\d+\\.\\d+)"',
      }
      const current = await readVersion({ cwd: dir, versioning })
      expect(current.version).toBe('1.9.0')

      const bumped = await bumpVersion({ cwd: dir, versioning, current })
      expect(bumped.version).toBe('1.9.1')
      const updated = readFileSync(join(dir, 'pyproject.toml'), 'utf8')
      expect(updated).toContain('version = "1.9.1"')
      expect(updated).toContain('name = "demo"')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('pattern sin grupo de captura conserva el texto alrededor', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'pyproject.toml'), '[project]\nversion = "2.0.0"\n')
      const versioning = {
        provider: 'file',
        file: 'pyproject.toml',
        pattern: 'version\\s*=\\s*"\\d+\\.\\d+\\.\\d+"',
      }
      const current = await readVersion({ cwd: dir, versioning })
      const bumped = await bumpVersion({ cwd: dir, versioning, current })
      expect(bumped.version).toBe('2.0.1')
      expect(readFileSync(join(dir, 'pyproject.toml'), 'utf8')).toContain('version = "2.0.1"')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('sin fuente o versión inválida no rompe: available=false', async () => {
    const dir = makeDir()
    try {
      const noPkg = await readVersion({ cwd: dir })
      expect(noPkg.available).toBe(false)
      expect(noPkg.reason).toBe('no-package-json')

      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x' }))
      const invalid = await readVersion({ cwd: dir })
      expect(invalid.available).toBe(false)
      expect(invalid.reason).toBe('invalid-version')

      const noFile = await readVersion({ cwd: dir, versioning: { provider: 'file', file: 'VERSION' } })
      expect(noFile.available).toBe(false)
      expect(noFile.reason).toBe('no-version-file')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('package.json corrupto falla explícito (no se salta el tag en silencio)', async () => {
    const dir = makeDir()
    try {
      writeFileSync(join(dir, 'package.json'), '{ roto')
      await expect(readVersion({ cwd: dir })).rejects.toThrow(/package\.json inválido/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('provider no soportado falla explícito (sin ejecutar comandos)', async () => {
    const dir = makeDir()
    try {
      await expect(readVersion({
        cwd: dir,
        versioning: { provider: 'command', read_command: 'echo 1.2.3' },
      })).rejects.toThrow(/provider inválido/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
