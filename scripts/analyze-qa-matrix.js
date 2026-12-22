#!/usr/bin/env node
/**
 * Analizador de QA Matrix - Detecta tests manuales automatizables
 * Uso: node scripts/analyze-qa-matrix.js <progress/qa_matrix_XXX.json>
 */

import { readFile } from 'fs/promises'
import { join, resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { testCheckCommands } from '../src/qa/matrixChecks.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

// Patrones que indican verificaciones objetivas automatizables
const AUTOMATIZABLE_PATTERNS = [
  // API / HTTP (antes que DB para que "schema" de OpenAPI no caiga en DB)
  { pattern: /(api|endpoint|http|rest|curl|get|post|put|delete|response|respuesta|c[oó]digo|status|200|201|400|404|500|openapi|swagger|schema json)/i, category: 'API', suggestion: 'curl -sf http://localhost:<puerto>/api/<ruta> | node -e "const d=require(\'fs\').readFileSync(0,\'utf8\'); process.exit(JSON.parse(d).status===\'ok\' ? 0 : 1)"' },
  { pattern: /(health|healthcheck|health check|vivo|up|running|disponible)/i, category: 'API', suggestion: 'curl -sf http://localhost:<puerto>/health | grep -q \'"status":"ok"\'' },

  // Base de datos
  { pattern: /(base de datos|bd|database|postgres|mysql|sql|query|consulta|tabla|registro|fila|insert|select|count)/i, category: 'DB', suggestion: 'docker exec <db> psql -U <user> -d <db> -tAc "SELECT count(*) FROM tabla WHERE condicion" | grep -q <valor>' },
  { pattern: /(migraci[oó]n|schema_migrations)/i, category: 'DB', suggestion: 'docker exec <db> psql -U <user> -d <db> -tAc "SELECT 1 FROM schema_migrations WHERE version=\'<version>\'" | grep -q 1' },

  // Archivos / FS
  { pattern: /(archivo|file|pdf|json|xml|csv|genera|crea|existe|existencia|tama[nn]o|size|contenido)/i, category: 'FS', suggestion: 'node -e "const fs=require(\'fs\"); const p=\'<ruta>\"; process.exit(fs.existsSync(p) && fs.statSync(p).size>0 ? 0 : 1)"' },
  { pattern: /(log|auditor[ii]a|audit|traza|trace)/i, category: 'FS', suggestion: 'grep -q "<patrón>" <ruta/logs/app.log>' },

  // Comandos / CLI / Scripts
  { pattern: /(comando|cli|script|npm run|make|bash|shell|ejecuta|corre)/i, category: 'CLI', suggestion: 'npm run <script-name>' },
  { pattern: /(backup|restore|dump)/i, category: 'CLI', suggestion: 'ls -la /backups/ | grep -q "$(date +%Y%m%d)"' },

  // Contenedores / Servicios
  { pattern: /(docker|contenedor|container|redis|kafka|rabbitmq|mongo|elastic)/i, category: 'INFRA', suggestion: 'docker exec <servicio> <cliente> <comando> | grep -q <esperado>' },
  { pattern: /(puerto|port|escucha|listening)/i, category: 'INFRA', suggestion: 'nc -z localhost <puerto>' },

  // n8n / Workflows
  { pattern: /(n8n|workflow|work flow)/i, category: 'N8N', suggestion: 'Usar n8n_workflows en la matrix (no manual_tests)' },

  // Variables / Config
  { pattern: /(variable|env|environment|config|configuraci[oó]n|setting)/i, category: 'CONFIG', suggestion: 'node -e "process.exit(process.env.<VAR> === \'<valor>\' ? 0 : 1)"' },

  // Seguridad / Auth
  { pattern: /(token|jwt|auth|autenticaci[oó]n|login|sesion|session|permiso|rol|role)/i, category: 'AUTH', suggestion: 'curl -sf -H "Authorization: Bearer <token>" http://localhost:<puerto>/api/protected | grep -q 200' },
]

// Patrones que indican tests REALMENTE manuales (no automatizables)
const TRULY_MANUAL_PATTERNS = [
  { pattern: /\b(ux|usabilidad|experiencia|intuitivo|dise[nn]o visual|layout|alineado|pixel|color|fuente|tipograf[ii]a)\b/i, reason: 'Subjetivo, requiere juicio humano' },
  { pattern: /\b(exploratorio|ad-hoc|no documentado|edge case no|imprevisto)\b/i, reason: 'Por definición no scriptable' },
  { pattern: /\b(accesibilidad|screen reader|navegaci[oó]n teclado|wcag|aria)\b/i, reason: 'Requiere humano + herramientas especializadas' },
  { pattern: /\b(rendimiento percibido|se siente|usuari[o]s? (sienten|perciben))\b/i, reason: 'Subjetivo (métricas sí son automatizables)' },
  { pattern: /\b(negocio complejo|dominio|contabilidad|legal|regulatorio|cumple|sentido para)\b/i, reason: 'Requiere conocimiento de dominio experto' },
  { pattern: /\b(hardware|f[ii]sico|impresora|esc[áa]ner|dispositivo|iot|sensor)\b/i, reason: 'Hardware externo no controlable en CI' },
  { pattern: /\b(operador|aprueba manual|firma|valida persona|revisa persona)\b(?!\w*program)/i, reason: 'Requiere acción humana real' },
  { pattern: /\b(playwright|browser|navegador|ui flow|flujo ui|pantalla|p[áa]gina|click|scroll|hover)\b/i, reason: 'Candidato a Playwright (automatizado), no manual' },
]

function analyzeMatrix(matrix) {
  const results = {
    automated: [],
    manual: [],
    n8n: [],
    suggestions: [],
    warnings: [],
  }

  // Analizar automated_tests
  for (const test of matrix.automated_tests ?? []) {
    const checks = testCheckCommands(test)
    results.automated.push({
      name: test.name,
      artifact: test.artifact,
      covers: test.covers,
      hasCheck: checks.length > 0,
      check: checks.join('\n'),
      granularity: test.granularity,
    })
    if (checks.length === 0) {
      results.warnings.push(`⚠ Automated test "${test.name}" SIN check/checks — no se verifica en Gate 2`)
    }
  }

  // Analizar manual_tests
  for (const test of matrix.manual_tests ?? []) {
    const analysis = analyzeManualTest(test)
    results.manual.push(analysis)
    if (analysis.canAutomate) {
      results.suggestions.push({
        testName: test.name,
        reason: analysis.automationReason,
        suggestedCheck: analysis.suggestedCheck,
        category: analysis.category,
      })
    }
    if (analysis.isTrulyManual) {
      results.warnings.push(`✓ Manual justificado: "${test.name}" — ${analysis.manualReason}`)
    }
  }

  // Analizar n8n_workflows
  for (const wf of matrix.n8n_workflows ?? []) {
    results.n8n.push({
      workflowId: wf.workflow_id,
      hasTrigger: !!wf.trigger_payload,
      hasExpected: !!wf.expected,
    })
  }

  return results
}

function analyzeManualTest(test) {
  const text = [
    test.name ?? '',
    test.description ?? '',
    test.steps ?? '',
    test.expected ?? '',
  ].join(' ').toLowerCase()

  const automatableMatches = []
  let suggestedCheck = null
  let category = null
  let automationReason = null

  for (const { pattern, category: cat, suggestion } of AUTOMATIZABLE_PATTERNS) {
    if (pattern.test(text)) {
      automatableMatches.push(cat)
      if (!suggestedCheck) {
        suggestedCheck = suggestion
        category = cat
        automationReason = `Coincide con patrón ${cat}: verificable via ${suggestion.slice(0, 60)}...`
      }
    }
  }

  let isTrulyManual = false
  let manualReason = null
  for (const { pattern, reason } of TRULY_MANUAL_PATTERNS) {
    if (pattern.test(text)) {
      isTrulyManual = true
      manualReason = reason
      break
    }
  }

  // Si tiene check/checks definido, ya es automatizable
  const checks = testCheckCommands(test)
  const hasCheck = checks.length > 0

  // Prioridad: si es truly manual, NO sugerir automatización
  const canAutomate = (!isTrulyManual) && (automatableMatches.length > 0 || hasCheck)

  return {
    name: test.name,
    description: test.description,
    steps: test.steps,
    expected: test.expected,
    hasCheck,
    check: checks.join('\n'),
    granularity: test.granularity,
    canAutomate,
    categories: [...new Set(automatableMatches)],
    suggestedCheck,
    category,
    automationReason,
    isTrulyManual,
    manualReason,
  }
}

function printReport(results, filePath) {
  console.log('\n' + '='.repeat(70))
  console.log(`  ANÁLISIS QA MATRIX: ${filePath}`)
  console.log('='.repeat(70))

  console.log('\n📊 RESUMEN:')
  console.log(`  Automated tests: ${results.automated.length}`)
  console.log(`  Manual tests:    ${results.manual.length}`)
  console.log(`  n8n workflows:   ${results.n8n.length}`)
  console.log(`  Sugerencias:     ${results.suggestions.length}`)
  console.log(`  Advertencias:    ${results.warnings.length}`)

  // Automated tests sin check
  const autoWithoutCheck = results.automated.filter(t => !t.hasCheck)
  if (autoWithoutCheck.length > 0) {
    console.log('\n⚠ AUTOMATED SIN CHECK (no se validan en Gate 2):')
    for (const t of autoWithoutCheck) {
      console.log(`  - ${t.name}`)
    }
  }

  // Manual tests que podrían automatizarse
  if (results.suggestions.length > 0) {
    console.log('\n🔄 MANUALES QUE PUEDEN AUTOMATIZARSE:')
    for (const s of results.suggestions) {
      console.log(`\n  ▸ ${s.testName}`)
      console.log(`    Categoría: ${s.category}`)
      console.log(`    Razón: ${s.reason}`)
      console.log(`    Check sugerido: ${s.suggestedCheck}`)
    }
  }

  // Manual tests justificados
  const trulyManual = results.manual.filter(m => m.isTrulyManual)
  if (trulyManual.length > 0) {
    console.log('\n✅ MANUALES JUSTIFICADOS (correctamente manuales):')
    for (const m of trulyManual) {
      console.log(`  - ${m.name}: ${m.manualReason}`)
    }
  }

  // Manual tests ambiguos (no detectados como automatizables ni justificados)
  const ambiguous = results.manual.filter(m => !m.canAutomate && !m.isTrulyManual)
  if (ambiguous.length > 0) {
    console.log('\n❓ MANUALES AMBIGUOS (revisar — podrían automatizarse):')
    for (const m of ambiguous) {
      console.log(`  - ${m.name}: "${m.description?.slice(0, 80)}..."`)
      console.log(`    Steps: ${m.steps?.slice(0, 80)}...`)
      console.log(`    Expected: ${m.expected?.slice(0, 80)}...`)
    }
  }

  // Advertencias generales
  if (results.warnings.length > 0) {
    console.log('\n⚠ ADVERTENCIAS:')
    for (const w of results.warnings) {
      console.log(`  ${w}`)
    }
  }

  // Métricas
  const totalTests = results.automated.length + results.manual.length
  const automatedCount = results.automated.length + results.suggestions.length
  const automationRate = totalTests > 0 ? Math.round((automatedCount / totalTests) * 100) : 0
  console.log(`\n📈 TASA DE AUTOMATIZACIÓN POTENCIAL: ${automationRate}% (${automatedCount}/${totalTests})`)

  console.log('\n' + '='.repeat(70))
}

// CLI
async function main() {
  const args = process.argv.slice(2)
  if (args.length === 0) {
    console.log('Uso: node scripts/analyze-qa-matrix.js <progress/qa_matrix_XXX.json>')
    console.log('   o: node scripts/analyze-qa-matrix.js --all (escanea todos en progress/)')
    process.exit(1)
  }

  if (args[0] === '--all') {
    const { glob } = await import('glob')
    const files = await glob('progress/qa_matrix_*.json', { cwd: process.cwd() })
    if (files.length === 0) {
      console.log('No se encontraron matrices QA en progress/')
      process.exit(0)
    }
    for (const f of files) {
      const content = await readFile(resolve(f), 'utf8')
      const matrix = JSON.parse(content)
      printReport(analyzeMatrix(matrix), f)
    }
    return
  }

  const filePath = resolve(args[0])
  const content = await readFile(filePath, 'utf8')
  const matrix = JSON.parse(content)
  printReport(analyzeMatrix(matrix), filePath)
}

main().catch(err => {
  console.error('Error:', err.message)
  process.exit(1)
})