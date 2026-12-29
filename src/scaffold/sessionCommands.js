import { PROMOTE_USAGE, PROMOTE_ALIAS, PROMOTE_CONTRACT } from '../graphify/promoteContract.js'

// ─── Comandos de sesión (recetas que caminan solas hasta checkpoint humano) ──
// No son comandos del CLI: son instrucciones para la sesión del agente
// (opencode `.opencode/commands/`, Claude `.claude/commands/`). Una invocación
// recorre el loop completo con ayudante visible; solo se detiene donde un
// humano es obligatorio. Puros y testeados.

const CHECKPOINT_RULES = `## Checkpoints humanos (regla única)

- Un checkpoint es una decisión humana: **no es el final del comando de sesión**.
- Antes de preguntar, escribe un resumen de máximo 10 líneas: qué se decide, conteos y ruta del artefacto.
- Nunca pegues en el chat el contenido completo de la matriz, la lista de \`check\`/\`checks\`, specs, diffs, JSONs ni archivos. El detalle vive en el artefacto.
- Abre \`question\` inmediatamente después del resumen, con las opciones reales del checkpoint. No inventes opciones.
- Si el humano pide detalle, muestra solo el test, sección o archivo concreto que pidió.
- Con la decisión, re-corre el comando con la flag que corresponde. Nunca decidas por el humano.
- Comandos largos: muestra progreso en vivo (heartbeat, \`Tee-Object\`, \`Get-Content -Wait\`). Nunca uses \`Select-Object -Last\` ni pipes que buffericen toda la salida. Los logs efímeros van a \`$env:TEMP\`, no a \`progress/<ticket>/\`.
- Rama: respeta \`project.branch_source\`. Si el CLI bloquea porque la base local tiene commits no pusheados, pregunta al humano y re-corre con \`--branch-source local\` u \`origin\`.
`

export function buildHarnessSetupCommand() {
  return `# /harness-setup — frontera y capacidades una vez por proyecto

Uso: \`/harness-setup\` (sin ticket). Se corre al iniciar el proyecto o cuando
cambia el stack; no por ticket ni por corrida.

${CHECKPOINT_RULES}
## Loop

1. Corre \`harness setup --check\`: observa el repo, escribe
   \`.harness/setup/plan.json\` y NO toca config, mcp ni .gitignore.
2. Revisa el plan con el humano. Lo ambiguo (\`vendor/\`, binarios, código
   generado requerido) no se clasifica sin confirmación.
3. Si hace falta criterio del LLM, escribe
   \`.harness/setup/classification.json\` con \`source_paths\`,
   \`source_exceptions\`, \`non_source_paths\` o \`files: { "<path>": "source|generated|vendored|tooling" }\`.
4. Re-corre \`harness setup --check --classification .harness/setup/classification.json\`
   y muestra el plan final (máximo 10 líneas).
5. Si el plan lista **decisiones requeridas** (conflicto de \`base_branch\`,
   \`branch_source\` sin declarar), no las inventes: el humano las resuelve con
   \`harness setup\` o editando la sección \`decisions\` del plan.
6. Con aprobación humana: \`harness setup --apply\`. Aplica las decisiones
   aceptadas, la frontera derivada y \`git rm --cached\` (sin borrar archivos);
   no pregunta y **no escribe secretos**.
   Los secretos (Jira/GitHub/deploy/n8n) se cargan solo con \`harness setup\`.
7. Verifica: \`harness setup --check\` debe salir 0.

## Reglas

- El LLM propone (classification + revisión); el CLI aplica. Nunca edites
  \`.gitignore\`, \`harness.config.json\` ni \`mcp.config.json\` a mano en esta receta.
- \`progress/<ticket>/\` y \`harness.config.json\` se commitean.
  \`harness.config.local.json\`, \`mcp.config.json\`, \`plan.json\`, \`feature_list.json\`
  y el tooling generado no se commitean.
- \`harness setup --apply\` exige que las decisiones requeridas estén aceptadas;
  si el plan quedó obsoleto (cambiaron los hechos o la config), falla y pide
  re-correr \`--check\`.
- \`node_modules\`, \`dist\`, \`build\`, \`.venv\`, \`target\`, \`.harness/\`,
  \`.claude/\`, \`.opencode/\`, \`AGENTS.md\`, \`CLAUDE.md\` y \`opencode.json\`
  son non-source: no entran a commit, impact map ni stash.
- \`.harness/tooling.json\` es el manifest. El checkout regenera prompts,
  wrappers y comandos desde él. Si \`harness doctor\` reporta drift:
  \`harness regenerate-agents\`. No edites el tooling generado a mano.
`
}

