import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { findTicketOverlap, collectTicketFootprint, formatOverlapLine } from '../../src/project/overlap.js'

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'harness-overlap-'))
  return dir
}

function writeTicket(dir, id, { impl = null, discovery = null, matrix = null } = {}) {
  const ticketDir = join(dir, 'progress', id)
  mkdirSync(ticketDir, { recursive: true })
  if (impl) writeFileSync(join(ticketDir, 'impl.json'), JSON.stringify(impl))
  if (discovery) writeFileSync(join(ticketDir, 'discovery.json'), JSON.stringify(discovery))
  if (matrix) writeFileSync(join(ticketDir, 'qa_matrix.json'), JSON.stringify(matrix))
}

describe('solapamiento entre tickets (advisory)', () => {
  test('detecta archivos exactos y componentes compartidos', async () => {
    const dir = makeDir()
    try {
      writeTicket(dir, 'A', {
        impl: { files_modified: ['src/fields/a.ts', 'src/modules/crm/a.ts'] },
      })
      writeTicket(dir, 'B', {
        impl: { files_modified: ['src/fields/b.ts', 'src/modules/crm/b.ts'] },
      })
      const overlaps = await findTicketOverlap([
        { jira_id: 'A', status: 'in_progress' },
        { jira_id: 'B', status: 'paused' },
      ], dir)
      expect(overlaps).toHaveLength(1)
      expect(overlaps[0].components).toEqual(expect.arrayContaining(['src/fields', 'src/modules']))
      expect(formatOverlapLine(overlaps[0])).toContain('componentes')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('detecta package.json, lockfile y migraciones compartidas', async () => {
    const dir = makeDir()
    try {
      writeTicket(dir, 'A', {
        impl: { files_modified: ['package.json', 'yarn.lock', 'db/migrations/001.sql'] },
      })
      writeTicket(dir, 'B', {
        impl: { files_modified: ['package.json', 'yarn.lock', 'db/migrations/002.sql'] },
      })
      const overlaps = await findTicketOverlap([
        { jira_id: 'A', status: 'paused' },
        { jira_id: 'B', status: 'in_progress' },
      ], dir)
      expect(overlaps[0].shared).toEqual(expect.arrayContaining(['package.json', 'yarn.lock']))
      expect(overlaps[0].components).toContain('db/migrations')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('detecta contratos de discovery y no marca tickets independientes', async () => {
    const dir = makeDir()
    try {
      writeTicket(dir, 'A', {
        impl: { files_modified: ['src/a/one.ts'] },
        discovery: { contracts: [{ name: 'api.customer' }] },
      })
      writeTicket(dir, 'B', {
        impl: { files_modified: ['src/b/two.ts'] },
        discovery: { contracts: [{ name: 'api.customer' }] },
      })
      writeTicket(dir, 'C', {
        impl: { files_modified: ['docs/readme.md'] },
      })
      const overlaps = await findTicketOverlap([
        { jira_id: 'A', status: 'paused' },
        { jira_id: 'B', status: 'paused' },
        { jira_id: 'C', status: 'paused' },
      ], dir)
      const ab = overlaps.find(o => o.a === 'A' && o.b === 'B')
      expect(ab.contracts).toContain('api.customer')
      expect(overlaps.some(o => o.a === 'C' || o.b === 'C')).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  test('la huella ignora progress/<ticket>/ y solo usa tickets paused/in_progress', async () => {
    const dir = makeDir()
    try {
      writeTicket(dir, 'A', {
        impl: { files_modified: ['progress/A/impl.json', 'src/shared/a.ts'] },
      })
      writeTicket(dir, 'B', {
        impl: { files_modified: ['progress/B/impl.json', 'src/shared/b.ts'] },
      })
      const footprint = await collectTicketFootprint({ jira_id: 'A' }, dir)
      expect(footprint.paths.has('progress/A/impl.json')).toBe(false)
      expect(footprint.components.has('src/shared')).toBe(true)

      const overlaps = await findTicketOverlap([
        { jira_id: 'A', status: 'paused' },
        { jira_id: 'B', status: 'done' },
      ], dir)
      expect(overlaps).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
