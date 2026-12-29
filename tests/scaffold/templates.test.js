import { getCoreMdTemplate } from '../../src/graphify/templates.js'
import { validateCoreMd } from '../../src/graphify/validator.js'

describe('P-8 plantilla de core portable', () => {
  test('guideline separa Contexto de origen y mantiene reglas genéricas', () => {
    const template = getCoreMdTemplate('guideline', 'regla-portable')
    expect(template).toContain('category: guideline')
    expect(template).toContain('## La regla')
    expect(template).toContain('## Cómo verificar cumplimiento')
    expect(template).toContain('## Contexto de origen')
    // El contexto de origen va al final, no dentro de la regla ni de la verificación.
    expect(template.indexOf('## Contexto de origen')).toBeGreaterThan(
      template.indexOf('## Cómo verificar cumplimiento')
    )
  })

  test('validateCoreMd exige Contexto de origen en guideline', () => {
    const content = `# Guideline: regla
category: guideline

## La regla
Regla genérica del proyecto.

## Por qué existe
Motivo genérico.

## Qué viola esta regla
Viola la regla genérica.

## Excepciones conocidas
Sin excepciones.

## Cómo verificar cumplimiento
Revisar la regla genérica.
`
    expect(() => validateCoreMd(content, 'guideline')).toThrow(/Contexto de origen/)
    expect(() => validateCoreMd(`${content}\n## Contexto de origen\nDA-001 y ticket P-1.\n`, 'guideline')).not.toThrow()
  })
})