export function buildHarnessFailCommand() {
  return `# /harness-fail — gestionar un test case en Fail hasta cerrar

Uso: \`/harness-fail <TEST-CASE-ID>\` (ej. \`/harness-fail PRYE9Q2-187\`).

Camina SOLO hasta checkpoint humano. Todo el trabajo del fix ocurre con
ayudante visible en esta sesión (se ve en el TUI): jamás en segundo plano
invisible, jamás declarado sin ejecutar.

Contexto: \`progress/current.md\` incluye el bloque \`[GRAPHIFY CONTEXT]\` cacheado
del ticket; si un artefacto del core está truncado, usa \`harness core show <name>\`.

${CHECKPOINT_RULES}
## Loop (repite hasta checkpoint, máx 3 vueltas de fix)

1. Corre \`harness fail <TC>\` (rápido, segundos). Para elegir TC/evidencia
   usa question de OpenCode. Si la evidencia ya está en
   \`progress/<TICKET>/fails/<TC>.draft.json\` (reason obligatorio, actual,
   environment; proceed:true solo si el TC estaba en Pass y afirmas
   regresión), re-corre con \`harness fail <TC> --non-interactive\`. El CLI
   registra (reutiliza el bug abierto, empezando por el bloqueante activo del
   padre; con TC ya cerrado no crea ni re-bloquea), escribe la tarea en
   \`progress/current.md\` y termina con el siguiente paso. Lee su salida: dice
   exactamente qué sigue.
2. Delega el fix de \`progress/current.md\` a un ayudante visible con los
   criterios de listo del handoff. El ayudante IMPLEMENTA de verdad: ejecuta
   el DDL/comandos con sus herramientas, re-corre el query que fallaba,
   actualiza \`progress/<padre>/impl.json\`. Prohibido reportar fix sin
   ejecutar: lo ejecutado se verifica, lo escrito no cuenta.
   Si el fix produce conocimiento reutilizable o toca un doc del proyecto,
   actualizá \`impl.json.core_candidates\`/\`doc_impact\`; no promuevas al core.
3. Re-corre el mismo comando (\`harness fail <TC>\`, o
   \`harness fail <TC> --non-interactive\` si la evidencia ya está en el draft,
   sin preparar nada nuevo). El CLI compara contra su foto y valida
   EJECUTANDO (exit codes). Con el fix validado en TC automático, el CLI lo
   marca a Done con evidencia. Si el fix es anterior a la foto, igual valida
   por máquina + Jira aunque el repo no se mueva. Si está en rojo, devuelve
   los errores exactos: regresa al paso 2 corrigiendo sobre lo hecho, nunca
   rehaciendo desde cero.
4. En verde con TC manual: DETENTE y pide al humano verificar en su entorno
   (ej. pgAdmin) y marcar el TC en Pass en Jira. Solo el humano juzga el
   manual — checkpoint obligatorio, no lo marques tú.
5. Con el Pass marcado: usa question de OpenCode para confirmar el
   desbloqueo y corre \`harness unblock <padre> --non-interactive --fixed\` →
   \`harness approve merge\` (usa question y luego \`--manual-done
   --confirm-merge\`; checkpoint intacto).

## Reglas

- Si algo se interrumpe a la mitad, re-invoca \`/harness-fail <TC>\`: el
  registro (\`progress/<PADRE>/fails/<TC>.md\`) guarda evidencia, bug y foto — continúa
  donde quedó sin duplicar bugs ni rehacer trabajo.
- Nunca marques Pass en Jira por el humano ni confirmes merges por él.
- Prohibido git destructivo en esta sesión (reset --hard, checkout -- ., clean, stash drop, push -f): el árbol sucio es trabajo vivo de otros tickets — avísale al humano, nunca lo limpies.
- Los bugs duplicados abiertos que encuentres (mismo TC) repórtalos para
  cierre, no los toques tú.
`
}

