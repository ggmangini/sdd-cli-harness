import fsExtra from 'fs-extra'
import { join, isAbsolute } from 'path'
import { createHash } from 'crypto'
import { HARNESS_CORE_PATH } from '../config/global.js'
import { listCoreArtifacts } from './core.js'

const { pathExists, readFile } = fsExtra

const CANDIDATE_DOCS = [
  ['docs/lecciones.md', 'lesson'],
  ['docs/lessons.md', 'lesson'],
  ['docs/architecture.md', 'decision'],
  ['docs/conventions.md', 'guideline'],
]

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

export function sectionHash(markdown, anchor) {
  const lines = String(markdown ?? '').split(/\r?\n/)
  const normalized = String(anchor ?? '').trim().toLowerCase()
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^#{1,6}\s+(.+)$/)
    if (!match) continue
    const title = match[1].trim().toLowerCase()
    if (title === normalized || title.includes(normalized)) {
      start = i
      break
    }
  }
  if (start === -1) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,6}\s+/.test(lines[i])) {
      end = i
      break
    }
  }
  return sha256(lines.slice(start, end).join('\n'))
}

function splitSource(source) {
  const text = String(source ?? '').trim()
  const index = text.indexOf('#')
  if (index === -1) return { file: text, anchor: null }
  return { file: text.slice(0, index), anchor: text.slice(index + 1) || null }
}

// Auditoría de bootstrap y salud del core: no convierte prosa en .core.md ni
// inventa mapeos. Reporta metadata faltante y divergencia de la fuente.
export async function auditCore({ root = HARNESS_CORE_PATH, cwd = process.cwd() } = {}) {
  const entries = await listCoreArtifacts({ root })
  // Contar identidades, no versiones: 4 versiones del mismo componente son
  // 1 nodo del core.
  const identities = new Set()
  const counts = { component: 0, lesson: 0, guideline: 0, decision: 0 }
  for (const e of entries) {
    const id = `${e.category}/${e.name}`
    if (identities.has(id)) continue
    identities.add(id)
    counts[e.category] = (counts[e.category] ?? 0) + 1
  }

  const docs = []
  for (const [rel, category] of CANDIDATE_DOCS) {
    if (!await pathExists(join(cwd, rel))) continue
    const text = await readFile(join(cwd, rel), 'utf8').catch(() => '')
    const sections = [...text.matchAll(/^#{2,3}\s+(.+)$/gm)]
      .map(m => m[1].trim())
      .filter(Boolean)
    docs.push({ path: rel, category, sections: sections.length, headings: sections.slice(0, 20) })
  }

  const warnings = []
  const metadataIssues = []
  const divergences = []
  const retired = entries.filter(entry => entry.status === 'retired')
  const activeNames = new Set(entries.filter(entry => entry.status === 'active').map(entry => entry.name))

  for (const entry of entries) {
    const label = `${entry.category}/${entry.name}/${entry.version}`
    if (!String(entry.meta_name ?? '').trim()) {
      metadataIssues.push({ id: label, code: 'name_missing' })
    }
    if (!String(entry.applies_to ?? '').trim()) {
      metadataIssues.push({ id: label, code: 'applies_to_missing' })
    }
    if (!String(entry.source ?? '').trim()) {
      metadataIssues.push({ id: label, code: 'source_missing' })
      warnings.push(`${label}: sin source; no se puede comparar con el repo.`)
      continue
    }
    if (!String(entry.artifact_sha256 ?? '').trim()) {
      metadataIssues.push({ id: label, code: 'artifact_hash_missing' })
    }
    if (['decision', 'lesson'].includes(entry.category) && !String(entry.ticket_origin ?? '').trim()) {
      metadataIssues.push({ id: label, code: 'ticket_origin_missing' })
    }
    if (!['active', 'superseded', 'retired'].includes(entry.status)) {
      metadataIssues.push({ id: label, code: 'status_invalid', status: entry.status })
    }
    if (entry.status === 'retired' && !activeNames.has(entry.name)) {
      warnings.push(`${label}: retirado sin reemplazo activo.`)
    }

    const { file, anchor } = splitSource(entry.source)
    const absolute = isAbsolute(file) ? file : join(cwd, file)
    if (!await pathExists(absolute)) {
      divergences.push({ id: label, code: 'source_missing', source: entry.source })
      continue
    }
    const bytes = await readFile(absolute).catch(() => null)
    if (!bytes) {
      divergences.push({ id: label, code: 'source_unreadable', source: entry.source })
      continue
    }
    const expectedSourceHash = entry.source_sha256 ?? entry.artifact_sha256
    if (expectedSourceHash) {
      const current = sha256(bytes)
      if (current !== expectedSourceHash) {
        divergences.push({
          id: label,
          code: 'source_changed',
          source: entry.source,
          expected: expectedSourceHash,
          current,
        })
      }
    }
    if (anchor) {
      if (!entry.source_section_hash) {
        warnings.push(`${label}: source con #${anchor} pero sin source_section_hash.`)
      } else {
        const current = sectionHash(bytes.toString('utf8'), anchor)
        if (!current) {
          divergences.push({ id: label, code: 'section_missing', source: entry.source, anchor })
        } else if (current !== entry.source_section_hash) {
          divergences.push({
            id: label,
            code: 'section_changed',
            source: entry.source,
            anchor,
            expected: entry.source_section_hash,
            current,
          })
        }
      }
    }
  }

  if (entries.length === 0) {
    warnings.push('El core está vacío: no hay componentes, lecciones, guías ni decisiones.')
  }
  for (const doc of docs) {
    if ((counts[doc.category] ?? 0) === 0 && doc.sections > 0) {
      warnings.push(
        `${doc.path} tiene ${doc.sections} sección(es) pero el core no tiene ` +
        `${doc.category}: bootstrap pendiente.`
      )
    }
  }

  return {
    counts,
    total: identities.size,
    docs,
    warnings,
    metadata_issues: metadataIssues,
    divergences,
    retired,
  }
}
