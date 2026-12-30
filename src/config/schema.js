import { z } from 'zod'

// ─── Config schemas ────────────────────────────────────────────────────────

export const JiraTransitionsSchema = z.object({
  in_review:   z.string().nullable().default(null),
  in_progress: z.string().nullable().default(null),
  qa_status:   z.string().nullable().default(null),
  reopen:      z.string().nullable().default(null),
  done:        z.string().nullable().default(null),
})

const PromptOverridesSchema = z.union([
  // Legacy: roles con prompt personalizado local en .harness (no versionado).
  z.array(z.string()),
  // Versionado: rol -> path source del override; el CLI compone el prompt.
  z.record(z.string()),
])

export const HarnessConfigSchema = z.object({
  // v2: ausente = config legacy (v1). La migración `config-v1-to-v2` lo escribe.
  config_version: z.number().int().positive().optional(),
  project: z.object({
    // Identidad estable del ?ndice Graphify. Si falta, se usa jira_project
    // y luego name; sin ninguna, Graphify no indexa (no usa 'default').
    graphify_id: z.string().optional(),
    name:         z.string().default(''),
    jira_project: z.string().default(''),
    github_repo:  z.string().default(''), // formato: "owner/repo"
    base_branch:  z.string().optional(),  // default: detectDefaultBranch (main/master)
    // Alias legado usado por algunos proyectos; el loader lo normaliza a base_branch.
    default_branch: z.string().optional(),
    context_docs: z.array(z.string()).optional(), // docs que leen los agentes
    // Roles con prompt personalizado. Array = legacy local; objeto = override
    // versionado { role: source_path }.
    prompt_overrides: PromptOverridesSchema.optional(),
    // Context docs adicionales por rol. `context_docs` sigue siendo global.
    context_docs_by_role: z.record(z.array(z.string())).optional(),
    // Overrides de mantenimiento de context docs (owner/trigger).
    doc_maintenance: z.record(z.object({
      maintainer: z.string().optional(),
      updateWhen: z.string().optional(),
    })).optional(),
    // Contratos de docs propios del proyecto (o metadata extra de docs base).
    // No pueden cambiar required/template/mustNotContain de los docs base.
    doc_contracts: z.record(z.object({
      purpose: z.string().optional(),
      readers: z.array(z.string()).optional(),
      maintainer: z.string().optional(),
      updateWhen: z.string().optional(),
      owner_inferred: z.boolean().optional(),
    })).optional(),
    // Modo de enforcement de deuda documental. `warn` conserva proyectos
    // existentes; `required` bloquea handoffs abiertos en Gate 3.
    doc_review: z.enum(['off', 'warn', 'required']).default('warn'),
    // Frontera source/no-source del proyecto. `harness setup` la declara una
    // vez; el runtime solo la aplica. Sin source_paths la frontera es
    // permisiva (todo lo no non-source) para migrar proyectos existentes.
    source_paths:       z.array(z.string()).optional(),
    source_exceptions:  z.array(z.string()).optional(),
    non_source_paths:   z.array(z.string()).optional(),
    // Estrategia de creación de rama: 'origin' usa origin/<base> fresco;
    // 'local' usa la base local (incluye commits no pusheados).
    branch_source:      z.enum(['local', 'origin']).default('local'),
    // Si la base local está adelantada respecto a origin, no se crea la rama
    // desde origin en silencio: se bloquea y el humano elige.
    require_clean_base: z.boolean().default(true),
    // Rutas que deben existir después del checkout (p. ej. db/, src/, scripts/).
    // Evita arrancar discovery sobre una branch vieja con árbol incompleto.
    required_paths: z.array(z.string()).optional(),
    // Política de merge del proyecto:
    //   'pr'    → exige GitHub; nunca cae a merge local en silencio.
    //   'local' → merge local aunque haya token.
    //   ausente → historial: PR si hay GitHub, local con aviso.
    merge_policy: z.enum(['pr', 'local']).optional(),
    // Nombres reales del tracker para los roles lógicos que usa el CLI
    // (p. ej. { "Sub-task": "Subtask" }). Sin esto, zod descartaba el override
    // y `resolveIssueType` siempre usaba el default (A-26).
    tracker: z.object({
      issue_types: z.record(z.string()).default({}),
    }).optional(),
    // Fuente de versión para el tag de cierre. Default: package.json raíz.
    // `file` permite proyectos no-Node sin ejecutar comandos arbitrarios.
    versioning: z.object({
      provider: z.enum(['package.json', 'file']).optional(),
      file: z.string().optional(),
      pattern: z.string().optional(),
      // Targets de versión opcionales definidos por el proyecto. El CLI no
      // asume productos ni ejes; solo valida lo que el proyecto declara.
      targets: z.record(z.object({
        source: z.string().optional(),
        owner: z.enum(['project', 'cli', 'external']).optional(),
        policy: z.string().optional(),
        // Dónde vive la tarea/ejecutor explícito para targets no-release. El
        // CLI no inventa un executor ni ejecuta comandos arbitrarios.
        executor: z.string().optional(),
      }).passthrough()).optional(),
    }).optional(),
  }),
  resources: z.object({
    min_free_ram_gb: z.number().default(4),
  }).default({}),
  jira: z.object({
    filter_by_assignee:   z.boolean().default(true),
    status_map:           z.record(z.string()).default({}),
    excluded_statuses:    z.array(z.string()).default([]),
    architecture_epic_id: z.string().nullable().default(null),
    transitions:          JiraTransitionsSchema.default({}),
    // Slots que no pueden caer a comentario: si falta la transición, el gate
    // falla en vez de continuar con el estado de Jira desactualizado.
    transitions_required: z.array(z.string()).default([]),
  }),
  graphify: z.object({
    enabled: z.boolean().default(false),
    // Si la colección no existe, reconstruir el índice al iniciar. Apagado por
    // defecto: un repo grande no debe indexarse en cada start sin decisión.
    ensure_on_start: z.boolean().default(false),
    chromadb_url: z.string().optional(),
    ollama_url: z.string().optional(),
    // Presupuesto del contexto inyectado. Lo que no entra completo se difiere
    // a un archivo legible por Read; nunca se recorta un ítem.
    context: z.object({
      // Si no se conoce la ventana del modelo, se asume 250k y se aplica la
      // misma fracción (15%–20%).
      context_window_tokens: z.number().int().positive().default(250000),
      max_context_fraction: z.number().min(0.15).max(0.20).default(0.15),
      // Overrides explícitos; si faltan se derivan de ventana × fracción.
      max_tokens: z.number().int().positive().optional(),
      max_chars: z.number().int().positive().optional(),
      max_items: z.number().int().positive().default(12),
      // Descarta ítems por debajo del corte de similitud. 0 = no descartar.
      // `null` = usar la capa inferior (resolución), no un valor nulo real.
      min_similarity: z.number().min(0).max(1).nullable().default(0.15),
      order: z.array(z.union([z.number(), z.string()])).default([2, 3, 4]),
      levels: z.record(z.object({
        max_items: z.number().int().positive().optional(),
      })).optional(),
      defer_dir: z.string().default('.harness/graphify'),
    }).default({}),
  }).default({}),
  qa: z.object({
    // D7: false = flujo legacy (matriz antes de implementar); true = QA valida
    // la implementación (matriz/suite/TCs en Gate 2). Default false para
    // preservar proyectos existentes y permitir rollback por config.
    post_impl_matrix: z.boolean().default(false),
    // Contrato de aceptación: strict exige basis/static_reason y bloquea
    // cobertura conductual solo estática; legacy conserva matrices viejas.
    acceptance_contract: z.enum(['strict', 'legacy']).default('legacy'),
    // Familia de shell para ejecutar checks. `auto` usa el shell del sistema.
    shell: z.enum(['auto', 'bash', 'sh', 'cmd', 'powershell']).default('auto'),
    // Si es true, Gate 1 exige probe/plan solo para checks dinámicos
    // (live-* o mutating). Los static no se bloquean.
    probe_required: z.boolean().default(true),
    // Si true, Gate 1 puede aprobar una matriz provisional cuando faltan
    // probes/plan; Gate 2 exige que se completen antes de ejecutar.
    provisional_matrix: z.boolean().default(false),
    // Fallback B-07 sin MCP: probe read-only configurado por el proyecto para
    // obtener schema/estado real antes de que QA asevere nombres/campos.
    // `command` (shell read-only) o `mcp` ({server,tool,args}) — al menos uno.
    introspection: z.object({
      // Catálogo automático (default): sin tool declarada, si hay servers MCP
      // disponibles el preflight lista metadata (name/description/inputSchema).
      // `enabled:false` lo desactiva. `command`/`mcp` quedan como fallback
      // legacy explícito (tool call dirigido, evidencia read-only).
      enabled: z.boolean().optional(),
      command: z.string().optional(),
      mcp: z.object({
        server: z.string().min(1),
        tool: z.string().min(1),
        args: z.record(z.unknown()).default({}),
      }).optional(),
      timeout_ms: z.number().int().positive().optional(),
      max_tools: z.number().int().positive().optional(),
      max_schema_chars: z.number().int().positive().optional(),
    }).refine(v => (
      v.enabled !== undefined ||
      Boolean(String(v.command ?? '').trim()) ||
      Boolean(v.mcp) ||
      v.timeout_ms !== undefined ||
      v.max_tools !== undefined ||
      v.max_schema_chars !== undefined
    ), {
      message: 'qa.introspection requiere command, mcp o configuración de catálogo (enabled/timeout_ms/max_tools/max_schema_chars)',
    }).optional(),
    // Presupuesto opcional de matriz (A-02): avisa o bloquea si se excede.
    matrix_budget: z.object({
      max_checks_per_test: z.number().int().positive().nullable().optional(),
      max_checks_per_artifact: z.number().int().positive().nullable().optional(),
      enforce: z.boolean().default(false),
    }).optional(),
    // ── Aliases legacy de lectura. `normalizeConfig` los eleva a `qa.runner`
    // sin borrarlos; se conservan aquí por compatibilidad y se eliminan al
    // escribir v2 (`toV2Config` / migración `config-v1-to-v2`).
    test_command: z.string().default(''),
    test_timeout_ms: z.number().int().positive().nullable().optional(),
    test_result_file: z.string().nullable().optional(),
    test_result_format: z.enum(['junit', 'json', 'go-json', 'trx']).optional(),
    // ── Forma v2 del runner. `null` en derivados = "usar la capa inferior".
    runner: z.object({
      command:       z.string().optional(),
      timeout_ms:    z.number().int().positive().nullable().optional(),
      result_file:   z.string().nullable().optional(),
      result_format: z.enum(['junit', 'json', 'go-json', 'trx']).nullable().optional(),
      select: z.object({
        by_name: z.string().nullable().optional(),
        by_file: z.string().nullable().optional(),
      }).optional(),
    }).optional(),
    // Entorno de los checks: sin hardcodes de contenedor/DB/token en la matriz.
    // Los checks deben leer estos valores (o sus env vars equivalentes).
    environment: z.object({
      container: z.string().default(''),
      database:  z.string().default(''),
      schema:    z.string().default(''),
      api_url:   z.string().default(''),
      // Compatibilidad: nombre de UNA variable de token si el proyecto usa una
      // sola. No hay default: no todos los proyectos tienen HARNESS_API_TOKEN.
      token_env: z.string().default(''),
      // Múltiples credenciales declaradas por el proyecto (sin valores).
      credentials: z.array(z.object({
        name: z.string().min(1),
        required: z.boolean().default(true),
        probe: z.string().optional(),
      })).optional(),
      service:   z.string().default(''),
    }).default({}),
    // Multi-entorno. Hereda del plano y sobreescribe solo lo declarado. Gana si
    // `HARNESS_QA_ENV` coincide; si no, `default_environment`.
    environments: z.record(z.object({
      container: z.string().optional(),
      database:  z.string().optional(),
      schema:    z.string().optional(),
      api_url:   z.string().optional(),
      token_env: z.string().optional(),
      credentials: z.array(z.object({
        name: z.string().min(1),
        required: z.boolean().default(true),
        probe: z.string().optional(),
      })).optional(),
      service:   z.string().optional(),
    })).optional(),
    default_environment: z.string().default('local'),
    // Reutilización de quality: dentro del ticket (`ticket`) o entre tickets
    // (`repo`) cuando la clave y el impl_hash coinciden y fue certifiable.
    quality_reuse: z.enum(['ticket', 'repo']).default('ticket'),
    // Presupuesto de ejecución. Los timeouts por test/check siguen mandando;
    // esto solo define defaults por tipo y límites de gate/bloque.
    execution: z.object({
      // Un check live sin timeout declarado no se ejecuta si esto es true:
      // el proyecto debe declarar `timeout_ms`, `timeouts[type]` o historial.
      require_timeout_for_live: z.boolean().default(false),
      timeouts: z.record(z.number().int().positive()).optional(),
      gate_budget_ms: z.number().int().positive().nullable().optional(),
      block_budget_ms: z.number().int().positive().nullable().optional(),
      // Default de timeout por check cuando no hay declarado, tipo ni p95.
      check_budget_ms: z.number().int().positive().nullable().optional(),
      // Los checks no mutantes pueden correr en paralelo. Default conservador:
      // serial, para no romper runners que comparten estado global.
      parallel_readonly: z.boolean().default(false),
      readonly_concurrency: z.number().int().positive().default(4),
      // CLI-9: un error de sintaxis/tipo SQL del instrumento corta el resto de
      // checks con la misma firma en lugar de repetir timeouts en N tests.
      fail_fast_instrument: z.boolean().default(true),
    }).default({}),
    impact: z.object({
      // `declared` selecciona por inputs; `full` ignora la selección.
      mode: z.enum(['declared', 'full']).default('declared'),
      select: z.object({
        by_name: z.string().nullable().optional(),
        by_file: z.string().nullable().optional(),
      }).optional(),
      // Mapa source→test opcional (aditivo: agrega tests, nunca omite).
      coverage_file: z.string().nullable().optional(),
      // A-33: por defecto `progress/` no dispara la matriz (es estado). Si el
      // proyecto declara fixtures/artefactos del ticket ahí, este opt-in los
      // selecciona cuando cambia su path exacto.
      include_ticket_artifacts: z.boolean().default(false),
    }).default({}),
    // Calidad no es aceptación: lint/tipos/formato/cobertura no generan TCs.
    // `blocking` lo declara el proyecto; no hay un default universal.
    quality: z.array(z.object({
      name: z.string().min(1),
      command: z.string().min(1),
      blocking: z.boolean().default(false),
      scope: z.enum(['changed', 'full']).default('full'),
      phase: z.enum(['fast', 'final']).default('final'),
      timeout_ms: z.number().int().positive().nullable().optional(),
      threshold: z.number().min(0).max(100).nullable().optional(),
      // Entradas para la clave de reutilización y el mapeo de impacto.
      inputs: z.object({
        files:    z.array(z.string()).default([]),
        env:      z.array(z.string()).default([]),
        tools:    z.array(z.string()).default([]),
        services: z.array(z.string()).default([]),
      }).optional(),
    })).default([]),
  }).default({}),
  core: z.object({
    // `warn` para proyectos existentes; `required` en proyectos nuevos.
    review: z.enum(['off', 'warn', 'required']).default('warn'),
  }).default({}),
  agents: z.object({
    // Runner para que el CLI LANCE agentes como subproceso no-interactivo
    // con la tarea del handoff (opencode → `opencode run`, claude →
    // `claude -p`). Vacío = conducta de siempre (esperar al agente externo).
    runner: z.string().default(''),
    // Overrides de capabilities por rol: `grant` suma, `deny` quita. `deny`
    // explícito gana; no se puede quitar una capability de seguridad.
    capabilities: z.record(z.object({
      grant: z.array(z.string()).default([]),
      deny:  z.array(z.string()).default([]),
    })).optional(),
  }).default({}),
  runtime: z.object({
    watchdog: z.object({
      // Sin actividad durante este tiempo, el CLI aborta el agente y mata el
      // árbol. No es el timeout total: un agente puede tardar, pero no debe
      // quedar colgado sin producir nada.
      idle_timeout_ms: z.number().int().positive().default(10 * 60 * 1000),
      // Si el proceso no arranca en este tiempo, se marca queue_timeout.
      queue_timeout_ms: z.number().int().positive().default(120 * 1000),
    }).default({}),
  }).default({}),
  // Requisitos de cierre de Gate 3. `auto` (default true) se condiciona en
  // runtime: remoto solo si hay remote, tag solo si hay versioning, Jira solo
  // si hay transición configurada.
  closure: z.object({
    require_remote:    z.boolean().default(true),
    require_tag:       z.boolean().default(true),
    require_jira_done: z.boolean().default(true),
  }).optional(),
  integrations: z.object({
    n8n: z.object({
      enabled:   z.boolean().default(false),
      workflows: z.array(z.string()).default([]),
    }).default({}),
  }).default({}),
  // Servidores MCP declarados por el proyecto (genéricos, sin plataforma).
  // Secretos NO van acá: viven en mcp.config.json y se referencian con
  // `${mcp:ruta.clave}`; también se admite `${env:VAR}`.
  mcp: z.object({
    servers: z.record(z.object({
      transport: z.enum(['stdio', 'http']).default('stdio'),
      command: z.string().optional(),
      args: z.array(z.string()).default([]),
      cwd: z.string().optional(),
      env: z.record(z.string()).default({}),
      url: z.string().optional(),
      headers: z.record(z.string()).default({}),
      timeout_ms: z.number().int().positive().optional(),
      // Glob patterns de tools: `allowed_tools` (default *) y `read_only_tools`
      // (vacío = ninguna tool es de lectura). `allow_write` habilita `mcp exec`.
      allowed_tools: z.array(z.string()).default(['*']),
      read_only_tools: z.array(z.string()).default([]),
      allow_write: z.boolean().default(false),
    })).default({}),
  }).default({ servers: {} }),
  deploy: z.object({
    // `false` = el proyecto declaró explícitamente que deploy no aplica.
    // Sin la clave, el default es true para no romper proyectos existentes.
    enabled: z.boolean().default(true),
    targets: z.array(z.object({
      name:         z.string(),
      adapter:      z.enum(['root','panel','restricted','n8n','gcp','aws','azure']),
      host:         z.string().optional(),
      user:         z.string().optional(),
      path:         z.string().optional(),
      compose_file: z.string().optional(),
      compose_cmd:  z.string().optional(),
      build_dir:    z.string().optional(),
      build_command:z.string().optional(),
      health_url:   z.string().optional(),
      health_headers: z.record(z.string()).optional(),
      workflows:    z.array(z.string()).optional(),
      service:      z.string().optional(),
      region:       z.string().optional(),
      profile:      z.string().optional(),
      project:      z.string().optional(),
      cluster:      z.string().optional(),
      app_name:     z.string().optional(),
      resource_group: z.string().optional(),
      slot:         z.string().optional(),
      // Fix deploy audit: estos campos existían en código pero zod los stripaba
      repo:         z.string().optional(),
      branch:       z.string().default('main'),
      ssh_key:      z.string().optional(),
      password:     z.string().optional(),
      passphrase:   z.string().optional(),
      port:         z.coerce.number().int().min(1).max(65535).optional(),
      image:        z.string().optional(),
      excludes:     z.array(z.string()).default([]),
      prune:        z.boolean().default(false),
      // Filtro a nivel DEPLOY (no toca git): se aplica post-pull en el servidor.
      // El repo conserva todo (specs, progress, docs); prod solo runtime.
      deploy_excludes: z.array(z.string()).default([]),
      restart_cmd:  z.string().optional(),
      env:          z.string().optional(),
      // A-37: el rollback de código no revierte datos; si el target los
      // necesita, el comando exige --restore-confirmed o --backup <id>.
      requires_data_restore: z.boolean().default(false),
    })).default([]),
  }).default({ targets: [] }),
})

