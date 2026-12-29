#!/usr/bin/env node

import { program } from 'commander'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import chalk from 'chalk'

const __dirname = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const pkg = require(join(__dirname, '../package.json'))

// Commands
import { initCommand } from '../src/commands/init.js'
import { startCommand } from '../src/commands/start.js'
import { statusCommand } from '../src/commands/status.js'
import { listCommand } from '../src/commands/list.js'
import { syncCommand } from '../src/commands/sync.js'
import { approveCommand } from '../src/commands/approve.js'
import { runCommand } from '../src/commands/run.js'
import { roastCommand } from '../src/commands/roast.js'
import { pauseCommand } from '../src/commands/pause.js'
import { resumeCommand } from '../src/commands/resume.js'
import { unblockCommand } from '../src/commands/unblock.js'
import { failCommand } from '../src/commands/fail.js'
import { scanCommand } from '../src/commands/scan.js'
import { deployCommand } from '../src/commands/deploy.js'
import { rollbackCommand } from '../src/commands/rollback.js'
import { deployConfigCommand } from '../src/commands/deploy-config.js'
import { stashCommand } from '../src/commands/stash.js'
import { baseCommand } from '../src/commands/base.js'
import { promoteCommand, coreTemplateCommand } from '../src/commands/promote.js'
import { PROMOTE_CONTRACT, PROMOTE_USAGE, PROMOTE_ALIAS } from '../src/graphify/promoteContract.js'
import { coreCommand } from '../src/commands/core.js'
import { reviewDecisionsCommand, reviewResolveCommand } from '../src/commands/review.js'
import { graphifyQueryCommand } from '../src/commands/graphify-query.js'
import { regenerateAgentsCommand } from '../src/commands/regenerate-agents.js'
import { recoverCommand } from '../src/commands/recover.js'
import { doctorCommand } from '../src/commands/doctor.js'
import { migrateCommand } from '../src/commands/migrate.js'
import { sessionsCommand } from '../src/commands/sessions.js'
import { setupCommand } from '../src/commands/setup.js'
import { qaValidateCommand } from '../src/commands/qa-validate.js'
import { questionsCommand } from '../src/commands/questions.js'
import { leaseCommand } from '../src/commands/lease.js'
import { mcpCommand } from '../src/commands/mcp.js'

program
  .name('harness')
  .description('Orquestador determinístico para Spec-Driven Development con Jira y GitHub que lleva tickets de la idea a producción con agentes de IA, validación por ejecución y tu aprobación.')
  .version(pkg.version)

// Raíz del proyecto centralizada: si corres desde un subdirectorio, opera en
// la raíz con harness.config.json (mismo criterio que start). Excepto init,
// que CREA el proyecto justo donde estás parado.
let activeLease = null

program.hook('preAction', async (thisCommand) => {
  const { installChildReaper } = await import('../src/utils/process.js')
  installChildReaper()
  if (thisCommand.name() === 'init') return

  const { resolveProjectRoot } = await import('../src/config/loader.js')
  const cwd = process.cwd()
  const root = await resolveProjectRoot(cwd).catch(() => null)
  if (root && root !== cwd) {
    console.log(chalk.gray(`  [harness] cwd sin proyecto — operando en raíz: ${root}`))
    process.chdir(root)
  }

  try {
    const { enforceCommandLease, renewCommandLease } = await import('../src/runtime/supervisor.js')
    activeLease = await enforceCommandLease(thisCommand.name(), process.argv.slice(2), process.cwd())
    if (activeLease && !activeLease.inherited) {
      // Renueva mientras el proceso vive: un comando largo no debe perder el
      // lease por TTL. `unref` evita mantener vivo el proceso solo por esto.
      const timer = setInterval(() => {
        renewCommandLease({
          owner: activeLease.owner,
          ticket: activeLease.ticket,
          runId: activeLease.runId,
          ttlMs: 60 * 60 * 1000,
        }, process.cwd()).catch(() => {})
      }, 30 * 60 * 1000)
      timer.unref?.()
      activeLease.renewTimer = timer
    }
  } catch (err) {
    console.error(chalk.red(`\n  ✗ ${err.message}\n`))
    process.exit(1)
  }
})

program.hook('postAction', async () => {
  if (!activeLease || activeLease.inherited) return
  if (activeLease.renewTimer) clearInterval(activeLease.renewTimer)
  try {
    const { releaseCommandLease } = await import('../src/runtime/supervisor.js')
    await releaseCommandLease({
      ...activeLease,
      exitCode: process.exitCode ?? 0,
      cwd: process.cwd(),
    })
  } catch { /* el lease stale se reclama por PID/expiración */ }
  activeLease = null
})

