# Bloque 14 — GitHub Client

Lee: specs/v1/requirements.md R20.6-R20.8, specs/v1/design.md D16 sección branch management.

## Dependencias
```bash
npm install @octokit/rest
```

## T14.1 — src/github/client.js

```js
import { Octokit } from '@octokit/rest'

let _octokit = null
let _owner   = null
let _repo    = null

export function initGitHubClient(token, owner, repo) {
  _octokit = new Octokit({ auth: token })
  _owner   = owner
  _repo    = repo
}

function client() {
  if (!_octokit) throw new Error('GitHub client no inicializado. Llama initGitHubClient() primero.')
  return _octokit
}

export async function createPR({ title, head, base = 'main', body = '' }) {
  const res = await client().pulls.create({ owner: _owner, repo: _repo, title, head, base, body })
  return res.data
}

export async function mergePR(prNumber, mergeMethod = 'squash') {
  const res = await client().pulls.merge({
    owner: _owner, repo: _repo,
    pull_number: prNumber,
    merge_method: mergeMethod
  })
  return res.data
}

export async function createTag(tag, sha, message = '') {
  await client().git.createTag({
    owner: _owner, repo: _repo,
    tag, message: message || tag,
    object: sha, type: 'commit'
  })
  await client().git.createRef({
    owner: _owner, repo: _repo,
    ref: `refs/tags/${tag}`, sha
  })
}

export async function getLatestCommitSha(branch = 'main') {
  const res = await client().repos.getBranch({ owner: _owner, repo: _repo, branch })
  return res.data.commit.sha
}

export async function getRepo() {
  const res = await client().repos.get({ owner: _owner, repo: _repo })
  return res.data
}

export function buildPRBody(featureId, ticket, review) {
  return [
    `## ${ticket?.fields?.summary ?? featureId}`,
    ``,
    `**Jira:** ${featureId}`,
    `**Tipo:** ${ticket?.fields?.issuetype?.name ?? 'Task'}`,
    ``,
    review?.findings?.length
      ? `### Notas del reviewer\n${review.findings.map(f => `- ${f}`).join('\n')}`
      : '',
  ].filter(Boolean).join('\n')
}
```

## T14.2 — Actualizar src/commands/approve.js — gate merge

En la función `approveMerge`, reemplaza el paso de git merge con:

```js
// Inicializar GitHub client
import { initGitHubClient, createPR, mergePR, createTag, getLatestCommitSha, buildPRBody } from '../github/client.js'

// En approveMerge():
const { mcp, harness } = await loadConfig(cwd)
if (!mcp.github?.token) {
  console.log(chalk.yellow('\n⚠ GitHub token no configurado en mcp.config.json'))
  console.log(chalk.yellow('  Ejecuta el merge manualmente y luego harness sync\n'))
} else {
  const [owner, repo] = (harness.project?.github_repo ?? '/').split('/')
  initGitHubClient(mcp.github.token, owner, repo)

  const review = await readOutput('reviewer', featureId, cwd)

  // 1. Crear PR
  const spinner = ora('Creando Pull Request...').start()
  const pr = await createPR({
    title: `${featureId}: ${ticket.fields.summary}`,
    head: featureId,
    base: 'main',
    body: buildPRBody(featureId, ticket, review)
  })
  spinner.succeed(`PR #${pr.number} creado`)

  // 2. Squash merge
  const mergeSpinner = ora('Ejecutando squash merge...').start()
  await mergePR(pr.number, 'squash')
  mergeSpinner.succeed('Squash merge completado')

  // 3. Limpieza local
  const git = simpleGit(cwd)
  await git.checkout('main')
  await git.pull('origin', 'main')
  await git.deleteLocalBranch(featureId, true) // solo local

  // 4. Crear tag de versión
  const sha = await getLatestCommitSha('main')
  const version = await bumpVersion(cwd)
  await createTag(version, sha, `Release ${version}: ${ticket.fields.summary}`)
  console.log(chalk.green(`  ✓ Tag ${version} creado`))
}
```

Implementa también `bumpVersion(cwd)`:
```js
async function bumpVersion(cwd) {
  const pkgPath = join(cwd, 'package.json')
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
  const parts = (pkg.version ?? '0.0.0').split('.').map(Number)
  parts[2]++ // patch bump
  pkg.version = parts.join('.')
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
  return `v${pkg.version}`
}
```

## Verificación

```bash
node --input-type=module << 'EOF'
import './src/github/client.js'
console.log('GitHub client carga sin errores ✓')
EOF
```