export function buildHarnessStartCommand() {
  return `# /harness-start — arrancar un ticket hasta specs revisados

Uso: \`/harness-start <TICKET-ID>\` (ej. \`/harness-start PRYE9Q2-54\`).

Camina SOLO hasta checkpoint humano. Todo el trabajo de discovery ocurre
con ayudante visible en esta sesión (se ve en el TUI): jamás en segundo
plano invisible, jamás declarado sin ejecutar.

Contexto: \`progress/current.md\` incluye \`[GRAPHIFY CONTEXT]\`; el arquitecto
solo usa comandos \`harness ...\` listados (core/mcp/graphify), así que recibe
ese contexto cacheado. Para un artefacto del core truncado: \`harness core show <name>\`.

${CHECKPOINT_RULES}
## Loop (repite hasta checkpoint, máx 3 vueltas por fase)

1. Corre \`harness start <ticket>\` (rápido, segundos). El CLI prepara
   (escribe la tarea en \`progress/current.md\`) y termina con el siguiente
   paso. Lee su salida: dice exactamente qué sigue.
2. Delega lo que pida \`progress/current.md\` a un ayudante visible:
   discovery (escribe \`progress/<id>/discovery.md + discovery.json\`) o arquitecto
   (escribe \`progress/<id>/arch_diff.md\`). El ayudante TRABAJA de verdad
   con sus herramientas y deja archivos en disco. Prohibido reportar avance
   sin archivos: lo escrito en disco se verifica, lo dicho no cuenta.
3. Re-corre \`harness start <ticket>\` (mismo comando, sin preparar nada
   nuevo). El CLI valida EJECUTANDO: re-lee los archivos, genera los specs
   y solo declara completo si están verificados en disco (rutas absolutas
   a la vista). Si algo falta, devuelve el error exacto: regresa al paso 2
   corrigiendo sobre lo hecho, nunca rehaciendo desde cero.
4. Preguntas abiertas a mitad de flujo: si el discovery o el arquitecto
   dejan dudas ("Open questions", diff con supuestos), DETENTE y
   pregúntale al humano en simple. Escribe su respuesta donde el CLI la
   espera (discovery completado, diff ajustado) y re-corre. Nunca inventes
   la respuesta por él.
5. Cambio de arquitectura: muestra un resumen del diff (qué sección cambia,
   por qué y la ruta \`progress/<id>/arch_diff.md\`); no pegues el diff
   completo. Usa question de OpenCode y, con su decisión, re-corre
   \`harness start <ticket> --arch A|R|X\` (y \`--arch-final A|X\` si revisa).
   Tras aplicar, muestra el commit para validar que lo aplicado es lo aprobado.
6. Epic con hijos / dependencias: muestra un resumen del árbol (keys y
   estado, no el árbol entero) + recomendado + bloqueos. Usa question de
   OpenCode para que el humano elija ticket (nunca "R" literal) y modo ante
   bloqueos (esperar, saltar, ignorar); luego pasa \`--child <KEY>\` y
   \`--blocked-action E|S|I\`. Epic sin hijos: delega la descomposición
   exigiendo una línea \`## [Story|Bug|Spike|Design|Dev] <título>\` por ticket
   en \`progress/<id>/proposals.md\`; usa \`--planning H --proposals 1,2\`
   (o \`--planning A\` para crear todas). Igual con tickets nuevos del
   discovery: por cada item de \`tickets_to_create\` con \`create: null\`,
   tilda con \`question\` si se crea y si se marca \`harness:ready\`; guarda
   \`create\` y \`harness_ready\` en el mismo \`discovery.json\`. Para el bloque
   \`harness:arch-work-item\` de \`arch_diff.md\`, igual: actualiza el bloque y
   re-corre \`harness start\`. No crees nada sin esas respuestas.
   Integraciones nuevas sin configurar: presenta el resumen y decide con el
   humano; pasa \`--integrations C|S|X\`.
7. Spec review (checkpoint obligatorio): con los specs verificados en
   \`progress/<id>/specs/\`, DETENTE y pide al humano leer los 3 archivos. Si pide
   pulirlos, delega a spec_author visible (solo refina, no reescribe).
   Solo con su visto bueno sigue a \`/harness-docs\`.
   Sin visto, no hay docs.
   Gate 1 exige \`## Mapa de código\` en \`docs/architecture.md\` y los specs
   revisados; con \`qa.post_impl_matrix=true\` **no** exige QA matrix ni crea
   TCs: la matriz se define/valida después de implementar (Gate 2). En flujo
   legacy el CLI puede pedir la matriz antes de aprobar.

## Reglas

- Si algo se interrumpe a la mitad, re-invoca \`/harness-start <ticket>\`:
  \`progress/<ticket>/state.json\` + los archivos de \`progress/\` guardan dónde
  quedó — continúa sin repetir discovery ni duplicar tickets.
- Nunca elijas por el humano (hijo, arch A/R/X, crear tickets, spec review).
- Nunca marques specs como revisados sin su visto explícito.
- Prohibido git destructivo en esta sesión (reset --hard, checkout -- ., clean, stash drop, push -f): el árbol sucio es trabajo vivo de otros tickets — avísale al humano, nunca lo limpies.
`
}

