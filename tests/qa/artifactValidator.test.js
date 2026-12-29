import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { validateSpecs, validateQaMatrix, validateArchitectureDoc, lessonEvidenceIssues } from '../../src/qa/artifactValidator.js'

const validSpecs = {
  requirements: '# Requirements\n\n## R1 — Criterios\n\n- R1.1: THE SYSTEM SHALL crear un endpoint.\n',
  design: '# Design\n\n- `src/foo.js` (crear)\n',
  tasks: '# Tasks\n\n- [ ] T1: Crear `src/foo.js` (traza: R1)\n',
}

describe('validateSpecs', () => {
  test('acepta specs con R{n}, archivos y traza', () => {
    expect(validateSpecs(validSpecs)).toEqual([])
  })

  test('acepta formatos de requisito con paréntesis, corchete o guion', () => {
    for (const line of [
      '- R4.16: THE SYSTEM SHALL crear.',
      '- R4.16 (temporal): THE SYSTEM SHALL crear.',
      '- R4.16 [temporal]: THE SYSTEM SHALL crear.',
      '- R4.16 - temporal: THE SYSTEM SHALL crear.',
    ]) {
      const requirements = `# Requirements\n\n## R4 — Criterios\n\n${line}\n`
      const tasks = '# Tasks\n\n- [ ] T1: Crear `src/foo.js` (traza: R4.16)\n'
      expect(validateSpecs({ ...validSpecs, requirements, tasks })).toEqual([])
    }
  })

  test('acepta requisitos sin encabezado R{n} si las líneas son válidas', () => {
    const requirements = '# Requirements\n\n- R4.16 (temporal): THE SYSTEM SHALL crear.\n'
    const tasks = '# Tasks\n\n- [ ] T1: Crear `src/foo.js` (traza: R4.16)\n'
    expect(validateSpecs({ ...validSpecs, requirements, tasks })).toEqual([])
  })

  test('diagnostica formato inválido con línea y patrón, no como inexistente', () => {
    const errors = validateSpecs({
      ...validSpecs,
      requirements: '# Requirements\n\n## R4 — Criterios\n\n- R4.16 temporal sin dos puntos\n',
      tasks: '# Tasks\n\n- [ ] T1: Crear `src/foo.js`\n',
    })
    const text = errors.join(' ')
    expect(text).toContain('formato de requisito inválido')
    expect(text).toContain('requirements.md:5')
    expect(text).toContain('- R4.16')
    expect(text).not.toContain('inexistente')
  })

  test('rechaza requirements sin requisitos reales', () => {
    const errors = validateSpecs({
      ...validSpecs,
      requirements: '# Requirements\n\n## R1\n\n- Open question: falta todo.\n',
    })
    expect(errors.join(' ')).toContain('requisitos reales')
  })

  test('Q16: una open question [generated] bloquea (esqueleto no aprobable)', () => {
    const generatedReq = '# Requirements\n\n## R1\n\n- R1.1: THE SYSTEM SHALL crear.\n- Open question: discovery.json no trae fields. [generated]\n'
    expect(validateSpecs({ ...validSpecs, requirements: generatedReq }).join(' ')).toContain('Open questions sin resolver')

    const generatedDesign = '# Design\n\n- `src/foo.js` (crear)\n\n### Contratos declarados\n\n- Open question: el contrato X no declara request/response/error. [generated]\n'
    expect(validateSpecs({ ...validSpecs, design: generatedDesign }).join(' ')).toContain('Open questions sin resolver')
  })

  test('enforceMeasurable:false mantiene legibles specs cerrados', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: responde en menos de 2s\n'
    const tasks = '# Tasks\n\n- [ ] T1: Optimizar (traza: R1.1)\n'
    expect(validateSpecs({ requirements, design: validSpecs.design, tasks }).join(' '))
      .toContain('medible')
    expect(validateSpecs({ requirements, design: validSpecs.design, tasks, enforceMeasurable: false }))
      .toEqual([])
  })

  test('rechaza design con "no tocar"', () => {
    const errors = validateSpecs({
      ...validSpecs,
      design: '# Design\n\n- `docs/architecture.md` (no tocar)\n',
    })
    expect(errors.join(' ')).toContain('no tocar')
    expect(errors.join(' ')).toContain('Omite esos archivos')
  })

  test('routing: tasks no van en requirements/design; R no va en tasks', () => {
    expect(validateSpecs({
      ...validSpecs,
      requirements: '# Requirements\n\n- R1.1: THE SYSTEM SHALL crear.\n- [ ] T1: Crear `src/foo.js`\n',
    }).join(' ')).toContain('tasks de implementación')

    expect(validateSpecs({
      ...validSpecs,
      design: '# Design\n\n- [ ] T1: Crear `src/foo.js`\n',
    }).join(' ')).toContain('tasks de implementación')

    expect(validateSpecs({
      ...validSpecs,
      tasks: '# Tasks\n\n- R1.1: THE SYSTEM SHALL crear.\n',
    }).join(' ')).toContain('definiciones de requisitos')
  })

  test('routing: architecture no contiene tasks de ticket', () => {
    expect(validateArchitectureDoc('# Architecture\n\n- [ ] T1: Crear `src/foo.js`\n').join(' '))
      .toContain('architecture.md: contiene tasks de ticket')
    expect(validateArchitectureDoc('# Architecture\n\n## Mapa de código\n')).toEqual([])
  })

  test('rechaza tasks sin traza R{n}', () => {
    const errors = validateSpecs({
      ...validSpecs,
      tasks: '# Tasks\n\n- [ ] T1: Crear `src/foo.js`\n',
    })
    expect(errors.join(' ')).toContain('traza R{n}')
  })

  test('acepta complejidad, trazas múltiples y tasks completadas', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: THE SYSTEM SHALL crear.\n\n## R3\n\n- R3.1: THE SYSTEM SHALL cubrir.\n'
    for (const task of [
      '- [ ] T1 (M): Crear `src/foo.js` (traza: R1.1)',
      '- [ ] T1: Crear `src/foo.js` (traza: R1.1, R3.1)',
      '- [ ] T1: Crear `src/foo.js` (traza: R1.1; cubre: R3.1)',
      '- [x] T1: Crear `src/foo.js` (traza: R1.1)',
    ]) {
      expect(validateSpecs({ ...validSpecs, requirements, tasks: `# Tasks\n\n${task}\n` })).toEqual([])
    }
  })

  test('rechaza traza a un requisito inexistente', () => {
    const errors = validateSpecs({
      ...validSpecs,
      requirements: '# Requirements\n\n## R1\n\n- R1.1: THE SYSTEM SHALL crear.\n',
      tasks: '# Tasks\n\n- [ ] T1: Crear `src/foo.js` (traza: R9.9)\n',
    })
    expect(errors.join(' ')).toContain('inexistente')
  })

  test('rechaza design/tasks que solo tienen open questions', () => {
    const errors = validateSpecs({
      ...validSpecs,
      design: '# Design\n\n- Open question: sin archivos.\n',
      tasks: '# Tasks\n\n- [ ] T1: Open question: sin tasks. (traza: open question)\n',
    })
    expect(errors.join(' ')).toContain('design.md')
    expect(errors.join(' ')).toContain('open question')
  })

  test('A-22: rechaza tasks de implementación en un ticket read-only/spike (metadata explícita)', () => {
    const errors = validateSpecs({
      requirements: '# Requirements\n\n## R1\n\n- R1.1: Spike read-only: no se modifica `src/`.\n',
      design: '# Design\n\n- Spike read-only; no se modifica `src/`.\n',
      tasks: '# Tasks\n\n- [ ] T1: Crear `src/foo.js` (traza: R1.1)\n',
      readOnly: true,
    })
    expect(errors.join(' ')).toContain('read-only/spike')
  })

  test('A-22: un spike sí puede crear documentación', () => {
    const errors = validateSpecs({
      requirements: '# Requirements\n\n## R1\n\n- R1.1: Spike read-only; documenta hallazgos.\n',
      design: '# Design\n\n- Spike read-only; salida en `docs/spike.md`.\n',
      tasks: '# Tasks\n\n- [ ] T1: Crear `docs/spike.md` con hallazgos (traza: R1.1)\n',
      readOnly: true,
    })
    expect(errors.join(' ')).not.toContain('read-only/spike')
  })

  test('CLI-1: "MCP read-only" en design.md no activa modo read-only/spike', () => {
    const errors = validateSpecs({
      requirements: '# Requirements\n\n## R1\n\n- R1.1: Consultar el catálogo MCP read-only y crear la integración.\n',
      design: '# Design\n\n- Integración con catálogo MCP read-only; crear `src/foo.js`.\n',
      tasks: '# Tasks\n\n- [ ] T1: Crear `src/foo.js` (traza: R1.1)\n',
      readOnly: false,
    })
    expect(errors.join(' ')).not.toContain('read-only/spike')
  })

  test('CLI-1: sin metadata read-only no se infiere modo read-only/spike del texto', () => {
    const errors = validateSpecs({
      requirements: '# Requirements\n\n## R1\n\n- R1.1: Spike read-only: no se modifica `src/`.\n',
      design: '# Design\n\n- Spike read-only; no se modifica `src/`.\n',
      tasks: '# Tasks\n\n- [ ] T1: Crear `src/foo.js` (traza: R1.1)\n',
    })
    expect(errors.join(' ')).not.toContain('read-only/spike')
  })

  test('A-22: "investigación" en un ticket normal no lo vuelve read-only', () => {
    const errors = validateSpecs({
      requirements: '# Requirements\n\n## R1\n\n- R1.1: Requiere investigación de mercado.\n',
      design: '# Design\n\n- `src/foo.js` (crear)\n',
      tasks: '# Tasks\n\n- [ ] T1: Crear `src/foo.js` (traza: R1.1)\n',
    })
    expect(errors.join(' ')).not.toContain('read-only/spike')
  })

  test('A-23: rechaza modificar un archivo inexistente sin verbo de creación', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-specs-'))
    try {
      const errors = validateSpecs({
        ...validSpecs,
        tasks: '# Tasks\n\n- [ ] T1: Modificar `src/no-existe.js` (traza: R1.1)\n',
        cwd: dir,
      })
      expect(errors.join(' ')).toContain('archivo inexistente')
      const create = validateSpecs({
        ...validSpecs,
        tasks: '# Tasks\n\n- [ ] T1: Crear `src/no-existe.js` (traza: R1.1)\n',
        cwd: dir,
      })
      expect(create.join(' ')).not.toContain('archivo inexistente')
      const remove = validateSpecs({
        ...validSpecs,
        tasks: '# Tasks\n\n- [ ] T1: Retirar `src/no-existe.js` (traza: R1.1)\n',
        cwd: dir,
      })
      expect(remove.join(' ')).not.toContain('archivo inexistente')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('A-23: una task puede modificar un archivo que otra task de la spec crea', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-specs-'))
    try {
      const errors = validateSpecs({
        ...validSpecs,
        tasks: '# Tasks\n\n- [ ] T1: Crear `src/nuevo.js` (traza: R1.1)\n- [ ] T2: Modificar `src/nuevo.js` (traza: R1.1)\n',
        cwd: dir,
      })
      expect(errors.join(' ')).not.toContain('archivo inexistente')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('validateQaMatrix', () => {
  const usableCheck = `node -e "process.exit(require('fs').existsSync('src/a.js') ? 0 : 1)"`

  test('acepta automated con check real', () => {
    expect(validateQaMatrix({
      automated_tests: [{
        name: 'AT-1',
        artifact: 'src/foo.js',
        check: 'node -e "process.exit(require(\'fs\').existsSync(\'src/foo.js\') ? 0 : 1)"',
      }],
      manual_tests: [],
    })).toEqual([])
  })

  test('H6: mutates/requires_clean exigen cleanup', () => {
    const base = {
      name: 'AT-MUT',
      artifact: 'src/a.js',
      check: `node -e "process.exit(require('fs').existsSync('src/a.js') ? 0 : 1)"`,
    }
    expect(validateQaMatrix({
      automated_tests: [{ ...base, mutates: true }],
      manual_tests: [],
    }).join(' ')).toContain('mutates/requires_clean')

    expect(validateQaMatrix({
      automated_tests: [{
        ...base,
        mutates: true,
        cleanup: 'node -e "process.exit(0)"',
      }],
      manual_tests: [],
    })).toEqual([])
  })

  test('read_only no puede convivir con mutates/requires_clean', () => {
    const base = {
      name: 'AT-RO',
      artifact: 'src/a.js',
      check: `node -e "process.exit(0)"`,
    }
    expect(validateQaMatrix({
      automated_tests: [{
        ...base,
        read_only: true,
        mutates: true,
        cleanup: 'node -e "process.exit(0)"',
      }],
      manual_tests: [],
    }).join(' ')).toContain('read_only')

    expect(validateQaMatrix({
      automated_tests: [{
        ...base,
        checks: [{ command: `node -e "process.exit(0)"`, read_only: true, mutates: true, cleanup: 'node -e "process.exit(0)"' }],
      }],
      manual_tests: [],
    }).join(' ')).toContain('read_only')
  })

  test('read_only test-level es contradictorio si hay un entry action/setup aunque no declare mutates', () => {
    const errors = validateQaMatrix({
      automated_tests: [{
        name: 'AT-MIX',
        artifact: 'src/a.js',
        read_only: true,
        checks: [
          { kind: 'action', command: 'node -e "const a=1; process.exit(0)"' },
          { kind: 'verify', command: 'node -e "const b=2; process.exit(0)"', read_only: true },
        ],
      }],
      manual_tests: [],
    }).join(' ')
    expect(errors).toContain('read_only')
    expect(errors).toContain('AT-MIX')
  })

  test('read_only test-level es válido si todos los entries son read-only', () => {
    const errors = validateQaMatrix({
      automated_tests: [{
        name: 'AT-RO-OK',
        artifact: 'src/a.js',
        read_only: true,
        checks: [{ kind: 'verify', command: 'node -e "const c=3; process.exit(0)"', read_only: true }],
      }],
      manual_tests: [],
    }).join(' ')
    expect(errors).not.toContain('read_only')
  })

  test('rechaza automated sin check', () => {
    const errors = validateQaMatrix({
      automated_tests: [{ name: 'AT-1', check: '' }],
      manual_tests: [],
    })
    expect(errors.join(' ')).toContain('no tiene check')
  })

  test('rechaza placeholders y no-ops', () => {
    for (const check of [
      'true', 'exit 0', 'echo ok', 'npm test || true',
      'TODO: implementar', 'node -e "process.exit(0)"',
      '<placeholder>', '<TODO>', '<...>', '...',
    ]) {
      const errors = validateQaMatrix({
        automated_tests: [{ name: 'AT-1', artifact: 'src/a.js', check }],
        manual_tests: [],
      })
      expect(errors.length).toBeGreaterThan(0)
    }
  })

  test('no confunde comparadores, datos de fuzz ni ramas exit(0) con placeholders', () => {
    const checks = [
      "node -e \"if('x'.indexOf('X')<0||'x'.length>=0)process.exit(0)\"",
      "node -e \"const v='...---///'; if(v.length>0)process.exit(0)\"",
      "node -e \"if(a.c===0)process.exit(0);\"",
    ]
    for (const check of checks) {
      const errors = validateQaMatrix({
        automated_tests: [{ name: 'AT-1', artifact: 'src/a.js', check }],
        manual_tests: [],
      })
      expect(errors).toEqual([])
    }
  })

  test('no confunde un check que detecta TODO/TBD con un placeholder', () => {
    const checks = [
      "node -e \"const s=require('fs').readFileSync('docs/x','utf8'); if(new RegExp('TODO|TBD').test(s)) process.exit(1)\"",
      "node -e \"if(/TODO|TBD/.test('x'))process.exit(1)\"",
    ]
    for (const check of checks) {
      const errors = validateQaMatrix({
        automated_tests: [{ name: 'AT-1', artifact: 'src/a.js', check }],
        manual_tests: [],
      })
      expect(errors).toEqual([])
    }
  })

  test('un TODO/TBD desnudo sigue siendo placeholder', () => {
    for (const check of ['TODO', 'echo TODO', 'TBD: completar']) {
      const errors = validateQaMatrix({
        automated_tests: [{ name: 'AT-1', artifact: 'src/a.js', check }],
        manual_tests: [],
      })
      expect(errors.length).toBeGreaterThan(0)
    }
  })

  test('rechaza manuales sin steps o expected', () => {
    const errors = validateQaMatrix({
      automated_tests: [],
      manual_tests: [{ name: 'MT-1', steps: '', expected: '' }],
    })
    expect(errors.join(' ')).toContain('no tiene steps')
    expect(errors.join(' ')).toContain('no tiene expected')
  })

  test('rechaza nombres duplicados entre automated y manual', () => {
    const errors = validateQaMatrix({
      automated_tests: [{ name: 'AT-1', check: usableCheck }],
      manual_tests: [{ name: 'AT-1', steps: 'haz algo', expected: 'algo' }],
    })
    expect(errors.join(' ')).toContain('duplicado')
  })

  test('exige traza y cobertura completa de requisitos cuando hay requirements', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n- R1.2: dos.\n'
    const errors = validateQaMatrix({
      automated_tests: [{
        name: 'AT-1',
        artifact: 'src/uno.ts',
        covers: ['R1.1'],
        check: usableCheck,
      }],
    }, { requirements })
    const text = errors.join(' ')
    expect(text).toContain('R1.2')
    expect(text).toContain('requisitos sin test')
  })

  test('matriz vacía conserva el camino de exención humana', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    expect(validateQaMatrix({
      automated_tests: [],
      manual_tests: [],
    }, { requirements })).toEqual([])
  })

  test('rechaza test sin traza aunque la matriz cubra otro requisito', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    const errors = validateQaMatrix({
      automated_tests: [
        { name: 'AT-1', artifact: 'src/a.ts', covers: ['R1.1'], check: usableCheck },
        { name: 'AT-2', artifact: 'src/b.ts', check: usableCheck },
      ],
    }, { requirements })
    expect(errors.join(' ')).toContain('"AT-2" es automated y no declara "covers"')
  })

  test('exige artifact y covers explícitos en tests automatizados', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    const errors = validateQaMatrix({
      automated_tests: [{
        name: 'AT-TEXT-ONLY',
        description: 'cubre R1.1',
        check: usableCheck,
      }],
    }, { requirements })
    const text = errors.join(' ')
    expect(text).toContain('no declara "artifact"')
    expect(text).toContain('no declara "covers"')
  })

  test('global: true permite un check transversal sin artifact', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    const errors = validateQaMatrix({
      automated_tests: [{
        name: 'AT-GLOBAL',
        global: true,
        covers: ['R1.1'],
        check: usableCheck,
      }],
      manual_tests: [],
    }, { requirements })
    expect(errors).toEqual([])
  })

  test('cap 3 automatizados por artefacto y permite varios checks en un test', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    const test = (name) => ({
      name, artifact: 'src/a.ts', covers: ['R1.1'],
      check: usableCheck,
    })
    const tooMany = validateQaMatrix({
      automated_tests: [test('AT-1'), test('AT-2'), test('AT-3'), test('AT-4')],
    }, { requirements })
    expect(tooMany.join(' ')).toContain('máximo 3')

    const consolidated = validateQaMatrix({
      automated_tests: [{
        name: 'AT-ALL', artifact: 'src/a.ts', covers: ['R1.1'],
        checks: [usableCheck, `node -e "process.exit(require('fs').existsSync('src/a.ts') ? 0 : 1)"`],
      }],
    }, { requirements })
    expect(consolidated).toEqual([])
  })

  test('rechaza en Gate 1 un check SQL inválido antes de ejecutarlo', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    const errors = validateQaMatrix({
      automated_tests: [{
        name: 'AT-SQL',
        artifact: 'src/a.ts',
        covers: ['R1.1'],
        check: 'psql -c "select * from t where id = undefined"',
      }],
      manual_tests: [],
    }, { requirements })
    const text = errors.join(' ')
    expect(text).toContain('check inválido')
    expect(text).toContain('undefined')
  })

  test('rechaza una precondición con sintaxis inválida', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    const errors = validateQaMatrix({
      automated_tests: [{
        name: 'AT-PRE',
        artifact: 'src/a.ts',
        covers: ['R1.1'],
        precondition: 'node -e "function ("',
        check: 'node -e "process.exit(0)"',
      }],
      manual_tests: [],
    }, { requirements })
    expect(errors.join(' ')).toContain('precondición inválida')
  })

  test('exige timeout para live/mutating cuando la pol?tica lo pide', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    const matrix = {
      automated_tests: [{
        name: 'AT-LIVE',
        artifact: 'src/a.ts',
        covers: ['R1.1'],
        type: 'live-api',
        check: 'curl -sf http://localhost:3000/health',
      }],
      manual_tests: [],
    }
    const missing = validateQaMatrix(matrix, {
      requirements,
      execution: { require_timeout_for_live: true, timeouts: {} },
    })
    expect(missing.join(' ')).toContain('no declara timeout_ms')

    const withTimeout = {
      automated_tests: [{ ...matrix.automated_tests[0], timeout_ms: 300000 }],
      manual_tests: [],
    }
    const ok = validateQaMatrix(withTimeout, {
      requirements,
      execution: { require_timeout_for_live: true, timeouts: {} },
    })
    expect(ok.join(' ')).not.toContain('no declara timeout_ms')
  })

  test('strict exige result/result_kind y verify para mutantes', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    const base = {
      name: 'AT-INSTALL', artifact: 'install', covers: ['R1.1'], basis: 'requirement',
      type: 'live-api',
      description: 'd', steps: 's', expected: 'e',
      checks: [{
        command: 'node -e "console.log(\'metadata\')"',
        kind: 'action', mutates: true,
        cleanup: 'node -e "console.log(\'cleanup\')"',
      }],
    }
    const missing = validateQaMatrix({ automated_tests: [base], manual_tests: [] }, {
      requirements, contractMode: 'strict',
    })
    expect(missing.join(' ')).toContain('no declara "result"')

    const ok = validateQaMatrix({
      automated_tests: [{
        ...base,
        result: 'El metadata queda instalado y visible',
        result_kind: 'state',
        checks: [
          ...base.checks,
          { command: 'node -e "console.log(\'metadata\')"', kind: 'verify', read_only: true },
        ],
      }],
      manual_tests: [],
    }, { requirements, contractMode: 'strict' })
    expect(ok).toEqual([])
  })

  test('strict exige threshold en security/coverage', () => {
    const requirements = '# Requirements\n\n## R1\n\n- R1.1: uno.\n'
    const errors = validateQaMatrix({
      automated_tests: [{
        name: 'AT-SEC', artifact: 'security', covers: ['R1.1'], basis: 'requirement',
        type: 'live-api',
        description: 'd', steps: 's', expected: 'e',
        result: 'No hay hallazgos críticos', result_kind: 'security',
        checks: [{ command: 'node -e "console.log(\'audit\')"', kind: 'verify', read_only: true }],
      }],
      manual_tests: [],
    }, { requirements, contractMode: 'strict' })
    expect(errors.join(' ')).toContain('result_threshold')
  })
})

describe('P-3 lessons[].evidence', () => {
  test('mensaje de error nombra el tipo esperado (array) y el campo', () => {
    const errors = lessonEvidenceIssues({
      lessons: [{ statement: 'x', evidence: 'docs/lecciones.md' }],
    })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('Expected array, received string')
    expect(errors[0]).toContain('lessons[].evidence')
  })

  test('validateQaMatrix rechaza evidence string y acepta string[]', () => {
    const bad = validateQaMatrix({
      automated_tests: [{ name: 'AT-1', artifact: 'src/a.js', check: 'node -e "process.exit(0)"' }],
      manual_tests: [],
      lessons: [{ statement: 'x', evidence: 'no-es-array' }],
    })
    expect(bad.join(' ')).toContain('Expected array, received string (lessons[].evidence)')

    const ok = validateQaMatrix({
      automated_tests: [{
        name: 'AT-1', artifact: 'src/a.js',
        check: 'node -e "process.exit(require(\'fs\').existsSync(\'src/a.js\') ? 0 : 1)"',
      }],
      manual_tests: [],
      lessons: [{ statement: 'x', evidence: ['docs/lecciones.md'] }],
    })
    expect(ok).toEqual([])
  })
})
