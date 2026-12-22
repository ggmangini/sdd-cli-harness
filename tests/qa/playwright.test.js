import { join } from 'path'
import {
  buildPlaywrightArgs,
  buildPlaywrightFilter,
  buildPlaywrightGrep,
  parsePlaywrightOutput,
} from '../../src/qa/playwright.js'

describe('playwright gate', () => {
  describe('buildPlaywrightFilter', () => {
    test('usa una ruta relativa POSIX, no absoluta ni con backslashes', () => {
      const cwd = process.platform === 'win32' ? 'D:\\repo' : '/repo'
      const testDir = join(cwd, 'progress', 'PROJ-1', 'playwright')
      const filter = buildPlaywrightFilter(testDir, cwd)

      expect(filter).toBe('progress/PROJ-1/playwright')
      expect(filter).not.toContain('\\')
      expect(filter).not.toContain(cwd)
    })

    test('escapa metacaracteres regex del nombre de carpeta', () => {
      const cwd = process.platform === 'win32' ? 'D:\\repo' : '/repo'
      const testDir = join(cwd, 'progress', 'PROJ-1', 'playwright.v2')

      expect(buildPlaywrightFilter(testDir, cwd)).toBe('progress/PROJ-1/playwright\\.v2')
    })
  })

  describe('buildPlaywrightArgs', () => {
    test('entrecomilla el filtro relativo y respeta el modo', () => {
      const cwd = process.platform === 'win32' ? 'D:\\repo' : '/repo'
      const testDir = join(cwd, 'dir con espacios', 'pw')

      expect(buildPlaywrightArgs(testDir, true, cwd)).toEqual([
        'playwright', 'test', '"dir con espacios/pw"', '--reporter=json',
      ])
      expect(buildPlaywrightArgs(testDir, false, cwd).slice(-1)).toEqual(['--headed'])
    })

    test('headless es el default y no añade --headless', () => {
      const cwd = process.platform === 'win32' ? 'D:\\repo' : '/repo'
      const testDir = join(cwd, 'progress', 'PROJ-1', 'playwright')
      const args = buildPlaywrightArgs(testDir, undefined, cwd)
      expect(args).not.toContain('--headless')
      expect(args).not.toContain('--headed')
    })
  })


    test('grep scoped para retry', () => {
      expect(buildPlaywrightGrep(['AT-1', 'AT 2'])).toBe('AT-1|AT 2')
      const args = buildPlaywrightArgs('progress/P-1/playwright', true, process.cwd(), 'AT-1|AT 2')
      expect(args).toContain('-g')
      expect(args).toContain('"AT-1|AT 2"')
    })

  describe('parsePlaywrightOutput', () => {
    test('JSON real de "No tests found" + exit 1 = fallo, no pase', () => {
      const json = JSON.stringify({
        suites: [],
        errors: [{ message: 'Error: No tests found.' }],
        stats: { expected: 0, skipped: 0, unexpected: 0, flaky: 0 },
      })
      const res = parsePlaywrightOutput(json, 1)

      expect(res.failed).toBeGreaterThan(0)
      expect(res.passed).toBe(0)
      expect(res.tests).toEqual([])
      expect(res.error).toContain('No tests found')
    })

    test('JSON válido sin suites ni errors también falla (cero specs)', () => {
      const res = parsePlaywrightOutput(JSON.stringify({ suites: [], errors: [] }), 0)

      expect(res.failed).toBeGreaterThan(0)
      expect(res.error).toContain('no encontró tests')
    })

    test('cuenta specs anidados de describe', () => {
      const res = parsePlaywrightOutput(JSON.stringify({
        suites: [{
          specs: [{ title: 'a', ok: true }],
          suites: [{ specs: [{ title: 'b', ok: false }] }],
        }],
        errors: [],
      }), 0)

      expect(res.passed).toBe(1)
      expect(res.failed).toBe(1)
      expect(res.tests).toEqual([
        { name: 'a', status: 'passed' },
        { name: 'b', status: 'failed' },
      ])
    })

    test('run verde con todos los specs ok no falla', () => {
      const res = parsePlaywrightOutput(JSON.stringify({
        suites: [{ specs: [{ title: 'a', ok: true }, { title: 'b', ok: true }] }],
        errors: [],
      }), 0)

      expect(res.passed).toBe(2)
      expect(res.failed).toBe(0)
      expect(res.error).toBeUndefined()
    })

    test('salida rota: exit 1 falla; exit 0 conserva el comportamiento previo', () => {
      expect(parsePlaywrightOutput('no es json', 1).failed).toBe(1)
      expect(parsePlaywrightOutput('', 0).failed).toBe(0)
    })
  })
})
