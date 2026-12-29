import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises'
import {
  checkPlaywrightSuite,
  playwrightSuiteHash,
  uiAutomatedTests,
  validatePlaywrightTestMatch,
} from '../../src/qa/playwrightSuite.js'

const uiMatrix = {
  automated_tests: [{
    name: 'AT-CHECKOUT-UI',
    ui: true,
    artifact: 'checkout UI',
    covers: ['R1.1'],
  }],
}

const realSpec = `import { test, expect } from '@playwright/test'
test('AT-CHECKOUT-UI', async ({ page }) => {
  await page.goto('/checkout')
  await expect(page.locator('h1')).toHaveText('Checkout')
})
`

describe('suite Playwright - dueño QA, cuerpo real y hash aprobado', () => {
  let cwd
  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-pw-'))
  })
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  async function writeSpec(source) {
    const dir = join(cwd, 'progress', 'PROJ-1', 'playwright')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'matrix.spec.ts')
    await writeFile(file, source, 'utf8')
    return file
  }

  test('CLI-3/P-4: valida que testMatch descubra la suite del ticket', async () => {
    const writeConfig = text => writeFile(join(cwd, 'playwright.config.ts'), text, 'utf8')
    await writeConfig(`export default { testMatch: ['progress/OTRO/playwright/**/*.spec.ts'] }\n`)
    const missing = await validatePlaywrightTestMatch('PROJ-1', cwd)
    expect(missing.ok).toBe(false)
    expect(missing.hint).toContain('testMatch')

    await writeConfig(`export default { testMatch: [\n  'progress/OTRO/playwright/**/*.spec.ts',\n  'progress/PROJ-1/playwright/**/*.spec.ts',\n] }\n`)
    expect((await validatePlaywrightTestMatch('PROJ-1', cwd)).ok).toBe(true)

    await writeConfig(`export default { testMatch: 'progress/*/playwright/**/*.spec.ts' }\n`)
    expect((await validatePlaywrightTestMatch('PROJ-1', cwd)).ok).toBe(true)
  })

  test('detecta tests automatizados de UI por ui o granularity', () => {
    expect(uiAutomatedTests(uiMatrix)).toHaveLength(1)
    expect(uiAutomatedTests({
      automated_tests: [{ name: 'AT-API', granularity: ['harness:tc-integration'] }],
    })).toHaveLength(0)
    expect(uiAutomatedTests({
      automated_tests: [{ name: 'AT-UI', granularity: ['harness:tc-ui'] }],
    })).toHaveLength(1)
  })

  test('falla si la matriz exige UI y no existe la suite', async () => {
    const result = await checkPlaywrightSuite('PROJ-1', uiMatrix, cwd)
    expect(result.required).toBe(true)
    expect(result.errors.join(' ')).toContain('no existe')
  })

  test('acepta una suite real y expone su hash', async () => {
    await writeSpec(realSpec)
    const result = await checkPlaywrightSuite('PROJ-1', uiMatrix, cwd)
    expect(result.errors).toEqual([])
    expect(result.hash).toMatch(/^[a-f0-9]{64}$/)
    expect(await playwrightSuiteHash('PROJ-1', cwd)).toBe(result.hash)
  })

  test('rechaza cuerpos vacíos, skip, sin aserción y tautologías', async () => {
    const cases = [
      ["test('AT-CHECKOUT-UI', async () => {})", 'cuerpo vacío'],
      ["test.skip('AT-CHECKOUT-UI', async ({ page }) => { await page.goto('/') })", 'skip'],
      ["test('AT-CHECKOUT-UI', async ({ page }) => { await page.goto('/') })", 'ninguna aserción'],
      ["test('AT-CHECKOUT-UI', async ({ page }) => { expect(page); })", 'sin un matcher'],
      ["test('AT-CHECKOUT-UI', async () => { expect(true).toBe(true) })", 'tautológica'],
      ["test('AT-CHECKOUT-UI', async () => { expect(1).toBe(1) })", 'tautológica'],
      ["test('AT-CHECKOUT-UI', async () => { expect(null).toBeNull() })", 'tautológica'],
      ["test('AT-CHECKOUT-UI', async () => { expect(null).not.toBeNull() })", 'tautológica'],
      ["test.only('AT-CHECKOUT-UI', async () => { expect(1).toBe(2) })", 'test.only'],
    ]
    for (const [source, expected] of cases) {
      await writeSpec(source)
      const result = await checkPlaywrightSuite('PROJ-1', uiMatrix, cwd)
      expect(result.errors.join(' ')).toContain(expected)
    }
  })

  test('acepta cadenas expect(...).not.toMatcher', async () => {
    await writeSpec(`test('AT-CHECKOUT-UI', async ({ page }) => {\n` +
      `  await expect(page.locator('h1')).not.toHaveText('Other')\n` +
      `})\n`)
    const result = await checkPlaywrightSuite('PROJ-1', uiMatrix, cwd)
    expect(result.errors).toEqual([])
  })

  test('acepta aserciones assert.* de Node', async () => {
    await writeSpec(`import assert from 'node:assert'\n` +
      `test('AT-CHECKOUT-UI', async ({ page }) => {\n` +
      `  await page.goto('/checkout')\n` +
      `  assert.equal(await page.title(), 'Checkout')\n` +
      `  assert.ok(await page.isVisible('h1'))\n` +
      `})\n`)
    const result = await checkPlaywrightSuite('PROJ-1', uiMatrix, cwd)
    expect(result.errors).toEqual([])
  })

  test('acepta aserciones dentro de helpers locales', async () => {
    await writeSpec(`async function expectCheckout(page) {\n` +
      `  await expect(page.locator('h1')).toHaveText('Checkout')\n` +
      `}\n` +
      `test('AT-CHECKOUT-UI', async ({ page }) => {\n` +
      `  await page.goto('/checkout')\n` +
      `  await expectCheckout(page)\n` +
      `})\n`)
    const result = await checkPlaywrightSuite('PROJ-1', uiMatrix, cwd)
    expect(result.errors).toEqual([])
  })

  test('rechaza TODOs y nombres que solo aparecen en comentarios', async () => {
    await writeSpec("// AT-CHECKOUT-UI\ntest('otro', async () => { expect(true).toBeTruthy() })\n")
    let result = await checkPlaywrightSuite('PROJ-1', uiMatrix, cwd)
    expect(result.errors.join(' ')).toContain('no contiene el test de UI')

    await writeSpec("test('AT-CHECKOUT-UI', async () => { throw new Error('TODO: implementar') })\n")
    result = await checkPlaywrightSuite('PROJ-1', uiMatrix, cwd)
    expect(result.errors.join(' ')).toContain('TODO')
  })
})
