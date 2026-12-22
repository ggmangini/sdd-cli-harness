import os from 'os'
import { join } from 'path'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'fs/promises'
import { getAgentRoles } from '../../src/scaffold/agentRoles.js'
import { contentHash } from '../../src/project/tooling.js'
import { checkAgentPrompts, backupAgentArtifacts } from '../../src/scaffold/agentArtifacts.js'

describe('agentArtifacts — deriva de prompts', () => {
  let cwd
  beforeEach(async () => {
    cwd = await mkdtemp(join(os.tmpdir(), 'harness-agents-'))
    await mkdir(join(cwd, '.harness', 'agents', 'prompts'), { recursive: true })
  })
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  test('detecta prompts que difieren del generado', async () => {
    const roles = getAgentRoles()
    await writeFile(join(cwd, '.harness', 'agents', 'prompts', 'leader.md'), roles.leader.prompt, 'utf8')
    let res = await checkAgentPrompts(cwd)
    expect(res.different.map(d => d.name)).not.toContain('leader')
    expect(res.missing.length).toBeGreaterThan(0)

    await writeFile(join(cwd, '.harness', 'agents', 'prompts', 'leader.md'), 'custom\n', 'utf8')
    res = await checkAgentPrompts(cwd)
    expect(res.different.map(d => d.name)).toContain('leader')
  })

  test('allowlist legacy ignora prompts personalizados a propósito', async () => {
    await writeFile(join(cwd, '.harness', 'agents', 'prompts', 'leader.md'), 'custom\n', 'utf8')
    const res = await checkAgentPrompts(cwd, { promptOverrides: ['leader'] })
    expect(res.different.map(d => d.name)).not.toContain('leader')
    expect(res.legacy.map(d => d.name)).toContain('leader')
  })

  test('legacy con hash de CLI es drift actualizable, no personalización', async () => {
    const file = join(cwd, '.harness', 'agents', 'prompts', 'leader.md')
    const rel = '.harness/agents/prompts/leader.md'
    await writeFile(file, 'generado viejo\n', 'utf8')
    const res = await checkAgentPrompts(cwd, {
      promptOverrides: ['leader'],
      manifestHashes: { [rel]: contentHash('generado viejo\n') },
    })
    expect(res.different.map(d => d.name)).toContain('leader')
    expect(res.different.find(d => d.name === 'leader').customized).toBe(false)
    expect(res.legacy.map(d => d.name)).not.toContain('leader')
  })

  test('docContracts participa del prompt esperado (doctor debe pasarlo)', async () => {
    const docContracts = {
      'docs/runbook.md': { maintainer: 'leader', readers: ['leader'], updateWhen: 'cambia el runbook' },
    }
    const roles = getAgentRoles({ docContracts })
    await writeFile(join(cwd, '.harness', 'agents', 'prompts', 'leader.md'), roles.leader.prompt, 'utf8')
    const withContracts = await checkAgentPrompts(cwd, { docContracts })
    expect(withContracts.different.map(d => d.name)).not.toContain('leader')
    const withoutContracts = await checkAgentPrompts(cwd)
    expect(withoutContracts.different.map(d => d.name)).toContain('leader')
  })

  test('backup copia el tooling antes de regenerar', async () => {
    await writeFile(join(cwd, '.harness', 'agents', 'prompts', 'leader.md'), 'custom\n', 'utf8')
    const backup = await backupAgentArtifacts(cwd)
    expect(backup).toContain('backup')
    expect(await readFile(join(backup, '.harness', 'agents', 'prompts', 'leader.md'), 'utf8')).toBe('custom\n')
  })

  test('el backup es un único snapshot sobrescrito, no una pila con timestamp', async () => {
    await mkdir(join(cwd, '.harness', 'agents', 'backup', '2020-01-01'), { recursive: true })
    await writeFile(join(cwd, '.harness', 'agents', 'prompts', 'leader.md'), 'v1\n', 'utf8')
    const first = await backupAgentArtifacts(cwd)
    await writeFile(join(cwd, '.harness', 'agents', 'prompts', 'leader.md'), 'v2\n', 'utf8')
    const second = await backupAgentArtifacts(cwd)

    expect(first).toBe(second)
    expect(first).toContain(join('backup', 'latest'))
    expect(await readFile(join(second, '.harness', 'agents', 'prompts', 'leader.md'), 'utf8')).toBe('v2\n')
    expect(await readFile(join(cwd, '.gitignore'), 'utf8')).toContain('.harness/agents/backup/')
    const entries = await readdir(join(cwd, '.harness', 'agents', 'backup'))
    expect(entries).toEqual(['latest'])
  })
})