export function buildHarnessDocsCommand() {
  return `# /harness-docs — docs → implementación → QA matriz/suite post-impl → Gate 2

Uso: \`/harness-docs [TICKET-ID]\` (ej. \`/harness-docs PRYE9Q2-54\`).
Sin ID opera sobre el activo (el CLI siempre anuncia cuál).

Camina SOLO hasta checkpoint humano. Todo el trabajo de implementación y QA
ocurre con ayudante visible en esta sesión (se ve en el TUI): jamás en segundo
plano invisible, jamás declarado sin ejecutar.

Contexto: el handoff del programador y el de QA incluyen \`[GRAPHIFY CONTEXT]\`
cacheado; para leer un artefacto del core completo usa \`harness core show <name>\`.

${CHECKPOINT_RULES}
## Loop (repite hasta checkpoint, máx 3 vueltas por fase)

1. Corre \`harness approve docs [ticket]\` (rápido, segundos). Gate 1 valida
   specs/\`## Mapa de código\`/entorno e inicia implementación; con
   \`qa.post_impl_matrix=true\` no exige QA matrix ni crea TCs. El CLI escribe
   la tarea en \`progress/current.md\` y dice exactamente qué sigue.
2. Delega la implementación a un ayudante visible: código real +
   \`progress/<id>/impl.json\` (files_modified, gates[], lessons,
   mcp_evidence; \`tests_run\` no es obligatorio en modo post-impl). No esperes
   una matriz que todavía no existe. La suite Playwright,
   \`playwright.config.ts\`/\`testMatch\` y los checks son de QA: el programador
   no los escribe ni los edita. En features complejos coordina vía implementer
   (reparte ciclos y verifica cada uno). Re-corre \`harness approve docs [ticket]\`
   hasta que el CLI valide; luego sigue a Gate 2.
3. Matriz/suite QA post-impl: cuando \`harness approve tests [ticket]\` pida
   \`QA Matrix (post-implementation)\` (o el CLI la requiera), delega a QA
   visible: escribe \`qa_matrix.json\`, suite/checks y actualiza \`testMatch\`
   si hay UI, aplicando el criterio de admisibilidad §4.5 (observable desde
   R/DA/NFR; prohibido regex/grep sobre tokens/comentarios/código interno;
   \`static\` solo contratos; \`live-db\` con probe/plan de schema; umbrales con
   \`source\`+\`measured_at\`; mutantes con fixture único+cleanup+assert por
   registro). El \`.md\` es una vista: no lo edites a mano. Re-corre el gate; si
   falta algo, devuelve el error exacto y corrige sobre lo hecho.
4. Checkpoint humano — aprobar matriz (en Gate 2, después de implementar):
   muestra **solo** un resumen de máximo 10 líneas: cuántos tests hay
   (auto/manual), cuántos checks y cuántos TCs se crean/actualizan/retiran.
   Incluye la ruta \`progress/<id>/qa_matrix.md\`.
   **No pegues la matriz ni la lista de \`check\`/\`checks\` en el chat.**
   Abre question de OpenCode inmediatamente con aprobar/rechazar. Solo con el
   sí explícito del humano re-corre \`harness approve tests <id> --approve-matrix\`.
   Si la matriz cambia tras el sí, se vuelve a pedir. Nunca apruebes por él.
5. TCs y revisión: los TCs se crean/actualizan/retiran en Gate 2 **después**
   de validar la matriz final y antes de ejecutar checks; \`qa_matrix.json\`
   queda anotado con \`jira_test_case_id\`. Si la matriz cambia después, es una
   revisión: re-aprueba en Gate 2 y el CLI reconcilia \`create/update/retire\`.
   No renombres un test para "arreglarlo": el nombre es la identidad del TC.

## Reglas

- Si algo se interrumpe a la mitad, re-invoca \`/harness-docs [ticket]\`:
  \`progress/<ticket>/state.json\` + los archivos de \`progress/\` guardan dónde
  quedó — continúa sin re-confirmar lo ya aprobado ni rehacer trabajo.
- La matriz exacta aprobada queda registrada con una huella: si cambia, re-aprobación en Gate 2.
- En modo post-impl Gate 1 no exige QA matrix ni crea TCs; todo eso vive en Gate 2.
- El discovery debe traer \`behavior[]\` con \`id\` y \`statement\`; el CLI los convierte en \`R3.{n}\` reales y valida que las tasks tracen a ese ID.
- Todo automated declara \`artifact\` o \`global: true\`; dos checks del mismo contrato con \`duplicate_intentional: true\` no se reportan como duplicados.
- La reconciliación de TCs es del CLI: crear, actualizar y retirar. No edites TCs a mano ni renombres tests.
- Nunca marques la matriz como aprobada sin el sí del humano.
- Prohibido git destructivo en esta sesión (reset --hard, checkout -- ., clean, stash drop, push -f): el árbol sucio es trabajo vivo de otros tickets — avísale al humano, nunca lo limpies.
`
}

