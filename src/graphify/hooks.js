import fsExtra from 'fs-extra'
const { writeFile, readFile, ensureDir, chmod, pathExists } = fsExtra
import { join } from 'path'
import chalk from 'chalk'

// `--background` delega el desprendimiento al CLI (spawn detached), así el
// hook no depende de que el shell soporte `&` (cmd.exe, PowerShell, sh).
const HOOK = (level) => `#!/bin/sh\nharness graphify-index --level ${level} --background\n`

// Pre-commit: bloquea commits que fotografíen estado corrupto (dual
// in_progress, JSON ilegible, marcadores). Es la defensa contra los "full
// commit" manuales en main que luego revientan getActive. Bypass consciente:
// git commit --no-verify.
const PRE_COMMIT = `#!/bin/sh\nharness doctor --hook || { echo "harness doctor bloqueó el commit (bypass: git commit --no-verify)" >&2; exit 1; }\n`

// Firma de hooks que el CLI considera propios. Un hook viejo del CLI se
// migra; uno del usuario se respeta y solo se avisa.
export const HARNESS_HOOK_SIGNATURES = [
  'harness graphify-index',
  'harness doctor',
  'harness-sdd-cli',
]

export function isHarnessOwnedHook(content) {
  const text = String(content ?? '')
  return HARNESS_HOOK_SIGNATURES.some(sig => text.includes(sig))
}

export async function installGitHooks(cwd = process.cwd()) {
  const hooksDir = join(cwd, '.git', 'hooks')
  if (!await pathExists(join(cwd, '.git'))) {
    console.log(chalk.gray('  [Graphify] No es un repo git — hooks no instalados'))
    return { installed: [], migrated: [], skipped: [] }
  }
  await ensureDir(hooksDir)
  const installed = []
  const migrated = []
  const skipped = []

  for (const { file, level } of [{ file: 'post-commit', level: 2 }, { file: 'post-merge', level: 2 }]) {
    const p = join(hooksDir, file)
    const expected = HOOK(level)
    if (await pathExists(p)) {
      const current = await readFile(p, 'utf8').catch(() => '')
      if (current.trim() === expected.trim()) continue
      if (isHarnessOwnedHook(current)) {
        await writeFile(p, expected, 'utf8')
        await chmod(p, '755')
        migrated.push(file)
        console.log(chalk.gray(`  [Graphify] ${file} migrado a --background`))
        continue
      }
      skipped.push(file)
      console.log(chalk.yellow(
        `  [Graphify] ${file} es un hook propio del proyecto — no se pisa. ` +
        `Agrega "harness graphify-index --level ${level} --background" a mano si falta.`
      ))
      continue
    }
    await writeFile(p, expected, 'utf8')
    await chmod(p, '755')
    installed.push(file)
  }

  const pre = join(hooksDir, 'pre-commit')
  if (!await pathExists(pre)) {
    await writeFile(pre, PRE_COMMIT, 'utf8')
    await chmod(pre, '755')
    installed.push('pre-commit')
    console.log(chalk.gray('  [Harness] pre-commit instalado (bloquea estado corrupto; bypass: --no-verify)'))
  } else {
    const current = await readFile(pre, 'utf8').catch(() => '')
    if (current.trim() !== PRE_COMMIT.trim() && isHarnessOwnedHook(current)) {
      await writeFile(pre, PRE_COMMIT, 'utf8')
      await chmod(pre, '755')
      migrated.push('pre-commit')
      console.log(chalk.gray('  [Harness] pre-commit migrado a la versión actual'))
    } else if (current.trim() !== PRE_COMMIT.trim()) {
      skipped.push('pre-commit')
      console.log(chalk.gray('  [Harness] pre-commit propio del proyecto — no se pisa'))
    }
  }
  console.log(chalk.gray('  [Graphify] Git hooks instalados (post-commit, post-merge)'))
  return { installed, migrated, skipped }
}