program
  .command('init')
  .description('Prepara un proyecto nuevo o existente para usar harness (--remote <url> | --oss <url> | --retrofit)')
  .option('--remote <url>', 'URL git de un repo propio: lo clona y lo configura')
  .option('--oss <url>', 'URL de un repo de terceros: lo clona y lo adapta')
  .option('--retrofit', 'Configura harness sobre el directorio actual sin clonar')
  .action(initCommand)

program
  .command('start <ticketId>')
  .description('Discovery hasta specs verificados en disco (motor: lo invoca /harness-start)')
  .option('--timeout <min>', 'Minutos de espera por agente (default: 30)', '30')
  .option('--no-wait', 'No esperar agentes: preparar instrucciones y salir tras cada fase')
  .option('--yes', 'Aceptar defaults seguros fuera de gates (no aprueba matriz/TCs/merge)')
  .option('--non-interactive', 'No abrir prompts; cada decisión requiere flag/env')
  .option('--arch <A|R|X>', 'Decisión sobre el diff arquitectural')
  .option('--arch-final <A|X>', 'Decisión final tras revisar el diff con el arquitecto')
  .option('--child <KEY>', 'Hijo de épica sobre el que trabajar')
  .option('--blocked-action <E|S|I>', 'Acción ante un hijo bloqueado: esperar/saltar/ignorar')
  .option('--integrations <C|S|X>', 'Acción ante integraciones no configuradas')
  .option('--planning <A|M|H>', 'Modo de planificación de una épica sin hijos')
  .option('--proposals <ids>', 'IDs de propuestas a crear en modo híbrido (ej. 1,2)')
  .option('--force-specs', 'Sobrescribir specs canónicos existentes (default: conservarlos sin copia paralela)')
  .option('--branch-source <local|origin>', 'Crear la rama desde la base local o desde origin/<base>')
  .action((ticketId, options) => startCommand(ticketId, options))

program
  .command('status')
  .description('Ticket en curso, fase actual, test cases pendientes y próxima decisión')
  .option('--json', 'Salida máquina')
  .action((options) => statusCommand(options))

program
  .command('questions [action] [id]')
  .description('Lista, crea, responde o consume preguntas leader-only (list|ask|answer|consume)')
  .option('--ticket <id>', 'Ticket explícito (default: activo)')
  .option('--question <text>', 'Texto de la pregunta (ask)')
  .option('--owner <owner>', 'Dueño de la respuesta', 'human')
  .option('--impact <impact>', 'blocks_progress|conditions_result|informational', 'conditions_result')
  .option('--source <source>', 'Origen de la pregunta', 'leader')
  .option('--artifact <path>', 'Artefacto que la origina')
  .option('--answer <text>', 'Respuesta (answer)')
  .option('--by <name>', 'Quién responde/consume (answer=human, consume=leader)')
  .option('--all-answered', 'Consumir todas las respondidas (consume)')
  .option('--json', 'Salida máquina')
  .action((action, id, options) => questionsCommand(action, id, options))

program
  .command('lease [action]')
  .description('Writer lease por ticket para CLI/agentes/TUI (status|acquire|release)')
  .option('--ticket <id>', 'Ticket explícito (default: activo)')
  .option('--owner <owner>', 'Owner del lease (default: tui:<pid>)')
  .option('--ttl <minutes>', 'Minutos de validez al adquirir', '60')
  .option('--run-id <id>', 'Run id a asociar')
  .option('--json', 'Salida máquina')
  .action((action, options) => leaseCommand(action, options))

program
  .command('mcp [action] [server] [tool]')
  .description('Broker MCP genérico: list|tools|call (read-only)|exec (write con allow_write)')
  .option('--args <json>', 'Argumentos JSON para tools/call')
  .option('--args-file <path>', 'Archivo JSON con argumentos para tools/call')
  .option('--json', 'Salida JSON máquina')
  .action((action, server, tool, options) => mcpCommand(action || 'list', server, tool, options))

program
  .command('list')
  .description('Tickets listos para trabajar, asignados a ti (--all incluye todo el proyecto)')
  .option('--all', 'Muestra todos los tickets del proyecto sin filtrar por asignado')
  .action(listCommand)

program
  .command('sync')
  .description('Compara tu avance local con Jira y resuelve divergencias (--non-interactive aplica Jira sin preguntar)')
  .option('--non-interactive', 'Aplica el estado de Jira sin preguntas')
  .action((options) => syncCommand(options))