export function buildHarnessTestsCommand() {
  return `# /harness-tests — QA matriz/suite post-impl → review → validación máquina en verde

Uso: \`/harness-tests [TICKET-ID]\` (ej. \`/harness-tests PRYE9Q2-54\`).
Sin ID opera sobre el activo (el CLI siempre anuncia cuál).

Camina SOLO hasta checkpoint humano. Todo el trabajo de corrección y
revisión ocurre con ayudante visible en esta sesión (se ve en el TUI):
jamás en segundo plano invisible, jamás declarado sin ejecutar.

Contexto: el handoff del reviewer incluye \`[GRAPHIFY CONTEXT]\` cacheado; para
un artefacto del core truncado usa \`harness core show <name>\`.

${CHECKPOINT_RULES}
## Loop (repite hasta checkpoint, máx 3 vueltas por fase)

1. Corre \`harness approve tests [ticket]\`. En modo post-impl
   (\`qa.post_impl_matrix=true\`) Gate 2:
   - si falta \`qa_matrix.json\`, escribe el handoff QA post-impl en
     \`progress/current.md\` y sale 2: delega a QA visible (matriz final +
     suite/checks que validan la implementación, criterio §4.5) y re-corre;
   - valida la matriz, la suite y \`testMatch\` de Playwright (preflight
     CLI-3/P-4: debe cubrir \`progress/<id>/playwright/**/*.spec.ts\` o el
     glob general \`progress/*/playwright/**/*.spec.ts\`; QA es dueño de
     \`playwright.config.ts\`), aprueba la matriz y reconcilia TCs;
   - verifica que \`tests_run\` se deriva de la evidencia QA (un
     \`impl.tests_run\` legacy se acepta con warning);
   - genera el snapshot \`review_input.json\` antes del reviewer (CLI-2) y
     si el review falta o quedó viejo sale 2: delega al reviewer y re-corre;
   - luego ejecuta la máquina (Playwright + test_command + matrix checks con
     retry), marca Done los automáticos que pasan con evidencia, aunque
     otros fallen, y sella el gate. Un \`check_defect\` se corrige en la
     matriz, nunca con un agente de producto.
   Si está en rojo, devuelve los errores exactos: delega la corrección a un
   ayudante visible con esos errores reales (nunca a ciegas) y re-corre
   el mismo comando.
   Si el comando global arrastra suites ajenas, acótalo con
   \`--test-command "<comando>"\` (o \`qa.test_command\`). Si el verde global
   cubre toda la matriz, re-corre con \`--trust-global-tests\` (decisión
   explícita). No uses trust-global para tapar una suite ajena.
   Si la matriz o la suite Playwright cambiaron desde la última aprobación,
   el CLI se detiene: muestra el resumen (tests, checks, TCs) y la ruta
   \`progress/<id>/qa_matrix.md\`; abre question con re-aprobar/rechazar y,
   con el sí humano, re-corre \`harness approve tests <ticket>
   --approve-matrix\`. No pegues la matriz ni los checks. No pidas al humano
   abrir otra consola.
2. Si se agotan los 5 intentos, el CLI ya bloqueó y creó el Bug con texto
   de máquina: presenta ese Bug al humano (errores + enlace). Él corrige
   el texto en Jira, lo cierra si es inválido, o pide un intento dirigido
   con nuevas instrucciones. Nunca des por bueno un Bug que el humano no
   vio.
3. Test cases: se reconcilian (crear/actualizar/retirar) en Gate 2 después
   de validar la matriz final y antes de ejecutar los checks; no se crean en
   Gate 1. Verifica que \`progress/<id>/qa_matrix.json\` traiga
   \`jira_test_case_id\` por test; si falta, re-corre Gate 2 para
   reconciliarlos (no hay prompt separado de creación).
4. Tests huérfanos: si \`impl\` declara tests legacy fuera de la matriz, lista
   cuáles y pide al humano: aceptar o devolver al programador. Un warning
   que nadie lee no cuenta como control.
   - \`tests_run\` con \`manual\`, \`not_run\` o \`blocked\` no es verde: muestra
     el motivo y exige evidencia o decisión humana; en modo post-impl
     \`tests_run\` se deriva de la evidencia de QA.
   - Un error de preflight ya trae check, comando, archivo y línea: úsalo
     para corregir el check exacto, no busques offsets a mano.
   - El review va antes de la ejecución de Gate 2 y usa el snapshot
     \`review_input.json\` ya generado por el CLI. Si falta o cambió el
     contenido revisado, el CLI sale 2: delega al reviewer y re-corre. Si
     solo cambió bookkeeping/artifacts/evidencia, no re-revisar.
   - Gate 2 ejecuta la validación QA una vez y consume esa evidencia en el mismo \`gate_run_id\`; no relanza los checks. Un \`check_defect\` se corrige en la matriz, nunca con un agente de producto.
   - \`impl.gates[]\` contiene build/apply/upgrade; \`tests_run[]\` legacy contiene TCs, en modo nuevo se deriva de QA.
   - Preflight \`testMatch\` (CLI-3/P-4): si Gate 2 bloquea por \`playwright.config.ts\` sin \`testMatch\`, delegá a QA para agregar \`progress/<id>/playwright/**/*.spec.ts\` o el glob general y re-correr.
    - Si \`qa_validation.json\` marca \`instrument_suspect\`, Gate 2 los trata
      como defecto de check (no de producto). No envíes al implementador a
      corregirlos.
    - Los defectos tienen dueño en \`progress/<id>/defects.json\`
      (\`qa\`, \`implementer\`, \`human\`). Respeta el owner; no absorbas un
      defecto ajeno como open question.
5. Delega la revisión a un ayudante visible (\`progress/<id>/review.json\`,
   approved solo si todo cubierto). Re-corre \`harness approve tests
   [ticket]\` hasta cerrar. Si el reviewer rechaza, regresa al programador
   con los findings, nunca rehaciendo desde cero. Para el checkpoint de
   review, muestra el conteo de findings y la ruta; no pegues el JSON.
6. Cierre del ciclo core (una sola vez por ticket): corre \`harness core audit\`.
   Si decisions/lessons/guidelines están vacíos y el proyecto ya tiene
   \`docs/lecciones.md\`, \`docs/architecture.md\` o decisiones escritas, es deuda
   de bootstrap: ofrece promover esos artefactos existentes con
   \`/harness-core-template\`, no esperes a que este ticket produzca uno.
   Revisa \`state.json.core_review.status\`. Si quedó \`pending\` o hay candidatos
   sin decisión, mostrá el resumen y abre \`question\`:
   "¿esto merece el core global?". Con su sí, invoca
   \`/harness-core-template\`. Si el artefacto se relaciona con otro, declara
   la arista con \`harness core relate <origen> <destino> --type <tipo>\`.
   Con su no, registralo y no vuelvas a preguntar por este ticket.
   R18.13 solo avisa \`.core.md\` fuera del árbol canónico; no promete detectar
   ausencia.
7. Siguiente: \`harness approve merge\` (el humano confirma manuales y
   merge). Usa question de OpenCode y, con el sí, re-corre con
   \`--manual-done --confirm-merge\`. No pidas al humano abrir otra consola.
   La versión se cambia solo si el ticket lo necesita; el CLI maneja tags y
   releases. Si ya cambió, no se repite.

## Reglas

- Si algo se interrumpe a la mitad, re-invoca \`/harness-tests [ticket]\`:
  el estado + archivos guardan dónde quedó, sin duplicar TCs (el CLI omite
  los que ya existen por nombre/link).
- Nunca crees test cases ni firmes reviews por el humano.
- Prohibido git destructivo en esta sesión (reset --hard, checkout -- ., clean, stash drop, push -f): el árbol sucio es trabajo vivo de otros tickets — avísale al humano, nunca lo limpies.
- Lo ejecutado se verifica (exit codes), lo escrito no cuenta.
`
}

