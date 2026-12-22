import axios from 'axios'

let _client = null

export function initJiraClient(mcpConfig) {
  const { base_url, email, token } = mcpConfig.jira
  _client = axios.create({
    baseURL: `${base_url}/rest/api/3`,
    auth: { username: email, password: token },
    headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
  })
  return _client
}

function client() {
  if (!_client) throw new Error('Jira client not initialized. Call initJiraClient() first.')
  return _client
}

// ─── Tickets ─────────────────────────────────────────────────────────────────

export async function getTicket(id) {
  const res = await client().get(`/issue/${id}`, {
    params: { fields: 'summary,description,status,labels,parent,subtasks,issuelinks,issuetype,assignee,priority,customfield_10014' }
  })
  return res.data
}

export async function getChildren(parentId) {
  const issues = []
  let nextPageToken = null
  // Jira Cloud paginate con nextPageToken. Sin esto, un épico con >100 hijos
  // hacía que el dedup no viera los últimos y creara duplicados (A-50).
  for (;;) {
    const res = await client().post('/search/jql', {
      jql: `parent = ${parentId} ORDER BY created ASC`,
      fields: ['summary', 'description', 'status', 'labels', 'issuetype', 'parent'],
      maxResults: 100,
      ...(nextPageToken ? { nextPageToken } : {}),
    })
    issues.push(...(res.data.issues ?? []))
    nextPageToken = res.data.nextPageToken ?? null
    if (!nextPageToken) break
    if (issues.length > 2000) break // guarda contra loops del tracker
  }
  return issues
}

// Los trackers nombran distinto el mismo rol lógico. El CLI resuelve el
// nombre real con un mapa por proyecto; el default cubre Jira, donde el tipo
// de sub-tarea se llama "Subtask" y no "Sub-task" (A-26).
const DEFAULT_ISSUE_TYPE_MAP = { 'Sub-task': 'Subtask' }

export function resolveIssueType(requested, mapping = {}) {
  const name = String(requested ?? '').trim()
  const merged = { ...DEFAULT_ISSUE_TYPE_MAP, ...(mapping ?? {}) }
  const norm = (s) => String(s).toLowerCase().replace(/[\s_-]+/g, '')
  const hit = Object.entries(merged).find(([key]) => norm(key) === norm(name))
  if (hit) return hit[1]
  return name || 'Task'
}

export async function createIssue(data) {
  try {
    const res = await client().post('/issue', { fields: data })
    return res.data
  } catch (err) {
    // El cuerpo del error del tracker es la causa accionable; sin él, un 400
    // queda como "Request failed with status code 400" (A-26).
    const body = err?.response?.data
    const detail = body ? JSON.stringify(body) : err.message
    const wrapped = new Error(`Jira createIssue failed: ${detail}`)
    wrapped.response = err.response
    throw wrapped
  }
}

export async function updateIssue(id, fields) {
  await client().put(`/issue/${id}`, { fields })
}

// ─── Comments ────────────────────────────────────────────────────────────────

export async function addComment(id, text) {
  await client().post(`/issue/${id}/comment`, {
    body: {
      type: 'doc', version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
    }
  })
}

// ─── Transitions ─────────────────────────────────────────────────────────────

export async function getTransitions(id) {
  const res = await client().get(`/issue/${id}/transitions`)
  return res.data.transitions ?? []
}

export async function doTransition(id, transitionId) {
  await client().post(`/issue/${id}/transitions`, {
    transition: { id: transitionId }
  })
}

// ─── Statuses ────────────────────────────────────────────────────────────────

export async function getAllStatuses(projectKey) {
  const res = await client().get(`/project/${projectKey}/statuses`)
  return res.data
}

// ─── Issue links ─────────────────────────────────────────────────────────────

export async function getLinkedIssues(id) {
  const ticket = await getTicket(id)
  return ticket.fields.issuelinks ?? []
}

export async function getIssueLinkTypes() {
  const res = await client().get('/issueLinkType')
  return res.data.issueLinkTypes ?? []
}

// Resuelve el nombre real del link type comparando sin importar mayúsculas,
// contra nombre Y descripciones (la API compara `type.name` exacto y responde
// 404 si difiere: 'tests' vs 'Tests', o 'relates to' —descripción— vs 'Relates').
export async function resolveLinkTypeName(linkType) {
  try {
    const types = await getIssueLinkTypes()
    const want = linkType.toLowerCase()
    const match = types.find(t =>
      t.name?.toLowerCase() === want ||
      t.outward?.toLowerCase() === want ||
      t.inward?.toLowerCase() === want
    )
    return match?.name ?? linkType
  } catch {
    return linkType // best-effort: si el listado falla, intentar con el nombre dado
  }
}

export async function addIssueLink(inwardId, outwardId, linkType = 'tests') {
  const resolved = await resolveLinkTypeName(linkType)
  await client().post('/issueLink', {
    type: { name: resolved },
    inwardIssue: { key: inwardId },
    outwardIssue: { key: outwardId },
  })
}

export async function deleteIssueLink(linkId) {
  await client().delete(`/issueLink/${linkId}`)
}

// ─── Labels ──────────────────────────────────────────────────────────────────

export async function getLabels(id) {
  const ticket = await getTicket(id)
  return ticket.fields.labels ?? []
}

export async function setLabels(id, labels) {
  await client().put(`/issue/${id}`, { fields: { labels } })
}

// ─── Current user ────────────────────────────────────────────────────────────

export async function getMyself() {
  const res = await client().get('/myself')
  return res.data
}

// ─── Search (JQL) ────────────────────────────────────────────────────────────

export async function search(jql, fields = 'summary,status,labels,issuetype,assignee,priority') {
  const res = await client().post('/search/jql', {
    jql,
    fields: fields.split(','),
    maxResults: 100
  })
  return res.data.issues ?? []
}

// ─── Test connectivity ───────────────────────────────────────────────────────

export async function ping() {
  try {
    await getMyself()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err.message }
  }
}
