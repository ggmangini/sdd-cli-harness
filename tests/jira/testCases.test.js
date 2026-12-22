import {
  annotateMatrixWithTestCaseIds,
  formatJiraError,
  validateGranularityLabels,
} from '../../src/jira/testCases.js'

describe('jira test cases', () => {
  describe('validateGranularityLabels', () => {
    test('conserva labels válidos con colon y descarta espacios', () => {
      const { labels, dropped } = validateGranularityLabels([
        'harness:tc-integration',
        'Human decision 3',
        'ok_label',
        '  ',
      ])

      expect(labels).toEqual(['harness:tc-integration', 'ok_label'])
      expect(dropped).toEqual(['Human decision 3'])
    })

    test('descarta labels demasiado largos', () => {
      const long = 'a'.repeat(256)
      const { labels, dropped } = validateGranularityLabels([long])

      expect(labels).toEqual([])
      expect(dropped).toEqual([long])
    })

    test('deduplica y tolera granularity no-array', () => {
      expect(validateGranularityLabels(['a', 'a']).labels).toEqual(['a'])
      expect(validateGranularityLabels(null).labels).toEqual([])
    })
  })

  describe('formatJiraError', () => {
    test('usa errors cuando errorMessages viene vacío', () => {
      const detail = formatJiraError({
        response: {
          status: 400,
          data: { errorMessages: [], errors: { labels: 'The label is invalid' } },
        },
      })

      expect(detail).toContain('labels')
      expect(detail).toContain('The label is invalid')
      expect(detail).not.toBe('')
    })

    test('cae a HTTP status + body cuando no hay campos', () => {
      const detail = formatJiraError({ response: { status: 400, data: { errorMessages: [] } } })

      expect(detail).toContain('HTTP 400')
    })

    test('nunca devuelve cadena vacía', () => {
      expect(formatJiraError(new Error('boom'))).toBe('boom')
      expect(formatJiraError({})).toContain('Error desconocido')
    })
  })

  describe('annotateMatrixWithTestCaseIds', () => {
    test('anota automated/manual por nombre normalizado desde TCs creados', () => {
      const qa = {
        feature: 'PROJ-1',
        automated_tests: [{ name: '[AUTOMATED] Login OK' }],
        manual_tests: [{ name: 'Revisión visual' }],
      }

      const { matrix, missing } = annotateMatrixWithTestCaseIds(qa, [
        { id: 'PROJ-10', name: 'Login OK', category: 'automated' },
        { id: 'PROJ-11', name: 'Revisión visual', category: 'manual' },
      ])

      expect(matrix.automated_tests[0].jira_test_case_id).toBe('PROJ-10')
      expect(matrix.manual_tests[0].jira_test_case_id).toBe('PROJ-11')
      expect(missing).toEqual([])
      expect(qa.automated_tests[0].jira_test_case_id).toBeUndefined()
    })

    test('usa TCs linkeados y reporta los que no mapean', () => {
      const qa = {
        feature: 'PROJ-1',
        automated_tests: [{ name: 'Login OK' }, { name: 'Huérfano' }],
        manual_tests: [],
      }

      const { matrix, missing } = annotateMatrixWithTestCaseIds(qa, [], [
        { id: 'PROJ-11', summary: '[AUTOMATED] Login OK' },
      ])

      expect(matrix.automated_tests[0].jira_test_case_id).toBe('PROJ-11')
      expect(matrix.automated_tests[1].jira_test_case_id).toBe('')
      expect(missing).toEqual(['Huérfano'])
    })

    test('revalida un ID viejo contra el link actual', () => {
      const qa = {
        feature: 'PROJ-1',
        automated_tests: [{ name: 'Login OK', jira_test_case_id: 'PROJ-99' }],
        manual_tests: [],
      }

      const { matrix } = annotateMatrixWithTestCaseIds(qa, [
        { id: 'PROJ-10', name: 'Login OK' },
      ])

      expect(matrix.automated_tests[0].jira_test_case_id).toBe('PROJ-10')
    })
  })
})
