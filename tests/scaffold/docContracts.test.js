import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import { getAgentRoles } from '../../src/scaffold/agentRoles.js'
import {
  checkContextDocs,
  mergeDocContracts,
  maintenanceForRole,
  validateDocContracts,
  validateDocImpact,
} from '../../src/scaffold/docContracts.js'
import { getBaseTemplates } from '../../src/scaffold/templates.js'

describe('context docs y routing', () => {
  let cwd
  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-context-docs-'))
  })
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  test('context_docs_by_role solo inyecta el doc al rol indicado', () => {
    const roles = getAgentRoles({
      contextDocs: [],
      contextDocsByRole: { leader: ['docs/cli-criteria.md'] },
    })
    expect(roles.leader.prompt).toContain('docs/cli-criteria.md')
    expect(roles.qa.prompt).not.toContain('docs/cli-criteria.md')
    expect(() => getAgentRoles({ contextDocsByRole: { no_existe: ['x.md'] } }))
      .toThrow(/rol desconocido/)
  })

  test('routing y mantenimiento aparecen en los prompts', () => {
    const roles = getAgentRoles()
    expect(roles.leader.prompt).toContain('## Document routing')
    expect(roles.leader.prompt).toContain('docs/specs.md')
    expect(roles.spec_author.prompt).toContain('## Project docs maintenance')
    expect(roles.spec_author.prompt).toContain('docs/specs.md')
    expect(roles.qa.prompt).toContain('docs/verification.md')
    expect(roles.arquitecto.prompt).toContain('## Project docs maintenance')
    expect(roles.arquitecto.prompt).toContain('docs/architecture.md')
    expect(roles.arquitecto.prompt).toContain('cambia la arquitectura')
  })

  test('templates con marker y EARS de sujeto explícito', () => {
    const templates = getBaseTemplates('')
    expect(templates['docs/conventions.md']).toContain('harness-doc: docs/conventions.md v1')
    expect(templates['docs/specs.md']).toContain('harness-doc: docs/specs.md v2')
    expect(templates['docs/specs.md']).toContain('THE <subject> SHALL')
    expect(templates['docs/verification.md']).toContain('harness-doc: docs/verification.md v1')
  })

  test('doctor: falta un context doc requerido', async () => {
    const res = await checkContextDocs(cwd, {
      globalDocs: ['docs/specs.md'],
    })
    expect(res.warnings.join(' ')).toContain('falta un context doc requerido')
  })

  test('doctor: template viejo avisa; template actual no', async () => {
    await mkdir(join(cwd, 'docs'), { recursive: true })
    await writeFile(join(cwd, 'docs', 'specs.md'), '<!-- harness-doc: docs/specs.md v1 -->\n# Specs\n', 'utf8')
    let res = await checkContextDocs(cwd, { globalDocs: ['docs/specs.md'] })
    expect(res.warnings.join(' ')).toContain('v1; el CLI espera v2')

    await writeFile(join(cwd, 'docs', 'specs.md'), '<!-- harness-doc: docs/specs.md v2 -->\n# Specs\n', 'utf8')
    res = await checkContextDocs(cwd, { globalDocs: ['docs/specs.md'] })
    expect(res.warnings).toEqual([])
  })

  test('doctor: seed sin marker avisa; contenido custom no', async () => {
    await mkdir(join(cwd, 'docs'), { recursive: true })
    const templates = getBaseTemplates('')
    const seed = templates['docs/conventions.md'].replace(/<!--\s*harness-doc:[^>]*-->\s*/i, '')
    await writeFile(join(cwd, 'docs', 'conventions.md'), seed, 'utf8')
    let res = await checkContextDocs(cwd, { globalDocs: ['docs/conventions.md'] })
    expect(res.warnings.join(' ')).toContain('seed del CLI')

    await writeFile(join(cwd, 'docs', 'conventions.md'), '# Convenciones del CRM\n', 'utf8')
    res = await checkContextDocs(cwd, { globalDocs: ['docs/conventions.md'] })
    expect(res.warnings).toEqual([])
  })

  test('doctor: seed viejo sin marker avisa', async () => {
    await mkdir(join(cwd, 'docs'), { recursive: true })
    await writeFile(join(cwd, 'docs', 'specs.md'), '# Specs Reference\n\nEARS notation guide\n', 'utf8')
    const res = await checkContextDocs(cwd, { globalDocs: ['docs/specs.md'] })
    expect(res.warnings.join(' ')).toContain('sin marker de versión')
  })

  test('doctor: lecciones opcional ausente no avisa', async () => {
    const res = await checkContextDocs(cwd, { globalDocs: ['docs/lecciones.md'] })
    expect(res.warnings).toEqual([])
  })

  test('doctor: doc_maintenance con documento sin contrato', async () => {
    const res = await checkContextDocs(cwd, {
      maintenance: { 'docs/runbook.md': { maintainer: 'leader' } },
    })
    expect(res.maintenanceProblems.join(' ')).toContain('runbook')
  })

  test('doc_contracts agrega un documento propio y su mantenimiento', () => {
    const projectContracts = {
      'docs/runbook.md': {
        purpose: 'Runbook operativo',
        readers: ['leader', 'qa'],
        maintainer: 'leader',
        updateWhen: 'cambia el procedimiento operativo',
      },
    }
    const contracts = mergeDocContracts(projectContracts)
    const roles = getAgentRoles({ docContracts: projectContracts })
    expect(roles.leader.prompt).toContain('docs/runbook.md')
    expect(roles.qa.prompt).toContain('docs/runbook.md')
    expect(maintenanceForRole('leader', { contracts }).join(' ')).toContain('docs/runbook.md')
    expect(contracts['docs/runbook.md'].required).toBe(false)
  })

  test('doc_contracts no degrada required/template de docs base', () => {
    const contracts = mergeDocContracts({
      'docs/specs.md': { required: false, template: 'otro.md', readers: ['leader'] },
    })
    expect(contracts['docs/specs.md'].required).toBe(true)
    expect(contracts['docs/specs.md'].template).toBe('docs/specs.md')
  })

  test('validateDocContracts detecta roles desconocidos y readers vacíos', () => {
    const res = validateDocContracts({
      contracts: {
        'docs/a.md': { maintainer: 'architect', readers: [] },
      },
      maintenance: {},
    })
    expect(res.errors).toContainEqual(expect.stringContaining('maintainer desconocido'))
    expect(res.warnings).toContainEqual(expect.stringContaining('no declara readers'))
  })

  test('validateDocContracts avisa owner que no lee', () => {
    const res = validateDocContracts({
      contracts: {
        'docs/a.md': { maintainer: 'qa', readers: ['leader'] },
      },
      maintenance: {},
    })
    expect(res.warnings).toContainEqual(expect.stringContaining('no está en readers'))
  })

  test('validateDocImpact valida updated/handoff/open', () => {
    const contracts = { 'docs/runbook.md': { maintainer: 'qa', readers: ['qa'] } }
    expect(validateDocImpact({ status: 'updated', docs: [{}] }).errors)
      .toContainEqual(expect.stringContaining('falta path'))
    expect(validateDocImpact({
      status: 'handoff', docs: [{ path: 'docs/runbook.md' }],
    }, { contracts }).errors).toContainEqual(expect.stringContaining('requiere owner'))
    expect(validateDocImpact({
      status: 'handoff', docs: [{ path: 'docs/runbook.md', owner: 'leader' }],
    }, { contracts }).errors).toContainEqual(expect.stringContaining('maintainer es qa'))
    expect(validateDocImpact({
      status: 'open', docs: [{ path: 'docs/runbook.md' }],
    }).errors).toContainEqual(expect.stringContaining('open requiere reason'))
    expect(validateDocImpact({
      status: 'none', docs: [{ path: 'docs/runbook.md' }],
    }).errors).toContainEqual(expect.stringContaining('no admite docs'))
  })

  test('validateDocImpact acepta handoff al maintainer', () => {
    const contracts = { 'docs/runbook.md': { maintainer: 'qa', readers: ['qa'] } }
    const res = validateDocImpact({
      status: 'handoff',
      docs: [{ path: 'docs/runbook.md', owner: 'qa', reason: 'nuevo prerrequisito' }],
    }, { contracts })
    expect(res.errors).toEqual([])
  })
})
