// Contrato de capabilities por rol. No es una lista de herramientas sueltas:
// define qué acción puede hacer cada rol y cómo se mapea a cada harness.
//
// OpenCode permite reglas por comando; Claude no permite acotar comandos por
// subagente. En Claude, `run_checks` y `graphify_context` degradan a "sin Bash"
// y el gate sigue siendo el ejecutor autoritativo. Esa limitación es explícita.

export const ROLE_CAPABILITIES = Object.freeze({
  leader: ['orchestrate'],
  discovery: ['read_source', 'search_source', 'inspect_env', 'write_discovery', 'graphify_context', 'mcp_read'],
  spec_author: ['read_source', 'write_specs', 'graphify_context', 'mcp_read'],
  // `write_core_artifact` es la capability que habilita `harness core-template*`
  // (core_template en el contrato P-1). El arquitecto solo usa comandos
  // `harness ...` explícitos: graphify/core/mcp read-only; sin shell genérico.
  arquitecto: ['read_source', 'write_architecture', 'graphify_context', 'write_core_artifact', 'mcp_read'],
  implementer: ['read_source', 'write_source', 'run_checks', 'run_build', 'graphify_context', 'write_core_artifact', 'mcp_read'],
  programador: ['read_source', 'write_source', 'run_checks', 'run_build', 'db_query', 'graphify_context', 'write_core_artifact', 'mcp_read'],
  // QA puede usar MCP read-only para verificar metadata/estado y MCP write en
  // tests mutantes (sandbox/test + cleanup); el server igual debe tener
  // `allow_write: true` y el proyecto puede revocarla con `deny: ['mcp_write']`.
  qa: ['read_source', 'write_matrix', 'run_checks', 'graphify_context', 'write_core_artifact', 'mcp_read', 'mcp_write'],
  reviewer: ['read_source', 'write_review', 'read_execution', 'verify_review', 'graphify_context', 'mcp_read'],
})

export const CAPABILITY_DEFS = Object.freeze({
  orchestrate: { tools: ['Read', 'Write', 'Bash'], opencode: { read: 'allow', edit: 'ask', bash: { 'harness *': 'allow', '*': 'deny' } } },
  read_source: { tools: ['Read'], opencode: { read: 'allow' } },
  search_source: { tools: ['Grep', 'Glob'], opencode: { grep: 'allow', glob: 'allow' } },
  inspect_env: { tools: ['Read'], opencode: { read: 'allow' } },
  write_specs: { tools: ['Write'], opencode: { edit: 'ask' } },
  write_architecture: { tools: ['Write'], opencode: { edit: 'ask' } },
  write_matrix: { tools: ['Write'], opencode: { edit: 'ask' } },
  write_discovery: { tools: ['Write'], opencode: { edit: 'ask' } },
  write_review: { tools: ['Write'], opencode: { edit: 'ask' } },
  write_source: { tools: ['Write', 'Edit'], opencode: { edit: 'allow' } },
  read_execution: { tools: ['Read'], opencode: { read: 'allow' } },
  verify_review: {
    tools: ['Bash'],
    opencode: {
      bash: {
        'harness qa-validate --status*': 'allow',
        'harness qa-validate --verify*': 'allow',
        'git diff*': 'allow',
        'git status*': 'allow',
      },
    },
    claudeTools: [],
  },
  graphify_context: {
    tools: ['Bash'],
    opencode: {
      bash: {
        'harness graphify-query*': 'allow',
        'harness core list*': 'allow',
        'harness core show*': 'allow',
      },
    },
    claudeTools: [],
  },
  write_core_artifact: {
    tools: ['Bash'],
    opencode: { bash: { 'harness core-template*': 'allow' } },
    claudeTools: [],
    fallback: 'write-direct',
  },
  run_checks: {
    tools: ['Bash'],
    opencode: { bash: { 'harness qa-validate*': 'allow' } },
    claudeTools: [],
    fallback: 'gate2',
  },
  run_build: {
    tools: ['Bash'],
    opencode: { bash: { '*': 'ask' } },
    claudeTools: ['Bash'],
    fallback: 'unbounded',
  },
  db_query: {
    tools: ['Bash'],
    opencode: { bash: { '*': 'ask' } },
    claudeTools: ['Bash'],
    fallback: 'project-policy',
  },
  // Broker MCP genérico: solo lectura por defecto (el CLI bloquea tools que no
  // estén en read_only_tools). `mcp_write` es una capability separada: QA la
  // trae para ejecutar tests MCP mutantes/ejecución en sandbox; el resto de
  // roles la recibe solo por grant explícito del proyecto. Aun así el broker
  // exige `allow_write: true` y tools clasificadas write.
  mcp_read: {
    tools: ['Bash'],
    opencode: {
      bash: {
        'harness mcp list*': 'allow',
        'harness mcp tools*': 'allow',
        'harness mcp call*': 'allow',
      },
    },
    claudeTools: [],
    fallback: 'project-policy',
  },
  mcp_write: {
    tools: ['Bash'],
    opencode: {
      bash: {
        'harness mcp exec*': 'allow',
      },
    },
    claudeTools: [],
    fallback: 'project-policy',
  },
})

