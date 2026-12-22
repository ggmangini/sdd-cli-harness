import fsExtra from 'fs-extra'
import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

const { pathExists, copy, remove } = fsExtra

// Snapshot de los artefactos durables del ticket antes de cambiar a la base.
// El cierre corre en la base, pero state.json/timeline.jsonl viven en la branch
// del ticket y no viajan en el squash. Sin snapshot, el cierre los recrea por
// defecto y pierde gates/historial.
export async function snapshotTicketArtifacts(ticketId, cwd = process.cwd()) {
  const source = join(cwd, 'progress', ticketId)
  if (!await pathExists(source)) return null
  const dir = await mkdtemp(join(tmpdir(), 'harness-ticket-close-'))
  const dest = join(dir, ticketId)
  await copy(source, dest)
  return { dir, dest, ticketId }
}

// El snapshot es la verdad del checkpoint de cierre: reemplaza el directorio
// del ticket en la base. El cierre escribe merge_state después, sobre este
// estado, no sobre defaults.
export async function restoreTicketArtifacts(snapshot, cwd = process.cwd()) {
  if (!snapshot?.dest || !snapshot?.ticketId) return false
  const target = join(cwd, 'progress', snapshot.ticketId)
  await remove(target)
  await copy(snapshot.dest, target)
  return true
}

export async function cleanupTicketSnapshot(snapshot) {
  if (!snapshot?.dir) return
  await remove(snapshot.dir).catch(() => {})
}
