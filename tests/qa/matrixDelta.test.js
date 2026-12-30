import { matrixTestHashes, matrixCriteriaHash, matrixDelta, formatMatrixDelta, approvalIntegrityIssues } from '../../src/qa/matrixDelta.js'

const base = {
  automated_tests: [
    { name: 'AT-1', artifact: 'src/a.js', check: 'node -e "process.exit(0)"' },
    { name: 'AT-2', artifact: 'src/b.js', check: 'node -e "process.exit(0)"' },
  ],
  manual_tests: [{ name: 'MT-1', artifact: 'UI' }],
}

describe('matrix delta', () => {
  test('detecta agregados, retirados y modificados', () => {
    const previous = matrixTestHashes(base)
    const next = {
      automated_tests: [
        { ...base.automated_tests[0], check: 'node -e "process.exit(1)"' },
        { name: 'AT-3', artifact: 'src/c.js', check: 'node -e "process.exit(0)"' },
      ],
      manual_tests: [],
    }
    const delta = matrixDelta(previous, next)
    expect(delta.added).toContain('automated:AT-3')
    expect(delta.removed).toEqual(expect.arrayContaining(['automated:AT-2', 'manual:MT-1']))
    expect(delta.changed).toContain('automated:AT-1')
    expect(formatMatrixDelta(delta)).toContain('nuevo')
  })

  test('sin cambios no reporta delta', () => {
    expect(matrixDelta(matrixTestHashes(base), base)).toMatchObject({
      added: [], removed: [], changed: [],
    })
  })

  test('integridad: detecta test sin aprobar, modificado o retirado', () => {
    const approval = { tests: matrixTestHashes(base) }
    expect(approvalIntegrityIssues(approval, base)).toEqual([])

    const changed = {
      automated_tests: [base.automated_tests[0]],
      manual_tests: [],
    }
    const issues = approvalIntegrityIssues(approval, changed)
    expect(issues.join(' ')).toMatch(/retirado sin confirmar: automated:AT-2/)
    expect(issues.join(' ')).toMatch(/retirado sin confirmar: manual:MT-1/)

    expect(approvalIntegrityIssues(approval, {
      ...base,
      automated_tests: [
        { ...base.automated_tests[0], check: 'node -e "process.exit(1)"' },
        base.automated_tests[1],
        { name: 'AT-3', artifact: 'src/c.js', check: 'node -e "process.exit(0)"' },
      ],
    }).join(' ')).toMatch(/modificado sin aprobación: automated:AT-1.*sin aprobación: automated:AT-3/)

    // Aprobación legacy sin hashes por test: no se inventa un veredicto.
    expect(approvalIntegrityIssues({ hash: 'x' }, base)).toEqual([])
  })

  test('CLI-4: description es anotación (no cambia criterios); expected/covers sí son criterios', () => {
    const m = {
      automated_tests: [{
        name: 'AT-1', artifact: 'src/a.js', description: 'nota vieja',
        expected: 'el registro queda persistido', result: 'ok', result_kind: 'state',
        covers: ['R1.1'], check: 'node -e "0"',
      }],
      manual_tests: [],
    }
    const same = {
      ...m,
      automated_tests: [{ ...m.automated_tests[0], description: 'nota nueva' }],
    }
    expect(matrixCriteriaHash(same)).toBe(matrixCriteriaHash(m))
    expect(matrixTestHashes(same)).toEqual(matrixTestHashes(m))

    const criteriaChanged = {
      ...m,
      automated_tests: [{ ...m.automated_tests[0], expected: 'otro resultado' }],
    }
    expect(matrixCriteriaHash(criteriaChanged)).not.toBe(matrixCriteriaHash(m))
  })
})