export const McpConfigSchema = z.object({
  jira: z.object({
    base_url: z.string().url(),
    email:    z.string().email(),
    token:    z.string().min(1),
  }),
  github: z.object({
    token: z.string().optional(),
    ssh_key_path: z.string().optional(),
  }).optional(),
  deploy: z.object({
    ssh_key: z.string().optional(),
    passphrase: z.string().optional(),
    password: z.string().optional(),
  }).optional(),
}).passthrough() // conserva campos extra como stripe, n8n, supabase, etc.

// ─── Feature list schema ────────────────────────────────────────────────────

const QaApprovalSchema = z.object({
  hash: z.string().optional(),
  approved_at: z.string().optional(),
  approved_by: z.string().default('unknown'),
  counts: z.object({
    automated: z.number(),
    manual: z.number(),
  }).optional(),
  playwright_hash: z.string().nullable().optional(),
  mode: z.string().optional(),
  exemption: z.record(z.unknown()).optional(),
}).passthrough()

export const FeatureSchema = z.object({
  id:              z.string(),
  name:            z.string(),
  status:          z.enum(['pending', 'discovering', 'spec_ready', 'in_progress', 'paused', 'blocked', 'done']),
  jira_id:         z.string(),
  jira_status:     z.string(),
  ticket_type:     z.string(),
  harness_labels:  z.array(z.string()).default([]),
  last_synced:     z.string().nullable().default(null),
  discovery_done:  z.boolean().default(false),
  impl_done:       z.boolean().default(false),
  review_done:     z.boolean().default(false),
  blocked_reason:  z.string().nullable().default(null),
  jira_bug_id:     z.string().nullable().default(null),
  test_cases:      z.array(z.string()).default([]),
  // Aprobación de QA persistida en el estado existente (no sidecar).
  qa_approval:     QaApprovalSchema.nullable().optional(),
})

