import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  validateProjectManifest,
  npxPackagesFromQaMatrix,
  validateToolVersions,
} from '../../src/project/manifestValidation.js'

function makeDir(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-manifest-'))
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content))
  }
  return dir
}

describe('validación de manifiesto del proyecto (HC-21)', () => {
  test('rechaza lockfiles incompatibles', async () => {
    const dir = makeDir({
      'package.json': { name: 'demo', scripts: {} },
      'package-lock.json': '{}',
      'yarn.lock': '',
    })
    try {
      const res = await validateProjectManifest(dir)
      expect(res.ok).toBe(false)
      expect(res.errors.join(' ')).toContain('lockfiles incompatibles')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('rechaza un script referenciado que no existe', async () => {
    const dir = makeDir({
      'package.json': { name: 'demo', scripts: { build: 'tsc' } },
    })
    try {
      const res = await validateProjectManifest(dir, {
        qa: { test_command: 'npm run harness:test' },
      })
      expect(res.ok).toBe(false)
      expect(res.errors.join(' ')).toContain('harness:test')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-12: detecta npx declarado pero no instalado localmente', async () => {
    const dir = makeDir({
      'package.json': {
        name: 'demo',
        scripts: {},
        devDependencies: { twenty: '2.55.0' },
      },
    })
    try {
      const packages = npxPackagesFromQaMatrix({
        automated_tests: [{
          name: 'AT-1', artifact: 'src/a.js',
          check: 'npx twenty app build --json',
        }],
        manual_tests: [],
      })
      expect(packages).toEqual(['twenty'])
      const res = await validateToolVersions(dir, packages)
      expect(res.ok).toBe(false)
      expect(res.warnings.join(' ')).toContain('declarado como 2.55.0')
      expect(res.warnings.join(' ')).toContain('no está instalado en node_modules')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-12: detecta versión instalada distinta de la declarada', async () => {
    const dir = makeDir({
      'package.json': {
        name: 'demo',
        scripts: {},
        devDependencies: { twenty: '2.55.0' },
      },
    })
    try {
      mkdirSync(join(dir, 'node_modules', 'twenty'), { recursive: true })
      writeFileSync(join(dir, 'node_modules', 'twenty', 'package.json'), JSON.stringify({ version: '2.29.0' }))
      const res = await validateToolVersions(dir, ['twenty'])
      expect(res.warnings.join(' ')).toContain('versión instalada es 2.29.0')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('acepta un manifiesto coherente', async () => {
    const dir = makeDir({
      'package.json': {
        name: 'demo',
        packageManager: 'npm@10.0.0',
        scripts: { test: 'jest', build: 'tsc' },
      },
      'package-lock.json': '{}',
    })
    try {
      const res = await validateProjectManifest(dir, {
        qa: { test_command: 'npm test' },
        deploy: { targets: [{ build_command: 'npm run build' }] },
      })
      expect(res.ok).toBe(true)
      expect(res.errors).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
