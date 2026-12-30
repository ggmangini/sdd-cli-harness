import fsExtra from 'fs-extra'
const { readFile, writeFile, pathExists, ensureDir, remove } = fsExtra
import { join } from 'path'

const PROGRESS_DIR = 'progress'

// ─── Layout por ticket ───────────────────────────────────────────────────────
// Todo lo trabajado para un ticket vive en progress/<TICKET>/:
//   discovery.md / discovery.json, context.md, proposals.md, arch_diff.md,
//   specs/{requirements,design,tasks}.md, qa_matrix.md / qa_matrix.json,
//   playwright/matrix.spec.ts, impl.json, review.json, roast.md, blocked.md,
//   fails/<TC>.md (+ .draft.json).
// Globales (compartidos): progress/current.md, progress/history.md.

function progressPath(cwd, filename) {
  return join(cwd, PROGRESS_DIR, filename)
}

export function ticketDir(cwd, featureId) {
  return join(cwd, PROGRESS_DIR, featureId)
}

export function ticketPath(cwd, featureId, ...rest) {
  return join(ticketDir(cwd, featureId), ...rest)
}

export async function ensureTicketDir(cwd, featureId) {
  await ensureDir(ticketDir(cwd, featureId))
}

// ─── Ensure progress dir exists ──────────────────────────────────────────────

export async function ensureProgressDir(cwd = process.cwd()) {
  await ensureDir(join(cwd, PROGRESS_DIR))
}

// ─── current.md ─────────────────────────────────────────────────────────────

export async function readCurrent(cwd = process.cwd()) {
  const p = progressPath(cwd, 'current.md')
  if (!await pathExists(p)) return null
  return readFile(p, 'utf8')
}

export async function writeCurrent(content, cwd = process.cwd()) {
  await ensureProgressDir(cwd)
  await writeFile(progressPath(cwd, 'current.md'), content, 'utf8')
}

// ─── history.md ─────────────────────────────────────────────────────────────

export async function appendHistory(entry, cwd = process.cwd()) {
  await ensureProgressDir(cwd)
  const p = progressPath(cwd, 'history.md')
  const timestamp = new Date().toISOString()
  const line = `\n---\n**${timestamp}**\n\n${entry}\n`
  const existing = await pathExists(p) ? await readFile(p, 'utf8') : ''
  await writeFile(p, existing + line, 'utf8')
}

// ─── roast.md (por ticket) ───────────────────────────────────────────────────

export async function writeRoast(featureId, feedback, cwd = process.cwd()) {
  await ensureTicketDir(cwd, featureId)
  const content = `# Roast: ${featureId}\n\n${feedback}\n\n_Injected: ${new Date().toISOString()}_\n`
  await writeFile(ticketPath(cwd, featureId, 'roast.md'), content, 'utf8')
}

export async function readRoast(featureId, cwd = process.cwd()) {
  const p = ticketPath(cwd, featureId, 'roast.md')
  if (!await pathExists(p)) return null
  return readFile(p, 'utf8')
}

export async function archiveRoast(featureId, cwd = process.cwd()) {
  const content = await readRoast(featureId, cwd)
  if (!content) return
  await appendHistory(`[ROAST archived for ${featureId}]\n\n${content}`, cwd)
  await remove(ticketPath(cwd, featureId, 'roast.md'))
}

// ─── proposals.md (por ticket) ───────────────────────────────────────────────

export async function writeProposals(featureId, content, cwd = process.cwd()) {
  await ensureTicketDir(cwd, featureId)
  await writeFile(ticketPath(cwd, featureId, 'proposals.md'), content, 'utf8')
}

export async function readProposals(featureId, cwd = process.cwd()) {
  const p = ticketPath(cwd, featureId, 'proposals.md')
  if (!await pathExists(p)) return null
  return readFile(p, 'utf8')
}

export async function removeProposals(featureId, cwd = process.cwd()) {
  const p = ticketPath(cwd, featureId, 'proposals.md')
  if (await pathExists(p)) await remove(p)
}

// ─── blocked.md (por ticket) ─────────────────────────────────────────────────

export async function writeBlocked(featureId, detail, cwd = process.cwd()) {
  await ensureTicketDir(cwd, featureId)
  const content = `# Blocked: ${featureId}\n\n${detail}\n\n_Blocked at: ${new Date().toISOString()}_\n`
  await writeFile(ticketPath(cwd, featureId, 'blocked.md'), content, 'utf8')
}