export const FeatureListSchema = z.array(FeatureSchema)

// ─── Agent output schemas ───────────────────────────────────────────────────

const DiscoveryItemSchema = z.union([z.string(), z.record(z.unknown())])

// Contrato de comportamiento: el ID es estable y el generador lo convierte en
// un R3.{n} real. Se acepta string por compatibilidad con discovery legado.
const BehaviorItemSchema = z.union([
  z.string(),
  z.object({
    id: z.string().optional(),
    statement: z.string().optional(),
    description: z.string().optional(),
    requirements: z.array(z.string()).default([]),
    verification: z.string().optional(),
    // Lifecycle del comportamiento: solo `active` se convierte en R3.{n}
    // verificable. Los no activos se listan aparte y no exigen cobertura QA.
    // Ausente = active (compatibilidad con discovery legacy).
    status: z.enum(['active', 'deferred', 'conditional', 'out_of_scope']).optional(),
    reason: z.string().optional(),
    applies_when: z.string().optional(),
    // Todo requisito activo medible debe citar de dónde sale y cuándo se midió.
    source: z.string().optional(),
    measured_at: z.string().optional(),
  }).passthrough(),
])

// ─── Reutilización y refactor ───────────────────────────────────────────────
// `reference` = llamar/importar lo existente sin tocarlo.
// `extend-in-place` = modificar el existente, sin duplicar.
// `extract-common` = unificar duplicados y actualizar call sites.
// `new` = no existe algo que sirva, con evidencia.
export const ReuseSchema = z.object({
  capability: z.string().min(1),
  // `new` NO es reuso: va en `new_code[]` (decisión negativa). Ver Ola 6A.
  mode: z.enum(['reference', 'extend-in-place', 'extract-common']),
  fit: z.enum(['exact', 'partial', 'none']).default('partial'),
  existing: z.array(z.object({
    path: z.string().min(1),
    symbol: z.string().min(1),
    kind: z.string().optional(),
    signature: z.string().optional(),
    references: z.array(z.string()).default([]),
  }).passthrough()).default([]),
  modifies_existing: z.boolean().default(false),
  duplicate: z.boolean().default(false),
  duplicate_intentional: z.boolean().default(false),
  blocked_by: z.string().nullable().optional(),
  reason: z.string().optional(),
  evidence: z.object({
    architecture: z.string().optional(),
    graphify: z.string().optional(),
    search_terms: z.array(z.string()).default([]),
  }).optional(),
  impacts: z.object({
    call_sites: z.array(z.string()).default([]),
    tests: z.array(z.string()).default([]),
  }).default({}),
  refactor: z.object({
    from: z.array(z.string()).default([]),
    to: z.string().optional(),
    call_sites: z.array(z.string()).default([]),
    tests: z.array(z.string()).default([]),
    risk: z.enum(['low', 'medium', 'high']).default('medium'),
  }).optional(),
}).passthrough()

