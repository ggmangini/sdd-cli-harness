import { ImplOutputSchema } from '../../src/config/schema.js'

describe('impl gates', () => {
  test('acepta evidencia de gate separada de tests_run', () => {
    const parsed = ImplOutputSchema.safeParse({
      feature: 'P-1',
      files_modified: ['src/a.js'],
      tests_run: [{
        name: 'AT-1',
        status: 'passed',
        jira_test_case_id: 'P-1-1',
      }],
      gates: [{
        name: 'build',
        command: 'npm run build',
        status: 'passed',
        exit_code: 0,
        duration_ms: 1200,
        run_id: 'run-1',
        evidence: 'progress/P-1/gates/build.log',
      }],
    })
    expect(parsed.success).toBe(true)
  })

  test('tests_run sigue exigiendo jira_test_case_id', () => {
    const parsed = ImplOutputSchema.safeParse({
      feature: 'P-1',
      files_modified: [],
      tests_run: [{ name: 'tsc', status: 'passed' }],
    })
    expect(parsed.success).toBe(false)
  })
})