export function buildHarnessRunCommand() {
  return `# /harness-run — pipeline completo start → docs → tests → merge, con el leader en el rol del humano

Uso: \`/harness-run <TICKET-ID>\` (ej. \`/harness-run PRYE9Q2-54\`).

Este comando es el modo completo del pipeline: el leader conduce el ticket de principio a fin y **toma las decisiones que normalmente tomaría el humano** (revisión de specs, arch_diff, matriz QA, TCs, re-aprobaciones, review/merge, versionado, preguntas, opciones de start), usando **las mismas opciones, comandos y flags** que ofrece el CLI. No hay flag adicional: el camino humano paso a paso son \`/harness-start\`, \`/harness-docs\` y \`/harness-tests\`.

**Única excepción: tests manuales.** El humano ejecuta y confirma los tests manuales; el leader no los ejecuta ni los marca como hechos. Cuando el flujo requiera esa confirmación (p. ej. \`--manual-done\` o un TC manual), detenete, pedile al humano que los ejecute y confirme, esperá su confirmación y recién entonces continuá con la flag correspondiente. Si el ticket no tiene tests manuales, no hay intervención humana.

Contexto: cada handoff del pipeline incluye \`[GRAPHIFY CONTEXT]\` cacheado; el arquitecto lo recibe por \`current.md\` y los roles con Bash pueden ampliar con \`harness core show <name>\`. Para un artefacto del core truncado: \`harness core show <name>\`.

## Checkpoints (leader en rol humano)
Un checkpoint es una decisión humana; en \`/harness-run\` el leader ocupa ese lugar (excepto tests manuales). No es el final del comando de sesión.
- Antes de decidir, leé el artefacto real que revisaría el humano (specs, \`arch_diff.md\`, \`qa_matrix.json\`/\`.md\`, \`impl.json\`, \`review.json\`, estado del CLI) y el resumen del CLI. Nunca pegues en el chat el contenido completo de artefactos, matrices, listas de \`check\`/\`checks\`, specs, diffs ni JSONs: el detalle vive en el artefacto. Dejá solo un resumen breve (máx. 10 líneas) de qué revisaste y qué opción elegiste.
- Elegí una de las opciones reales del checkpoint (las mismas que se le ofrecerían al humano) y re-corré el comando con la flag/comando que corresponde. No inventes opciones ni saltees pasos, gates o validadores. No avances en rojo.
- No edites el artefacto que estás revisando ni el estado/\`feature_list.json\` a mano; si algo no cumple, elegí la opción de no aprobar/rechazar y seguí el mismo camino que seguiría el humano (delegar la corrección al rol que corresponda y re-revisar el nuevo artefacto).
- Si el CLI pide una confirmación que solo puede dar el humano por tests manuales, usá \`question\`/pedido al humano para eso y esperá su respuesta.
- Comandos largos: muestra progreso en vivo (heartbeat, \`Tee-Object\`, \`Get-Content -Wait\`). Nunca uses \`Select-Object -Last\` ni pipes que buffericen toda la salida. Los logs efímeros van a \`$env:TEMP\`, no a \`progress/<ticket>/\`.
- Rama: respeta \`project.branch_source\`. Si el CLI bloquea porque la base local tiene commits no pusheados, decidí como humano entre \`--branch-source local\` u \`origin\` y re-corré.

## Pipeline (dos pasos)

1. **Start hasta specs** (el mismo loop de \`/harness-start\`, pero con el leader decidiendo):
   - Corre \`harness start <ticket>\` y delegá discovery/arquitecto cuando el CLI lo pida (ayudante visible, archivos reales en disco); re-corré \`harness start <ticket>\` hasta que valide.
   - En las decisiones de start elegí las mismas opciones que elegiría el humano revisando el artefacto: \`--arch A|R|X\` / \`--arch-final A|X\` tras leer \`arch_diff.md\`, \`--child <KEY>\`, \`--blocked-action E|S|I\`, \`--integrations C|S|X\`, \`--planning A|M|H\` + \`--proposals\`; para \`tickets_to_create\`/arch-work-item contestá las mismas opciones (crear/sí/no y \`harness:ready\`) y guardá la decisión donde el CLI la espera. No crees tickets/labels por fuera del CLI.
   - spec review: revisá vos \`progress/<id>/specs/requirements.md\`, \`design.md\` y \`tasks.md\` contra ticket/discovery (si hace falta, delegá al spec_author visible para refinar) y seguí a \`harness approve docs\` cuando corresponda. En este modo no hay checkpoint humano de specs.

2. **\`harness run <ticket>\`** — pipeline CLI desde docs hasta merge:
   - \`harness run\` se detiene con exit 3 en cada checkpoint (matriz QA, re-aprobación, merge, etc.). Cuando eso pase, NO termines el comando ni preguntes al humano salvo tests manuales: leé el checkpoint, revisá el artefacto, elegí la misma opción que elegiría el humano y ejecutá el comando de reanudación que indica el CLI; después re-corré \`harness run <ticket>\`.
   - Orden único: docs → implementation → QA matrix/suite post-impl → review → Gate 2 tests → merge. En modo post-impl (\`qa.post_impl_matrix=true\`) Gate 1 no exige matriz ni crea TCs: después de implementar, delegá QA (\`harness approve tests <ticket>\` pide el handoff QA post-impl si falta \`qa_matrix.json\`) y re-corré.
   - Matriz QA / TCs Jira: revisá \`qa_matrix.json\`/\`qa_matrix.md\` (cobertura, checks, probes/planes, resumen); si la aprobás ejecutá \`harness approve tests <ticket> --approve-matrix\`; si no, no apruebes y seguí el camino humano (pedir corrección a QA/delegado y re-revisar). La matriz se define/valida después de implementar; los TCs se reconcilian en Gate 2 (no en Gate 1).
   - Aprobación/re-aprobación de matriz en Gate 2: si la matriz cambió, revisá el delta/justificación y elegí aprobar/rechazar con las mismas flags.
   - Merge: revisá que Gate 2/review/estado estén en verde y las condiciones que miraría el humano; confirmá con \`harness approve merge <ticket> --manual-done --confirm-merge\` (u opciones que correspondan; \`--manual-done\` solo después de que el humano ejecute/confirme manuales si existen) y reanudá \`harness run <ticket>\` si corresponde. Versión: decidila solo si el ticket la necesita, con target y bump/valor; no crees tags/releases; si ya cambió, no repetir.
   - Si \`state.json.gates.merge.merged\` ya indica mergeado, NO lances otro PR: re-corré \`harness approve merge <ticket> --resume-closure\` y completá solo tag/Jira Done/bookkeeping. Si \`harness doctor\` reporta UU, merge o rebase en curso, detenete y pedile al humano resolverlo.
   - Si falta aprobación de matriz o el CLI pide confirmación de tests manuales, seguí la excepción manual; para el resto decidí vos con las opciones existentes.

## Reglas

- Una etapa a la vez: el pipeline no avanza en rojo.
- Si una etapa sale con "re-corre", delegá a un ayudante visible y re-ejecutá el comando indicado (nunca avances en rojo).
- Si algo se interrumpe a la mitad, re-invocá \`/harness-run <ticket>\`: el estado + archivos guardan dónde quedó y el pipeline sigue desde la primera etapa no cerrada.
- Todo el trabajo ocurre con ayudante visible en esta sesión (se ve en el TUI): jamás en segundo plano invisible. Los tests manuales los ejecuta el humano.
- Prohibido git destructivo en esta sesión (reset --hard, checkout -- ., clean, stash drop, push -f): el árbol sucio es trabajo vivo de otros tickets — avísale al humano, nunca lo limpies.
- No uses \`question\` para decisiones que el leader ya puede tomar revisando el artefacto; solo para tests manuales o cuando el CLI indique explícitamente que la decisión requiere al humano.
`
}