export const ReuseImplSchema = z.object({
  path: z.string().min(1),
  symbol: z.string().min(1),
  via: z.string().optional(),
}).passthrough()

export const NewSymbolSchema = z.object({
  path: z.string().min(1),
  symbol: z.string().min(1),
  why_not_reuse: z.string().min(1),
  evidence: z.array(z.string()).default([]),
}).passthrough()

export const RefactorSchema = z.object({
  reason: z.string().min(1),
  from: z.array(z.string()).default([]),
  to: z.string().optional(),
  call_sites: z.array(z.string()).default([]),
  tests: z.array(z.string()).default([]),
  risk: z.enum(['low', 'medium', 'high']).default('medium'),
}).passthrough()

const ReleaseDecisionSchema = z.object({
  bump:   z.enum(['none', 'patch', 'minor', 'major']),
  reason: z.string().optional(),
}).optional()

// Vocabulario compartido de dudas entre roles. No reemplaza `blocking|risk`
// del reviewer: describe impacto y dueño, no un veredicto de producto.
export const OpenQuestionSchema = z.object({
  id:          z.string().optional(),
  description: z.string().min(1),
  impact:      z.enum(['blocks_progress', 'conditions_result', 'informational']).default('conditions_result'),
  owner:       z.string().optional(),
  needs_human: z.boolean().default(true),
  evidence:    z.string().optional(),
})