program
  .command('approve <gate> [ticketId]')
  .description('Gates docs, tests o merge (motor docs/tests: /harness-docs, /harness-tests)')
  .option('--timeout <min>', 'Minutos de espera por agente (default: 30)', '30')
  .option('--no-wait', 'No esperar agentes: solo preparar instrucciones y salir')
  .option('--yes', 'Aceptar defaults seguros fuera de gates (no aprueba matriz/TCs/merge)')
  .option('--non-interactive', 'No abrir prompts; cada decisión requiere flag/env')
  .option('--approve-matrix', 'Aprobar/re-aprobar la QA matrix tras el menú de OpenCode; crea/reconcilia TCs (Gate 1/2)')
  .option('--approve-execution', 'Aprobar solo un cambio del plan de ejecución; el criterio sigue vigente')
  .option('--test-command <cmd>', 'Comando de verificación (override de qa.test_command/package.json)')
  .option('--exempt-tests', 'Eximir un ticket sin tests (requiere --exempt-reason)')
  .option('--exempt-reason <text>', 'Motivo de la exención de tests')
  .option('--pull-first <y|n>', 'Traer main antes del merge (y/n)')
  .option('--manual-done', 'Confirmar que los tests manuales están completados')
  .option('--promote-core <y|n>', 'Confirmar si se promueven los candidatos confirmed/new al core')
  .option('--applies-to <scope>', 'Alcance del artefacto al promover al core (any | object | field | project | ...)')
  .option('--confirm-merge', 'Confirmar el merge final tras el menú de OpenCode')
  .option('--resume-closure', 'Completar tag/Done/bookkeeping de un merge ya realizado, sin repetir el merge')
  .option('--full', 'Ejecutar todos los matrix checks aunque el mapa de impacto seleccione menos')
  .option('--resume', 'Reutilizar matrix checks verdes cuyo input no cambió')
  .option('--accept-not-run [motivo]', 'Aceptar checks no ejecutados por precondición (not_run) con motivo registrado')
  .option('--accept-off-map', 'Aceptar archivos nuevos fuera del Mapa de código')
  .option('--proceed-anyway', 'Aceptar archivos extra fuera del scope del PR')
  .option('--trust-global-tests', 'Marcar todos los automated si el test_command global pasó (úsalo solo si cubre la matriz)')
  .option('--headed', 'Abrir Playwright con navegador visible (default: headless)')
  .action((gate, ticketId, options) => approveCommand(gate, options, ticketId))

program
  .command('run <ticketId>')
  .description('Pipeline start → docs → tests → merge; se detiene en checkpoints humanos (motor: /harness-run)')
  .option('--timeout <min>', 'Minutos de espera por agente (default: 30)', '30')
  .option('--yes', 'Aceptar defaults seguros fuera de gates (no aprueba matriz/TCs/merge)')
  .option('--non-interactive', 'No abrir prompts; cada decisión requiere flag/env')
  .option('--arch <A|R|X>', 'Decisión sobre el diff arquitectural')
  .option('--arch-final <A|X>', 'Decisión final tras revisar el diff')
  .option('--child <KEY>', 'Hijo de épica sobre el que trabajar')
  .option('--blocked-action <E|S|I>', 'Acción ante un hijo bloqueado')
  .option('--integrations <C|S|X>', 'Acción ante integraciones no configuradas')
  .option('--planning <A|M|H>', 'Modo de planificación de una épica sin hijos')
  .option('--proposals <ids>', 'IDs de propuestas a crear en modo híbrido')
  .option('--test-command <cmd>', 'Comando de verificación (override de qa.test_command/package.json)')
  .option('--pull-first <y|n>', 'Traer main antes del merge (y/n)')
  .option('--manual-done', 'Confirmar que los tests manuales están completados')
  .option('--promote-core <y|n>', 'Confirmar si se promueven los candidatos confirmed/new al core')
  .option('--applies-to <scope>', 'Alcance del artefacto al promover al core (any | object | field | project | ...)')
  .option('--confirm-merge', 'Confirmar el merge final tras el menú de OpenCode')
  .option('--resume-closure', 'Completar tag/Done/bookkeeping de un merge ya realizado, sin repetir el merge')
  .option('--full', 'Ejecutar todos los matrix checks aunque el mapa de impacto seleccione menos')
  .option('--resume', 'Reutilizar matrix checks verdes cuyo input no cambió')
  .option('--accept-not-run [motivo]', 'Aceptar checks no ejecutados por precondición (not_run) con motivo registrado')
  .option('--accept-off-map', 'Aceptar archivos nuevos fuera del Mapa de código')
  .option('--proceed-anyway', 'Aceptar archivos extra fuera del scope del PR')
  .option('--force-specs', 'Sobrescribir specs existentes al re-generar')
  .option('--branch-source <local|origin>', 'Crear la rama desde la base local o desde origin/<base>')
  .option('--trust-global-tests', 'Marcar todos los automated si el test_command global pasó')
  .option('--headed', 'Abrir Playwright con navegador visible (default: headless)')
  .action((ticketId, options) => runCommand(ticketId, options))