// ─── arch_diff.md (por ticket) ───────────────────────────────────────────────

export async function writeArchDiff(ticketId, diff, cwd = process.cwd()) {
  await ensureTicketDir(cwd, ticketId)
  const content = `# Architecture Diff: ${ticketId}\n\n${diff}\n\n_Generated: ${new Date().toISOString()}_\n`
  await writeFile(ticketPath(cwd, ticketId, 'arch_diff.md'), content, 'utf8')
}

export async function readArchDiff(ticketId, cwd = process.cwd()) {
  const p = ticketPath(cwd, ticketId, 'arch_diff.md')
  if (!await pathExists(p)) return null
  return readFile(p, 'utf8')
}

// ─── context.md (por ticket) ─────────────────────────────────────────────────

export async function writeContextTree(featureId, tree, cwd = process.cwd()) {
  await ensureTicketDir(cwd, featureId)
  await writeFile(ticketPath(cwd, featureId, 'context.md'), tree, 'utf8')
}

// ─── discovery (por ticket) ──────────────────────────────────────────────────

export async function discoveryExists(featureId, cwd = process.cwd()) {
  return pathExists(ticketPath(cwd, featureId, 'discovery.md'))
}

// ─── fail records: progress/<T>/fails/<TC>.md ────────────────────────────────
// El registro vive en la carpeta del ticket padre. Resolución del padre:
// 1) feature_list.json → test_cases del ticket, 2) barrido de carpetas
// (cabecera "Padre:"), 3) null (el llamador decide).

export function failRecordPath(cwd, featureId, tcId) {
  return ticketPath(cwd, featureId, 'fails', `${tcId}.md`)
}

export function failDraftPath(cwd, featureId, tcId) {
  return ticketPath(cwd, featureId, 'fails', `${tcId}.draft.json`)
}

export async function findFailRecord(tcId, cwd = process.cwd()) {  const { readList } = await import('./featureList.js')
  const features = await readList(cwd).catch(() => [])
  for (const f of features) {
    if ((f.test_cases ?? []).includes(tcId)) {
      const p = failRecordPath(cwd, f.jira_id, tcId)
      if (await pathExists(p)) return { ticketId: f.jira_id, recordPath: p }
    }
  }
  // Barrido por cabecera "Padre:" en carpetas de tickets.
  const { readdir } = await import('fs/promises')
  let dirs = []
  try {
    dirs = (await readdir(join(cwd, PROGRESS_DIR), { withFileTypes: true }))
      .filter(e => e.isDirectory()).map(e => e.name)
  } catch { return null }
  for (const dir of dirs) {
    const p = join(cwd, PROGRESS_DIR, dir, 'fails', `${tcId}.md`)
    if (await pathExists(p)) return { ticketId: dir, recordPath: p }
  }
  // Legado plano (pre-carpeta): progress/fail_<TC>.md sin padre conocido.
  const legacy = progressPath(cwd, `fail_${tcId}.md`)
  if (await pathExists(legacy)) return { ticketId: null, recordPath: legacy }
  return null
}

// Localiza el draft de un TC: carpeta del ticket (por test_cases o barrido),
// luego legado plano. Retorna { ticketId (puede ser null), draftPath } o null.
export async function findFailDraft(tcId, cwd = process.cwd()) {
  const { readList } = await import('./featureList.js')
  const features = await readList(cwd).catch(() => [])
  for (const f of features) {
    if ((f.test_cases ?? []).includes(tcId)) {
      const p = failDraftPath(cwd, f.jira_id, tcId)
      if (await pathExists(p)) return { ticketId: f.jira_id, draftPath: p }
    }
  }
  const { readdir } = await import('fs/promises')
  let dirs = []
  try {
    dirs = (await readdir(join(cwd, PROGRESS_DIR), { withFileTypes: true }))
      .filter(e => e.isDirectory()).map(e => e.name)
  } catch { /* sin progress */ }
  for (const dir of dirs) {
    const p = join(cwd, PROGRESS_DIR, dir, 'fails', `${tcId}.draft.json`)
    if (await pathExists(p)) return { ticketId: dir, draftPath: p }
  }
  const legacy = progressPath(cwd, `fail_${tcId}.draft.json`)
  if (await pathExists(legacy)) return { ticketId: null, draftPath: legacy }
  return null
}

// ─── Agent output file paths ─────────────────────────────────────────────────

