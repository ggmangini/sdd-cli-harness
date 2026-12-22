import { readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { testCheckEntries } from './matrixChecks.js'
import { coverageByRequirement, coverageSummary, inferCheckType } from './coverage.js'

function escapeCell(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, '<br>')
    .replace(/\|/g, '\\|')
}

function escapeInline(value) {
  return String(value ?? '').replace(/`/g, '\\`')
}

function coverageRows(qaMatrix) {
  return coverageByRequirement(qaMatrix)
    .map(row => {
      const names = row.tests.map(test => test.name).sort().map(escapeCell).join(', ')
      return `| ${row.requirement} | ${names} | ${row.types.join(', ')} |`
    })
}

function renderTest(test, { manual = false } = {}) {
  const covers = Array.isArray(test?.covers)
    ? test.covers
    : String(test?.covers ?? '').split(/[,\s]+/).filter(Boolean)
  const lines = [
    `### ${test?.name ?? 'sin-nombre'}`,
    `- **Tipo:** ${inferCheckType(test, { manual })}`,
    `- **Base:** ${test?.basis || '(sin declarar)'}`,
    `- **Fuente:** ${(test?.source ?? []).join(', ') || '(sin source)'}`,
    `- **Artefacto:** ${test?.artifact || '(sin declarar)'}`,
    `- **Cubre:** ${covers.join(', ') || '(sin covers)'}`,
  ]
  if (test?.description) lines.push(`- **Descripción:** ${escapeCell(test.description)}`)
  if (test?.result) lines.push(`- **Resultado:** ${escapeCell(test.result)}`)
  if (test?.result_kind) lines.push(`- **Tipo de resultado:** ${test.result_kind}`)
  if (test?.result_threshold) lines.push(`- **Umbral:** ${escapeCell(test.result_threshold)}`)
  const precondition = typeof test?.precondition === 'string'
    ? test.precondition
    : test?.precondition?.command
  if (precondition) lines.push(`- **Precondición:** \`${escapeInline(precondition)}\``)
  if (test?.steps) lines.push(`- **Pasos:** ${escapeCell(test.steps)}`)
  if (test?.expected) lines.push(`- **Esperado:** ${escapeCell(test.expected)}`)

  const groups = new Map()
  for (const entry of testCheckEntries(test)) {
    const kind = entry.kind ?? 'action'
    if (!groups.has(kind)) groups.set(kind, [])
    groups.get(kind).push(entry.command)
  }
  for (const [kind, checks] of groups.entries()) {
    lines.push(`- **Checks (${kind}):**`)
    checks.forEach((check, index) => {
      const text = String(check ?? '')
      if (text.length > 300) {
        lines.push(`  ${index + 1}.`, '', '```', text, '```')
      } else {
        lines.push(`  ${index + 1}. \`${escapeInline(text)}\``)
      }
    })
  }
  return lines.join('\n')
}

export function renderQaMatrixMarkdown(qaMatrix = {}) {
  const feature = qaMatrix?.feature ?? 'sin-feature'
  const automated = qaMatrix?.automated_tests ?? []
  const manual = qaMatrix?.manual_tests ?? []
  const n8n = qaMatrix?.n8n_workflows ?? []
  const coverage = coverageSummary(qaMatrix)

  const lines = [
    `# QA Matrix: ${feature}`,
    '',
    '> Generado por harness desde `qa_matrix.json`. No editar a mano.',
    '',
    '## Cobertura',
    '',
    '| Requisito | Tests | Tipos |',
    '|---|---|---|',
    ...coverageRows(qaMatrix),
    '',
    '### Cobertura por tipo',
    '',
    '| Tipo | Tests |',
    '|---|---|',
    ...Object.entries(coverage.counts)
      .map(([type, count]) => `| ${type} | ${count} |`),
    '',
    `**Cobertura viva:** ${coverage.live.length}/${coverage.requirements.length} requisitos (${coverage.liveCoveragePercent}%).`,
    '',
  ]

  if (coverage.staticOnly.length > 0) {
    lines.push(
      '> ⚠ Requisitos solo con cobertura estática: ' +
      coverage.staticOnly.map(row => row.requirement).join(', '),
      ''
    )
  }

  if (coverage.behavioralGaps.length > 0) {
    lines.push(
      '### Brechas de comportamiento',
      '',
      ...coverage.behavioralGaps.map(row =>
        `- **${row.requirement}**: solo estáticos sin justificación (${row.missingReason.map(test => test.name).join(', ') || 'sin test'}).`
      ),
      ''
    )
  }

  if (coverage.waived.length > 0) {
    lines.push(
      '### Waivers de cobertura estática',
      '',
      ...coverage.waived.map(row =>
        `- **${row.requirement}**: ${row.staticBehavioral.map(test => `${test.name} (${test.staticReason})`).join('; ')}`
      ),
      ''
    )
  }

  if (coverage.nonBehavioral.length > 0) {
    lines.push(
      '### Cobertura no conductual',
      '',
      ...coverage.nonBehavioral.map(row =>
        `- **${row.requirement}**: ${row.tests.map(test => `${test.name} (${test.basis})`).join('; ')}`
      ),
      ''
    )
  }

  if (automated.length === 0) lines.push('_Sin tests automatizados._', '')
  for (const test of automated) lines.push(renderTest(test), '')

  lines.push(`## Tests manuales (${manual.length})`, '')
  if (manual.length === 0) lines.push('_Sin tests manuales._', '')
  for (const test of manual) lines.push(renderTest(test, { manual: true }), '')

  if (n8n.length > 0) {
    lines.push(`## Workflows n8n (${n8n.length})`, '')
    for (const wf of n8n) {
      lines.push(`### ${wf?.workflow_id ?? 'sin-id'}`)
      lines.push(`- **Trigger:** \`${escapeInline(JSON.stringify(wf?.trigger_payload ?? {}))}\``)
      lines.push(`- **Esperado:** \`${escapeInline(JSON.stringify(wf?.expected ?? {}))}\``)
      lines.push('')
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

export async function syncQaMatrixMarkdown(featureId, cwd = process.cwd()) {
  const jsonPath = join(cwd, 'progress', featureId, 'qa_matrix.json')
  const mdPath = join(cwd, 'progress', featureId, 'qa_matrix.md')
  const matrix = JSON.parse((await readFile(jsonPath, 'utf8')).replace(/^\uFEFF/, ''))
  await writeFile(mdPath, renderQaMatrixMarkdown(matrix), 'utf8')
  return mdPath
}