program
  .command('roast <feedback>')
  .description('Envía una indicación prioritaria al ciclo en curso (ej: "prioriza el login")')
  .action(roastCommand)

program
  .command('pause [ticketId]')
  .description('Detiene el trabajo guardando el punto exacto para retomarlo después ([TICKET-ID] opcional)')
  .action((ticketId) => pauseCommand(ticketId))

program
  .command('resume [ticketId]')
  .description('Retoma un trabajo en pausa ([TICKET-ID] opcional: sin ID retoma el único o te deja elegir)')
  .option('--non-interactive', 'No abrir prompts; con varios tickets en pausa exige el TICKET-ID')
  .action((ticketId, options) => resumeCommand(ticketId, options))

program
  .command('unblock <featureId>')
  .description('Retoma un ticket detenido tras resolver su test case en fallo (<TICKET-ID> obligatorio, valida con tests)')
  .option('--non-interactive', 'No abrir prompts; exige --fixed')
  .option('--fixed', 'Confirmar que el bloqueo ya se resolvió (requerido con --non-interactive)')
  .action(unblockCommand)

program
  .command('recover [ticketId]')
  .description('Integra origin/main en tu rama y deja el estado consistente ([TICKET-ID] opcional: usa el activo)')
  .action((ticketId) => recoverCommand(ticketId))

program
  .command('doctor [ticketId]')
  .description('Revisa archivos de estado ilegibles o con conflictos ([TICKET-ID] opcional, --fix repara con backup)')
  .option('--fix', 'Repara lo reparable con backup previo (sin esto solo diagnostica)')
  .option('--hook', 'Modo seguro para hooks: solo integridad local, sin Jira/red/branch de ticket')
  .option('--deep', 'Valida MCP en profundidad: resuelve refs y hace tools/list por servidor')
  .option('--force-prompts', 'Permite a --fix sobrescribir prompts personalizados (requiere confirmación explícita)')
  .option('--json', 'Salida máquina (secciones Ola 5: perfil, graphify, capabilities, cierre)')
  .action((ticketId, options) => doctorCommand(ticketId, options))

program
  .command('setup')
  .description('Asistente post-init: completa y modifica frontera y capacidades (incluye secretos); --check diagnostica, --apply ejecuta un plan decidido')
  .option('--apply', 'Aplica .harness/setup/plan.json ya decidido: sin prompts y sin escribir secretos')
  .option('--check', 'Diagnóstico: observa, propone y escribe solo .harness/setup/*; exit 1 si hay pendientes')
  .option('--classification <ruta>', 'JSON de clasificación propuesto por el LLM (source/generated/vendored/tooling)')
  .option('--non-interactive', 'No abrir prompts; exige --apply o --check')
  .option('--yes', 'Alias de --apply (no implica revisión: exige decisiones aceptadas)')
  .option('--strict', 'Activa strict/required: migra matrices/docs, escribe flags y regenera agentes')
  .option('--allow-dirty', 'Aplicar con árbol sucio aunque require_clean_base=true (explícito)')
  .action((options) => setupCommand(options))

program
  .command('base <action> [paths...]')
  .description('Cambios de proyecto/base: commit <archivos...> integra SOLO esos archivos en la rama base antes del ticket')
  .option('--message <msg>', 'Mensaje de commit para los cambios de proyecto/base')
  .action((action, paths, options) => baseCommand(action, paths, options))