// Roles lógicos del CLI. La lista vive acá para que config, core review y
// docs validen contra la misma fuente.
export const ROLE_NAMES = Object.freeze([
  'leader', 'discovery', 'spec_author', 'arquitecto',
  'qa', 'programador', 'implementer', 'reviewer',
])

export const CoreCandidateSchema = z.object({
  id:           z.string().optional(),
  capability:   z.string().min(1),
  classification: z.enum(['platform_mechanism', 'reusable_base', 'business_content']).optional(),
  applies_to:   z.string().nullable().optional(),
  origin:       z.enum(ROLE_NAMES).optional(),
  status:       z.enum(['proposed', 'confirmed', 'rejected', 'superseded']).default('proposed'),
  action:       z.enum(['undecided', 'update', 'new', 'retire', 'no_aplica', 'confirm']).default('undecided'),
  supersedes:   z.array(z.string()).default([]),
  decided_by:   z.enum(ROLE_NAMES).nullable().optional(),
  reason:       z.string().optional(),
  evidence:     z.array(z.string()).default([]),
  artifact:     z.string().optional(),
}).passthrough()

const CoreConflictPositionSchema = z.object({
  role:           z.string(),
  action:         z.string().optional(),
  classification: z.string().optional(),
  reason:         z.string().optional(),
  evidence:       z.array(z.string()).default([]),
}).passthrough()

export const CoreReviewSchema = z.object({
  version:    z.number().int().positive().default(1),
  status:     z.enum(['pending', 'complete']).default('pending'),
  updated_at: z.string().optional(),
  candidates: z.array(CoreCandidateSchema).default([]),
  cycles:     z.array(z.object({
    gate:       z.string(),
    at:         z.string().optional(),
    candidates: z.array(CoreCandidateSchema).default([]),
  }).passthrough()).default([]),
  conflicts:  z.array(z.object({
    id:               z.string().optional(),
    capability:       z.string().min(1),
    positions:        z.array(CoreConflictPositionSchema).default([]),
    reason:           z.string().optional(),
    required_decision: z.string().optional(),
  }).passthrough()).default([]),
  waiver:     z.object({
    by:           z.string().optional(),
    at:           z.string().optional(),
    reason:       z.string().min(1),
    conflict_ids: z.array(z.string()).default([]),
  }).passthrough().optional(),
  summary:    z.object({
    classification: z.string().optional(),
    reason:         z.string().optional(),
  }).passthrough().optional(),
}).passthrough()

// Decisión de lección medida (B-15): los roles técnicos proponen/declaran una
// lección de plataforma/herramienta o un waiver explícito; el owner actualiza
// el doc de lecciones declarado por el proyecto.
export const LessonDecisionSchema = z.object({
  capability: z.string().optional(),
  statement:  z.string().optional(),
  evidence:   z.array(z.string(), {
    invalid_type_error: 'Expected array, received string (lessons[].evidence)',
  }).default([]),
  path:       z.string().optional(),
  owner:      z.string().optional(),
  decision:   z.enum(['proposed', 'documented', 'waiver', 'no_aplica']).default('proposed'),
  reason:     z.string().optional(),
}).passthrough()

// Evidencia MCP read-only declarada por el programador (P-5). Si el ticket
// toca un sistema con MCP configurado, se espera al menos una entrada o el
// fallback `no_mcp_reason` en `impl.notes`.
export const McpEvidenceSchema = z.object({
  server:      z.string().min(1),
  tool:        z.string().min(1),
  summary:     z.string().default(''),
  result_hash: z.string().optional(),
}).passthrough()

export const DocImpactSchema = z.object({
  status: z.enum(['none', 'updated', 'handoff', 'open']).default('none'),
  docs: z.array(z.object({
    path:     z.string().min(1),
    owner:    z.string().optional(),
    reason:   z.string().optional(),
    evidence: z.string().optional(),
  }).passthrough()).default([]),
}).passthrough()

export const VersionDecisionSchema = z.object({
  target:      z.string().min(1),
  operation:   z.enum(['no_change', 'set', 'increment', 'pin', 'tag_current', 'external_upgrade']),
  value:       z.string().optional(),
  part:        z.enum(['patch', 'minor', 'major']).optional(),
  reason:      z.string().min(1),
  source:      z.string().optional(),
  approved_by: z.string().optional(),
}).passthrough()

