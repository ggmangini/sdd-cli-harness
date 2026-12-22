import simpleGit from 'simple-git'

// ─── Resolución automática de merges atascados ───────────────────────────────
// `harness recover <TICKET>`: trae origin/<base> a la branch del ticket y
// resuelve SOLO lo mecánico (estado CLI append-only). Código real en
// conflicto queda para el humano — jamás se adivina.
//
// Puros y testeados: mergeFeatureLists, mergeHistories, mergeCheckpoints.
// Impuro: recoverMerge (git).

// Archivos que el CLI sabe fusionar sin criterio humano (todos append-only
// o keyed por ticket). Cualquier otro conflicto → humano.
export const AUTO_RESOLVABLE = [
  'feature_list.json',
  'progress/history.md',
  'CHECKPOINTS.md',
]

// Archivos propiedad del ticket en curso: todo progress/<T>/ (specs,
// artefactos, playwright, fails). La branch manda (es la autoridad viva del
// ticket). current.md/history.md son globales (no entran); test-results/ es
// caché regenerable (tampoco entra).
export function isTicketOwned(path, ticketId) {
  const norm = (path ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  if (!ticketId) return false
  // Layout por carpeta: todo progress/<T>/ es del ticket.
  if (norm === `progress/${ticketId}` || norm.startsWith(`progress/${ticketId}/`)) return true
  // Legado plano (pre-carpeta): se conserva para transición.
  if (norm.startsWith(`specs/${ticketId}/`)) return true
  if (norm.startsWith(`progress/playwright_${ticketId}/`)) return true
  const m = norm.match(/^progress\/([A-Za-z0-9_-]+)_([A-Za-z0-9-]+)\.(md|json)$/)
  if (m && m[2] === ticketId) return true
  return false
}

// Scaffolding generado (.claude/.harness/.opencode, raíces): reproducible vía
// `regenerate-agents`, así que manda main (destino de integración) y se
// anuncia. Si la branch traía customizaciones manuales, se pierden — por eso
// se lista en voz alta.
export function isScaffolding(path) {
  const norm = (path ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  return norm.startsWith('.claude/') || norm.startsWith('.harness/') ||
    norm.startsWith('.opencode/') || norm === 'CLAUDE.md' || norm === 'AGENTS.md'
}

// docs/architecture.md: unión por secciones ## (3-way real). Cada sección que
// cambió en un solo lado se toma; si AMBOS tocaron la misma sección distinto,
// se usa unión por líneas con aviso (mandato: nada fuera del fix).
export function mergeArchitecture(base, ours, theirs) {
  const parse = (text) => {
    const sections = new Map()
    const order = []
    let prelude = []
    let current = null
    for (const line of (text ?? '').split('\n')) {
      const m = line.match(/^##\s+(.+?)\s*$/)
      if (m) {
        current = m[1].trim()
        if (!sections.has(current)) {
          sections.set(current, [])
          order.push(current)
        }
      } else if (current === null) {
        prelude.push(line)
      } else {
        sections.get(current).push(line)
      }
    }
    return {
      prelude: prelude.join('\n'),
      order,
      get: (k) => (sections.get(k) ?? []).join('\n'),
      keys: () => [...sections.keys()],
    }
  }
  const b = parse(base)
  const o = parse(ours)
  const t = parse(theirs)
  const pick = (k) => {
    const bv = b.get(k), ov = o.get(k), tv = t.get(k)
    if (ov === tv) return ov
    if (ov === bv) return tv
    if (tv === bv) return ov
    return null // ambos cambiaron distinto → conflicto real
  }
  const prelude = (() => {
    const bv = b.prelude, ov = o.prelude, tv = t.prelude
    if (ov === tv) return ov
    if (ov === bv) return tv
    if (tv === bv) return ov
    return null
  })()
  if (prelude === null) return null
  const keys = [...b.order]
  for (const k of [...t.keys(), ...o.keys()]) if (!keys.includes(k)) keys.push(k)
  const out = [prelude]
  for (const k of keys) {
    const v = pick(k)
    if (v === null) return null
    out.push(`## ${k}`, v)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

// Último recurso solo-docs: unión por líneas (conserva orden de la branch,
// agrega líneas solo-de-main). Para código sería inseguro; en markdown el
// riesgo es duplicar/contradecir texto — por eso se anuncia en voz alta para
// revisión humana antes del merge. Nada queda fuera del fix.
export function unionLines(ours, theirs) {
  const seen = new Set((ours ?? '').split('\n').map(l => l.trimEnd()))
  const extra = (theirs ?? '').split('\n').filter(l => l.trim().length > 0 && !seen.has(l.trimEnd()))
  return ((ours ?? '').trimEnd() + (extra.length ? '\n' + extra.join('\n') : '') + '\n').replace(/^\n/, '')
}

// feature_list.json: unión por jira_id. Para el ticket en curso manda la
// branch (estado vivo local); para los demás manda main (más nuevo).
// test_cases se unen, flags/discovery con OR, last_synced el máximo.
// keepOurs (Set de jira_id): entradas que el humano pidió conservar de la
// branch aunque main mande por defecto (ver detectStateConflicts).
export function mergeFeatureLists(ours, theirs, ticketId, keepOurs = new Set()) {
  const byId = new Map()
  for (const f of theirs ?? []) byId.set(f.jira_id, { ...f })
  for (const f of ours ?? []) {
    const prev = byId.get(f.jira_id)
    if (!prev) {
      byId.set(f.jira_id, { ...f })
      continue
    }
    if (f.jira_id === ticketId || keepOurs.has(f.jira_id)) {
      byId.set(f.jira_id, {
        ...prev,
        ...f,
        test_cases: [...new Set([...(prev.test_cases ?? []), ...(f.test_cases ?? [])])],
        discovery_done: Boolean(prev.discovery_done || f.discovery_done),
        impl_done: Boolean(prev.impl_done || f.impl_done),
        review_done: Boolean(prev.review_done || f.review_done),
        last_synced: [prev.last_synced, f.last_synced].filter(Boolean).sort().pop() ?? null,
      })
    }
    // Demás tickets: se queda el de main (prev) — la branch trae base vieja.
  }
  const order = [...(theirs ?? []).map(f => f.jira_id)]
  for (const f of ours ?? []) if (!order.includes(f.jira_id)) order.push(f.jira_id)
  return order.map(id => byId.get(id)).filter(Boolean)
}

// Detecta entradas donde la branch podría saber algo más nuevo que main para
// OTRO ticket (híbrido tiempo + severidad): difieren y (la branch sincronizó
// igual o después, o hay un bloqueo de por medio). Esos NO se revierten en
// silencio: piden decisión por entrada.
export function detectStateConflicts(ours, theirs, ticketId) {
  const conflicts = []
  const theirMap = new Map((theirs ?? []).map(f => [f.jira_id, f]))
  for (const ou of ours ?? []) {
    if (ou.jira_id === ticketId) continue
    const th = theirMap.get(ou.jira_id)
    if (!th) continue
    const sameStatus = ou.status === th.status &&
      (ou.blocked_reason ?? null) === (th.blocked_reason ?? null) &&
      (ou.jira_bug_id ?? null) === (th.jira_bug_id ?? null)
    if (sameStatus) continue
    const ouSync = ou.last_synced ?? null
    const thSync = th.last_synced ?? null
    const branchNewer = ouSync && (!thSync || ouSync >= thSync)
    const involvesBlock = ou.status === 'blocked' || th.status === 'blocked'
    if (branchNewer || involvesBlock) {
      conflicts.push({
        jira_id: ou.jira_id,
        oursStatus: ou.status, theirsStatus: th.status,
        oursBug: ou.jira_bug_id ?? null, theirsBug: th.jira_bug_id ?? null,
        oursSync: ouSync, theirsSync: thSync,
      })
    }
  }
  return conflicts
}

// history.md: log append-only — unión conservando orden (main primero,
// luego líneas solo-nuestras al final, sin duplicar).
export function mergeHistories(ours, theirs) {
  const t = (theirs ?? '').trimEnd()
  const seen = new Set(t.split('\n').map(l => l.trimEnd()))
  const extra = (ours ?? '').split('\n').filter(l => l.trim().length > 0 && !seen.has(l.trimEnd()))
  return (t + (extra.length ? '\n' + extra.join('\n') : '') + '\n').replace(/^\n/, '')
}

// CHECKPOINTS.md: tabla | Gate | Command | Date | By |. Por gate gana la
// fecha mayor; filas no parseables se conservan (unión, sin duplicar).
export function mergeCheckpoints(ours, theirs) {
  const parse = (text) => {
    const rows = new Map()
    const other = []
    for (const line of (text ?? '').split('\n')) {
      const m = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([0-9-]*)\s*\|\s*([^|]*?)\s*\|/)
      if (m && /docs|tests|merge/i.test(m[1]) && /harness approve/i.test(m[2])) {
        const gate = m[1].trim().toLowerCase()
        const prev = rows.get(gate)
        if (!prev || (m[3] ?? '') >= (prev.date ?? '')) {
          rows.set(gate, { line, date: m[3] ?? '' })
        }
      } else {
        other.push(line)
      }
    }
    return { rows, other }
  }
  const a = parse(ours)
  const b = parse(theirs)
  const gates = new Set([...a.rows.keys(), ...b.rows.keys()])
  const merged = new Map()
  for (const g of gates) {
    const ra = a.rows.get(g)
    const rb = b.rows.get(g)
    merged.set(g, !ra ? rb : !rb ? ra : ((ra.date ?? '') >= (rb.date ?? '') ? ra : rb))
  }
  // Estructura: cabecera/other de main + filas fusionadas donde estaba la tabla.
  const out = []
  let tableDone = false
  for (const line of b.other) {
    out.push(line)
    if (!tableDone && /^\|\s*-+/.test(line)) {
      for (const g of ['docs', 'tests', 'merge']) {
        if (merged.has(g)) out.push(merged.get(g).line)
      }
      tableDone = true
    }
  }
  if (!tableDone) {
    for (const g of ['docs', 'tests', 'merge']) {
      if (merged.has(g)) out.push(merged.get(g).line)
    }
  }
  // Líneas other solo-nuestras (no tabla) al final, sin duplicar.
  const seen = new Set(out)
  for (const line of a.other) {
    if (!seen.has(line)) out.push(line)
  }
  return out.join('\n')
}

export function isAutoResolvable(path) {
  const norm = (path ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
  return AUTO_RESOLVABLE.includes(norm)
}

// ─── Orquestación (impura: git) ─────────────────────────────────────────────

export async function recoverMerge(ticketId, cwd = process.cwd(), onLog = null) {
  const git = simpleGit(cwd)
  const log = onLog ?? (() => {})
  if (!await git.checkIsRepo().catch(() => false)) {
    return { ok: false, reason: 'norepo' }
  }
  // Base remota: origin/main > origin/master.
  const refs = await git.raw(['ls-remote', '--heads', 'origin']).catch(() => '')
  const base = refs.includes('refs/heads/main') ? 'main'
    : refs.includes('refs/heads/master') ? 'master' : 'main'
  const baseRef = `origin/${base}`
  await git.fetch('origin', base).catch(() => {})

  const branches = await git.branchLocal()
  if (!branches.all.includes(ticketId)) {
    return { ok: false, reason: 'no-branch', detail: `La branch ${ticketId} no existe en local` }
  }
  if (branches.current !== ticketId) {
    const { checkoutTicketBranch } = await import('./branches.js')
    try {
      await checkoutTicketBranch(ticketId, cwd)
    } catch (err) {
      return { ok: false, reason: 'checkout', detail: err.message }
    }
  }

  // Merge en curso previo (manual del humano): no tocarlo — terminarlo o
  // abortarlo primero. Entrar a ciegas lo destruiría.
  const preStatus = await git.status().catch(() => null)
  if (preStatus && (preStatus.conflicted ?? []).length > 0) {
    return { ok: false, reason: 'already-merging', detail: `Hay un merge a medias (${preStatus.conflicted.join(', ')}). Termínalo (commit) o abórtalo (git merge --abort) y re-corre.` }
  }

  // Árbol sucio: NO se rechaza (esa era la misma puerta de siempre) — stash
  // automático y se restaura al final, haya éxito o aborto.
  const { stashDirtyTree } = await import('./branches.js')
  const preStash = await stashDirtyTree(ticketId, cwd).catch(() => ({ stashed: false }))
  if (preStash.stashed) log('  [git] stash automático pre-recover (se restaura al final)')
  const popStash = async () => {
    if (!preStash.stashed) return true
    // Punto único con verificación por estado real + auto-fusión (ver branches.js).
    const { popStashWithAutoResolve } = await import('./branches.js')
    const res = await popStashWithAutoResolve(cwd, { ticketId, match: 'harness-auto-stash' })
    if (res.ok) {
      if ((res.autoResolved ?? []).length > 0) {
        log(`  ✓ Estado del stash auto-fusionado (${res.autoResolved.join(', ')}) — sigo`)
      }
      return true
    }
    if ((res.autoResolved ?? []).length > 0) log(`  ✓ Auto-fusionado: ${res.autoResolved.join(', ')}`)
    // El pop incompleto deja marcadores en disco: nombrarlos o el siguiente
    // comando revienta al parsear sin decir dónde.
    const { findConflictMarkers } = await import('./branches.js')
    const marked = await findConflictMarkers(cwd).catch(() => [])
    const pending = res.needsManual?.length ? res.needsManual.join(', ') : marked.join(', ')
    log('  ⚠ El pop del stash chocó — tu trabajo está a salvo en git stash list, resuélvelo a mano')
    if (pending) log(`  ⚠ Archivos con marcadores de conflicto: ${pending}`)
    else if (marked.length > 0) log(`  ⚠ Archivos con marcadores de conflicto: ${marked.join(', ')}`)
    return false
  }

  let mergeOut = ''
  let mergeSucceeded = false
  try {
    mergeOut = await git.raw(['merge', baseRef])
    mergeSucceeded = true
  } catch (err) {
    mergeOut = err.message ?? ''
  }
  if (/already up to date/i.test(mergeOut)) {
    await popStash()
    return { ok: true, upToDate: true, base: baseRef }
  }

  // Conflictos: particionar auto vs manual.
  const unmerged = await git.raw(['diff', '--name-only', '--diff-filter=U']).catch(() => '')
  const files = unmerged.split('\n').map(s => s.trim()).filter(Boolean)
  if (files.length === 0) {
    // Sin conflictos listados: o fue fast-forward (éxito) o falló sin dejar
    // estado (ej. ya abortado). Distinguir por el resultado del merge.
    await popStash()
    if (mergeSucceeded) {
      await git.push('origin', ticketId).catch(() => {})
      return { ok: true, base: baseRef, resolved: [], fastForward: true }
    }
    await git.raw(['merge', '--abort']).catch(() => {})
    return { ok: false, reason: 'merge-failed', detail: mergeOut.slice(-800) }
  }
  const manual = []
  const plan = [] // { file, kind: 'state' | 'ours' | 'theirs' | 'architecture' }
  for (const f of files) {
    const norm = f.replace(/\\/g, '/')
    if (isAutoResolvable(f)) plan.push({ file: f, kind: 'state' })
    else if (isTicketOwned(f, ticketId)) plan.push({ file: f, kind: 'ours' })
    else if (isScaffolding(f)) plan.push({ file: f, kind: 'theirs' })
    else if (norm === 'docs/architecture.md') plan.push({ file: f, kind: 'architecture' })
    else manual.push(f)
  }
  if (manual.length > 0) {
    await git.raw(['merge', '--abort']).catch(() => {})
    await popStash()
    return { ok: false, reason: 'manual-needed', files: manual, auto: plan.map(p => `${p.file} (${p.kind})`) }
  }

  // ── Decisiones por entrada/archivo (mandato: nada en silencio) ─────────────
  // - feature_list.json: si la branch sabe algo más nuevo de OTRO ticket,
  //   se pregunta por entrada (no se revierte solo).
  // - Archivos propios del ticket que main tocó tras el corte: se muestra el
  //   diff con origen y se elige (branch por defecto).
  // - Scaffolding customizado en la branch: se elige (main por defecto).
  // Sin TTY no se pregunta: se aplican los defaults avisando en voz alta.
  const interactive = process.stdin.isTTY === true
  const { default: inquirer } = interactive ? await import('inquirer') : {}
  const { default: chalk } = await import('chalk')
  const ask = async (message, def) => {
    if (!interactive) return def
    const { val } = await inquirer.prompt([{ type: 'confirm', name: 'val', message, default: def }])
    return val
  }
  const mergeBase = await git.raw(['merge-base', 'HEAD', baseRef]).catch(() => null).then(s => (s ?? '').trim() || null)
  const baseContent = async (f) => {
    if (!mergeBase) return null
    return git.raw(['show', `${mergeBase}:${f}`]).catch(() => null)
  }
  const diffDetail = async (f, fromRef, toRef, max = 40) => {
    const d = await git.raw(['diff', `${fromRef}`, `${toRef}`, '--', f]).catch(() => '')
    const lines = d.split('\n')
    return lines.slice(0, max).join('\n') + (lines.length > max ? `\n... (+${lines.length - max} líneas)` : '')
  }
  const keepOursIds = new Set()
  const flPlan = plan.find(p => p.file.replace(/\\/g, '/') === 'feature_list.json')
  if (flPlan) {
    const [oRaw, tRaw] = await Promise.all([
      git.raw(['show', ':2:feature_list.json']).catch(() => '[]'),
      git.raw(['show', ':3:feature_list.json']).catch(() => '[]'),
    ])
    let oList = []; let tList = []
    try { oList = JSON.parse(oRaw || '[]'); tList = JSON.parse(tRaw || '[]') } catch { /* inválido: se fusiona igual, sin conflictos */ }
    for (const c of detectStateConflicts(oList, tList, ticketId)) {
      console.log(chalk.yellow(
        `\n  ⚠ ${c.jira_id}: branch dice "${c.oursStatus}"${c.oursBug ? ` (bug ${c.oursBug})` : ''} (sync: ${c.oursSync ?? 'nunca'}), ` +
        `main dice "${c.theirsStatus}"${c.theirsBug ? ` (bug ${c.theirsBug})` : ''} (sync: ${c.theirsSync ?? 'nunca'}).`
      ))
      const keep = await ask(`¿Conservar lo de la branch para ${c.jira_id}? (no = manda main)`, false)
      if (keep) {
        keepOursIds.add(c.jira_id)
        console.log(chalk.gray(`    → se conserva branch para ${c.jira_id}`))
      } else {
        console.log(chalk.gray(`    → manda main para ${c.jira_id} (default)`))
      }
    }
  }
  for (const p of plan) {
    if (p.kind !== 'ours' && p.kind !== 'theirs') continue
    const base = await baseContent(p.file)
    const side = p.kind === 'ours' ? 'theirs' : 'ours'
    const sideContent = await git.raw(['show', `${side === 'theirs' ? ':3:' : ':2:'}${p.file}`]).catch(() => null)
    // ¿El otro lado tocó este archivo tras el corte? (difiere de base)
    if (base === null || sideContent === null || sideContent === base) continue
    console.log(chalk.yellow(
      `\n  ⚠ ${p.file}: ${p.kind === 'ours' ? 'main' : 'la branch'} lo modificó tras el corte y tu regla dice ${p.kind === 'ours' ? 'branch' : 'main'}.`
    ))
    const detail = await diffDetail(p.file, mergeBase, p.kind === 'ours' ? baseRef : 'HEAD')
    if (detail.trim()) console.log(chalk.gray(detail.split('\n').slice(0, 25).join('\n')))
    if (p.kind === 'ours') {
      const takeMain = await ask(`¿Tomar la versión de main para ${p.file}? (no = conserva branch)`, false)
      if (takeMain) p.kind = 'theirs'
    } else {
      const keepBranch = await ask(`¿Conservar la customización de la branch para ${p.file}? (no = toma main)`, false)
      if (keepBranch) p.kind = 'ours'
    }
  }

  // Todo auto-resolvable: fusionar por tipo y commitear el merge.
  const { readFile, writeFile } = await import('fs-extra').then(m => m.default)
  const { join } = await import('path')
  const resolved = []
  for (const { file: f, kind } of plan) {
    const norm = f.replace(/\\/g, '/')
    if (kind === 'ours' || kind === 'theirs') {
      // Stage preferido primero, el otro como respaldo (alta/baja o
      // borrado en un lado dejan un stage vacío: tomar el que exista).
      const stages = kind === 'ours' ? [':2:', ':3:'] : [':3:', ':2:']
      let content = null
      for (const st of stages) {
        content = await git.raw(['show', `${st}${f}`]).catch(() => null)
        if (content !== null) break
      }
      if (content === null) {
        await git.raw(['merge', '--abort']).catch(() => {})
        await popStash()
        return { ok: false, reason: 'manual-needed', files: [f], auto: [] }
      }
      await writeFile(join(cwd, norm), content, 'utf8')
      await git.add(f)
      log(`  ✓ ${f} ← ${kind === 'ours' ? 'branch (propio del ticket)' : 'main (scaffolding regenerable)'}`)
      resolved.push(f)
      continue
    }
    if (kind === 'architecture') {
      const [b, o, t] = await Promise.all([
        git.raw(['show', `:1:${f}`]).catch(() => ''),
        git.raw(['show', `:2:${f}`]).catch(() => ''),
        git.raw(['show', `:3:${f}`]).catch(() => ''),
      ])
      const mergedArch = mergeArchitecture(b, o, t)
      if (mergedArch === null) {
        // Misma sección tocada distinto: unión por líneas (solo-docs) con
        // aviso en voz alta para revisión antes del merge. Nada queda fuera.
        const unioned = unionLines(o, t)
        await writeFile(join(cwd, norm), unioned, 'utf8')
        await git.add(f)
        log(`  ⚠ ${f} ← unión por líneas (misma sección en ambos lados — REVÍSALA en el diff del PR)`)
        resolved.push(f)
        continue
      }
      await writeFile(join(cwd, norm), mergedArch, 'utf8')
      await git.add(f)
      log(`  ✓ ${f} ← unión por secciones`)
      resolved.push(f)
      continue
    }
    const ours = await git.raw(['show', `:2:${f}`]).catch(() => '')
    const theirs = await git.raw(['show', `:3:${f}`]).catch(() => '')
    let merged = null
    if (norm === 'feature_list.json') {
      try {
        merged = JSON.stringify(mergeFeatureLists(JSON.parse(ours || '[]'), JSON.parse(theirs || '[]'), ticketId, keepOursIds), null, 2) + '\n'
      } catch { merged = null }
    } else if (norm === 'progress/history.md') {
      merged = mergeHistories(ours, theirs)
    } else if (norm === 'CHECKPOINTS.md') {
      merged = mergeCheckpoints(ours, theirs)
    }
    if (merged === null) {
      await git.raw(['merge', '--abort']).catch(() => {})
      await popStash()
      return { ok: false, reason: 'manual-needed', files: [f], auto: [] }
    }
    await writeFile(join(cwd, norm), merged, 'utf8')
    await git.add(f)
    log(`  ✓ ${f} fusionado automático (estado)`)
    resolved.push(f)
  }
  await git.raw(['commit', '--no-edit']).catch(() => {})
  // El commit puede fallar en silencio (nada staged, hooks): verificar que no
  // queden conflictos abiertos antes de declarar éxito y pushear.
  {
    const stillRaw = await git.raw(['diff', '--name-only', '--diff-filter=U']).catch(() => '')
    const still = stillRaw.split('\n').map(s => s.trim()).filter(Boolean)
    if (still.length > 0) {
      await git.raw(['merge', '--abort']).catch(() => {})
      await popStash()
      return { ok: false, reason: 'manual-needed', files: still, auto: resolved.map(f => `${f} (auto)`) }
    }
  }
  const pushRes = await git.push('origin', ticketId).catch((err) => ({ error: err.message }))
  if (pushRes?.error) log(`  ⚠ Push falló (${pushRes.error}) — el merge local quedó; haz push a mano`)
  await popStash()
  return { ok: true, base: baseRef, resolved }
}