program
  .command('qa-validate [ticketId]')
  .description('Valida el contrato de los checks de la QA matrix (preflight/expected/cleanup) antes de Gate 2')
  .option('--check', 'Preflight estático: no ejecuta checks ni escribe progress/<ticket>/qa_validation.json')
  .option('--probe', 'Probe read-only: ejecuta solo checks read-only y deja evidencia no certificable en execution.jsonl')
  .option('--self-test', 'Self-test read-only: preflight estático + ejecución no mutante/probe, sin certificar aceptación')
  .option('--plan', 'Muestra qué tests se ejecutarían por impacto, sin ejecutar')
  .option('--json', 'Salida máquina (con --plan)')
  .option('--status', 'Muestra el ledger de ejecuciones del ticket')
  .option('--verify <name>', 'Ejecuta un quality check read-only declarado (broker para reviewer)')
  .option('--affected', 'Ejecuta solo los tests afectados por el diff/inputs')
  .option('--test <name>', 'Ejecuta solo el test indicado')
  .option('--full', 'Ejecuta todos los checks, sin reusar resultados')
  .option('--force', 'Fuerza ejecución, sin reusar resultados')
  .option('--pre-implementation', 'Clasifica todo fallo como instrumento/entorno (no hay producto aún)')
  .option('--verbose', 'Muestra el detalle de product_pending')
  .action((ticketId, options) => qaValidateCommand(ticketId, options))

program
  .command('migrate')
  .description('Migra layout viejo y config/perfil legacy a v2 (sin flags: layout; --check/--apply: migraciones versionadas)')
  .option('--dry-run', 'Muestra acciones sin ejecutar')
  .option('--check', 'Detecta migraciones pendientes; exit 1 si hay alguna (no escribe)')
  .option('--apply', 'Aplica migraciones seguras (exige árbol limpio salvo --allow-dirty)')
  .option('--only <id>', 'Aplica una única migración por id')
  .option('--json', 'Salida máquina')
  .option('--allow-dirty', 'Permitir --apply con árbol sucio (explícito)')
  .action((options) => migrateCommand(options))

program
  .command('fail [testCaseId]')
  .description('Fallo de un TC hasta su cierre (motor: lo invoca /harness-fail)')
  .option('--test-command <cmd>', 'Comando de verificación (override de qa.test_command/package.json)')
  .option('--non-interactive', 'No abrir prompts; la evidencia viene de flags o del draft')
  .option('--parent <TICKET>', 'Ticket padre cuando el TC no está registrado en test_cases')
  .option('--reason <text>', 'Motivo del fallo (para --non-interactive)')
  .option('--actual <text>', 'Comportamiento actual (default: mismo motivo)')
  .option('--environment <text>', 'Entorno del fallo')
  .option('--proceed', 'Confirmar regresión si el TC estaba en Pass')
  .action((testCaseId, options) => failCommand(testCaseId, options))

program
  .command('scan <ticketId>')
  .description('Incorpora tickets hijos creados a mano en Jira (<TICKET-ID> obligatorio, solo entran con label harness:ready)')
  .action(scanCommand)

program
  .command('deploy')
  .description('Publica con el adaptador configurado (--env prod|staging, --target <nombre>, --ticket <TICKET-ID>, --dry-run simula, --verbose muestra logs)')
  .option('--env <ambiente>', 'Destino: prod | staging (default: prod)', 'prod')
  .option('--target <nombre>', 'Nombre del target en la config (sin esto despliega todos los del env)')
  .option('--ticket <id>', 'Comenta el resultado en ese ticket de Jira (opcional)')
  .option('--dry-run', 'Valida y muestra qué haría sin aplicar cambios (preflight real: SSH, GitHub, docker, health)')
  .option('--offline', 'Con --dry-run: omite los checks de red (SSH, GitHub, health) y valida solo lo local')
  .option('--verbose', 'Muestra traza SSH y stack completo en errores')
  .action(deployCommand)

program
  .command('rollback <tag>')
  .description('Revierte a un tag de versión (<tag> obligatorio: etiqueta creada en un merge previo)')
  .option('--target <nombre>', 'Nombre del target en la config')
  .option('--ticket <id>', 'Comenta el resultado en ese ticket de Jira (opcional)')
  .option('--restore-confirmed', 'Confirmar que las migraciones/datos ya fueron restaurados')
  .option('--backup <id>', 'Identificador de backup/restore para el rollback')
  .option('--verbose', 'Muestra traza SSH y stack completo en errores')
  .action(rollbackCommand)

program
  .command('deploy-config')
  .description('Gestiona destinos de deploy fuera del asistente inicial (--list | --add | --remove <nombre>)')
  .option('--list', 'Lista los targets configurados')
  .option('--add', 'Añade un target con asistente (local por defecto; activa deploy)')
  .option('--shared', 'Con --add: escribe el target en harness.config.json (versionado) en vez de local')
  .option('--remove <nombre>', 'Elimina el target con ese nombre')
  .option('--disable', 'Marca deploy como no aplica (enabled=false)')
  .action(deployConfigCommand)

