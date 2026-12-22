import { localDate } from '../../src/utils/date.js'

describe('fecha local para documentos humanos', () => {
  test('usa el día local, no el día UTC', () => {
    const late = new Date(2026, 11, 4, 23, 30, 0)
    expect(localDate(late)).toBe('2026-12-04')
  })

  test('fecha inválida no inventa', () => {
    expect(localDate(new Date('invalid'))).toBeNull()
  })
})
