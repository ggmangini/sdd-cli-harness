import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { generateSpecs, sectionBody, safeMarkdownExcerpt } from '../../src/specs/generator.js'
import { validateSpecs, validateQaMatrix } from '../../src/qa/artifactValidator.js'

const discoveryMd = `# Discovery: PROJ-1

## 8. Edge cases
- vacío
- otro
`

const discoveryJson = {
  feature: 'PROJ-1',
  arch_signals: [],
  fields: [{ name: 'email', type: 'string' }],
  functions: [{ name: 'doThing', signature: 'doThing(input): Result' }],
  contracts: ['POST /things returns 201'],
  behavior: ['Si falta email, responde 400'],
  tasks: [{
    title: 'Crear endpoint',
    files: ['src/foo/bar.js'],
    requirements: ['R1'],
  }],
}

describe('generador de specs', () => {
  test('sectionBody devuelve el cuerpo de Edge cases, no el header', () => {
    const body = sectionBody(discoveryMd, '.*\\b(?:edge|error|borde)s?\\b.*')
    expect(body).toContain('- vacío')
    expect(body).toContain('- otro')
    expect(body).not.toBe('Edge')
  })

  test('usa discovery.json para requirements/design/tasks', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson,
    })

    expect(specs.requirements).toContain('R1.1')
    expect(specs.requirements).toContain('Campo: email (string)')
    expect(specs.requirements).toContain('Función: doThing(input): Result')
    expect(specs.requirements).toContain('Contrato: POST /things returns 201')
    expect(specs.requirements).toContain('R3.1: Si falta email')

    expect(specs.design).toContain('`src/foo/bar.js`')
    expect(specs.design).toContain('doThing(input): Result')
    expect(specs.design).toContain('- vacío')

    expect(specs.tasks).toContain('Crear endpoint')
    expect(specs.tasks).toContain('`src/foo/bar.js`')
    expect(specs.tasks).toContain('traza: R1')
  })

  test('behavior[] estructurado se convierte en R3 real y las tasks trazan a su ID', () => {
    const structured = {
      ...discoveryJson,
      behavior: [{
        id: 'B1',
        statement: 'Si falta email, responde 400',
        requirements: ['R1.1'],
        verification: 'check HTTP 400',
      }],
      tasks: [{
        title: 'Crear endpoint',
        files: ['src/foo/bar.js'],
        requirements: ['B1'],
      }],
    }
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson: structured,
    })
    expect(specs.requirements).toContain('R3.1: Si falta email, responde 400 (behavior B1)')
    expect(specs.tasks).toContain('traza: R3.1')
    expect(validateSpecs(specs)).toEqual([])
  })

  test('lifecycle: solo behavior active genera R3; diferidos/condicionales/no aplica van aparte y no exigen covers', () => {
    const structured = {
      ...discoveryJson,
      descriptionText: undefined,
      behavior: [
        { id: 'B1', statement: 'Si falta email, responde 400', status: 'active' },
        { id: 'B5', statement: 'La relación existe en menos de 2s', status: 'deferred', reason: 'objeto aún no existe' },
        { id: 'B6', statement: 'Transición disponible', status: 'conditional', reason: 'depende de DA-020', applies_when: 'cuando exista el objeto' },
        { id: 'B8', statement: 'Mapa documental actualizado', status: 'out_of_scope', reason: 'inferido por convención, no pedido' },
      ],
      tasks: [
        { title: 'Crear endpoint', files: ['src/foo/bar.js'], requirements: ['B1'] },
        { title: 'Validar relación diferida', files: ['src/foo/bar.js'], requirements: ['B5'] },
        { title: 'Validar transición condicional', files: ['src/foo/bar.js'], requirements: ['B6', 'B8'] },
      ],
    }
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson: structured,
    })
    expect(specs.requirements).toContain('R3.1: Si falta email, responde 400 (behavior B1)')
    expect(specs.requirements).not.toContain('R3.2')
    expect(specs.requirements).not.toContain('R3.3')
    expect(specs.requirements).toContain('## Requisitos no activos')
    expect(specs.requirements).toContain('B5 [deferred]')
    expect(specs.requirements).toContain('B6 [conditional]')
    expect(specs.requirements).toContain('B8 [no aplica]')
    expect(specs.requirements).toContain('aplica cuando: cuando exista el objeto')
    expect(specs.tasks).toContain('traza: R3.1')
    expect(specs.tasks).toContain('## Tareas no activas (no implementar)')
    expect(specs.tasks).toContain('No activa (deferred B5)')
    expect(specs.tasks).not.toMatch(/- \[ \] T\d+: Validar relación diferida/)
    expect(specs.tasks).not.toContain('traza: deferred')
    expect(validateSpecs(specs)).toEqual([])

    const matrixErrors = validateQaMatrix({
      automated_tests: [{
        name: 'AT-1', artifact: 'src/foo/bar.js', covers: ['R1.1', 'R3.1'], basis: 'requirement',
        type: 'live-api', result: 'respuesta 400 observable', result_kind: 'response',
        checks: [{ kind: 'verify', command: 'node -e "process.exit(require(\'fs\').existsSync(\'src/foo/bar.js\') ? 0 : 1)"', read_only: true }],
      }],
      manual_tests: [],
    }, { requirements: specs.requirements, postImplMatrix: true })
    expect(matrixErrors).toEqual([])
  })

  test('tasks con owner: solo programador entra al checklist; otros owners van a handoff', () => {
    const structured = {
      ...discoveryJson,
      behavior: [{ id: 'B1', statement: 'Si falta email, responde 400', status: 'active' }],
      tasks: [
        { title: 'Implementar endpoint', files: ['src/foo/bar.js'], requirements: ['B1'] },
        { title: 'Validar matriz QA', owner: 'qa', files: ['progress/PROJ-1/qa_matrix.json'], requirements: ['B1'] },
        { title: 'Actualizar runbook', owner: 'leader', files: ['docs/runbook.md'], requirements: ['R1'] },
        { title: 'Ajustar despliegue', owner: 'arquitecto', files: ['docs/architecture.md'], requirements: ['R1'] },
      ],
    }
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson: structured,
    })
    expect(specs.tasks).toContain('- [ ] T1: Implementar endpoint')
    expect(specs.tasks).not.toMatch(/- \[ \] T\d+: Validar matriz QA/)
    expect(specs.tasks).toContain('## Tareas de otros owners (handoff — no implementar)')
    expect(specs.tasks).toContain('[owner: qa] Validar matriz QA')
    expect(specs.tasks).toContain('[owner: leader] Actualizar runbook')
    expect(specs.tasks).toContain('[owner: arquitecto] Ajustar despliegue')
    expect(validateSpecs(specs)).toEqual([])
  })

  test('safeMarkdownExcerpt no deja comentarios HTML abiertos ni fences sin cerrar (CLI-03)', () => {
    const withComment = `# Diff\n\n<!-- harness:core-review\n{"candidates": []}\n-->\n\n## Rationale\nmotivo`
    const short = safeMarkdownExcerpt(withComment, 4000)
    expect(short).not.toContain('<!--')
    expect(short).not.toContain('harness:core-review')
    expect(short).toContain('## Rationale')

    const fence = '```js\n' + 'x'.repeat(120) + '\n```\n' + 'y'.repeat(200)
    const cut = safeMarkdownExcerpt(fence, 60)
    const fences = cut.split('\n').filter(line => /^\s*```/.test(line)).length
    expect(fences % 2).toBe(0)
    expect(cut).toContain('extracto truncado')
  })

  test('el generador emite specs que cumplen el contrato de Gate 1', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson,
    })
    expect(validateSpecs(specs)).toEqual([])
  })

  test('behavior medible sin source/measured_at queda como open question', () => {
    const structured = {
      ...discoveryJson,
      behavior: [{
        id: 'B1',
        statement: 'La búsqueda responde en menos de 2s',
      }],
      tasks: [{ title: 'Optimizar', files: ['src/search.js'], requirements: ['B1'] }],
    }
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL buscar.',
      discoveryMd,
      discoveryJson: structured,
    })
    expect(specs.requirements).toContain('Open question')
    expect(specs.requirements).not.toContain('R3.1: La búsqueda')
    expect(specs.tasks).toContain('traza: open question')
    // Q16: una open question [generated] NO es aprobable; el humano debe
    // completar el contrato/medición antes de Gate 1.
    expect(validateSpecs(specs).join(' ')).toMatch(/Open questions sin resolver/i)
  })

  test('behavior medible con source/measured_at emite metadata y pasa Gate 1', () => {
    const structured = {
      ...discoveryJson,
      behavior: [{
        id: 'B1',
        statement: 'La búsqueda responde en menos de 2s',
        source: 'docs/performance.md',
        measured_at: '2026-11-06',
      }],
      tasks: [{ title: 'Optimizar', files: ['src/search.js'], requirements: ['B1'] }],
    }
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL buscar.',
      discoveryMd,
      discoveryJson: structured,
    })
    expect(specs.requirements).toContain('R3.1: La búsqueda responde en menos de 2s')
    expect(specs.requirements).toContain('source: docs/performance.md')
    expect(specs.requirements).toContain('measured_at: 2026-11-06')
    expect(validateSpecs(specs)).toEqual([])
  })

  test('el contrato estructurado incluye invariantes en requirements', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson: {
        ...discoveryJson,
        contracts: [{
          name: 'POST /things',
          request: '{email}',
          response: '201',
          errors: '400 si falta email',
          invariants: ['email único', 'no exponer token'],
        }],
      },
    })
    expect(specs.requirements).toContain('Contrato: POST /things')
    expect(specs.requirements).toContain('email único; no exponer token')
  })

  test('una decisión citada con fuente inválida abre open question, no se aplica en silencio', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson: {
        ...discoveryJson,
        decisions: [{
          id: 'DA-9',
          source: 'docs/architecture.md#DA-9',
          relationship: 'applies',
        }],
      },
      architectureText: '## DA-1\n',
    })
    expect(specs.requirements).toContain('Decisiones citadas no verificables')
    expect(specs.requirements).toContain('decisión DA-9 no aplicable')
    expect(specs.requirements).not.toContain('## Decisiones aplicables')
  })

  test('si el arch_diff ya se aplicó, no vuelca arch_signals como R2', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson: { ...discoveryJson, arch_signals: ['no existe mecanismo NATIVO'] },
      archSignalsApplied: true,
    })
    expect(specs.requirements).not.toContain('no existe mecanismo NATIVO')
    expect(specs.requirements).not.toContain('R2.')
  })

  test('sin discovery estructurado no inventa archivos ni tasks', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'Sin EARS',
      discoveryMd,
      discoveryJson: { feature: 'PROJ-1', arch_signals: [] },
    })

    expect(specs.requirements).toContain('Open question')
    expect(specs.design).toContain('Open question')
    expect(specs.design).not.toContain('src/foo')
    expect(specs.tasks).toContain('Open question')
    expect(specs.tasks).not.toContain('DoR')
  })

  test('D-4: una task no emite una traza R que no existe', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson: {
        ...discoveryJson,
        tasks: [{ title: 'Crear endpoint', files: ['src/foo.js'], requirements: ['R2', 'R4'] }],
      },
    })

    expect(specs.tasks).not.toContain('traza: R2')
    expect(specs.tasks).not.toContain('traza: R4')
    expect(specs.tasks).toContain('traza: open question')
    expect(validateSpecs(specs)).toEqual([])
  })

  test('O-2: un behavior que repite un AC del ticket no duplica R3', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd,
      discoveryJson: {
        ...discoveryJson,
        behavior: [{ id: 'B1', statement: 'crear un endpoint' }],
        tasks: [{ title: 'Crear endpoint', files: ['src/foo.js'], requirements: ['B1'] }],
      },
    })

    expect(specs.requirements).toContain('R1.1')
    expect(specs.requirements).not.toContain('R3.1')
    expect(specs.tasks).toContain('traza: R1.1')
    expect(validateSpecs(specs)).toEqual([])
  })

  test('los specs generados no contienen mojibake', () => {
    const specs = generateSpecs({
      ticketId: 'P-1',
      summary: 'x',
      descriptionText: 'THE SYSTEM SHALL x',
      discoveryMd: '# Discovery\n',
      discoveryJson: { feature: 'P-1' },
    })
    const text = [specs.requirements, specs.design, specs.tasks].join('\n')
    expect(text).not.toMatch(/[a-z\u00e1\u00e9\u00ed\u00f3\u00fa\u00f1]\?[a-z\u00e1\u00e9\u00ed\u00f3\u00fa\u00f1]/i)
  })

  test('discovery de 5 secciones sin Edge cases no emite Open question bloqueante (CLI-34-02)', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd: `# Discovery: PROJ-1

## files impacted
- src/foo/bar.js

## functions impacted
- doThing

## tests impacted
- AT-1

## graphify context
- ok

## arch impact
- no
`,
      discoveryJson,
    })
    expect(specs.design).not.toContain('no documenta edge cases')
    expect(specs.design).toContain('Sin edge cases documentados')
    expect(validateSpecs(specs)).toEqual([])
  })

  test('discovery.edge_cases estructurado se renderiza sin Open question', () => {
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL crear un endpoint.',
      discoveryMd: '# Discovery: PROJ-1\n',
      discoveryJson: {
        ...discoveryJson,
        edge_cases: [{ condition: 'email ausente', expected: 'responde 400' }],
      },
    })
    expect(specs.design).toContain('email ausente → responde 400')
    expect(specs.design).not.toContain('Open question')
  })

  test('contrato pending requiere resolución arquitectónica y no se congela (CLI-34-03)', () => {
    const pendingJson = {
      ...discoveryJson,
      contracts: [{
        id: 'C1',
        name: 'Conversión',
        status: 'pending',
        description: 'Vehículo pendiente de decisión de arquitectura: Workflow UI o Logic Function.',
      }],
    }
    expect(() => generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL convertir.',
      discoveryMd: '# Discovery: PROJ-1\n',
      discoveryJson: pendingJson,
    })).toThrow(/Contratos pendientes/)

    const archDiffText = `
<!-- harness:arch-resolutions
{ "contracts": [{
  "id": "C1", "status": "final",
  "description": "Al pasar Lead a CONVERTIDO se crea una Opportunity vinculada.",
  "decision_ref": "DA-026", "evidence": ["arch_diff"]
}] }
-->
`
    const specs = generateSpecs({
      ticketId: 'PROJ-1',
      summary: 'Demo',
      descriptionText: 'THE SYSTEM SHALL convertir.',
      discoveryMd: '# Discovery: PROJ-1\n',
      discoveryJson: pendingJson,
      archDiffText,
    })
    expect(specs.requirements).toContain('Al pasar Lead a CONVERTIDO se crea una Opportunity vinculada.')
    expect(specs.requirements).not.toContain('Vehículo pendiente')
    expect(specs.design).not.toContain('Vehículo pendiente')
    expect(validateSpecs(specs)).toEqual([])
  })

  test('prefija Crear <path> cuando la task apunta a un archivo nuevo', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'harness-spec-new-'))
    try {
      const specs = generateSpecs({
        ticketId: 'P-1',
        summary: 'x',
        descriptionText: 'THE SYSTEM SHALL x',
        discoveryMd,
        discoveryJson: {
          ...discoveryJson,
          tasks: [{ title: 'Registrar campo', files: ['src/new/file.js'], requirements: ['R1'] }],
        },
        cwd,
      })
      expect(specs.tasks).toContain('Crear src/new/file.js')
      expect(validateSpecs({ ...specs, cwd })).toEqual([])
    } finally { rmSync(cwd, { recursive: true, force: true }) }
  })

  test('emite ## Reuse plan cuando discovery declara reuse', () => {
    const specs = generateSpecs({
      ticketId: 'P-1',
      summary: 'x',
      descriptionText: 'THE SYSTEM SHALL x',
      discoveryMd,
      discoveryJson: {
        ...discoveryJson,
        reuse: [{
          capability: 'currency',
          mode: 'reference',
          existing: [{ path: 'src/currency.ts', symbol: 'resolveCurrency' }],
          impacts: { call_sites: ['src/a.ts'], tests: ['AT-1'] },
        }],
      },
    })
    expect(specs.design).toContain('## Reuse plan')
    expect(specs.design).toContain('src/currency.ts#resolveCurrency')
  })
})