program
  .command('stash [action] [ref]')
  .description('Ve, recupera o limpia stashes del CLI huérfanos (<list> | show <ref> | apply <ref> | prune)')
  .option('--dry-run', 'Con apply: muestra archivos sin aplicar; con prune: muestra qué borraría')
  .option('--force', 'Con apply: permite aplicar sobre un árbol sucio')
  .option('--include-tooling', 'Con apply: permite pisar prompts/comandos de agente')
  .action(stashCommand)

program
  .command('promote <path>')
  .description(`Promueve un artefacto con su .core.md hermano (o el .core.md directo) al core global`)
  .requiredOption('--category <tipo>', 'component | lesson | guideline | decision')
  .option('--name <nombre>', 'Identidad del artefacto en el core (default: nombre del archivo)')
  .option('--applies-to <scope>', 'Alcance del artefacto: any | object | field | project | ...')
  .option('--source-version <v>', 'Versión del SDK/runtime del artefacto (ej. twenty-sdk@2.29)')
  .option('--source <ruta[#ancla]>', 'Fuente a comparar en core audit (ej. docs/architecture.md#DA-008)')
  .option('--related <names>', 'Artefactos relacionados, separados por coma')
  .option('--approve', 'Aprobar la promoción sin prompt (solo con --non-interactive o decisión humana explícita)')
  .option('--non-interactive', 'No abrir prompts; exige --approve')
  .action(promoteCommand)

program
  .command('core-template')
  .description('Genera la plantilla .core.md (motor: la completa el agente, la aprueba usted)')
  .requiredOption('--category <tipo>', 'component | lesson | guideline | decision')
  .option('--name <nombre>', 'Nombre del artefacto', 'mi-componente')
  .option('--output <ruta>', 'Ruta de salida', '.core.md')
  .action(coreTemplateCommand)

program
  .command('core [action] [name] [target]')
  .description('Lista, muestra, grafica, relaciona, audita o retira el core (list | show <nombre> | graph | relate <origen> <destino> | audit | retire <nombre>)')
  .option('--category <tipo>', 'Filtrar por component | lesson | guideline | decision')
  .option('--version <v>', 'Con show/retire: versión exacta (ej. v2)')
  .option('--status <estado>', 'Con list: filtrar por active|superseded|retired')
  .option('--include-retired', 'Con list: incluir retirados')
  .option('--reason <motivo>', 'Con retire: motivo obligatorio')
  .option('--approve', 'Con retire: confirmar sin prompt')
  .option('--non-interactive', 'Con retire: no abrir prompts; exige --approve')
  .option('--type <tipo>', 'Con relate: tipo de relación (related, depends-on, justifies, ...)', 'related')
  .option('--json', 'Salida JSON para agentes/scripts')
  .action((action, name, target, options) => coreCommand(action, name, options, target))

  program
  .command('regenerate-agents')
  .description('Reconstruye wrappers, prompts y comandos de sesión desde los roles')
  .option('--check', 'Solo compara prompts en disco vs CLI; no escribe')
  .action(regenerateAgentsCommand)

program
  .command('review-decisions')
  .description('Decisiones del core cuya fecha de revisión ya pasó')
  .action(reviewDecisionsCommand)

program
  .command('review-resolve <ticketId> <findingId>')
  .description('Resolver un finding documental (object=docs) con evidencia, sin editar review.json')
  .option('--evidence <text>', 'Evidencia de la resolución (obligatoria)')
  .option('--by <rol>', 'Quién resuelve el finding', 'human')
  .action(reviewResolveCommand)

program
  .command('sessions [nombre]')
  .description('Explica cómo usar cada flujo de sesión (sin nombre lista todos: run|start|docs|tests|fail|core-template)')
  .action((nombre) => sessionsCommand(nombre))

