import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, rm, unlink } from 'fs/promises'
import { execSync } from 'child_process'
import { checkTestsGate, missingAutomatedDeclarations } from '../../src/gates/checkpoint.js'
import { writeMatrixApproval } from '../../src/jira/reconcile.js'
import { playwrightSuiteHash } from '../../src/qa/playwrightSuite.js'

async function setup({ qaJson, md = '# QA Matrix\n', testsRun, discovery = null, gates = null } = {}) {
  const cwd = await mkdtemp(join(os.tmpdir(), 'harness-gate2-'))
  await mkdir(join(cwd, 'progress', 'PROJ-1'), { recursive: true })
  await mkdir(join(cwd, 'src'), { recursive: true })
  await writeFile(join(cwd, 'src', 'foo.js'), '// code\n')
  await writeFile(join(cwd, 'progress', 'PROJ-1', 'qa_matrix.md'), md)
  await writeFile(join(cwd, 'progress', 'PROJ-1', 'qa_matrix.json'), JSON.stringify(qaJson))
  await writeFile(join(cwd, 'feature_list.json'), JSON.stringify([{
    id: 'PROJ-1', name: 'one', status: 'in_progress',
    jira_id: 'PROJ-1', jira_status: 'In Progress', ticket_type: 'Story',
  }]))
  const impl = {
    feature: 'PROJ-1',
    files_modified: ['src/foo.js'],
    tests_run: testsRun ?? [{ name: 'AT-1', status: 'passed', jira_test_case_id: 'PROJ-10' }],
  }
  if (Array.isArray(gates)) impl.gates = gates
  await writeFile(join(cwd, 'progress', 'PROJ-1', 'impl.json'), JSON.stringify(impl))
  if (discovery) {
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'discovery.json'), JSON.stringify(discovery))
  }
  return cwd
}

describe('missingAutomatedDeclarations', () => {
  test('detecta automatizados no declarados y no exige manuales', () => {
    const qa = {
      automated_tests: [{ name: 'AT-1' }, { name: 'AT-2' }],
      manual_tests: [{ name: 'MT-1' }],
    }
    expect(missingAutomatedDeclarations(qa, {
      tests_run: [{ name: 'AT-1', status: 'passed', jira_test_case_id: 'TC-1' }],
    })).toEqual(['AT-2'])
    expect(missingAutomatedDeclarations(qa, {
      tests_run: [
        { name: 'AT-1', status: 'passed', jira_test_case_id: 'TC-1' },
        { name: 'AT-2', status: 'blocked', jira_test_case_id: 'TC-2', reason: 'x' },
      ],
    })).toEqual([])
  })
})

