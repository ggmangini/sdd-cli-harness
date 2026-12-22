import fsExtra from 'fs-extra'
const { pathExists, readdir, readFile } = fsExtra
import { join } from 'path'
import chalk from 'chalk'
import { HARNESS_CORE_PATH } from '../config/global.js'
import { resolveDocFinding } from '../gates/docReview.js'

export async function reviewDecisionsCommand() {
  const decisionsDir = join(HARNESS_CORE_PATH, 'decisions')
  if (!await pathExists(decisionsDir)) {
    console.log(chalk.gray('\n  No hay decisiones en el core todavía.\n'))
    return
  }

  const names   = await readdir(decisionsDir)
  const today   = new Date()
  const pending = []

  for (const name of names) {
    const versionEntries = await readdir(join(decisionsDir, name)).catch(() => [])
    const versionDirs = versionEntries.filter(v => /^v\d+$/.test(v))
    if (!versionDirs.length) continue

    // Encontrar la versión con status: 'active' en meta.json
    let active = null
    for (const ver of versionDirs) {
      const metaPath = join(decisionsDir, name, ver, 'meta.json')
      if (!await pathExists(metaPath)) continue
      try {
        const meta = JSON.parse(await readFile(metaPath, 'utf8'))
        if (meta.status === 'active') { active = ver; break }
      } catch { continue }
    }
    // Fallback: si no hay meta.json, usar la versión más alta
    if (!active) {
      const sorted = versionDirs.sort((a, b) => {
        return parseInt(b.slice(1)) - parseInt(a.slice(1))
      })
      active = sorted[0]
    }
    if (!active) continue

    const coreMdPath = join(decisionsDir, name, active, '.core.md')
    if (!await pathExists(coreMdPath)) continue

    const content     = await readFile(coreMdPath, 'utf8')
    const reviewAfter = extractField(content, 'review_after')
    if (!reviewAfter) continue

    const reviewDate = new Date(reviewAfter)
    if (isNaN(reviewDate.getTime()) || reviewDate > today) continue

    const project    = extractField(content, 'project_origin') ?? '—'
    const tradeoffs  = extractSection(content, 'Trade-offs aceptados')

    pending.push({ name, version: active, reviewAfter, project, tradeoffs })
  }

  if (!pending.length) {
    console.log(chalk.green('\n  Sin decisiones pendientes de revisión. ✓\n'))
    return
  }

  console.log(chalk.yellow(`\n⚠ ${pending.length} decisión(es) pendiente(s) de revisión:\n`))
  console.log(chalk.gray('─'.repeat(70)))

  for (const d of pending) {
    console.log(chalk.bold(`\n  ${d.name} (${d.version})`))
    console.log(`  Proyecto:      ${d.project}`)
    console.log(`  Review desde:  ${chalk.red(d.reviewAfter)}`)
    if (d.tradeoffs) {
      console.log(`  Trade-offs:    ${d.tradeoffs.slice(0, 120)}...`)
    }
    console.log(`  Archivo:       ~/.harness_core/decisions/${d.name}/${d.version}/.core.md`)
  }

  console.log(chalk.gray('\n─'.repeat(70)))
  console.log(chalk.yellow('\n  Revisa estas decisiones y actualiza review_after si siguen vigentes.\n'))
}

export async function reviewResolveCommand(ticketId, findingId, options = {}) {
  const cwd = process.cwd()
  if (!ticketId || !findingId) {
    console.log(chalk.red('\nUso: harness review-resolve <ticket> <finding-id> --evidence "<evidencia>" [--by <rol>]\n'))
    process.exit(1)
  }
  try {
    const result = await resolveDocFinding(ticketId, findingId, {
      evidence: options.evidence,
      by: options.by ?? 'human',
    }, cwd)
    console.log(chalk.green(`\n  Finding documental resuelto: ${findingId} (${result.resolutions} resolución(es) registradas)\n`))
  } catch (err) {
    console.log(chalk.red(`\n  ${err.message}\n`))
    process.exit(1)
  }
}

function extractField(content, field) {
  const match = content.match(new RegExp(`^${field}:\\s*(.+)`, 'm'))
  return match?.[1]?.trim() || null
}

function extractSection(content, section) {
  const match = content.match(new RegExp(`## ${section}\\n([\\s\\S]+?)(?=\\n##|$)`, 'i'))
  return match?.[1]?.trim() || null
}