export function capabilitiesForRole(roleName) {
  return ROLE_CAPABILITIES[roleName] ?? []
}

export function capabilitiesFor(roleName) {
  return capabilitiesForRole(roleName).map(id => ({ id, ...(CAPABILITY_DEFS[id] ?? {}) }))
}

export function roleHas(roleName, capability) {
  return capabilitiesForRole(roleName).includes(capability)
}

// Claude: solo se pueden filtrar tools, no comandos por subagente.
export function claudeToolsForRole(roleName, baseTools = []) {
  const caps = capabilitiesForRole(roleName)
  if (caps.length === 0) return [...baseTools]
  const tools = new Set()
  for (const cap of caps) {
    const def = CAPABILITY_DEFS[cap]
    const list = def?.claudeTools ?? def?.tools ?? []
    for (const tool of list) tools.add(tool)
  }
  return [...tools]
}

// OpenCode: se construye un `permission` por rol. Las reglas de bash se
// combinan; las denies de test directo y git se agregan al final. `config`
// opcional aplica overrides de `agents.capabilities` (mapa efectivo).
export function opencodePermissionsForRole(roleName, extraDenies = [], config = null) {
  const caps = effectiveCapabilities({ config: config ?? {}, role: roleName }).grant
  if (caps.length === 0) return null
  const perm = { read: 'deny', edit: 'deny', bash: null }
  let bash = null
  for (const cap of caps) {
    const def = CAPABILITY_DEFS[cap]
    const oc = def?.opencode ?? {}
    if (oc.read) perm.read = oc.read
    if (oc.edit) perm.edit = oc.edit
    if (oc.grep) perm.grep = oc.grep
    if (oc.glob) perm.glob = oc.glob
    if (oc.bash) {
      bash = bash ?? {}
      Object.assign(bash, oc.bash)
    }
  }
  if (bash) {
    // Orden canónico: catch-all primero (aunque la capability no lo declare),
    // luego allows específicos, luego denies duras. Sin esto, el catch-all
    // agregado al final eclipsa los allows y deja a QA/discovery/spec_author
    // sin los comandos que su contrato promete.
    const ordered = {}
    ordered['*'] = bash['*'] ?? 'deny'
    for (const [key, value] of Object.entries(bash)) {
      if (key !== '*') ordered[key] = value
    }
    for (const deny of extraDenies ?? []) ordered[deny] = 'deny'
    // Lecturas de git que el guardrail anti-destructivo no debe bloquear.
    // Van después de las denies duras para que el allow de lectura gane.
    for (const pattern of ['git tag --list*', 'git tag --sort*', 'git tag -l*']) {
      ordered[pattern] = 'allow'
    }
    // Las preguntas son leader-only también por CLI, no solo por `question`.
    if (roleName !== 'leader') ordered['harness questions*'] = 'deny'
    perm.bash = ordered
  }
  if (!perm.bash) perm.bash = 'deny'
  // Solo el leader abre preguntas humanas. En OpenCode V2 `question` es una
  // acción de permiso; en runners que no la soportan queda además el contrato
  // de prompt (subagentes escriben open_questions).
  perm.question = roleName === 'leader' ? 'allow' : 'deny'
  return perm
}

