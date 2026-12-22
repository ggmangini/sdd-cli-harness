import { parseJUnitXml, parseTestResults, suiteResultsMap } from '../../src/qa/testResults.js'

describe('suite results', () => {
  test('parsea JUnit por nombre', () => {
    const xml = `<?xml version="1.0"?><testsuite>
      <testcase name="AT-1" classname="x"></testcase>
      <testcase name="AT-2" classname="x"><failure message="boom"/></testcase>
      <testcase name="AT-3" classname="x"><skipped/></testcase>
    </testsuite>`
    const result = parseJUnitXml(xml)
    expect(result.get('AT-1').status).toBe('passed')
    expect(result.get('AT-2').status).toBe('failed')
    expect(result.get('AT-3').status).toBe('not_run')
  })

  test('acepta JSON y mapas', () => {
    const json = JSON.stringify({ tests: [{ name: 'AT-1', status: 'passed' }] })
    expect(parseTestResults(json, 'json').get('AT-1').status).toBe('passed')
    expect(suiteResultsMap({ 'AT-1': 'passed' }).get('AT-1').status).toBe('passed')
  })
})
