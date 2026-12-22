import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'fs/promises'
import { createHash } from 'crypto'
import { auditCore } from '../../src/graphify/audit.js'

async function addLesson(root, name) {
  const dir = join(root, 'lessons', name, 'v1')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '.core.md'), '# Lesson\n\n## Qué pasó\n\nalgo\n', 'utf8')
  await writeFile(join(dir, 'meta.json'), JSON.stringify({ status: 'active', version: 'v1', category: 'lesson', name }), 'utf8')
}

describe('core audit — bootstrap de conocimiento existente', () => {
  let cwd, root
  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-audit-cwd-'))
    root = await mkdtemp(join(os.tmpdir(), 'harness-audit-core-'))
    await mkdir(join(cwd, 'docs'), { recursive: true })
    await writeFile(join(cwd, 'docs', 'lecciones.md'), '# Lecciones\n\n## Uno\n\n## Dos\n', 'utf8')
  })
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  })

  test('avisa si hay docs de lecciones y el core no tiene lecciones', async () => {
    const audit = await auditCore({ root, cwd })
    expect(audit.docs.some(d => d.path === 'docs/lecciones.md')).toBe(true)
    expect(audit.warnings.join(' ')).toContain('bootstrap pendiente')
  })

  test('no avisa si la categoría ya tiene artefactos', async () => {
    await addLesson(root, 'default-value')
    const audit = await auditCore({ root, cwd })
    expect(audit.counts.lesson).toBe(1)
    expect(audit.warnings.some(w => w.includes('docs/lecciones.md'))).toBe(false)
  })

  test('reporta metadata faltante y divergencia de la fuente', async () => {
    const source = join(cwd, 'docs', 'source.md')
    await writeFile(source, '# Fuente\n\n## Sección\n\nvalor 1\n', 'utf8')
    const artifactBytes = Buffer.from('# Component\n\n## Descripción\n\nx\n')
    const sha = createHash('sha256').update(artifactBytes).digest('hex')
    const sourceSha = createHash('sha256').update(await readFile(source)).digest('hex')
    const dir = join(root, 'components', 'demo', 'v1')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, '.core.md'), '# Component\n', 'utf8')
    await writeFile(join(dir, 'meta.json'), JSON.stringify({
      status: 'active', version: 'v1', category: 'component', name: '',
      source: 'docs/source.md', source_sha256: sourceSha,
      artifact_sha256: sha,
    }), 'utf8')

    let audit = await auditCore({ root, cwd })
    expect(audit.metadata_issues.some(issue => issue.code === 'name_missing')).toBe(true)
    expect(audit.metadata_issues.some(issue => issue.code === 'applies_to_missing')).toBe(true)
    expect(audit.divergences).toEqual([])

    await writeFile(source, '# Fuente\n\n## Sección\n\nvalor 2\n', 'utf8')
    audit = await auditCore({ root, cwd })
    expect(audit.divergences.some(item => item.code === 'source_changed')).toBe(true)
  })
})