// OpenCode V2 usa una lista ordenada `permissions` con action/resource/effect.
// La mantenemos junto al mapa V1 para que ambos formatos apliquen el mismo
// contrato, incluido `question` (leader allow, subagentes deny).
export function opencodeV2PermissionsForRole(roleName, extraDenies = [], config = null) {
  const perm = opencodePermissionsForRole(roleName, extraDenies, config)
  if (!perm) return []
  const rules = []
  const add = (action, resource, effect) => {
    if (!effect) return
    rules.push({ action, resource: String(resource), effect })
  }
  for (const action of ['read', 'edit', 'glob', 'grep']) {
    if (perm[action]) add(action, '*', perm[action])
  }
  if (typeof perm.bash === 'string') {
    add('shell', '*', perm.bash)
  } else if (perm.bash && typeof perm.bash === 'object') {
    for (const [pattern, effect] of Object.entries(perm.bash)) add('shell', pattern, effect)
  }
  if (perm.question) add('question', '*', perm.question)
  return rules
}

export function capabilityLimitations(roleName) {
  const caps = capabilitiesForRole(roleName)
  const limitations = []
  if (caps.includes('run_checks')) {
    limitations.push('Claude: sin Bash por subagente; run_checks degrada a Gate 2.')
  }
  if (caps.includes('graphify_context')) {
    limitations.push('Claude: graphify_context se lee desde graphify_context.md, sin Bash.')
  }
  if (caps.includes('write_core_artifact')) {
    limitations.push('Claude: write_core_artifact degrada a escritura directa del .core.md, sin Bash.')
  }
  if (caps.includes('db_query') || caps.includes('run_build')) {
    limitations.push('Bash de build/DB es policy del proyecto; no hay allowlist universal.')
  }
  return limitations
}

// ─── Configuración de capabilities (M22.5) ──────────────────────────────────

export const ALL_CAPABILITIES = Object.freeze(Object.keys(CAPABILITY_DEFS))

// Capabilities que un rol NO puede recibir por config: rompen el contrato de
// seguridad (M22.3). Se descartan aunque la config las grant.
const ROLE_FORBIDDEN = Object.freeze({
  qa: ['write_source'],
  reviewer: ['write_source'],
})

function isKnownCapability(id) {
  return Object.prototype.hasOwnProperty.call(CAPABILITY_DEFS, id)
}

export function validateCapabilityOverrides({ config = {}, role } = {}) {
  const overrides = config?.agents?.capabilities?.[role] ?? {}
  const errors = []
  const grant = []
  const deny = []
  for (const id of overrides.grant ?? []) {
    if (!isKnownCapability(id)) errors.push(`capability desconocida: ${id}`)
    else grant.push(id)
  }
  for (const id of overrides.deny ?? []) {
    if (!isKnownCapability(id)) errors.push(`capability desconocida: ${id}`)
    else deny.push(id)
  }
  return { grant, deny, errors }
}

// Mapa efectivo por rol: base + config.grant − config.deny, con invariantes de
// seguridad. `deny` explícito gana; un grant prohibido se descarta.
export function effectiveCapabilities({ config = {}, role, platform = 'opencode' } = {}) {
  const base = new Set(capabilitiesForRole(role))
  const { grant, deny, errors } = validateCapabilityOverrides({ config, role })
  for (const id of grant) base.add(id)
  for (const id of deny) base.delete(id)
  for (const id of ROLE_FORBIDDEN[role] ?? []) base.delete(id)
  const capabilities = [...base]
  return {
    role,
    platform,
    grant: capabilities,
    deny: deny.filter(id => !capabilities.includes(id)),
    fallback: platform === 'claude' ? capabilityLimitations(role) : [],
    errors,
  }
}

// Auditoría de wrappers vs mapa efectivo (M22.5). `wrappers` =
// { [role]: { capabilities: [...] } }. Devuelve problemas de drift.
export function auditCapabilities({ config = {}, wrappers = {} } = {}) {
  const problems = []
  for (const role of Object.keys(ROLE_CAPABILITIES)) {
    const effective = effectiveCapabilities({ config, role })
    const wrapper = wrappers[role]
    if (!wrapper || !Array.isArray(wrapper.capabilities)) continue
    const expected = [...effective.grant].sort()
    const actual = [...new Set(wrapper.capabilities)].sort()
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      problems.push({ role, expected, actual, hint: 'harness regenerate-agents' })
    }
  }
  return problems
}