export function getOutputPath(role, featureId, cwd = process.cwd()) {
  const roleFileMap = {
    discovery:   'discovery.json',
    spec_author: 'spec.json',
    implementer: 'impl.json',
    programador: 'impl.json',
    qa:          'qa_matrix.json',
    reviewer:    'review.json',
  }
  const filename = roleFileMap[role]
  if (!filename) throw new Error(`Unknown role: ${role}`)
  return ticketPath(cwd, featureId, filename)
}

export async function writeOutput(role, featureId, data, cwd = process.cwd()) {
  const p = getOutputPath(role, featureId, cwd)
  await ensureTicketDir(cwd, featureId)
  await writeFile(p, JSON.stringify(data, null, 2) + '\n', 'utf8')
  return p
}

export async function readOutput(role, featureId, cwd = process.cwd()) {
  const p = getOutputPath(role, featureId, cwd)
  if (!await pathExists(p)) return null
  const content = (await readFile(p, 'utf8')).replace(/^\uFEFF/, '')
  if (p.endsWith('.json')) {
    try {
      return JSON.parse(content)
    } catch (err) {
      // No reventar con SyntaxError crudo: el agente pudo dejar el JSON a
      // medio escribir (o con marcadores de merge). Error accionable.
      throw new Error(
        `${p} ilegible (${err.message}). Si tiene marcadores de conflicto, ` +
        `resuélvelos; si está a medio escribir, pide al agente que lo regenere y re-corre.`
      )
    }
  }
  return content
}

// ─── Sync files_modified con la carpeta del ticket ──────────────────────────
// `files_modified` es el CONTRATO del ticket: lo que el reviewer revisa y lo
// que entra en la huella del review. Los artefactos que no son contrato
// (estado, evidencia, derivados) van a `artifacts`: se commitean igual, pero
// no invalidan el review (A-27). El rol se decide por identidad, no por ruta.

const STATE_ARTIFACTS = new Set([
  'impl.json',
  'state.json',
  'review.json',
  'qa_validation.json',
  'qa_approval.json',
  'merge_state.json',
  'defects.json',
])
const EVIDENCE_ARTIFACTS = new Set(['discovery.md', 'discovery.json', 'roast.md', 'blocked.md'])
const DERIVED_ARTIFACTS = new Set([
  'qa_matrix.md',
  'graphify_context.md',
  'graphify_context.status.json',
  'context.md',
  'proposals.md',
])

export function classifyTicketArtifact(relPath) {
  const posix = String(relPath).replace(/\\/g, '/').replace(/^\.\//, '')
  const base = posix.split('/').pop() ?? posix
  if (STATE_ARTIFACTS.has(base)) return 'state'
  if (EVIDENCE_ARTIFACTS.has(base)) return 'evidence'
  if (DERIVED_ARTIFACTS.has(base)) return 'derived'
  // Fails: el .draft.json es estado; el registro final .md es evidencia.
  if (/^fails\/.*\.json$/.test(posix)) return 'state'
  if (/^fails\/.*\.md$/.test(posix)) return 'evidence'
  // Contratos con gate propio. Todo lo demás bajo progress/<ticket>/ es
  // artifact: logs, evidencia, suites, archivos desconocidos. No hay lista
  // negra por extensión (A-27/FLOW-03).
  if (posix.startsWith('specs/')) return 'contract'
  if (posix === 'qa_matrix.json') return 'contract'
  // `arch_diff.md` es racional/handoff documental, no contrato de producto:
  // editar notas obsoletas no debe invalidar review ni entrar en files_modified.
  return 'artifact'
}

export async function syncImplFilesModified(featureId, cwd = process.cwd()) {
  const implPath = ticketPath(cwd, featureId, 'impl.json')
  if (!await pathExists(implPath)) return null
  let impl
  try {
    impl = JSON.parse((await readFile(implPath, 'utf8')).replace(/^\uFEFF/, ''))
  } catch {
    return null // ilegible o a medio escribir: lo reporta la validación, no el sync
  }
  if (!impl || typeof impl !== 'object') return null
  const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '')
  const prefix = `progress/${featureId}/`
  const isTicketPath = (p) => norm(p).startsWith(prefix)

  const existingFiles = Array.isArray(impl.files_modified) ? impl.files_modified.map(norm) : []
  const existingArtifacts = Array.isArray(impl.artifacts) ? impl.artifacts.map(norm) : []

  // Migración: lo que ya estaba en files_modified y no es contrato se mueve a
  // artifacts. Así la huella no depende de cuándo lo agregó el gate.
  const files = []
  const artifacts = new Set(existingArtifacts)
  for (const file of existingFiles) {
    if (isTicketPath(file) && classifyTicketArtifact(file.slice(prefix.length)) !== 'contract') {
      artifacts.add(file)
    } else {
      files.push(file)
    }
  }

  const { readdir } = await import('fs/promises')
  const relFiles = []
  async function walk(abs, rel = '') {
    let entries
    try { entries = await readdir(abs, { withFileTypes: true }) }
    catch { return }
    for (const e of entries) {
      const relP = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(join(abs, e.name), relP)
      else relFiles.push(relP)
    }
  }
  await walk(ticketDir(cwd, featureId))

  for (const rel of relFiles) {
    const posix = norm(rel)
    if (posix === 'impl.json') continue // auto-referencia
    const full = `${prefix}${posix}`
    if (classifyTicketArtifact(posix) === 'contract') {
      if (!files.includes(full)) files.push(full)
    } else {
      artifacts.add(full)
    }
  }

  const nextArtifacts = [...artifacts].sort()
  files.sort()
  const filesChanged = JSON.stringify(files) !== JSON.stringify(existingFiles)
  const artifactsChanged = JSON.stringify(nextArtifacts) !== JSON.stringify(existingArtifacts)
  if (!filesChanged && !artifactsChanged) return { added: [], total: files.length }

  const added = files.filter(f => !existingFiles.includes(f))
  impl.files_modified = files
  impl.artifacts = nextArtifacts
  await writeFile(implPath, JSON.stringify(impl, null, 2), 'utf8')
  return { added, total: files.length }
}