describe('checkTestsGate — decisión por JSON', () => {
  let cwd

  afterEach(async () => {
    if (cwd) await rm(cwd, { recursive: true, force: true })
    cwd = null
  })

  test('matriz con tests en JSON pasa aunque el .md esté en español', async () => {
    cwd = await setup({
      qaJson: {
        feature: 'PROJ-1',
        automated_tests: [{ name: 'AT-1', artifact: 'src/foo.js', check: 'node -e "process.exit(require(\'fs\').existsSync(\'src/foo.js\') ? 0 : 1)"' }],
        manual_tests: [],
      },
      md: '# QA Matrix\n\n## Matriz automatizada (1)\n- AT-1\n',
    })

    const res = await checkTestsGate('PROJ-1', cwd)
    expect(res.passed).toBe(true)
  })

  test('B-08: discovery con build command exige gate passed en impl.gates[]', async () => {
    const qaJson = {
      feature: 'PROJ-1',
      automated_tests: [{ name: 'AT-1', artifact: 'src/foo.js', check: 'node -e "process.exit(require(\'fs\').existsSync(\'src/foo.js\') ? 0 : 1)"' }],
      manual_tests: [],
    }
    const discovery = { feature: 'PROJ-1', environment: { commands: { build: 'npm run build' } } }
    cwd = await setup({ qaJson, discovery })
    const missing = await checkTestsGate('PROJ-1', cwd)
    expect(missing.passed).toBe(false)
    expect(missing.errors.join(' ')).toMatch(/gate de build\/typecheck/)

    await writeFile(join(cwd, 'progress', 'PROJ-1', 'gates-build.log'), 'ok\n')
    const impl = JSON.parse(await (await import('fs/promises')).readFile(join(cwd, 'progress', 'PROJ-1', 'impl.json'), 'utf8'))
    impl.gates = [{
      name: 'build', command: 'npm run build', status: 'passed', exit_code: 0,
      run_id: 'run-1', evidence: 'progress/PROJ-1/gates-build.log',
    }]
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'impl.json'), JSON.stringify(impl))
    const ok = await checkTestsGate('PROJ-1', cwd)
    expect(ok.passed).toBe(true)
  })

  test('el texto "automated tests" en el .md no salva un JSON vacío', async () => {
    cwd = await setup({
      qaJson: { feature: 'PROJ-1', automated_tests: [], manual_tests: [] },
      md: '# QA Matrix\n\n## Automated Tests\n- nada\n',
    })

    const res = await checkTestsGate('PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.emptyMatrix).toBe(true)
  })

  test('tests_run sin jira_test_case_id falla: los TCs ya existen desde Gate 1', async () => {
    cwd = await setup({
      qaJson: {
        feature: 'PROJ-1',
        automated_tests: [{ name: 'AT-1', artifact: 'src/foo.js', check: 'node -e "process.exit(require(\'fs\').existsSync(\'src/foo.js\') ? 0 : 1)"' }],
        manual_tests: [],
      },
      testsRun: [{ name: 'AT-1', status: 'passed' }],
    })

    const res = await checkTestsGate('PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toContain('jira_test_case_id')
  })

  test('suite UI: exige cuerpo real y el hash aprobado en Gate 1', async () => {
    const qaJson = {
      feature: 'PROJ-1',
      automated_tests: [{
        name: 'AT-UI',
        artifact: 'checkout UI',
        covers: ['R1.1'],
        ui: true,
        check: 'node -e "process.exit(require(\'fs\').existsSync(\'src/foo.js\') ? 0 : 1)"',
      }],
      manual_tests: [],
    }
    cwd = await setup({
      qaJson,
      testsRun: [{ name: 'AT-UI', status: 'passed', jira_test_case_id: 'PROJ-10' }],
    })
    const pwDir = join(cwd, 'progress', 'PROJ-1', 'playwright')
    await mkdir(pwDir, { recursive: true })
    const spec = join(pwDir, 'matrix.spec.ts')
    const real = `test('AT-UI', async ({ page }) => {\n` +
      `  await page.goto('/checkout')\n` +
      `  await expect(page.locator('h1')).toHaveText('Checkout')\n` +
      `})\n`
    await writeFile(spec, real, 'utf8')

    const hash = await playwrightSuiteHash('PROJ-1', cwd)
    await writeMatrixApproval('PROJ-1', qaJson, cwd, { playwright_hash: hash })
    let res = await checkTestsGate('PROJ-1', cwd)
    expect(res.passed).toBe(true)

    await writeFile(spec, "test('AT-UI', async () => {})\n", 'utf8')
    res = await checkTestsGate('PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toContain('cuerpo vacío')
  })

  test('files_modified con non-source falla en Gate 2, no en el merge', async () => {
    cwd = await setup({
      qaJson: {
        feature: 'PROJ-1',
        automated_tests: [{ name: 'AT-1', artifact: 'src/foo.js', check: 'node -e "process.exit(require(\'fs\').existsSync(\'src/foo.js\') ? 0 : 1)"' }],
        manual_tests: [],
      },
    })
    await mkdir(join(cwd, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(cwd, 'node_modules', 'pkg', 'index.js'), '// dep\n')
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'impl.json'), JSON.stringify({
      feature: 'PROJ-1',
      files_modified: ['src/foo.js', 'node_modules/pkg/index.js'],
      tests_run: [{ name: 'AT-1', status: 'passed', jira_test_case_id: 'PROJ-10' }],
    }))
    const res = await checkTestsGate('PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toContain('node_modules/pkg/index.js')
    expect(res.errors.join(' ')).toContain('non-source')
  })

  test('files_modified acepta un archivo borrado por el ticket y rechaza uno inexistente', async () => {
    cwd = await setup({
      qaJson: {
        feature: 'PROJ-1',
        automated_tests: [{ name: 'AT-1', artifact: 'src/foo.js', check: 'node -e "process.exit(require(\'fs\').existsSync(\'src/foo.js\') ? 0 : 1)"' }],
        manual_tests: [],
      },
    })
    const run = (cmd) => execSync(cmd, { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    run('git init -q')
    run('git config user.email t@t')
    run('git config user.name t')
    run('git checkout -q -b main')
    run('git add .')
    run('git commit -q -m init')
    await unlink(join(cwd, 'src', 'foo.js'))

    await writeFile(join(cwd, 'progress', 'PROJ-1', 'impl.json'), JSON.stringify({
      feature: 'PROJ-1',
      files_modified: ['src/foo.js'],
      tests_run: [{ name: 'AT-1', status: 'passed', jira_test_case_id: 'PROJ-10' }],
    }))
    let res = await checkTestsGate('PROJ-1', cwd)
    expect(res.passed).toBe(true)

    await writeFile(join(cwd, 'progress', 'PROJ-1', 'impl.json'), JSON.stringify({
      feature: 'PROJ-1',
      files_modified: ['src/never-existed.js'],
      tests_run: [{ name: 'AT-1', status: 'passed', jira_test_case_id: 'PROJ-10' }],
    }))
    res = await checkTestsGate('PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toContain('never-existed')
  })

  test('JSON ilegible falla con error accionable, no con regex de fallback', async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-gate2-'))
    await mkdir(join(cwd, 'progress', 'PROJ-1'), { recursive: true })
    await mkdir(join(cwd, 'src'), { recursive: true })
    await writeFile(join(cwd, 'src', 'foo.js'), '// code\n')
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'qa_matrix.md'), '# QA\n')
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'qa_matrix.json'), '{ roto')
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'impl.json'), JSON.stringify({
      feature: 'PROJ-1',
      files_modified: ['src/foo.js'],
      tests_run: [],
    }))

    const res = await checkTestsGate('PROJ-1', cwd)
    expect(res.passed).toBe(false)
    expect(res.errors.join(' ')).toContain('ilegible')
  })
})
