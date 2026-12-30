import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises'
import { validateDiscovery, REQUIRED_DISCOVERY_MACHINE_KEYS } from '../../src/discovery/validator.js'
import { buildDiscoveryInstructions } from '../../src/discovery/runner.js'

const ticket = {
  key: 'PROJ-1',
  fields: {
    summary: 'Demo',
    description: 'THE SYSTEM SHALL crear algo.',
    status: { name: 'To Do' },
    issuetype: { name: 'Story' },
    labels: ['harness:ready'],
  },
}

const md = `# Discovery
## files impacted
- src/foo.js
## functions impacted
- foo()
## tests impacted
- test
## graphify context
- nada
## arch impact
- no
`

async function setup(json) {
  const cwd = await mkdtemp(join(os.tmpdir(), 'harness-discovery-'))
  await mkdir(join(cwd, 'progress', 'PROJ-1'), { recursive: true })
  await writeFile(join(cwd, 'progress', 'PROJ-1', 'discovery.md'), md)
  if (json !== undefined) {
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'discovery.json'), JSON.stringify(json))
  }
  return cwd
}

describe('validateDiscovery — contrato máquina', () => {
  let cwd
  afterEach(async () => {
    if (cwd) await rm(cwd, { recursive: true, force: true })
    cwd = null
  })

  test('acepta las claves machine con arrays vacíos', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [],
      functions: [],
      contracts: [],
      behavior: [],
      tasks: [],
    }
    cwd = await setup(json)
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(true)
  })

  test('rechaza si falta una clave machine', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [],
      functions: [],
      contracts: [],
      behavior: [],
    }
    cwd = await setup(json)
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(false)
    expect(res.errors.join(' ')).toContain('tasks')
  })

  test('behavior estructurado con id y statement es válido', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [], functions: [], contracts: [],
      behavior: [{ id: 'B1', statement: 'Si falta email responde 400' }],
      tasks: [],
    }
    cwd = await setup(json)
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(true)
  })

  test('behavior objeto sin id o con id duplicado se rechaza', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [], functions: [], contracts: [],
      behavior: [
        { statement: 'sin id' },
        { id: 'B1', statement: 'uno' },
        { id: 'B1', statement: 'dos' },
      ],
      tasks: [],
    }
    cwd = await setup(json)
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(false)
    expect(res.errors.join(' ')).toContain('no declara "id"')
    expect(res.errors.join(' ')).toContain('id duplicado')
  })

  test('behavior medible sin source/measured_at se rechaza', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [], functions: [], contracts: [],
      behavior: [{ id: 'B1', statement: 'responde en menos de 2s' }],
      tasks: [],
    }
    cwd = await setup(json)
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(false)
    expect(res.errors.join(' ')).toContain('source')
  })

  test('behavior lifecycle: deferred/conditional/out_of_scope exigen reason; conditional exige applies_when', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [], functions: [], contracts: [],
      behavior: [
        { id: 'B5', statement: 'Relación diferida', status: 'deferred' },
        { id: 'B6', statement: 'Transición condicional', status: 'conditional', reason: 'depende de DA-020' },
        { id: 'B7', statement: 'Algo raro', status: 'later', reason: 'x' },
        { id: 'B8', statement: 'No aplica', status: 'out_of_scope', reason: 'inferida por convención' },
      ],
      tasks: [],
    }
    cwd = await setup(json)
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(false)
    const text = res.errors.join(' ')
    expect(text).toContain('status=deferred debe declarar "reason"')
    expect(text).toContain('status=conditional debe declarar "applies_when"')
    expect(text).toContain('status inválido')
    expect(text).not.toContain('B8')
  })

  test('behavior no activo medible no exige source/measured_at; active sí', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [], functions: [], contracts: [],
      behavior: [
        { id: 'B1', statement: 'Activo en menos de 2s' },
        { id: 'B5', statement: 'Diferido en menos de 2s', status: 'deferred', reason: 'no aplica todavía' },
      ],
      tasks: [],
    }
    cwd = await setup(json)
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(false)
    expect(res.errors.join(' ')).toContain('B1')
    expect(res.errors.join(' ')).not.toContain('B5')
  })

  test('tasks: owner inválido y path de otro ticket se rechazan', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [], functions: [], contracts: [], behavior: [],
      tasks: [
        { title: 'Tarea desconocida', owner: 'alien', files: ['src/a.js'] },
        { title: 'Tocar otro ticket', files: ['progress/PRYE9Q2-20/checks/verify.cjs'] },
      ],
    }
    cwd = await setup(json)
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(false)
    expect(res.errors.join(' ')).toContain('owner inválido')
    expect(res.errors.join(' ')).toContain('progress/PRYE9Q2-20')
    expect(res.errors.join(' ')).toContain('otro ticket')
  })

  test('tasks: respeta boundary source_paths/source_exceptions y docs con contrato', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [], functions: [], contracts: [], behavior: [],
      tasks: [
        { title: 'Implementar', owner: 'programador', files: ['src/a.js', 'docs/runbook.md'] },
        { title: 'Fuera de scope', owner: 'programador', files: ['db/migrate.sql'] },
      ],
    }
    cwd = await setup(json)
    await writeFile(join(cwd, 'harness.config.json'), JSON.stringify({
      project: {
        source_paths: ['src/'],
        doc_contracts: { 'docs/runbook.md': { readers: ['leader'], maintainer: 'leader' } },
      },
    }))
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(false)
    const text = res.errors.join(' ')
    expect(text).toContain('db/migrate.sql')
    expect(text).toContain('fuera de la frontera')
    expect(text).not.toContain('docs/runbook.md')
    expect(text).not.toContain('src/a.js')
  })

  test('exige environment cuando el ticket usa servicios/credenciales', async () => {
    const apiTicket = {
      ...ticket,
      fields: { ...ticket.fields, summary: 'Integrar API externa', description: 'THE SYSTEM SHALL consumir la API con token.' },
    }
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [], functions: [], contracts: [], behavior: [], tasks: [],
    }
    cwd = await setup(json)
    const missing = await validateDiscovery('PROJ-1', apiTicket, false, cwd)
    expect(missing.valid).toBe(false)
    expect(missing.errors.join(' ')).toContain('environment')
    const withEnv = {
      ...json,
      environment: {
        services: [{ name: 'api', required: true, healthcheck: 'curl -fsS http://localhost/health' }],
        credentials: [{ name: 'API_TOKEN', required: true, how_provided: 'env' }],
        permissions: [], fixtures: [], resources: [],
      },
    }
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'discovery.json'), JSON.stringify(withEnv))
    const ok = await validateDiscovery('PROJ-1', apiTicket, false, cwd)
    expect(ok.valid).toBe(true)
  })

  test('valida contracts pending/edge_cases y credenciales (required/how_provided/probe)', async () => {
    const json = {
      feature: 'PROJ-1',
      arch_impact: false,
      arch_signals: [],
      fields: [], functions: [], behavior: [], tasks: [],
      contracts: [
        { id: 'C1', name: 'x', status: 'pending' },
        { id: 'C1', name: 'dup', status: 'final' },
        { id: 'C2', name: 'y', status: 'raro' },
        { name: 'z', status: 'pending' },
      ],
      edge_cases: 'no-array',
    }
    cwd = await setup(json)
    const res = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(res.valid).toBe(false)
    expect(res.errors.join(' ')).toContain('id duplicado')
    expect(res.errors.join(' ')).toContain('status inválido')
    expect(res.errors.join(' ')).toContain('pending requiere "id"')
    expect(res.errors.join(' ')).toContain('edge_cases')

    const envJson = {
      ...json,
      contracts: [],
      edge_cases: [],
      environment: {
        services: [],
        credentials: [
          { name: 'TOKEN', required: 'yes', how_provided: '', probe: 'echo 1\necho 2' },
        ],
        permissions: [], fixtures: [], resources: [],
      },
    }
    await writeFile(join(cwd, 'progress', 'PROJ-1', 'discovery.json'), JSON.stringify(envJson))
    const envRes = await validateDiscovery('PROJ-1', ticket, false, cwd)
    expect(envRes.errors.join(' ')).toContain('required debe ser booleano')
    expect(envRes.errors.join(' ')).toContain('how_provided')
    expect(envRes.errors.join(' ')).toContain('probe debe ser un comando de una sola línea')
  })

  test('las instrucciones de current.md incluyen todas las claves machine', () => {
    const { instructions } = buildDiscoveryInstructions(ticket, false)
    for (const key of REQUIRED_DISCOVERY_MACHINE_KEYS) {
      expect(instructions).toContain(`"${key}"`)
    }
    expect(instructions).toContain('"id": "B1"')
  })
})