export function buildHarnessCoreTemplateCommand() {
  return `# /harness-core-template — documentar y promover un artefacto al core

Uso: \`/harness-core-template <ruta-artefacto> --category <tipo>\`
(tipos: \`component\`, \`lesson\`, \`guideline\`, \`decision\`).

Camina SOLO hasta checkpoint humano. El llenado del documento requiere
criterio y ocurre con ayudante visible en esta sesión (se ve en el TUI):
jamás en segundo plano invisible, jamás declarado sin ejecutar. Usted no
ejecuta ningún comando de este ciclo: la sesión invoca cada paso y solo le
pide decisiones (aprobar, editar o cancelar).

Contexto: antes de promover, usa \`harness core list\` y \`harness core show\`
para evitar duplicados; al promover, declara \`--name\`, \`--applies-to\` y
\`--related\` si el artefacto aplica a más de un caso.

${CHECKPOINT_RULES}
## Loop (repite hasta checkpoint, máx 3 vueltas)

1. Corre \`harness core-template --category <tipo> --name <nombre> --output progress/<ticket>/core/<nombre>.core.md\`
   (genera la plantilla \`.core.md\` con las secciones requeridas de la categoría;
   sin \`--output\` cae en \`.core.md\` de la raíz y R18.13 lo marca mal ubicado).
2. Delega el llenado a un ayudante visible: cada sección con contenido
   real y verificable (nada de headers vacíos ni relleno). El ayudante
   TRABAJA con sus herramientas (lee el artefacto y su contexto) y deja
   el \`.core.md\` completo en disco.
3. Corre \`${PROMOTE_USAGE}\` (valida las secciones por ejecución:
   faltantes o vacías devuelven el error exacto). ${PROMOTE_CONTRACT}
   Alias: \`${PROMOTE_ALIAS}\`.
   Si rechaza, regresa al paso 2 corrigiendo sobre lo hecho; podés editar el
   \`.core.md\` antes de copiar/promover y repetir el comando.
   Identidad/alcance: usa \`--name\` si el nombre del archivo es de un caso
   concreto y **\`--applies-to\`** explícito (\`any\`, \`object\`, \`field\` o
   \`project\` si no es genérico; en \`guideline\` sin flag queda \`project\`).
   Portabilidad P-8: si es \`guideline\`, "La regla", "Qué viola esta regla" y
   "Cómo verificar cumplimiento" deben quedar **genéricas** — prohibido
   \`DA-*\`, tickets, rutas o tablas internas del proyecto; ese contexto de
   origen va solo en \`## Contexto de origen\`. Si el artefacto está acoplado
   al proyecto, marcá \`--applies-to project\` o creá una versión \`v2\` genérica.
   Si se relaciona con otro artefacto existente, agrega la arista con
   \`harness core relate <origen> <destino> --type <tipo>\`.
4. Checkpoint humano — aprobar contenido (obligatorio): muestra un resumen
   (secciones y ruta del \`.core.md\`) y usa question de OpenCode para
   aprobar, editar o cancelar. **No pegues el \`.core.md\` completo.** Con el
   sí re-corre \`harness promote ... --non-interactive --approve\`. No pidas
   al humano abrir otra consola ni promuevas por él.

## Reglas

- Si algo se interrumpe a la mitad, re-invoca
  \`/harness-core-template <ruta> --category <tipo>\`: la plantilla y el
  \`.core.md\` en disco guardan dónde quedó, sin rehacer trabajo.
- Nunca apruebes el contenido ni elijas la categoría por el humano.
- Lo validado se verifica (secciones con contenido real), lo escrito no
  cuenta.
`
}

export const RETIRED_SESSION_COMMANDS = Object.freeze({
  'harness-qa-validate': 'validar el contrato de los checks con harness qa-validate',
})

export function getSessionCommands() {
  return {
    'harness-setup': buildHarnessSetupCommand(),
    'harness-fail': buildHarnessFailCommand(),
    'harness-start': buildHarnessStartCommand(),
    'harness-docs': buildHarnessDocsCommand(),
    'harness-tests': buildHarnessTestsCommand(),
    'harness-run': buildHarnessRunCommand(),
    'harness-core-template': buildHarnessCoreTemplateCommand(),
  }
}