export const DiscoveryOutputSchema = z.object({
  feature:     z.string(),
  release:     ReleaseDecisionSchema,
  // Decisiones de versión explícitas. `release` sigue siendo el release del
  // repo/proyecto; esto cubre apps propias y sistemas externos sin ambigüedad.
  version_decisions: z.array(VersionDecisionSchema).default([]),
  arch_impact: z.boolean().default(false),
  arch_signals: z.array(z.string()).default([]),
  new_integrations_detected: z.array(z.object({
    system: z.string(),
    reason: z.string(),
  })).default([]),
  tickets_to_create: z.array(z.object({
    type:        z.string().optional(),
    summary:     z.string(),
    description: z.string().optional(),
    labels:      z.array(z.string()).optional(),
    parent:      z.string().optional(),
    // Decisión humana vía question del leader; el CLI no crea sin esto.
    create:        z.boolean().nullable().optional(),
    harness_ready: z.boolean().nullable().optional(),
  })).default([]),
  // Contrato máquina para el generador de specs. Acepta string u objeto para
  // no acoplar el schema a la forma exacta de cada campo.
  fields:     z.array(DiscoveryItemSchema).default([]),
  functions:  z.array(DiscoveryItemSchema).default([]),
  contracts:  z.array(DiscoveryItemSchema).default([]),
  edge_cases: z.array(DiscoveryItemSchema).optional(),
  behavior:   z.array(BehaviorItemSchema).default([]),
  tasks:      z.array(DiscoveryItemSchema).default([]),
  reuse:      z.array(ReuseSchema).default([]),
  // Decisión negativa (no es reuso): “busqué, no encontré algo que sirva”.
  new_code: z.array(z.object({
    capability:    z.string().min(1),
    searched:      z.array(z.string()).default([]),
    found:         z.array(z.string()).default([]),
    why_not_reuse: z.string().min(1),
    evidence:      z.array(z.string()).default([]),
  })).default([]),
  // Referencias a decisiones. La prosa no aplica decisiones: solo estas
  // referencias estructuradas pasan por el resolver de aplicabilidad.
  decisions: z.array(z.object({
    id:           z.string().min(1),
    source:       z.string().min(1),
    relationship: z.enum(['applies', 'context']).default('context'),
    rationale:    z.string().optional(),
    evidence:     z.array(z.string()).default([]),
    status:       z.enum([
      'active', 'approved', 'accepted',
      'proposed', 'draft',
      'superseded', 'deprecated', 'rejected', 'expired',
    ]).optional(),
    // Alcance explícito: global/project/ticket/architecture, ticket:<id> o
    // file:<path>. Un scope desconocido se conserva por compatibilidad.
    scope:        z.union([z.string(), z.array(z.string())]).optional(),
    supersedes:   z.array(z.string()).default([]),
    valid_from:   z.string().optional(),
    valid_to:     z.string().optional(),
    valid_until:  z.string().optional(),
    // Array de booleanos u objeto de condiciones ya evaluadas. Cualquier false
    // deja la decisión fuera.
    applies_when: z.union([z.array(z.boolean()), z.record(z.boolean())]).default([]),
  }).passthrough()).default([]),
  // Patrón/decisión (no es símbolo): se sigue/adapta/reemplaza.
  patterns: z.array(z.object({
    id:         z.string().optional(),
    name:       z.string().min(1),
    source:     z.string().min(1),
    mode:       z.enum(['follow', 'adapt', 'replace', 'new']),
    applied_in: z.array(z.string()).default([]),
    evidence:   z.array(z.string()).default([]),
    deviation:  z.string().optional(),
  })).default([]),
  // Capacidades del entorno que el ticket necesita. Solo nombres/requisitos;
  // nunca valores de credenciales. Evita descubrirlas recién al implementar.
  environment: z.object({
    services: z.array(z.object({
      name: z.string(),
      kind: z.string().optional(),
      required: z.boolean().default(true),
      healthcheck: z.string().optional(),
    }).passthrough()).default([]),
    credentials: z.array(z.object({
      name: z.string(),
      required: z.boolean().default(true),
      how_provided: z.string().optional(),
    }).passthrough()).default([]),
    permissions: z.array(z.string()).default([]),
    fixtures: z.array(z.string()).default([]),
    resources: z.array(z.object({
      name: z.string(),
      kind: z.string().optional(),
      mutable: z.boolean().default(false),
      exclusive: z.boolean().default(false),
    }).passthrough()).default([]),
    commands: z.record(z.string()).default({}),
  }).optional(),
  // Referencias existentes que el ticket debe revisar/actualizar al cambiar un
  // documento (p. ej. V1..V10 de un runbook).
  references_checked: z.array(z.string()).default([]),
  // Procedencia del contexto: la ausencia no puede quedar solo en prosa.
  context: z.object({
    status:  z.enum(['complete', 'partial', 'absent', 'not_verified']).default('not_verified'),
    sources: z.array(z.string()).default([]),
    missing: z.array(z.string()).default([]),
    graphify: z.enum(['used', 'empty', 'partial', 'degraded', 'unavailable', 'disabled', 'unknown']).default('unknown'),
  }).optional(),
  core_candidates: z.array(CoreCandidateSchema).default([]),
  doc_impact: DocImpactSchema.optional(),
  open_questions: z.array(OpenQuestionSchema).default([]),
})

export const SpecOutputSchema = z.object({
  feature:      z.string(),
  requirements: z.string().min(1),
  design:       z.string().min(1),
  tasks:        z.string().min(1),
  completed_at: z.string(),
})

export const TestRunSchema = z.object({
  name:              z.string(),
  // `manual`, `not_run` y `blocked` son estados reales: el CLI no los trata
  // como verdes ni los confunde con un fallo del producto.
  status:            z.enum(['passed', 'failed', 'skipped', 'manual', 'not_run', 'blocked']),
  // Gate 1 crea los TCs y anota qa_matrix.json con su ID. El programador
  // implementa contra IDs reales; Gate 2 exige que los declare.
  jira_test_case_id: z.string().min(1),
  // Motivo cuando el estado es manual/not_run/blocked.
  reason:            z.string().optional(),
})

// Evidencia de comandos de gate (build, typecheck, apply, upgrade). No son TCs:
// separarlos evita meter comandos sin jira_test_case_id dentro de tests_run.
export const GateRunSchema = z.object({
  name:       z.string().min(1),
  command:    z.string().min(1),
  status:     z.enum(['passed', 'failed', 'skipped', 'not_run', 'blocked']),
  exit_code:  z.number().int().nullable().optional(),
  duration_ms: z.number().nonnegative().nullable().optional(),
  run_id:     z.string().nullable().optional(),
  target:     z.string().nullable().optional(),
  evidence:   z.union([z.string(), z.array(z.string())]).optional(),
  // Resultado breve verificable: obligatorio cuando la evidencia es binaria/no
  // textual o se resume en vez de exponer toda la salida.
  summary:    z.string().optional(),
  reason:     z.string().optional(),
})

