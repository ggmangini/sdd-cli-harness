import { parseResult } from '../../src/qa/parsers/index.js'

describe('parsers de resultados (M19.3)', () => {
  test('junit: passed/failed/not_run + file + duration + failure', () => {
    const xml = `<testsuite>
      <testcase name="a" file="a.test.js" time="0.123"/>
      <testcase name="b" classname="b.test.js"><failure>boom</failure></testcase>
      <testcase name="c"><skipped/></testcase>
    </testsuite>`
    const tests = parseResult('junit', xml)
    const byName = Object.fromEntries(tests.map(t => [t.name, t]))
    expect(byName.a).toMatchObject({ status: 'passed', file: 'a.test.js', duration_ms: 123 })
    expect(byName.b).toMatchObject({ status: 'failed', failure: 'boom' })
    expect(byName.c.status).toBe('not_run')
  })

  test('json: tests + testResults.assertionResults', () => {
    const direct = parseResult('json', JSON.stringify({ tests: [{ name: 'a', status: 'passed', duration_ms: 100 }] }))
    expect(direct[0]).toMatchObject({ name: 'a', status: 'passed', duration_ms: 100 })
    const jest = parseResult('json', JSON.stringify({
      testResults: [{ name: 'f.test.js', assertionResults: [{ title: 'b', status: 'failed', failureMessages: ['x'] }] }],
    }))
    expect(jest[0]).toMatchObject({ name: 'b', status: 'failed', file: 'f.test.js' })
  })

  test('go-json: JSON Lines con Action/Test/Elapsed', () => {
    const lines = [
      '{"Action":"run","Test":"TestA"}',
      '{"Action":"pass","Test":"TestA","Elapsed":0.01}',
      '{"Action":"fail","Test":"TestB","Elapsed":0.02}',
      'not json',
    ].join('\n')
    const tests = parseResult('go-json', lines)
    const byName = Object.fromEntries(tests.map(t => [t.name, t]))
    expect(byName.TestA).toMatchObject({ status: 'passed', duration_ms: 10 })
    expect(byName.TestB).toMatchObject({ status: 'failed', duration_ms: 20 })
  })

  test('trx: UnitTestResult outcome/duration', () => {
    const trx = `<TestRun><Results>
      <UnitTestResult testName="A" outcome="Passed" duration="00:00:00.1230000"/>
      <UnitTestResult testName="B" outcome="Failed" duration="00:00:01.0000000"/>
      <UnitTestResult testName="C" outcome="NotExecuted" duration="00:00:00.0000000"/>
    </Results></TestRun>`
    const tests = parseResult('trx', trx)
    const byName = Object.fromEntries(tests.map(t => [t.name, t]))
    expect(byName.A).toMatchObject({ status: 'passed', duration_ms: 123 })
    expect(byName.B).toMatchObject({ status: 'failed', duration_ms: 1000 })
    expect(byName.C.status).toBe('not_run')
  })

  test('formato desconocido lanza (no adivina)', () => {
    expect(() => parseResult('nope', '')).toThrow(/no soportado/)
  })
})