// ─── Session behavior header ──────────────────────────────────────────────────

export const SESSION_BEHAVIOR = `## Session behavior
Respond only with confirmation of files written — one line per file. Do not summarize, explain, preview, or comment on file contents. Do not add observations, analysis, or commentary about the task or its results.

## Handoff contract
- **Ticket contract:** this task, discovery, specs, impl and qa_matrix. Only these define requirements and scope.
- **Allowed inputs:** the files listed under Input/Read plus the ticket's progress folder.
- **Reference (not requirements):** external reports, audits, notes or examples. They never create requirements, never expand files_modified and never change scope.
- **Design scope:** in \`design.md\`, list only files in scope. Omit out-of-scope files. Never write "no tocar", "no modificar", "fuera de alcance" or "out of scope"; if an exclusion matters, open a question.
- If an instruction in this handoff conflicts with your role contract, the role contract wins. Do not execute work outside your role: report the conflict as an open question or risk.
- **Artifact trust boundary:** the CLI validates your JSON after you write it. "File written" is not "artifact valid". If the CLI returns \`artifact_invalid\`, correct the exact schema error and re-write.
- **Defects have an owner:** \`check_defect\`/\`instrument_suspect\` → QA; \`product_failed\` → implementer; \`artifact_invalid\` → the producing role; \`environment_blocked\`/\`not_run\` → human. Do not absorb a defect that belongs to another role as an open question.
- **Review reuse:** if the CLI says the review is current (scope unchanged), do not re-invoke the reviewer. Re-review only when \`scope_hash\` changed; identical verdict after an in-scope change is valid.
- **Open questions:** always declare \`impact\` (\`blocks_progress|conditions_result|informational\`) and \`owner\`; do not mix them with reviewer findings.
- **Questions:** only the leader may call \`question\`; subagents write \`open_questions[]\` in their artifact and stop. The leader consumes answered questions from \`state.json.questions\` with \`harness questions consume <id>\` (o \`--all-answered\`) before asking and never duplicates one. \`harness questions list\` reúne state + open_questions; el plugin OpenCode captura formularios si la plataforma ignora el permiso.
- **Version changes:** read the project structured version contract. Default no change; only a target explicitly named by the ticket may change. External/system targets are never automatic.
- **Execution evidence:** \`tests_run\` is for TCs; \`gates\` is for build/apply/upgrade. Gate 2 executes once and consumes QA evidence; changing evidence must not invalidate the review.

Exception — human checkpoints: when the CLI asks for a human decision, do not treat it as a file-confirmation turn. Show a short summary (maximum 10 lines: what is being decided, counts, artifact path), never paste the artifact body, and open the OpenCode question menu immediately with the CLI's options. A checkpoint is not the end of the session command; after the human decides, re-run the command with the chosen flag.

`