export const ImplOutputSchema = z.object({
  feature:        z.string(),
  files_modified: z.array(z.string()),
  // Artefactos del ticket que no son entregables (estado, evidencia, derivados).
  // No entran en la huella del review (A-27).
  artifacts:      z.array(z.string()).optional(),
  // D3: en modo post-impl Gate 2 deriva tests_run de la evidencia QA; el
  // programador puede omitirlo. Legacy sigue validando 1:1 en Gate 2.
  tests_run:      z.array(TestRunSchema).default([]),
  gates:          z.array(GateRunSchema).default([]),
  core_candidates: z.array(CoreCandidateSchema).default([]),
  doc_impact:     DocImpactSchema.optional(),
  lessons:        z.array(LessonDecisionSchema).default([]),
  // P-5: evidencia MCP read-only + fallback explícito (`no_mcp_reason`) en notes.
  mcp_evidence:   z.array(McpEvidenceSchema).default([]),
  notes:          z.string().optional(),
  open_questions: z.array(OpenQuestionSchema).default([]),
  reused:         z.array(ReuseImplSchema).default([]),
  new_symbols:    z.array(NewSymbolSchema).default([]),
  refactors:      z.array(RefactorSchema).default([]),
})

const CheckExpectedSchema = z.union([
  z.string(),
  z.object({
    exit_code:       z.number().int().optional(),
    stdout_contains: z.string().optional(),
    stdout_regex:    z.string().optional(),
    stderr_contains: z.string().optional(),
    stderr_regex:    z.string().optional(),
  }).passthrough(),
])

export const ResultKindSchema = z.enum([
  'state', 'response', 'threshold', 'security', 'coverage', 'behavior', 'manual',
])

// `result` es el contrato observable; `expected`/`checks[].expected` son el
// instrumento. En modo strict `result` es obligatorio.
const ResultFields = {
  result:           z.string().optional(),
  result_kind:      ResultKindSchema.optional(),
  result_threshold: z.string().optional(),
}

export const McpToolCallSchema = z.object({
  server: z.string().min(1),
  tool:   z.string().min(1),
  args:   z.record(z.unknown()).default({}),
}).passthrough()

const McpCheckSpecSchema = McpToolCallSchema.extend({
  // `read` (default) solo permite tools en read_only_tools; `write` exige
  // allow_write=true y cleanup/mutates en la matriz.
  mode: z.enum(['read', 'write']).default('read'),
})

const McpCleanupSchema = z.union([
  McpToolCallSchema,
  z.array(McpToolCallSchema),
])

const CheckObjectSchema = z.object({
  name:      z.string().optional(),
  // setup/action son instrumento; verify es la aserción read-only del resultado.
  kind:      z.enum(['setup', 'action', 'verify']).optional(),
  // Forma shell (compat) o forma MCP nativa (`mcp`). Exactamente una de las dos.
  command:   z.string().optional(),
  mcp:       McpCheckSpecSchema.optional(),
  expected:  CheckExpectedSchema.optional(),
  cleanup:   z.union([z.string(), z.array(z.string())]).optional(),
  cleanup_mcp: McpCleanupSchema.optional(),
  exclusive: z.boolean().default(false),
  mutates:   z.boolean().default(false),
  requires_clean: z.boolean().default(false),
  // Probe de instrumento: un check read-only puede validarse antes de
  // implementar. Si no se declara, se deriva de mutates/requires_clean.
  read_only: z.boolean().optional(),
  run_once: z.boolean().default(false),
  type:      z.enum(['static', 'live-db', 'live-api', 'live-ui', 'manual']).optional(),
  timeout_ms: z.number().int().positive().optional(),
}).passthrough().refine(v => Boolean(String(v.command ?? '').trim()) !== Boolean(v.mcp), {
  message: 'check debe declarar exactamente uno de "command" o "mcp"',
})