program
  .command('graphify-index')
  .description('Indexa el proyecto para búsqueda semántica (incremental; --reindex genera nueva generación)')
  .option('--level <n>', 'Nivel de indexación', '2')
  .option('--background', 'Lanzar en segundo plano y salir (para git hooks sin depender del shell)')
  .option('--check', 'Detecta reindex pendiente; exit 1 si falta (no escribe)')
  .option('--verify', 'Muestra generación/colecciones/versiones activas')
  .option('--repair-metadata', 'Repara metadata legacy del core en Chroma desde ~/.harness_core')
  .option('--reindex', 'Genera una nueva generación completa y la activa si verifica')
  .option('--generation <n>', 'Generación target explícita (implica --reindex)')
  .option('--rollback', 'Activa la generación anterior verificada')
  .option('--purge <n>', 'Borra una generación no activa del estado')
  .option('--prune', 'Purga del core las versiones que ya no existen en disco')
  .option('--all', 'Proyecto (2) + core (3)')
  .option('--json', 'Salida máquina')
  .action(async (options) => {
    if (options.background) {
      const { spawn } = await import('child_process')
      const child = spawn(process.execPath, [
        join(__dirname, 'harness.js'), 'graphify-index', '--level', String(options.level),
      ], {
        cwd: process.cwd(),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      child.unref()
      return
    }
    const { graphifyIndexCommand } = await import('../src/commands/graphify-index.js')
    await graphifyIndexCommand(options)
  })

  program
  .command('graphify-query <text>')
  .description('Búsqueda semántica de componentes relevantes al texto (<texto> obligatorio)')
  .option('--json', 'Salida JSON con status, secciones y errores')
  .option('--no-save', 'No actualizar el cache/status del ticket activo')
  .action(graphifyQueryCommand)

// ─── Help de sesión + motor oculto ──────────────────────────────────────────
// Los comandos de sesión (/harness-*) no son comandos del CLI: viven en
// .opencode/commands/ y .claude/commands/. El motor (start, approve,
// run, fail, promote, core-template) sigue operativo — la sesión lo invoca —
// pero no se anuncia para evitar invocación directa en el agente.
for (const name of ['start', 'approve', 'run', 'fail', 'promote', 'core-template']) {
  const cmd = program.commands.find((c) => c.name() === name)
  if (cmd) cmd._hidden = true
}

program.addHelpText('after', `
Comandos de sesión (con / en el chat del agente):
  /harness-setup                                   Clasifica source/no-source una vez por proyecto
  /harness-run <TICKET-ID>                          Flujo completo del ticket
  /harness-start <TICKET-ID>                        Investigación y specs para aprobar
  /harness-docs [TICKET-ID]                         Matriz de QA e implementación
  /harness-tests [TICKET-ID]                        Validación, test cases y revisión
  /harness-fail <TEST-CASE-ID>                      Resolución de un test case en fallo
  /harness-core-template <RUTA> --category <TIPO>   Guarda un artefacto en el core
  Detalle de cada uno: harness sessions [nombre] (ej: harness sessions run)

Ayuda detallada:
  $ harness help <comando>          Ayuda de terminal con valores y ejemplos
  $ harness <comando> --help        Lo mismo por comando (ej: $ harness deploy --help)
  $ harness sessions [nombre]       Ayuda de sesión (ej: $ harness sessions tests)

Flujo típico completo:
  $ harness list
  /harness-run <TICKET-ID>
  $ harness status
  $ harness deploy --env prod --dry-run
  $ harness deploy --env prod`)

// ─── Help propio por comando (valores, ejemplos y siguiente paso) ───────────
function helpAfter(name, text) {
  const cmd = program.commands.find((c) => c.name() === name)
  if (cmd) cmd.addHelpText('after', `\n${text}`)
}

helpAfter('init', `Ejemplos:
  $ harness init
  $ harness init --retrofit
  $ harness init --remote git@github.com:equipo/app.git

Siguiente: harness list`)
helpAfter('list', `Salida: ID | tipo | estado en Jira | estado local | título.

Ejemplos:
  $ harness list
  $ harness list --all`)
helpAfter('sync', `Sin flags pregunta por cada divergencia: [L] usa local, [J] usa Jira, [M] resuelve a mano.

Ejemplos:
  $ harness sync
  $ harness sync --non-interactive`)
helpAfter('deploy', `Ejemplos:
  $ harness deploy --env staging --dry-run
  $ harness deploy --env prod --target vps-principal
  $ harness deploy --env prod --ticket <TICKET-ID>
  $ harness deploy --env prod --verbose   (traza SSH + stack si falla)`)
helpAfter('rollback', `Ejemplos:
  $ harness rollback v1.2.0
  $ harness rollback v1.2.0 --target vps-principal --ticket <TICKET-ID>`)
helpAfter('deploy-config', `Los targets se guardan en harness.config.local.json por defecto
(host/usuario/path son de máquina). Usa --shared para publicarlos en
harness.config.json. La passphrase/password SSH vive en mcp.config.json.

Ejemplos:
  $ harness deploy-config --list
  $ harness deploy-config --add
  $ harness deploy-config --add --shared
  $ harness deploy-config --remove <nombre>
  $ harness deploy-config --disable`) 
helpAfter('mcp', `Broker MCP genérico del proyecto (servidores en harness.config.json → mcp.servers; secretos en mcp.config.json como \${mcp:ruta}).

Reglas:
  - call es read-only (solo tools en read_only_tools)
  - exec requiere allow_write=true y capability mcp_write
  - si no hay servidor/tool, los agentes usan el fallback del proyecto

Ejemplos:
  $ harness mcp list
  $ harness mcp tools <server>
  $ harness mcp call <server> <tool> --args '{"id":"1"}' --json
  $ harness mcp call <server> <tool> --args-file args.json --json   # recomendado en Windows/PowerShell`)

helpAfter('doctor', `Detecta: JSON ilegible, marcadores de conflicto, doble in_progress, state.json ausente, frontera sin declarar, archivos UU y merge/rebase/cherry-pick en curso.

Ejemplos:
  $ harness doctor
  $ harness doctor <TICKET-ID> --fix`)
helpAfter('setup', `Asistente post-init: completa y modifica frontera, capacidades, servidores MCP
(mcp.servers) y credenciales/APIs (mcp.config.json: Jira, GitHub, deploy, etc.).
Escribe cada valor en su capa: shared (harness.config.json), local
(harness.config.local.json) o secretos (mcp.config.json).

Reglas:
  - --check observa y propone; solo escribe .harness/setup/*
  - --apply consume .harness/setup/plan.json; no pregunta ni escribe secretos
  - un campo vacío se completa desde una observación; uno decidido no se pisa
  - un conflicto de base_branch requiere decisión humana

Ejemplos:
  $ harness setup                 # asistente
  $ harness setup --check         # exit 1 si hay deriva o decisiones pendientes
  $ harness setup --apply         # aplica el plan decidido
  $ harness setup --classification .harness/setup/classification.json`) 
helpAfter('migrate', `Ejemplos:
  $ harness migrate --dry-run
  $ harness migrate`)
helpAfter('resume', `Con varios tickets en pausa muestra un menú; si no hay menú, indica el TICKET-ID.

Ejemplos:
  $ harness resume
  $ harness resume <TICKET-ID>
  $ harness resume <TICKET-ID> --non-interactive`)
helpAfter('unblock', `Pregunta si el bloqueo ya se resolvió; solo el humano puede confirmarlo. Pasa la respuesta con --fixed.

Ejemplos:
  $ harness unblock <TICKET-ID>
  $ harness unblock <TICKET-ID> --non-interactive --fixed`)
helpAfter('recover', `Ejemplos:
  $ harness recover
  $ harness recover <TICKET-ID>`)
helpAfter('scan', `Solo entran hijos con label harness:ready.
La creación del ticket padre es externa: harness scan incorpora hijos que ya existen en Jira, no crea tickets nuevos.

Ejemplos:
  $ harness scan <TICKET-ID>`)
helpAfter('roast', `Ejemplos:
  $ harness roast "prioriza el login"`)
helpAfter('sessions', `Ejemplos:
  $ harness sessions
  $ harness sessions run
  $ harness sessions tests`)

// ─── Help del motor oculto (solo visible con harness <motor> --help directo) ──
// No aparece en el listado general; la guía al usuario se hace vía /harness-*.
helpAfter('start', 'Retoma según estado previo: post-discovery, discovery incompleto o arch_diff pendiente. En Epics coordina hijos o propone descomposición.')
helpAfter('approve', 'Sin ticketId opera sobre el más reciente y lo anuncia; con rivales indique el ID explícito. Puertas: docs (matriz, aprobación e impl), tests (validación, test cases y review), merge (confirmaciones, PR, merge y tag).')
helpAfter('fail', 'Con el menú question muestra las preguntas de evidencia; con --non-interactive usa flags o progress/fail_<TEST-CASE-ID>.draft.json (reason, actual, environment, proceed). Re-correr reutiliza el Bug abierto. Cierra con unblock → approve merge.')
helpAfter('run', 'Máximo 12 etapas sin alcanzar done; ante un fallo indica el comando de retoma. No autoaprueba matriz, re-aprobación de matriz cambiada ni merge: si falta una decisión humana sale con exit 3 y se detiene.')
helpAfter('promote', `${PROMOTE_CONTRACT}
Canónico: ${PROMOTE_USAGE}
Alias:    ${PROMOTE_ALIAS}
Valores de --category: component, lesson, guideline, decision.`)
helpAfter('core-template', 'En flujo la completa el programador. Fuera de ticket y sin agente, usted la completa e invoca /harness-core-template; nunca llene una plantilla que deba documentar un agente en curso.')

program.on('command:*', () => {
  console.error(chalk.red(`\nUnknown command: ${program.args.join(' ')}\n`))
  program.help()
})

program.parse(process.argv)
