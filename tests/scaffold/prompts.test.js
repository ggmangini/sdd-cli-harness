import os from 'os'
import { join } from 'path'
import { mkdtemp, readFile, rm } from 'fs/promises'
import { getAgentRoles } from '../../src/scaffold/agentRoles.js'
import { getSessionCommands } from '../../src/scaffold/sessionCommands.js'
import { getBaseTemplates } from '../../src/scaffold/templates.js'
import { generateAgentPrompts, generateAgentWrappers } from '../../src/scaffold/generator.js'
import { SESSION_BEHAVIOR } from '../../src/state/progress.js'

describe('leader prompt and session recipes', () => {
  test('el líder permite los comandos de la receta activa', () => {
    const leader = getAgentRoles().leader.prompt

    expect(leader).toContain('active `/harness-*` recipe')
    expect(leader).toContain('harness approve')
    expect(leader).not.toContain(
      'The only bash command permitted is `harness graphify-query`. Do not run any other bash commands.'
    )
  })

  test('el bump no está prohibido: el agente puede proponerlo y ejecutarlo', () => {
    const roles = getAgentRoles()

    expect(roles.leader.prompt).not.toContain('Do not choose the bump')
    expect(roles.leader.prompt).toContain('you may change the version')
    expect(roles.discovery.prompt).not.toContain('No ejecutes bump')
    expect(roles.discovery.prompt).toContain('cambio de versión')
    expect(roles.reviewer.prompt).not.toContain('No ejecutes bump')
    expect(roles.reviewer.prompt).toContain('No crees')
    expect(roles.programador.prompt).not.toContain('must not execute it')
    expect(roles.programador.prompt).toMatch(/project's version bump\s+command/)
    expect(roles.implementer.prompt).not.toContain('must not execute it')
    expect(roles.implementer.prompt).toMatch(/project's version bump\s+command/)
  })

  test('el cierre no prohíbe los comandos harness de la receta', () => {
    const leader = getAgentRoles().leader.prompt

    expect(leader).toContain('run harness commands outside the active `/harness-*` recipe')
  })

  test('toda open question se pregunta al humano y no se clasifica', () => {
    const roles = getAgentRoles()

    expect(roles.leader.prompt).toContain('only the leader may call `question`')
    expect(roles.discovery.prompt).toContain('open_questions[]')
    expect(roles.discovery.prompt).not.toContain('se pregunta al humano con `question`')
    expect(roles.discovery.prompt).not.toContain('blocking: true|false')
    expect(roles.discovery.prompt).toContain('exclusivo de los findings del reviewer')
  })

  test('CLI-OPEN-1/2: precedencia, reviewer scope y reporte externo como referencia', () => {
    const roles = getAgentRoles()

    expect(roles.leader.prompt).toContain('Role contract precedence')
    expect(roles.reviewer.prompt).toContain('Role contract precedence')
    expect(roles.reviewer.prompt).toContain('Review the files listed in `impl.files_modified` plus all declared docs')
    expect(roles.reviewer.prompt).toContain('cannot be blocking')
    expect(roles.leader.prompt).toContain('external report')
    expect(SESSION_BEHAVIOR).toContain('Handoff contract')
    expect(SESSION_BEHAVIOR).toContain('Reference (not requirements)')
    expect(SESSION_BEHAVIOR).toContain('role contract wins')
    expect(SESSION_BEHAVIOR).toContain('Design scope')
  })

  test('el líder y los roles declaran la frontera source/no-source y el estado durable', () => {
    const roles = getAgentRoles()
    expect(roles.leader.prompt).toContain('Source boundary')
    expect(roles.leader.prompt).toContain('progress/<ticketId>/state.json')
    expect(roles.leader.prompt).toContain('feature_list.json` is a local projection')
    expect(roles.leader.prompt).toContain('.harness/tooling.json')
    expect(roles.leader.prompt).toContain('harness regenerate-agents')
    expect(roles.programador.prompt).toContain('Source boundary')
    expect(roles.programador.prompt).toContain('progress/<featureId>/state.json')
    expect(roles.reviewer.prompt).toContain('project.source_paths')
    expect(roles.qa.prompt).toContain('progress/<featureId>/qa_approval.json')
  })

  test('el líder y las recetas no duplican PR en un cierre reanudado', () => {
    const leader = getAgentRoles().leader.prompt
    expect(leader).toContain('never launch another PR')
    expect(leader).toContain('--resume-closure')
    const run = getSessionCommands()['harness-run']
    expect(run).toContain('--resume-closure')
    expect(run).toContain('NO lances otro PR')
    expect(run).toContain('harness doctor')
  })

  test('los prompts de Fase D documentan behavior, estados y contrato de check', () => {
    const roles = getAgentRoles()
    expect(roles.discovery.prompt).toContain('"id": "B1"')
    expect(roles.discovery.prompt).toContain('statement')
    expect(roles.programador.prompt).toContain('not_run')
    expect(roles.programador.prompt).toContain('git diff --name-status')
    expect(roles.qa.prompt).toContain('global')
    expect(roles.qa.prompt).toContain('duplicate_intentional')
    expect(roles.reviewer.prompt).toContain('R3.{n}')
    const commands = getSessionCommands()
    expect(commands['harness-docs']).toContain('behavior[]')
    expect(commands['harness-tests']).toContain('not_run')
  })

  test('los prompts de Fase E documentan review, QA y contrato de check', () => {
    const roles = getAgentRoles()
    expect(roles.leader.prompt).toContain('Pipeline order')
    expect(roles.leader.prompt).toContain('check defect')
    expect(roles.qa.prompt).toContain('expected')
    expect(roles.qa.prompt).toContain('cleanup')
    expect(roles.qa.prompt).toContain('exclusive')
    const commands = getSessionCommands()
    expect(commands['harness-qa-validate']).toBeUndefined()
    expect(commands['harness-tests']).toContain('check_defect')
  })

  test('PRYE9Q2-26: reglas transversales de prompts y MCP', () => {
    const roles = getAgentRoles({
      docContracts: {
        'docs/lecciones.md': { maintainer: 'leader', readers: ['leader', 'qa', 'programador'], updateWhen: 'cambia una leccion medida' },
        'docs/runbook.md': { maintainer: 'leader', readers: ['qa', 'programador', 'leader'], updateWhen: 'cambia el runbook' },
      },
    })
    // B-01
    expect(roles.discovery.prompt).toMatch(/applied_in[\s\S]*obligatorio y no vacío/i)
    // B-03 ownership inyectado con rol real, no literal maintainer
    expect(roles.discovery.prompt).toContain('## Doc ownership')
    expect(roles.discovery.prompt).toContain('`docs/lecciones.md` → owner: `leader`')
    expect(roles.discovery.prompt).toContain('nunca la palabra literal `maintainer`')
    // B-04/B-05/B-07 QA
    expect(roles.qa.prompt).toMatch(/live-\*.*sin probe ejecutado también requiere `probe_plan`/i)
    expect(roles.qa.prompt).toMatch(/no\s+inventes valores universales/i)
    expect(roles.qa.prompt).toContain('harness mcp call')
    expect(roles.qa.prompt).toContain('harness qa-validate --probe')
    // B-06 docs operativos declarados entran a qa/programador
    expect(roles.qa.prompt).toContain('docs/runbook.md')
    expect(roles.programador.prompt).toContain('docs/runbook.md')
    // B-08/B-09 programador
    expect(roles.programador.prompt).toMatch(/Verificación de símbolos\/tipos/)
    expect(roles.programador.prompt).toMatch(/tests_run[\s\S]*1:1/i)
    expect(roles.programador.prompt).toContain('manifiestos de dependencias')
    // B-10 versionado alineado
    expect(roles.reviewer.prompt).toContain('tag_current')
    expect(roles.programador.prompt).toContain('tag_current')
    // B-14/B-15/B-12
    expect(roles.spec_author.prompt).toContain('specs.stale')
    expect(roles.arquitecto.prompt).toContain('harness:arch-no-op')
    expect(roles.programador.prompt).toContain('lessons')
    expect(roles.reviewer.prompt).toContain('lessons')
    expect(roles.leader.prompt).toContain('harness pause [TICKET-ID]')
    // MCP block en roles técnicos, no leader
    expect(roles.qa.prompt).toContain('## MCP tools — verificación read-only (cuando aplica)')
    expect(roles.discovery.prompt).toContain('## MCP tools — verificación read-only (cuando aplica)')
    expect(roles.leader.prompt).not.toContain('## MCP tools — verificación read-only (cuando aplica)')
    expect(roles.qa.prompt).not.toContain('## MCP tools (optional)')
    expect(roles.leader.prompt).toContain('mcp_catalog')
    // B-13 reviewer scope ampliado
    expect(roles.reviewer.prompt).toMatch(/declared docs/i)
  })

  test('PRYE9Q2-34: prompts corrigen inferencias ambiguas y documentan contratos nuevos', () => {
    const roles = getAgentRoles()
    const discovery = roles.discovery.prompt
    expect(discovery).toContain('pending_owner')
    expect(discovery).toContain('edge_cases')
    expect(discovery).toContain('status: "pending"')
    expect(discovery).toContain('harness:arch-resolutions')
    expect(discovery).toContain('{{...}}')
    expect(discovery).toContain('unverified')
    expect(discovery).toContain('needs_human: false')
    expect(discovery).toContain('confirm')

    const qa = roles.qa.prompt
    expect(qa).toContain('--self-test')
    expect(qa).toContain('exit 79')
    expect(qa).toContain('check_defect')
    expect(qa).toMatch(/Prohibido\s+escribir checks[\s\S]*regex\/grep sobre tokens, comentarios/i)
    expect(qa).toMatch(/no cuenta como cobertura verde aunque tenga `static_reason`/)
    expect(qa).toContain('confirm')

    const prog = roles.programador.prompt
    expect(prog).not.toContain('más los tests\n  de `progress/<featureId>/qa_matrix.md`')
    expect(prog).toContain('check_defect`/`instrument_suspect`/`not_run`')
    expect(prog).toMatch(/no adaptes el producto ni los comentarios/i)
    expect(prog).toContain('confirm')

    const reviewer = roles.reviewer.prompt
    expect(reviewer).toContain('mode: "full"')
    expect(reviewer).toContain('delta_files` no vacío')
    expect(reviewer).toContain('Verificación viva MCP')
    expect(reviewer).toContain('confirm')

    const architect = roles.arquitecto.prompt
    expect(architect).toContain('harness:arch-resolutions')
    expect(architect).toContain('confirm')

    expect(roles.leader.prompt).toContain('harness base commit')
    expect(roles.leader.prompt).toContain('arch-resolutions')
  })

  test('los prompts de Fase F documentan rama y progreso sin buffer', () => {
    const roles = getAgentRoles()
    expect(roles.leader.prompt).toContain('branch_source')
    expect(roles.leader.prompt).toContain('heartbeat')
    const commands = getSessionCommands()
    for (const content of Object.values(commands)) {
      expect(content).toContain('Select-Object -Last')
      expect(content).toContain('--branch-source')
    }
    expect(commands['harness-start']).toContain('--branch-source')
  })

  test('los prompts de Fase G documentan métricas y manifiesto', () => {
    const roles = getAgentRoles()
    expect(roles.discovery.prompt).toContain('measured_at')
    expect(roles.discovery.prompt).toContain('source')
    expect(roles.leader.prompt).toContain('Measurable requirements')
    expect(roles.leader.prompt).toContain('lockfile')
  })

  test('/harness-setup existe y aplica el plan con confirmación', () => {
    const commands = getSessionCommands()
    expect(commands['harness-setup']).toContain('harness setup --apply')
    expect(commands['harness-setup']).toContain('harness setup --check')
    expect(commands['harness-setup']).toContain('git rm --cached')
    expect(commands['harness-setup']).toContain('feature_list.json')
  })

  test('las recetas ya no usan feature_list como estado autoritativo', () => {
    const commands = getSessionCommands()
    expect(commands['harness-start']).toContain('progress/<ticket>/state.json')
    expect(commands['harness-docs']).toContain('progress/<ticket>/state.json')
    expect(commands['harness-start']).not.toContain('`feature_list.json` + archivos de `progress/`')
  })

  test('las recetas que exigen gates siguen existiendo', () => {
    const commands = getSessionCommands()

    expect(commands['harness-docs']).toContain('harness approve docs')
    expect(commands['harness-tests']).toContain('harness approve tests')
  })

  test('las recetas documentan las flags no interactivas', () => {
    const commands = getSessionCommands()

    expect(commands['harness-start']).toContain('--arch A|R|X')
    expect(commands['harness-start']).toContain('--child <KEY>')
    expect(commands['harness-start']).toContain('--planning H --proposals 1,2')
    expect(commands['harness-docs']).toContain('--approve-matrix')
    expect(commands['harness-tests']).toContain('--approve-matrix')
    expect(commands['harness-tests']).not.toContain('--create-tcs y')
  })

  test('las recetas usan la ficha compacta y no piden volcar artefactos', () => {
    const commands = getSessionCommands()
    for (const [name, content] of Object.entries(commands)) {
      if (name === 'harness-run') continue
      expect(content).toContain('Un checkpoint es una decisión humana')
      expect(content).toContain('no es el final del comando de sesión')
      expect(content).toContain('Nunca pegues en el chat el contenido completo')
      expect(content).not.toContain('COMPLETA')
      expect(content).not.toContain('nada truncado')
      expect(content).not.toContain('presenta la matriz COMPLETA')
      expect(content).not.toContain('presenta el `.core.md` completo')
    }
    const run = commands['harness-run']
    expect(run).toContain('Un checkpoint es una decisión humana')
    expect(run).toContain('Nunca pegues en el chat el contenido completo')
    expect(run).not.toContain('COMPLETA')
    expect(run).not.toContain('nada truncado')
    expect(commands['harness-docs']).toContain('No pegues la matriz ni la lista de')
    expect(commands['harness-core-template']).toContain('No pegues el `.core.md` completo')
  })

  test('SESSION_BEHAVIOR tiene excepción explícita para checkpoints', () => {
    expect(SESSION_BEHAVIOR).toContain('Exception — human checkpoints')
    expect(SESSION_BEHAVIOR).toContain('A checkpoint is not the end of the session command')
    expect(SESSION_BEHAVIOR).toContain('maximum 10 lines')
  })

  test('el líder recibe la misma regla de checkpoints', () => {
    const leader = getAgentRoles().leader.prompt
    expect(leader).toContain('## Human checkpoints')
    expect(leader).toContain('do not dump the artifact')
    expect(leader).toContain('open the OpenCode')
    expect(leader).toContain('Never decide for the human')
  })

  test('/harness-run delega en el leader el rol del humano (salvo tests manuales)', () => {
    const run = getSessionCommands()['harness-run']
    const leader = getAgentRoles().leader.prompt

    expect(run).toContain('harness run <ticket>')
    expect(run).toContain('leader en el rol del humano')
    expect(run).toContain('toma las decisiones que normalmente tomaría el humano')
    expect(run).toContain('Única excepción: tests manuales')
    expect(run).toContain('El humano ejecuta y confirma los tests manuales')
    expect(run).toContain('no hay intervención humana')
    expect(run).toContain('exit 3')
    expect(run).toContain('los TCs se reconcilian en Gate 2')
    expect(run).not.toContain('Crea los TCs al aprobar la matriz (Gate 1)')
    expect(run).toContain('--approve-matrix')
    expect(run).toContain('--manual-done --confirm-merge')
    expect(run).toContain('spec review')
    expect(run).toContain('/harness-docs` y `/harness-tests`')
    expect(run).toContain('No uses `question` para decisiones que el leader ya puede tomar')
    expect(run).not.toContain('**Autoaprueba la matriz QA**')
    expect(leader).toContain('## /harness-run — leader en rol humano')
    expect(leader).toContain('esta sección aplica **únicamente cuando la receta activa es `/harness-run`**')
    expect(leader).toContain('En `/harness-run`, **vos tomás el lugar del humano**')
    expect(leader).toContain('Única excepción: tests manuales')
    expect(leader).toContain('no los ejecuta ni los marca como hechos')
    // El cambio de /harness-run no debe filtrarse a las recetas humanas.
    for (const name of ['harness-start', 'harness-docs', 'harness-tests', 'harness-fail', 'harness-setup', 'harness-core-template']) {
      expect(run).not.toContain(`"${name}"`)
      const content = getSessionCommands()[name]
      expect(content).not.toContain('leader en el rol del humano')
      expect(content).not.toContain('toma las decisiones que normalmente tomaría el humano')
      expect(content).toContain('Un checkpoint es una decisión humana')
      expect(content).toContain('Nunca decidas por el humano')
    }
  })

  test('AGENTS.md y CLAUDE.md incluyen al líder', () => {
    const templates = getBaseTemplates('PROJ')

    expect(templates['AGENTS.md']).toContain('@.harness/agents/prompts/leader.md')
    expect(templates['CLAUDE.md']).toContain('@.harness/agents/prompts/leader.md')
  })

  test('arquitecto edita architecture.md y arch_diff.md es racional', () => {
    const prompt = getAgentRoles().arquitecto.prompt

    expect(prompt).toContain('edit `docs/architecture.md` directly')
    expect(prompt).toContain('does not apply a patch')
    expect(prompt).toContain('arch_diff.md')
    expect(prompt).not.toContain('One diff = one section')
  })

  test('QA consolida por artefacto y no genera scripts ni sondea el entorno', () => {
    const roles = getAgentRoles()
    const qa = roles.qa

    expect(qa.tools).toContain('Bash')
    expect(qa.prompt).toContain('harness qa-validate')
    expect(qa.prompt).toContain('Autoría y consolidación')
    expect(qa.prompt).toContain('Fase 1 — Crear por artefacto/flujo')
    expect(qa.prompt).toContain('Fase 2 — Autoconsolidar antes de escribir')
    expect(qa.prompt).toContain('test por artefacto/flujo')
    expect(qa.prompt).toContain('Máximo 3 tests automatizados')
    expect(qa.prompt).toContain('"artifact"')
    expect(qa.prompt).toContain('"covers"')
    expect(qa.prompt).toContain('`checks`')
    expect(qa.prompt).toContain('Never create a script to write the matrix')
    expect(qa.prompt).toContain('No corras la suite directa')
    expect(qa.prompt).toContain('La certificación autoritativa sigue siendo Gate 2')
    expect(qa.prompt).toContain('check_defect')
    expect(qa.prompt).toContain('Read sigue permitida')
    expect(qa.prompt).not.toContain('This role cannot read')
    expect(qa.prompt).toContain('Write only `qa_matrix.json`')
    expect(qa.prompt).toContain('text fallback is only for manual tests')
    expect(qa.prompt).not.toContain('qa_matrix.md` directly')
  })

  test('spec_author documenta el formato que valida Gate 1', () => {
    const prompt = getAgentRoles().spec_author.prompt

    expect(prompt).toContain('Formato obligatorio')
    expect(prompt).toContain('R{n}.{m}')
    expect(prompt).toContain('no tocar')
    expect(prompt).toContain('(traza: R{n})')
  })

  test('los prompts no contienen mojibake', () => {
    const all = Object.values(getAgentRoles()).map(role => role.prompt).join('\n')
    for (const bad of ['seg?n', 'arquitect?nicas', 'por qu?', 'm?quina', 'v?lido']) {
      expect(all).not.toContain(bad)
    }
  })

  test('Claude Code wrappers y prompts se generan desde los roles actuales', async () => {
    const cwd = await mkdtemp(join(os.tmpdir(), 'harness-claude-'))
    try {
      const roles = getAgentRoles()
      await generateAgentPrompts(cwd, roles, true)
      await generateAgentWrappers(cwd, roles, true)

      for (const [name, role] of Object.entries(roles)) {
        const wrapper = await readFile(join(cwd, '.claude', 'agents', `${name}.md`), 'utf8')
        expect(wrapper).toContain(`name: ${name}`)
        expect(wrapper).toContain(`@.harness/agents/prompts/${name}.md`)
        expect(wrapper).not.toMatch(/^model:/m)

        const prompt = await readFile(join(cwd, '.harness', 'agents', 'prompts', `${name}.md`), 'utf8')
        expect(prompt).toBe(role.prompt)
      }

      const qa = await readFile(join(cwd, '.harness', 'agents', 'prompts', 'qa.md'), 'utf8')
      const arquitecto = await readFile(join(cwd, '.harness', 'agents', 'prompts', 'arquitecto.md'), 'utf8')
      expect(qa).toContain('Test names are immutable')
      expect(arquitecto).toContain('does not apply a patch')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  test('los roles reciben los docs del proyecto que crea el scaffold', () => {
    const roles = getAgentRoles()

    expect(roles.leader.prompt).toContain('docs/conventions.md')
    expect(roles.discovery.prompt).toContain('docs/conventions.md')
    expect(roles.qa.prompt).toContain('docs/verification.md')
    expect(roles.programador.prompt).toContain('docs/specs.md')
    expect(roles.reviewer.prompt).toContain('docs/verification.md')
    expect(roles.leader.prompt).toContain('docs/lecciones.md')
  })

  test('contextDocs permite declarar documentos propios del proyecto', () => {
    const roles = getAgentRoles({ contextDocs: ['docs/custom.md'] })
    expect(roles.discovery.prompt).toContain('docs/custom.md')
    expect(roles.discovery.prompt).not.toContain('- Read: `docs/specs.md`')
  })

  test('core review y doc impact aparecen en los roles con autoridad', () => {
    const roles = getAgentRoles()
    for (const role of ['discovery', 'arquitecto', 'programador', 'implementer', 'qa', 'reviewer', 'leader']) {
      expect(roles[role].prompt).toContain('core')
    }
    expect(roles.discovery.prompt).toContain('core_candidates')
    expect(roles.arquitecto.prompt).toContain('harness:core-review')
    expect(roles.programador.prompt).toContain('core-template --output')
    expect(roles.programador.prompt).toContain('doc_impact')
    expect(roles.qa.prompt).toContain('verification authority')
    expect(roles.qa.prompt).toContain('result_kind')
    expect(roles.qa.prompt).toContain('--check')
    expect(roles.reviewer.prompt).toContain('Core review verification')
    expect(roles.reviewer.prompt).toContain('object: docs')
    expect(roles.leader.prompt).toContain('Core review y docs')
  })

  test('no se ofrece pattern como categoría de core', () => {
    const roles = getAgentRoles()
    expect(roles.programador.prompt).not.toContain('component|decision|pattern')
    expect(roles.programador.prompt).not.toContain('pattern|lesson')
  })

  test('P-1/P-2/P-3/P-5/P-8: prompts de arquitecto, discovery y programador', () => {
    const roles = getAgentRoles()

    // P-1: el arquitecto ya no contradice permisos; allowlist explícita.
    expect(roles.arquitecto.prompt).not.toContain('No tenés Bash ni MCP directo')
    expect(roles.arquitecto.prompt).not.toContain('el arquitecto no tiene Bash')
    expect(roles.arquitecto.prompt).toContain('Solo comandos `harness ...` listados; sin shell genérico')
    expect(roles.arquitecto.prompt).toContain('harness mcp call')
    expect(roles.arquitecto.prompt).toContain('core_template')

    // P-2: allowlist real de discovery + distinción permiso vs servidor caído.
    const discovery = roles.discovery.prompt
    expect(discovery).toContain('Allowlist real de shell (P-2)')
    expect(discovery).toContain('harness mcp list')
    expect(discovery).toContain('PowerShell/genérico')
    expect(discovery).toMatch(/permiso denegado[\s\S]*servidor caído/i)

    // P-3: evidence es string[] con ejemplo.
    const prog = roles.programador.prompt
    expect(prog).toContain('`string[]`')
    expect(prog).toContain('"evidence": ["docs/lecciones.md"')

    // P-5: mcp_evidence + fallback no_mcp_reason en notes + comando exacto.
    expect(prog).toContain('mcp_evidence')
    expect(prog).toContain('no_mcp_reason')
    expect(prog).toContain('--args-file')

    // P-8: guideline genérico, contexto de origen separado.
    expect(roles.arquitecto.prompt).toContain('Portabilidad del core (P-8)')
    expect(roles.arquitecto.prompt).toContain('Contexto de origen')
    expect(roles.arquitecto.prompt).toContain('--applies-to')
  })

  test('Fase 6 D8/§3.4/§4.5/D6: orden único, QA post-impl y recetas actualizadas', () => {
    const roles = getAgentRoles()
    const leader = roles.leader.prompt

    // D8: una sola fuente de verdad del orden y delegación reordenada.
    expect(leader).toContain('docs → implementation → QA matrix/suite post-impl → review → Gate 2 tests → merge')
    expect(leader).not.toContain('docs → implementation → review → QA check validation')
    expect(leader.indexOf('**@programador**')).toBeGreaterThan(-1)
    expect(leader.indexOf('**@programador**')).toBeLessThan(leader.indexOf('**@qa**'))
    expect(leader).toContain('Call @qa before @programador has written')
    expect(leader).not.toContain('Call @programador before @qa has written')

    // Programador: sin obligación de matriz/tests_run; no es dueño de playwright.config.ts.
    const prog = roles.programador.prompt
    expect(prog).toContain('write `impl.json` (no matrix needed)')
    expect(prog).toContain('Gate 2 deriva')
    expect(prog).not.toContain('Start without reading qa_matrix first')
    expect(prog).toContain('playwright.config.ts')

    // QA: criterio §4.5, orden de lectura e impl solo para ejercitar; dueño de testMatch.
    const qa = roles.qa.prompt
    expect(qa).toContain('Criterio de admisibilidad §4.5')
    expect(qa).toContain('After programador wrote')
    expect(qa).toMatch(/impl\.json[\s\S]*solo para saber qué implementó/)
    expect(qa).toContain('playwright.config.ts')
    expect(qa).toContain('testMatch')
    expect(qa).toContain('harness mcp exec')
    expect(qa).toContain('mcp_write')

    // Recetas: matriz post-impl, TCs en Gate 2, testMatch y snapshot.
    const commands = getSessionCommands()
    const docs = commands['harness-docs']
    expect(docs).not.toContain('matriz QA aprobada + implementación')
    expect(docs).toContain('QA matriz/suite post-impl')
    expect(docs).toContain('--approve-matrix')
    const tests = commands['harness-tests']
    expect(tests).not.toContain('Los TCs ya existen desde Gate 1')
    expect(tests).toContain('se reconcilian')
    expect(tests).toContain('testMatch')
    expect(tests).toContain('review_input.json')
    const run = commands['harness-run']
    expect(run).toContain('docs → implementation → QA matrix/suite post-impl → review → Gate 2 tests → merge')
    expect(run).not.toContain('Crea los TCs al aprobar la matriz (Gate 1)')
    expect(commands['harness-core-template']).toContain('Contexto de origen')
    expect(commands['harness-core-template']).toContain('--applies-to')
  })

  test('Fase 1: lifecycle de behavior en discovery y cobertura QA solo de requisitos activos', () => {
    const roles = getAgentRoles()
    const discovery = roles.discovery.prompt
    expect(discovery).toContain('status')
    expect(discovery).toContain('deferred | conditional | out_of_scope')
    expect(discovery).toContain('applies_when')
    expect(discovery).toMatch(/no deben generar tests de ausencia\/diferido/i)
    const qa = roles.qa.prompt
    expect(qa).toContain('Requisitos activos vs no activos')
    expect(qa).toMatch(/deferred[\s\S]*conditional[\s\S]*out_of_scope/)
    expect(qa).toMatch(/no[\s\S]*tests de ausencia\/diferido/i)
  })

  test('Fase 2: ownership de tasks y boundary en discovery/programador', () => {
    const roles = getAgentRoles()
    const discovery = roles.discovery.prompt
    expect(discovery).toContain('Ownership y boundary de tasks')
    expect(discovery).toContain('"owner": "programador"')
    expect(discovery).toContain('programador | qa | arquitecto | spec_author | reviewer | leader | human')
    expect(discovery).toMatch(/nunca[\s\S]*progress\/<otro-ticket>\/\.\.\./)
    expect(discovery).toContain('source_exceptions')
    const prog = roles.programador.prompt
    expect(prog).toContain('Task ownership y paths ajenos')
    expect(prog).toContain('handoff')
    expect(prog).toContain('progress/<otro-ticket>')
    expect(prog).toContain('source_exceptions')
    expect(roles.implementer.prompt).toContain('Task ownership')
  })

  test('Fase 3: programador documenta exit_code, summary y evidencia legible de gates', () => {
    const prog = getAgentRoles().programador.prompt
    expect(prog).toContain('`exit_code`')
    expect(prog).toContain('`summary`')
    expect(prog).toContain('passed')
    expect(prog).toMatch(/binaria o no textual/i)
    expect(prog).toContain('archivo no vacío y legible')
  })

  test('Fases 4-6: umbral de preguntas, frontera docs, batch y reconciliación de prompts', () => {
    const roles = getAgentRoles()
    const discovery = roles.discovery.prompt
    expect(discovery).toContain('Umbral de preguntas (PR-2)')
    expect(discovery).toContain('OQ evasiva')
    expect(discovery).toContain('Procesos batch/migraciones (PR-8)')

    const qa = roles.qa.prompt
    expect(qa).toContain('Frontera QA/documentación (PR-5)')
    expect(qa).toContain('Cierre y reconciliación de handoffs (PR-6)')
    expect(qa).toMatch(/no crees checks de QA que validen prosa inferida/i)

    const reviewer = roles.reviewer.prompt
    expect(reviewer).toContain('Higiene de bookkeeping vs impacto documental (PR-10)')
    expect(reviewer).toContain('object: "tooling"')
    expect(reviewer).toContain('object: "docs"')

    const leader = roles.leader.prompt
    expect(leader).toContain('Cambio de requisito a mitad de implementación')
    expect(leader).toContain('antes de avanzar Gate 1/Gate 2')

    expect(roles.programador.prompt).toContain('Procesos batch/migraciones (PR-8)')
    expect(roles.spec_author.prompt).toContain('Procesos batch/migraciones (PR-8)')
  })

  test('Fase 8: leader no reintenta sesión hija rota y valida delegación por archivos/salida', () => {
    const leader = getAgentRoles().leader.prompt
    expect(leader).toContain('Fallo de subagente (CLI-7/CLI-8)')
    expect(leader).toContain('agent.continue_failed')
    expect(leader).toMatch(/no reintentes la misma sesión rota/i)
    expect(leader).toMatch(/sesión nueva con el contexto mínimo/i)
    expect(leader).toMatch(/no por el simple retorno de la herramienta/i)
    expect(leader).toMatch(/no avances ni lo des por hecho/i)
  })
})