export const QAMatrixSchema = z.object({
  feature:         z.string(),
  automated_tests: z.array(z.object({
    name:        z.string(),
    description: z.string(),
    steps:       z.string(),
    expected:    CheckExpectedSchema,
    ...ResultFields,
    granularity: z.array(z.string()).default([]),
    // Tipo de cobertura: permite distinguir prueba viva de estática/manual.
    type:        z.enum(['static', 'live-db', 'live-api', 'live-ui', 'manual']).optional(),
    // Precondición declarativa: si el comando sale ≠ 0, el check no se ejecuta
    // y se reporta como not_run (no como fallo del producto).
    precondition: z.union([
      z.string(),
      z.object({ command: z.string(), reason: z.string().optional() }),
    ]).optional(),
    // Artefacto/flujo que agrupa el test. Varios requisitos pueden compartir
    // un artefacto y un test; `covers` declara la trazabilidad.
    artifact:    z.string().default(''),
    covers:      z.array(z.string()).default([]),
    // Base de aceptación: un TC debe trazar a EARS/seguridad/invariante, no a
    // una preferencia de implementación.
    basis:       z.enum(['requirement', 'security', 'invariant']).optional(),
    source:      z.array(z.string()).default([]),
    static_reason: z.string().optional(),
    scope:       z.enum(['ticket', 'repo']).default('ticket'),
    // Para checks mutantes que no se pueden probar antes de implementar:
    // cómo se validará el instrumento en Gate 2.
    probe_plan:  z.string().optional(),
    kind:        z.enum(['invariant', 'snapshot']).default('invariant'),
    supersedes:  z.array(z.string()).default([]),
    timeout_ms:  z.number().int().positive().optional(),
    // `global: true` permite un check transversal sin artifact concreto.
    global:      z.boolean().default(false),
    // Dos checks parecidos sobre el mismo contrato pueden ser intencionales.
    duplicate_intentional: z.boolean().default(false),
    // Limpieza obligatoria después de ejecutar el check (incluso si falla).
    cleanup:     z.union([z.string(), z.array(z.string())]).optional(),
    // Un check que muta estado global no puede solaparse con otro.
    exclusive:   z.boolean().default(false),
    // Contrato de efectos: si muta, exige cleanup; si requiere estado limpio,
    // el runner ejecuta cleanup antes y después.
    mutates:     z.boolean().default(false),
    requires_clean: z.boolean().default(false),
    // Un test puede declarar que todos sus checks son read-only para probe.
    // Si no se declara, se deriva por check de mutates/requires_clean.
    read_only:   z.boolean().optional(),
    // Check de una sola ejecución (install, migración, publicación). Si pasó
    // una vez, Gate 2 reutiliza la evidencia; no se relanza.
    run_once:    z.boolean().default(false),
    attestation_expires_at: z.string().optional(),
    // Test automatizado de UI: QA debe entregar la suite Playwright antes de Gate 2.
    ui:          z.boolean().default(false),
    // Dependencias de ejecución para `--resume` selectivo. Si no se declaran,
    // el check se re-ejecuta cuando no se puede probar que nada cambió.
    inputs: z.union([
      z.array(z.string()),
      z.object({
        files:    z.array(z.string()).default([]),
        env:      z.array(z.string()).default([]),
        tools:    z.array(z.string()).default([]),
        services: z.array(z.string()).default([]),
      }),
    ]).optional(),
    // Dependencias de contrato: secciones R, tasks y DA que justifican el TC.
    contract: z.object({
      requirements: z.array(z.string()).default([]),
      tasks:        z.array(z.string()).default([]),
      decisions:    z.array(z.string()).default([]),
    }).optional(),
    // Comando ejecutable que verifica el test (lo corre el CLI en Gate 2 y
    // en el loop de fail; exit ≠ 0 = fail). Vacío = sin verificación máquina.
    // Un manual con check se vuelve auto-verificable.
    check:       z.string().default(''),
    // Varios asserts para UN mismo test/TC: se ejecutan todos.
    checks:      z.array(z.union([
      z.string(),
      CheckObjectSchema,
    ])).default([]),
  })),
  manual_tests: z.array(z.object({
    name:        z.string(),
    description: z.string(),
    steps:       z.string(),
    expected:    CheckExpectedSchema,
    ...ResultFields,
    granularity: z.array(z.string()).default([]),
    type:        z.enum(['static', 'live-db', 'live-api', 'live-ui', 'manual']).optional(),
    precondition: z.union([
      z.string(),
      z.object({ command: z.string(), reason: z.string().optional() }),
    ]).optional(),
    artifact:    z.string().default(''),
    covers:      z.array(z.string()).default([]),
    // Base de aceptación: un TC debe trazar a EARS/seguridad/invariante, no a
    // una preferencia de implementación.
    basis:       z.enum(['requirement', 'security', 'invariant']).optional(),
    source:      z.array(z.string()).default([]),
    static_reason: z.string().optional(),
    scope:       z.enum(['ticket', 'repo']).default('ticket'),
    // Para checks mutantes que no se pueden probar antes de implementar:
    // cómo se validará el instrumento en Gate 2.
    probe_plan:  z.string().optional(),
    kind:        z.enum(['invariant', 'snapshot']).default('invariant'),
    supersedes:  z.array(z.string()).default([]),
    timeout_ms:  z.number().int().positive().optional(),
    inputs: z.union([
      z.array(z.string()),
      z.object({
        files:    z.array(z.string()).default([]),
        env:      z.array(z.string()).default([]),
        tools:    z.array(z.string()).default([]),
        services: z.array(z.string()).default([]),
      }),
    ]).optional(),
    contract: z.object({
      requirements: z.array(z.string()).default([]),
      tasks:        z.array(z.string()).default([]),
      decisions:    z.array(z.string()).default([]),
    }).optional(),
    // `global: true` permite un check transversal sin artifact concreto.
    global:      z.boolean().default(false),
    // Dos checks parecidos sobre el mismo contrato pueden ser intencionales.
    duplicate_intentional: z.boolean().default(false),
    cleanup:     z.union([z.string(), z.array(z.string())]).optional(),
    cleanup_mcp: McpCleanupSchema.optional(),
    exclusive:   z.boolean().default(false),
    mutates:     z.boolean().default(false),
    requires_clean: z.boolean().default(false),
    // Un test puede declarar que todos sus checks son read-only para probe.
    // Si no se declara, se deriva por check de mutates/requires_clean.
    read_only:   z.boolean().optional(),
    // Check de una sola ejecución (install, migración, publicación). Si pasó
    // una vez, Gate 2 reutiliza la evidencia; no se relanza.
    run_once:    z.boolean().default(false),
    attestation_expires_at: z.string().optional(),
    check:       z.string().default(''),
    checks:      z.array(z.union([
      z.string(),
      CheckObjectSchema,
    ])).default([]),
  })),
  // Decisión de core y deuda documental del QA (metadata de proceso, no tests).
  core_candidates: z.array(CoreCandidateSchema).default([]),
  doc_impact: DocImpactSchema.optional(),
  lessons: z.array(LessonDecisionSchema).default([]),
  n8n_workflows: z.array(z.object({
    workflow_id:     z.string(),
    trigger_payload: z.record(z.unknown()).default({}),
    expected:        z.record(z.unknown()).default({}),
  })).default([]),
  open_questions: z.array(OpenQuestionSchema).default([]),
})

export const ReviewFindingSchema = z.union([
  // Legacy: un string no clasificado se trata como blocking.
  z.string(),
  z.object({
    id:          z.string().optional(),
    severity:    z.enum(['blocking', 'risk']),
    // Ejes ortogonales: qué se está juzgando y cuánto condiciona el veredicto.
    // `severity` se conserva para compatibilidad y para el gate.
    object:      z.enum(['product', 'process', 'contract', 'tooling', 'docs']).default('product'),
    impact:      z.enum(['blocks_verdict', 'conditions_interpretation', 'informational']).optional(),
    requirement: z.string().optional(),
    description: z.string().min(1),
    evidence:    z.string().optional(),
    action:      z.string().optional(),
  }).passthrough(),
])

export const ReviewOutputSchema = z.object({
  feature:    z.string(),
  approved:   z.boolean(),
  findings:   z.array(ReviewFindingSchema).default([]),
  // Revisión completa o delta (solo archivos cambiados desde la anterior).
  mode:       z.enum(['full', 'delta']).optional(),
  delta_files: z.array(z.string()).optional(),
  // Límites del propio reviewer (no son defectos del producto).
  limitations: z.array(z.object({
    description: z.string().min(1),
    impact:      z.enum(['blocks_verdict', 'conditions_interpretation', 'informational']).default('conditions_interpretation'),
  }).passthrough()).default([]),
  core_candidates: z.array(CoreCandidateSchema).default([]),
  doc_impact:     DocImpactSchema.optional(),
  lessons:        z.array(LessonDecisionSchema).default([]),
  open_questions: z.array(OpenQuestionSchema).default([]),
  release:    ReleaseDecisionSchema,
  architecture_compliance: z.record(z.boolean()).optional(),
})

// ─── Role output map ────────────────────────────────────────────────────────

export const AGENT_OUTPUT_SCHEMAS = {
  discovery:   DiscoveryOutputSchema,
  spec_author: SpecOutputSchema,
  implementer: ImplOutputSchema,
  programador: ImplOutputSchema,
  qa:          QAMatrixSchema,
  reviewer:    ReviewOutputSchema,
}
