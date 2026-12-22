import { Octokit } from '@octokit/rest'
import { formatFinding } from '../qa/reviewFindings.js'

let _octokit = null
let _owner   = null
let _repo    = null

export function initGitHubClient(token, owner, repo) {
  _octokit = new Octokit({ auth: token })
  _owner   = owner
  _repo    = repo
}

function gh() {
  if (!_octokit) throw new Error('GitHub client no inicializado. Llama initGitHubClient() primero.')
  return _octokit
}

export async function createPR({ title, head, base = 'main', body = '' }) {
  const res = await gh().pulls.create({ owner: _owner, repo: _repo, title, head, base, body })
  return res.data
}

export async function mergePR(prNumber, mergeMethod = 'squash') {
  const res = await gh().pulls.merge({
    owner: _owner, repo: _repo,
    pull_number: prNumber,
    merge_method: mergeMethod,
  })
  return res.data
}

// Busca un PR por branch head (para retomar reruns tras fallo parcial o merge manual)
export async function findPRByHead(head, state = 'open') {
  const res = await gh().pulls.list({
    owner: _owner, repo: _repo,
    head: `${_owner}:${head}`,
    state,
  })
  return res.data[0] ?? null
}

export async function getPR(prNumber) {
  const res = await gh().pulls.get({ owner: _owner, repo: _repo, pull_number: prNumber })
  return res.data
}

// PR ya mergeado para este head, si existe (para retomar reruns)
export async function findMergedPR(head) {
  const closed = await findPRByHead(head, 'closed').catch(() => null)
  if (!closed) return null
  const full = await getPR(closed.number).catch(() => null)
  return full?.merged_at ? full : null
}

export async function tagExists(tag) {
  try {
    await gh().git.getRef({ owner: _owner, repo: _repo, ref: `tags/${tag}` })
    return true
  } catch {
    return false
  }
}

export async function getLatestCommitSha(branch = 'main') {
  const res = await gh().repos.getBranch({ owner: _owner, repo: _repo, branch })
  return res.data.commit.sha
}

export async function createTag(tag, sha, message = '') {
  const tagObj = await gh().git.createTag({
    owner: _owner, repo: _repo,
    tag, message: message || tag,
    object: sha, type: 'commit',
  })
  await gh().git.createRef({
    owner: _owner, repo: _repo,
    ref: `refs/tags/${tag}`, sha: tagObj.data.sha,
  })
}

export async function getRepo() {
  const res = await gh().repos.get({ owner: _owner, repo: _repo })
  return res.data
}

export function buildPRBody(featureId, ticket, review) {
  const lines = [
    `## ${ticket?.fields?.summary ?? featureId}`,
    '',
    `**Jira:** ${featureId}`,
    `**Tipo:** ${ticket?.fields?.issuetype?.name ?? 'Task'}`,
  ]
  if (review?.findings?.length) {
    lines.push('', '### Notas del reviewer')
    review.findings.forEach(f => lines.push(`- ${formatFinding(f)}`))
  }
  return lines.join('\n')
}
