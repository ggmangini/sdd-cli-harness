export function getCoreMdTemplate(category, name = '<nombre>') {
  const templates = {
    component: `# Component: ${name}
category: component
version: 1.0.0
project_origin:
promoted_at:

## Descripción

## Cómo instanciar

## Dependencias

## Zonas mutables

## Zonas estables

## Contexto de origen
`,
    lesson: `# Lesson: ${name}
category: lesson
project_origin:
ticket_origin:
promoted_at:

## Qué pasó

## Contexto

## Qué se intentó antes

## Qué resolvió el problema

## Señales de alerta

## Aplica a
`,
    guideline: `# Guideline: ${name}
category: guideline
scope: corporate
promoted_at:

## La regla

## Por qué existe

## Qué viola esta regla

## Excepciones conocidas

## Cómo verificar cumplimiento

## Contexto de origen

<!-- DA-*, tickets, rutas/tablas internas y ejemplos del proyecto que originaron la regla. "La regla", "Qué viola esta regla" y "Cómo verificar cumplimiento" deben quedar genéricas. -->
`,
    decision: `# Decision: ${name}
category: decision
project_origin:
ticket_origin:
promoted_at:
review_after:

## El problema que resolvía

## Alternativas descartadas

| Alternativa | Por qué se descartó |
|---|---|
| | |

## La decisión tomada

## Trade-offs aceptados

## Cuándo revisarla
`,
  }
  return templates[category] ?? `# Core: ${name}\ncategory: ${category}\n`
}
