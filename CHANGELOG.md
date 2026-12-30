# Changelog

## 1.57.0 — fixes de hallazgos CRM (contrato agnóstico) + QA MCP write (2026-12-30)

- **Requisitos con lifecycle (CLI-1/PR-3/PR-4):** `discovery.behavior[].status` admite `active|deferred|conditional|out_of_scope` (ausente = `active`); solo los activos generan `R3.x` y cobertura obligatoria. Los no activos se listan aparte en `requirements.md` (“no verificables”), sus tasks van a “Tareas no activas” y QA no exige `covers` para ellos; `reason`/`applies_when` validados y legacy sin `status` sigue funcionando.
- **Ownership y frontera (CLI-2/CLI-6/PR-9):** `discovery.tasks[].owner` (ausente = `programador`); solo las tasks del programador entran al checklist de implementación (`impl.json`), las de otros owners se declaran como handoff. `workPathBoundaryIssue`/`docPaths` rechazan temprano paths fuera de `source_paths`/`source_exceptions`/docs contractuales y `progress/<otro-ticket>/...`.
- **Evidencia de gates (CLI-5/PR-7/4.4):** un gate `passed` exige `exit_code=0` y evidencia textual legible; evidencia binaria/no textual exige `summary`; se valida temprano en `validateAgentOutput`/Gate 2. El aviso de IDs de matriz queda solo para migración legacy.
- **Checkpoint, `doc_review` y prompts documentales (CLI-3/PR-6/PR-10/PR-11):** `doc_review.impacts` se reconstruye desde el estado vigente (sin impacts `open` obsoletos); findings `informational`/`hygiene`/`material:false` no abren `doc_review`. `pendingContractBlockers` expone `kind`/`decision`/`summary`/`details`/`options` y el checkpoint de `approve` escribe `current.md` accionable para `doc_review`/`core_review`; `object: "docs"` normalizado como impacto documental. Prompts de leader/reviewer/QA actualizados.
- **Hashes de review/matriz y bookkeeping (CLI-4):** `arch_diff.md` es artifact (no contrato de producto) y queda fuera del scope de review v2; `description`/notas no cambian criterios ni hashes de matriz/approval v2; `REVIEW_SCOPE_VERSION`/`MATRIX_CONTRACT_VERSION` con fallback legacy v1 para no reabrir reviews/aprobaciones vigentes por upgrade.
- **Prompts (PR-1/PR-2/PR-5/PR-8):** umbral de preguntas humanas (buscar precedente/documento/rol antes de abrir OQ; deriva técnica con `needs_human:false`), frontera documental QA (sin checks de prosa Markdown inferida salvo R/DA explícito con parser), reglas de procesos batch/migraciones (aislamiento/fallback parcial/idempotencia/dry-run) en discovery/spec_author/programador y cierre/reconciliación de handoffs/OQ propias de QA.
- **Mensajería QA (CLI-9):** `probeSuspectCommands` ignora `not_run` y distingue aviso histórico de fallos actuales reales; Gate 2 no anuncia “defecto de instrumento” si la validación vigente tiene `check_defects`/`product_pending` en 0.
- **Observabilidad de agentes (CLI-7/CLI-8/4.1/4.2):** nuevo contrato genérico `src/runtime/agentEvents.js` (`agent.start|end|error|continue_failed`, `session_id`/`parent_session_id`, `role`, `phase`, `outcome`, `reason`, `source`). Runner/agentWait registran eventos y `state.runs` incluye `session_id`/`run_id`/`outcome`/`reason`. Timeline/status/telemetría leen eventos externos y muestran `external_untracked`/“subagentes sin lifecycle reportado” sin inventar runs; adaptadores scaffold emiten `agent.*` cuando hay lifecycle y degradan a `tool.*` con `session_id`/`role`/`external_untracked` cuando no. Prompt leader: no reintentar una sesión hija rota (`agent.continue_failed`), re-delegar sesión nueva con contexto mínimo y validar por archivos/salida, no por el retorno de la herramienta.

### QA con MCP write para tests

- **QA puede usar MCP en escritura para tests:** la capability `mcp_write` pasa a ser default de `qa` (`harness mcp exec*` permitido por wrapper), además de declarar checks nativos `checks[].mcp` con `mode: "write"`. El broker sigue exigiendo `allow_write: true` del server y tools clasificadas `write`; el uso directo desde QA es solo en instancia sandbox/test con cleanup, y el proyecto puede revocarla con `deny: ["mcp_write"]`. El wizard de MCP refleja grant/revoke con `deny` y los prompts de QA documentan el flujo.

## 1.56.0 — cambio de fase QA + fixes PRYE9Q2-730 (2026-12-26)

- **Cambio de fase QA detrás de `qa.post_impl_matrix` (default `false`):** nuevo orden único `docs → implementation → QA matrix/suite post-impl → review → Gate 2 tests → merge`. Con el flag en `true`, Gate 1 valida docs/entorno y **no** exige matriz ni crea TCs; el programador implementa contra specs/DA (`impl.tests_run` opcional y Gate 2 lo deriva de la evidencia QA); QA escribe la matriz/suite/checks post-impl con criterio de admisibilidad §4.5; Gate 2 valida/aprueba la matriz, reconcilia TCs, ejecuta, revisa con snapshot `review_input.json` previo y sella. Con `false` se conserva el flujo legacy y se acepta un `impl.tests_run` legacy con warning.
- **Criterio de admisibilidad §4.5 en validador y prompt QA:** `covers` obligatorio hacia R existente; prohibidos los checks regex/grep sobre tokens, comentarios, nombres internos o estructura de código; `static` solo para contratos reales (manifiesto/JSON/AST/schema), sin cubrir comportamiento por sí solo; umbrales con `source` + `measured_at`; `live-db` con probe/plan de schema concreto; mutantes con fixture único + cleanup + assert por registro.
- **CLI-1:** `read-only/spike` solo desde metadata estructurada (`discovery.json.read_only`, `state.discovery.read_only`, opción `readOnly`), sin falso positivo por texto libre.
- **CLI-2:** `review_input.json` se genera en el handoff QA→reviewer antes del reviewer; `implProductContract` compartido excluye evidencia (`tests_run`, `gates`, `artifacts`, `open_questions`).
- **CLI-3/P-4:** Gate 2 valida `testMatch` de Playwright en preflight con error accionable (literal del ticket o glob general `progress/*/playwright/**/*.spec.ts`); QA es dueño de la suite y de `playwright.config.ts`.
- **CLI-4/P-6:** `probe_plan` acepta tokens concretos de introspección read-only (`information_schema`, `pg_class`, `pg_constraint`, `PRAGMA`, `SHOW COLUMNS`, `DESCRIBE`, `sqlite_master`, `qa.introspection.command|mcp`, tools MCP read-only) y rechaza solo prosa genérica.
- **CLI-5:** `harness mcp call --args` tolera comillas externas y, ante JSON inválido, sugiere `--args-file` con ejemplo para el shell detectado; prompts documentan `--args-file` en Windows/PowerShell.
- **CLI-6:** aprobar un gate limpia `failed_at`/`errors` previos; `gates.review` se marca aprobado en Gate 2 y el merge no lo re-estampa.
- **CLI-7:** `approve merge` omite la confirmación `--manual-done` cuando la matriz no tiene manuales (`manual_done_mode: auto_no_manual`) y permite combinar confirmaciones en una invocación.
- **CLI-8/P-7:** preflight de entorno/MCP antes del handoff de discovery; si está bloqueado escribe `Current Task: Environment Blocked` (sin emitir discovery), distingue servidor MCP caído de permiso denegado y el leader en `/harness-run` solo diagnostica/repara con comandos `harness` o pide al humano.
- **CLI-9:** `qa.execution.fail_fast_instrument` (default `true`) detecta errores de instrumento de sintaxis/tipo repetidos, clasifica `check_defect` y salta el resto con motivo de fast-fail.
- **P-1:** el arquitecto recibe `core_template` (`harness core-template*`) y `mcp_read` (`harness mcp list|tools|call`), con allowlist explícita y sin contradicción "no Bash".
- **P-2:** discovery declara la allowlist real de shell y distingue permiso denegado de servidor caído.
- **P-3:** `lessons[].evidence` documentado como `string[]` con ejemplo y error de schema explícito (`Expected array, received string (lessons[].evidence)`).
- **P-5:** `impl.mcp_evidence[]` (`server/tool/summary/result_hash`) + fallback `no_mcp_reason` en `notes`; Gate 2 avisa (no bloquea) si el ticket toca un sistema con MCP configurado sin evidencia ni fallback.
- **P-8:** plantilla `guideline` con `## Contexto de origen` separado; `validateCoreMd` lo exige; prompt del arquitecto exige reglas genéricas; `approve merge --applies-to` fija alcance y guideline sin flag queda `project`.
- **Migración/regeneración:** nueva migración idempotente `qa-phase-reorder` que normaliza `gates.review` sin reabrir tickets cerrados ni tocar matrices/`tests_run` legacy; agentes y recetas regenerables con `harness regenerate-agents` (`/harness-docs`, `/harness-tests`, `/harness-run`, `/harness-core-template`, `/harness-start` y retirada `/harness-qa-validate` actualizados).

## Unreleased — correcciones PRYE9Q2-34

- **OpenCode 2.6+ — wrappers de agentes visibles:** los `.opencode/agents/*.md` generaban YAML inválido en `permission.bash` cuando un patrón contenía comillas (p. ej. `node -e "..."`), por lo que OpenCode 2.6.6 descartaba todos los agentes al parsear frontmatter (no aparecían con `@` ni Shift+Tab). Ahora las claves se serializan con `JSON.stringify` (YAML válido) y los denies de checks de matriz se limitan a tickets activos (no a todas las matrices históricas), evitando wrappers de cientos de KB. Regenerado el proyecto CRM: `opencode debug agents` lista leader + discovery/arquitecto/spec_author/implementer/programador/qa/reviewer.

- **Core review efectivo (CLI-34-01/10):** `validateCoreReview(final)` y `consolidateCoreReview` validan la decisión efectiva vigente por candidato (`id`/capability), no propuestas históricas en `cycles`; los ciclos quedan como auditoría. Nueva acción `action: "confirm"` (artifact + evidence) para confirmar/endosar un nodo ya creado/actualizado por otro rol sin conflicto; `no_aplica` sigue siendo “no corresponde”. Prompts actualizados.
- **Specs/contratos (CLI-34-02/03):** ausencia de `Edge cases` ya no emite `Open question` bloqueante; `edge_cases[]` estructurado opcional. `contracts[]` admite `id`/`status`/`pending_owner`; un contrato `pending` bloquea la generación con pedido de reconciliación; bloque `<!-- harness:arch-resolutions {...} -->` en `arch_diff.md` resuelve contratos por id y el generador consume discovery + resoluciones. Versión de generador (`SPEC_GENERATOR_VERSION`) en hashes para regenerar specs no refinados.
- **Healthcheck/credenciales (CLI-34-04/05):** `{{...}}` ya no es placeholder inválido (solo `<...>` del harness); credenciales `required` sin `probe` quedan `unverified` no bloqueantes, `probe` es la validación autoritativa (0 ok/verified, fallo bloquea si required); `how_provided`/`required`/`probe` validados en discovery; prompts documentan que las fuentes son heterogéneas y no se presume `process.env`/`.env`.
- **Fingerprints/review scope/delta (CLI-34-06/07/08/12):** fallback de inputs de tests excluye `progress/*`, estado y secretos (solo producto); `qaCoverageContract` incluye solo identidad/trazabilidad (`name/artifact/covers/basis/type`), sin `result/result_threshold/source`; docs de `doc_impact/doc_review` salen del `reviewScopeHash` de código (los valida el gate documental); `mode: delta` con `delta_files` vacío se normaliza a full. Prompts reviewer actualizados.
- **QA/atribución (CLI-34-09):** `harness qa-validate --self-test` (preflight estático + probe read-only no certificable); protocolo `exit 79`/JSON `check_defect` y `exit 78`/`not_run`; en `acceptance_contract: strict`, un requisito de comportamiento no se considera cubierto solo por checks `static` aunque tengan `static_reason`; prompts QA/programador prohíben checks regex sobre tokens/comentarios/código, aclaran dueño de defectos y sacan “implementar tests de la matriz” del contrato del programador.
- **MCP read-only (PROMPT-34-08/11):** bloque común renombrado a verificación read-only obligatoria-cuando-aplica (sin “optional”): si el ticket toca metadata/estado/permisos y hay server MCP configurado, los roles con `mcp_read` deben consultar y registrar evidencia o motivo/fallback; QA/reviewer exigen esa verificación; leader delega/añade catálogo a handoffs sin capability nueva. `--self-test`/`--probe` como fallback explícito.
- **Cambios de proyecto/base (CLI-34-11):** nuevo `harness base commit <archivos...> [--message]` (genérico, cualquier archivo, solo rama base, commitea paths explícitos con `--only`, respeta frontera/exclusiones); `start` y `merge` dan salida accionable genérica (sin excepción por nombre de archivo); `harness.config.json` declarado por el ticket entra por contrato/revisión normal.
- **Preguntas/arquitectura (PROMPT-34-12):** discovery marca `arch_impact:true` ante conflicto ticket/arquitectura en lugar de contrato provisional o `open_question` `blocks_progress`; preguntas técnicas con `owner: architect` y `needs_human:false`; leader resuelve vía arquitectura en `/harness-run`.

## Unreleased — correcciones PRYE9Q2-26 + MCP genérico

- **Estado/cierre:** `harness pause [ticketId]` y transición `discovering → paused`; `start` pausa por vía oficial un `discovering` ajeno en vez de bloquear; `getActive` no devuelve `paused` por defecto. `doctor --hook` (solo integridad local) es usado por `pre-commit`. Cierre post-merge transaccional con journal local `.harness/closure/<ticket>.json`, rollback sin staged y rerun `--resume-closure`; timeline no registra `ok` si falla el bookkeeping.
- **Specs/arquitectura:** `safeMarkdownExcerpt` para `arch_diff`; `specs.output_hashes/stale` preserva refinados y `--force-specs` fuerza. Señal arquitectónica desde `arch_impact/arch_signals`; prosa solo advisory; cierre sin cambio con `<!-- harness:arch-no-op -->`.
- **Gates/reuso:** sello semántico de contratos (`promotion_decision`/timestamps/cycles no invalidan Gate 2); reuso de checks live con inputs derivados + `environment_hash`; Gate 2 exige gate build/typecheck cuando discovery declara el comando.
- **MCP genérico:** `harness.config.json.mcp.servers` (stdio/http, refs `${env:..}`/`${mcp:..}`), `harness mcp list|tools|call|exec`, broker read-only por defecto/allow_write, capabilities `mcp_read` (roles técnicos) y `mcp_write` (opt-in), prompts MCP con fallback, healthcheck `{kind:'mcp'|'command'}` validado y ejecutado en preflight.
- **Prompts/scope:** reglas alineadas con validadores (`applied_in`, doc owner map, `probe_plan`, umbrales medidos, `tests_run` 1:1, versionado con `tag_current`), docs por rol desde contratos, scope documental unificado (mergeScope/reviewScope/pre-merge), `lessons[]` con gate cuando el proyecto declara doc de lecciones. Fallback de verificación con `harness qa-validate --probe`/probes de `discovery.environment`.
- **MCP server de ejemplo:** sin dependencia de SDK; pruebas con servidor mock stdio en `tests/mcp/`.
- **MCP opcionales cerrados:** telemetría local `.harness/telemetry/mcp.jsonl` con `args_hash/result_hash` (sin secretos); `doctor --deep` con `tools/list` por servidor; `qa.introspection` (`command`/`mcp`) como fallback B-07 ejecutado en preflight y guardado en `state.environment_preflight`; aviso de `doctor` si el contrato de lecciones no tiene `maintainer`/`updateWhen`; checks de matriz MCP nativos (`checks[].mcp` con `expected` estructurado y `cleanup_mcp`/`cleanup`, incluyendo `mode: "write"` + `mutates`); capability `mcp_write` opt-in para escritura en flujos de agentes; E2E real de `approve merge` con fallo de hook en bookkeeping, rollback limpio, journal y rerun exitoso (`tests/commands/mergeBookkeepingE2E.test.js`).
- **`/harness-run` con el leader en rol humano:** la receta `/harness-run` ahora hace que el leader tome todas las decisiones que tomaría el humano (spec review, arch_diff, opciones de start, matriz QA/TCs, re-aprobación, merge, versión, preguntas) revisando los artefactos y eligiendo entre las mismas opciones/flags existentes; única excepción: los tests manuales los ejecuta y confirma el humano. No se agregó flag ni se modificó el flujo CLI (`harness run` sigue saliendo con exit 3 en checkpoints); `/harness-start`, `/harness-docs` y `/harness-tests` siguen siendo el camino humano paso a paso.
- **QA/Gate 2 — PRYE9Q2-27:** contrato único de efectos (`src/qa/checkEffects.js`): `read_only` test-level solo vale si TODOS los checks son read-only; cualquier `action`/`setup`/`mutates`/`requires_clean`/`cleanup`/`cleanup_mcp`/`mcp.mode=write` es contradictorio y `isCheckReadOnly` usa la misma definición (no se probea). Ejemplo del prompt QA corregido y regla explícita de alcance de `read_only`, `global: true` (ejecución incondicional), schema lógico vs físico (MCP no acredita tablas físicas; usar probe read-only de schema o `probe_plan` concreto) y cleanup/lifecycle verificable (evitar install/uninstall/reinstall reales como TC; preferir transacción/rollback o cleanup verificado). `probePlanIssues` rechaza `probe_plan` genéricos y exige verificación de schema físico en `live-db` (Gate 1 y Gate 2 provisional). `impact.js` respeta `global: true` aunque haya `artifact` (no se omite). `resolveDefectsByKind` cierra `check_defect` previos cuando `qa-validate`/Gate 2 validan una matriz ya corregida.
- **MCP operativo por default (catálogo + escritura opt-in + descubrimiento tardío):** `start` obtiene automáticamente un catálogo `tools/list` best-effort en `state.environment_preflight.mcp_catalog` (solo metadata: `name/description truncada/inputSchema acotado/access`; sin invocar tools de negocio, sin datos, no bloquea si un server falla; `qa.introspection: { enabled:false|timeout_ms|max_tools|max_schema_chars }` opcional). Discovery declara servicios cuando el ticket los necesita **o se beneficia** de ellos (`required` true/false), y decide si usar MCP read-only como healthcheck (Jira no pide MCP; si no hay MCP/tool usa command u omite). Los prompts aclaran que discovery no es allowlist: cualquier server configurado está disponible para roles con `mcp_read`, y si aparece un sistema intermedio en arquitectura/implementación/QA se consulta read-only y se registra evidencia (nunca datos de negocio; solo metadata; excepción: evidencia de checks de la propia matriz con datos generados/proporcionados por tests y cleanup). El wizard de servidores MCP ofrece otorgar/revocar `mcp_write` por rol al crear/editar servers con `allow_write: true` (presets: programador, qa, programador+qa, +implementer, otros, revocar); `setup` regenera wrappers/prompts al guardar cambios de `agents` y `init` los genera con la config ya guardada.
- **Wizards de configuración (`init`/`setup`):** nuevos `src/mcp/wizard.js` y `src/config/secretsWizard.js` permiten agregar/editar/eliminar servidores MCP (`mcp.servers`, transporte stdio/http, args, tools, `allow_write`, timeout, env/headers con refs `${env:...}` o `${mcp:...}`) y editar/agregar/eliminar campos de credenciales/APIs en `mcp.config.json` (Jira, GitHub, deploy, n8n, stripe, supabase, etc.) sin exponer secretos. En el wizard de servidores, cada variable de `env` se puede escribir en `.env` (ref `${env:KEY}`) o guardar en `mcp.config.json` (ref `${mcp:...}`), y los headers HTTP permiten valor manual/pegado o reusar una variable configurada (con prefijo opcional, p. ej. `Bearer`); el resolver MCP lee `.env`/`.env.local` del proyecto para `${env:VAR}` (process.env tiene prioridad) y expande refs anidadas (`Bearer ${env:VAR}`). `init` permite además conservar o editar credenciales Jira existentes; `setup` suma las secciones interactivas `Servidores MCP` y `Credenciales / APIs`, usa un menú por lista y **guarda cada sección al confirmarla** (resumen + confirmación con backup/plan, `.env` incluido) en vez de diferir todo al final; `setup --apply` aplica `mcp.servers` desde el plan. Wizard MCP rápido: alta http pide URL → auth (Bearer/header/sin auth) → token (normaliza prefijo `Bearer`, nombre de variable derivado del server) → permisos lectura+escritura / solo lectura → avanzado opcional; defaults `allowed_tools=["*"]`, `read_only_tools` con patrones comunes (`get_*`, `list_*`, `find_*`, `query_*`, `search_*`, `read_*`, `describe_*`, `count_*`, `fetch_*`), `timeout_ms=30000`; edición por menú (conexión, auth/headers o env, avanzado) sin repetir todo.

## 1.55.2 — correcciones PRYE9Q2-20 y Graphify legacy (2026-12-14)

- **Ejecución/reuso (F-01/F-03/F-04):** cleanup de test corre una vez al final (no se hereda al action); Gate 2 reutiliza evidencia por hash también en la etapa QA; `--full`/`--force` fuerza ejecución; `gate_run_id` queda como observabilidad.
- **Cierre de Gate 2 (F-02/F-13):** evidencia → sello → TCs; `recordGateApproval` no traga errores; TCs se aplican después del sello; hotfix `loopResult` en scope de función.
- **Entorno y QA (F-05/F-06/F-08/A-02/A-03/A-04/A-05):** `environment` obligatorio condicional en discovery; `start` bloquea preguntas `blocks_progress` y corre preflight read-only de credenciales/servicios; `qa.environment.credentials[]` soporta múltiples credenciales (sin asumir `HARNESS_API_TOKEN` por defecto); `qa-validate --verify <quality>` como broker read-only del reviewer; contrato de asserts por registro en prompt QA; presupuesto de matriz configurable (`qa.matrix_budget`); `review-resolve` para findings documentales.
- **Documentos y core (F-07/core):** resoluciones de findings `object: docs` persistidas en estado; checkpoint `--promote-core` en merge con registro y promoción verificada.
- **Merge/confirmaciones (F-12):** `manual_done`/`confirm_merge` persisten y se omiten en reruns; `--manual-done` fuera de merge avisa.
- **Graphify (F-14/F-14b):** `min_similarity` por defecto 0; filtro de relevancia sin descarte silencioso y con provenance/seed; nivel 2 siempre consultado; `queryLevel3` en una consulta que conserva legacy sin status; timeout de embeddings configurable y reintentos; `graphify-query` actualiza cache del ticket; migración `graphify-legacy-metadata` (core + reindexado de proyecto legacy), `graphify-index --repair-metadata` y `doctor --fix`.
- **Agentes (A-01/A-02/A-06):** el programador no ejecuta checks crudos (prompt + denies derivados de la matriz); prompts de entorno/probes/matriz/core alineados; `regenerate-agents` regenera.
- **Migración legacy automática:** `regenerate-agents` reconoce prompts generados por versiones anteriores (hash en `.harness/tooling.json`) y normaliza `project.prompt_overrides` legacy a objeto versionado sin editar el proyecto a mano; migración `qa-token-env-default` retira el default legacy `HARNESS_API_TOKEN` de `qa.environment`/`qa.environments` sin tocar credenciales declaradas por el proyecto.

## Unreleased — correcciones dossier CRM (WP0/WP1/WP2/WP3/WP4/WP5/WP6/WP7/WP8/WP9/WP10/WP11/WP12/WP13/WP14/WP15/WP16/WP17/WP18/WP19)

- **Docs propios automáticos:** `init`, `init --retrofit` y `setup --apply` descubren `docs/**/*.md` y construyen `project.doc_contracts` faltantes (purpose/readers/maintainer/updateWhen) sin pisar contratos ni docs base. `init` regenera prompts sin pisar personalizaciones.
- **Ejecución única por gate:** nuevo `ExecutionPlan` (`SuiteRun`/`CheckRun`/`Derived`) construido desde matriz, suite, impacto y evidencia del mismo `gate_run_id`. QA validation ejecuta una vez; Gate 2 consume la evidencia de ese gate y no relanza checks. Retry scoped a `failed ∩ changed`, con fallback a todos los fallidos si la intersección queda vacía. Se elimina el puente implícito `preexecutedResults` como decisión separada. Los checks `test_result` sin suite se difieren a Gate 2 en la etapa QA, no se marcan como defecto.
- **Reuso unificado:** `resolveQaReusePolicy` define la misma semántica para `qa-validate` y Gate 2 (`--full`/`--force`, evidencia certificada, evidencia fresca intra-gate). Gate 2 verde seguido de `qa-validate` no agrega ejecuciones.
- **Presupuesto real:** `qa.execution` resuelve timeout por check (`timeout_ms` → tipo → p95 histórico → `check_budget_ms`), agrupa en bloques (`static`/`live-*`/`mutating`) y marca `budget_exceeded` explícito. `parallel_readonly`/`readonly_concurrency` permiten paralelismo read-only opt-in; `mutating` sigue serial. Las duraciones de checks se registran en `.harness/timeouts.json` para alimentar el p95 del próximo gate. `budget_exceeded` es estado propio en matrix, ledger, `status`, resumen y retry; `exclusive` fuerza bloque serial. Nuevo estado `RETRY_RESULT.BUDGET_EXCEEDED` y defecto `budget_exceeded`.
- **Contratos y evidencia:** `requirements.md` incluye description/request/response/errors e invariantes del contrato. `impl.gates[]` queda separado de `tests_run[]` y Gate 2/3 exigen `run_id`, estado terminal y evidencia de archivo existente y no vacío; el merge detalla cada gate.
- **Decisiones aplicables:** registro máquina con `status`, `scope`, `supersedes`, `valid_from`/`valid_to` y validación de fuente. El resolver recibe `sources` para verificar docs no-architecture, ignora supersedes de decisiones que no aplican y devuelve `applicable|ignored|invalid`; la prosa no aplica y una decisión citada no verificable abre open question.
- **Review scope:** excluye `tests_run`/`gates`/`artifacts`/`open_questions` y solo incluye `docs/architecture.md` cuando `discovery.arch_impact !== false`.
- **Checkpoint con costo:** el resumen de QA muestra costo estimado por p95 histórico, checks live/mutating y cuántos no tienen historial (no inventa números).
- **Preguntas leader-only:** nuevo `harness questions list|ask|answer|consume` y `--all-answered`. Dedupe por identidad (pregunta + dueño) contra `state.json.questions` y `open_questions[]`; consumir no borra el artefacto y no crea archivo por ticket. Una pregunta consumida no bloquea una nueva formulación.
- **Contrato compartido de preguntas:** `src/state/questionContract.js` es la única fuente de identidad/fingerprint/estados; el scaffold copia el mismo contrato a `.opencode/plugins/harness-questions/question-contract.mjs`.
- **Plugin OpenCode de preguntas:** `.opencode/plugins/harness-questions/index.js` usa el helper `questions.mjs` (lock `state.json.lock`, dedupe, `progress/history.md`, ticket desde `HARNESS_TICKET`/feature_list/current.md) para `form.created/form.replied/form.cancelled`.
- **Hook Claude de preguntas:** `.claude/hooks/harness-question-guard.mjs` deniega `AskUserQuestion` y `harness questions` por Bash a subagentes con detección de `agent_type/agent_id/subagent_type`/env, y captura la respuesta del leader vía `PostToolUse` en el mismo state. Se genera, se cablea y se prueba ejecutándolo con Node.
- **OpenCode V2:** los wrappers emiten `permissions` (action/resource/effect) además del mapa V1 `permission`; `question` queda `allow` solo para leader y `deny` para subagentes. Los subagentes también tienen `harness questions*` denegado por shell.
- **Preguntas:** `state.questions` + `open_questions` + `status`; sin archivo nuevo. Leader-only por contrato.
- **Lease de escritura global:** dos niveles: **proyecto** (`.harness/writer_lease.json`) serializa todo writer, incluido tooling sin ticket; **ticket** (`state.writer_lease`) protege su estado. `enforceCommandLease` cubre comandos con o sin ticket en argv (resuelve el activo); acciones read-only (`questions list`, `setup --check`, `core show`, `stash list`, `graphify-index --check`, etc.) quedan fuera. El owner/run_id se propaga por env a stages y agentes, se renueva por heartbeat y se libera en `postAction` o por TTL/PID. `harness lease status|acquire|release` toma proyecto+ticket para TUI; un agente sin padre también adquiere lease de proyecto.
- **Supervisor de hijos:** registro global de procesos vivos, reaping en `SIGINT`/`SIGTERM`/`exit`, grupos POSIX para stages/Playwright/deploy y `state.runs` con `run_id`/PID/duración/evidencia; los runs con PID muerto se cierran como `orphaned` al reclamar el lease.
- **Cierre Fase 6:** se retiró el generador de scaffold Playwright con `TODO` (dead code/palliativo); regresión final 164 suites / 1048 tests + 140 integración, sin palliativos de código conocidos.
- **Preguntas:** permiso `question` solo para leader; subagentes denegados; handoff con preguntas abiertas y migración automática de overrides legacy.
- **Versionado genérico:** `version_decisions` valida target/operación, duplicados, executor/source y conflicto `release` vs `repo-release`. `approve merge` ejecuta repo-release (`no_change`, `increment`, `set`, `pin`, `tag_current`), bloquea cambios de versión sin decisión y no ejecuta targets project/external. `doctor` reporta targets, decisiones e issues.
- **Migración de prompts:** detecta personalizaciones aunque el config no las liste, extracción robusta de reglas de proyecto, soporte CRLF, base editada/ambigua preservada sin duplicar la base y reporte en `regenerate-agents`/`--check`; actualiza `prompt_overrides` y `source_paths`.
- **UX:** checkpoint con tipos/granularidad, fecha local y mensaje de “Crear <path>”.
- **Auth en matrix checks:** `runMatrixChecks` conserva `failureKind: auth_failed` (401/token ausente/expirado) en vez de degradarlo a `environment_blocked`.
- **Auth/token:** nuevo `auth_failed` en `classifyFailure` (401/403, token ausente o expirado) con mensaje accionable y sin agente de corrección. `analyzeToken` diagnostica JWT por `exp` (vigente/por expirar/expirado) y deja los tokens opacos sin bloquear; `doctor`, `doctor --json` y Gate 2 (antes de correr) avisan sin exponer el valor.
- **Observabilidad de gate:** cada entrada de `execution.jsonl` lleva `gate_run_id`; las entradas de una misma corrida lo comparten y dos corridas del mismo gate se distinguen. `metrics.gateRuns` cuenta corridas únicas. No cambia la ejecución ni la reutilización de tests.
- **Resumen de merge:** `approveMerge` toma `execution.jsonl` (`latestExecutions`) como resultado autoritativo y muestra `impl.tests_run` etiquetado como declarado; no valida, no bloquea ni re-ejecuta tests.
- **Comandos de sesión:** se elimina `/harness-qa-validate`; Gate 1/Gate 2 ya ejecutan la validación QA de checks. `regenerate-agents` elimina el comando generado obsoleto y `--check` lo reporta.
- **Cobertura conductual:** `qa.acceptance_contract=strict` exige `basis` y `static_reason` con contenido, y bloquea requisitos de comportamiento solo estáticos sin justificación. Los estáticos `security|invariant` siguen siendo aceptación válida; `qa_matrix.md` muestra gaps, waivers y cobertura no conductual. Default `legacy` para matrices existentes.
- **Prompts humanos:** el CLI exige stdin+stdout TTY y no intenta inquirer en modo agente (`HARNESS_NO_SPAWN`, `HARNESS_AGENT_RUN`, `CLAUDECODE`): emite checkpoint y sale 3. `promptWithTimeout` cierra el prompt y convierte el cuelgue en checkpoint; `HARNESS_PROMPT_TIMEOUT_MS` se clampea (30s–300s, default 120s) y `0` no lo desactiva.
- **qa-validate:** reutiliza checks certificados por `input_hash`+`code_hash` sin agregar filas al ledger. `--full`/`--force` fuerzan ejecución; `--test` ejecuta el test pedido. Se eliminó `/harness-qa-validate` del help de sesión.
- **Ejecución de tests:** la suite se ejecuta una vez por gate; los checks `-g` se resuelven con el resultado de la suite; el retry corre solo la suite scoped a fallidos y luego solo los checks fallidos. `preexecuted`/`suiteResults` persisten entre intentos. El detalle sale de la primera ejecución que falló.
- **Reuso por test:** nuevo `code_hash` de contenido de `impl.files_modified` (sin matriz/specs/`tests_run`); `input_hash` por test sigue cubriendo la matriz y el contrato. `artifact` se deriva a inputs; `live-*`/`mutates` sin inputs hashables no se reutilizan. Cambiar un test solo invalida ese test.
- **Defectos y locks:** el sondeo de `programador` en Gate 1 ya no registra defectos falsos; el `artifact` usa el path real (`impl.json`). Los locks verifican PID vivo y se clasifican como `environment_blocked`/`human`, no `product_failed`. Gate 1/Gate 2 resuelven sus defectos al pasar; el merge no lee `defects.json`.
- **Reuso/refactor review-only:** se elimina `validateImplReuse` (código muerto); el reviewer reporta la contabilidad faltante como `risk`, no como `blocking` automático. El prompt de diseño usa `new_code[]` para la decisión negativa.

## 1.55.1 — Correcciones post-CRM (Ola 5) — 2026-12-02

### Correcciones post-CRM (Ola 5)

- **Q16:** un `[generated]` en `requirements.md`/`design.md` ahora **bloquea**
  Gate 1 (esqueleto no aprobable); el humano/agente debe completar el contenido.
- **G01:** el contexto Graphify parcial expone `levels`/`missing_levels`, y
  `approve docs` exige que el discovery declare `context.status`/`context.missing`
  (escape `HARNESS_GRAPHIFY_BEST_EFFORT=1`).
- **Deny de tests:** `rawTestDenyPatterns` convierte `${TICKET}`/`<TICKET>` en wildcard y colapsa slashes duplicados sin romper `http://`; el wrapper QA genera `progress/*/playwright*`, no `progress//playwright*`.
- **Contratos documentales:** nuevo `project.doc_contracts` (`purpose`, `readers`, `maintainer`, `updateWhen`) que se fusiona con `DOC_CONTRACTS` para prompts, mantenimiento y `doctor`. Los docs propios se inyectan a sus readers; no pueden degradar `required`/`template` de docs base. `context_docs*` sigue cubriendo la lectura explícita.
- **doctor:** reporta e invalida caches Graphify viejos (`--fix`);
  `graphify-index --check` separa `needs_reindex` (índice) de `stale_caches`.
- **setup --apply** materializa `.harness/project-profile.json` con detecciones
  reales; mensaje de `doctor` corregido.
- Docs: selección por impacto (`qa.impact.mode/select/coverage_file`, sin
  `include[]/exclude[]`) y regla de re-validación incremental.
- **F7 (detección conectada):** `profileDetect` ahora puebla `qa.runner.select.*`,
  `qa.environment.*` (single/ambiguous), `qa.impact.select.*` y `coverage_file`;
  `setup --check` los propone y `--apply` escribe lo inequívoco (entorno→local,
  quality/impact→shared). Gate 2 resuelve el runner con
  `resolveRunner`+`detectRunner` (fallback por ecosistema). Nuevo
  `src/setup/detection.js`.

## 1.55.0 — Ola 5 (2026-12-02)

### Ola 5 — implementación completa (WP0–WP6)

- **Perfil con procedencia y precedencia:** `.harness/project-profile.json` + `harness.config.json` por capas (allowlist local, hashes por capa, CI ignora local salvo `HARNESS_ALLOW_LOCAL_CONFIG=1`). `normalizeConfig`/`toV2Config`: aliases legacy (`qa.test_command`→`qa.runner.*`, `default_branch`→`base_branch`) de lectura; se persiste v2-only.
- **Runner/resultados/timeout:** detección por ecosistema; parsers `junit/json/go-json/trx`; `readSuiteResults` con freshness y `suite_run_id`; timeout medido (p95×2, clamp 60s–30min) por comando; selección por inputs; `kind:suite` en el ledger.
- **Quality/CI:** `detectCi`/`readCiChecks` (GitHub/GitLab/Azure), blocking derivado de CI, `parseCoverage` (lcov/cobertura/jacoco/json-summary), reuso con `ci_config_hash` y `qa.quality_reuse=ticket|repo`.
- **Capabilities de escritura:** discovery y reviewer reciben `write_discovery`/`write_review` (`edit: ask`) para escribir su propio artefacto; QA mantiene `write_matrix` + `run_checks` broker (`harness qa-validate*`), no suite directa.
- **Graphify:** versiones `schema/chunker/context_cache=2`, generaciones con staging + verificación antes de activar, cache versionado (no se reutiliza cache viejo), calibración `min_similarity`, flags `graphify-index --check/--verify/--reindex/--generation/--rollback/--purge/--all/--json`.
- **Capabilities/entorno/impacto:** mapa efectivo por rol (deny gana, grant prohibido descartado, desconocida = error), entorno multi-entorno con validación de secretos, `qa-validate --plan --json`.
- **Merge/cierre:** `verifyMergeFacts` (pr/local/offline/degraded), cierre con `facts`+`evidence` y fase `reopened`; E2E stub ampliado + `npm run test:e2e`.
- **Migraciones:** `harness migrate --check/--apply/--dry-run/--only/--json` con registry idempotente (`config-v1-to-v2`, `setup-plan-v1-to-v2`, `local-config-forbidden`, `env-flat-to-multi`).
- **Observabilidad:** `status --json` / `doctor --json` (sobre `{ok,command,exit,data,warnings,errors}`), métricas derivadas del ledger.

### Added

- **Review snapshot:** el CLI escribe `progress/<ticket>/review_input.json` antes
  del reviewer y estampa `scope_hash`/`impl_hash` después de verificar que el
  contenido no cambió. El reviewer ya no necesita escribir hashes internos.
- **Execution ledger:** `progress/<ticket>/execution.jsonl` append-only con
  `input_hash`, `impl_hash`, fase, fuente, `certifiable`, timeout y estado.
  Gate 2 reutiliza resultados `post-impl`/`gate` si el input y el impl no
  cambiaron.
- **QA incremental:** `harness qa-validate --plan`, `--status`, `--affected` y
  `--test <name>`; los tests sin `inputs.files` no se reutilizan.
- **Quality checks:** `qa.quality` separado de la matriz; `blocking` explícito;
  no generan TCs.
- **Contrato de aceptación:** `basis`, `source`, `static_reason`, `scope`,
  `kind`, `supersedes` en la matriz; la matriz legacy sigue funcionando.
- **Timeout explícito:** `qa.test_timeout_ms`, `timeout_ms` por check y
  `timeout` como estado propio; el heurístico por palabras queda como fallback.
- **Graphify:** retry de `partial` reparable y reconstrucción de colección si
  existe un índice previo.
- **Merge:** el scope incluye cambios ya commiteados de la branch del ticket y
  `docs/architecture.md`, no solo `impl.files_modified`.
- **Diseño:** contratos de discovery sin request/response/error quedan como
  open question; no se aprueba un diseño de títulos.
- **Suite results:** checks `test_result` consumen resultados de suite
  (JUnit/JSON) en vez de relanzar el test. `qa.test_result_file` permite
  importar el resultado de `qa.test_command`.
- **Cierre:** antes de responder “ya cerrado” verifica que no queden archivos
  del ticket sin commitear.
- **Tests directos:** guardrails derivan el `qa.test_command` y lo bloquean en
  OpenCode/Claude; el agente debe usar `harness qa-validate` (broker).
- **Locks:** tests `exclusive`/`mutates` serializan la matriz por ticket con
  lock de archivo.
- **Graphify:** `graphify.ensure_on_start` permite reconstruir la colección al
  iniciar cuando no hay índice previo.
- **Graphify contexto:** nivel 4 se omite si `harness_corporate` no existe;
  artefactos completos se entregan una sola vez; se conservan scores de
  similitud, orden y umbral (`min_similarity`); nivel 2 entrega la sección
  relevante; chunking por encabezados Markdown.
- **Aprobación:** un cambio de plan de ejecución se reporta sin borrar el
  criterio aprobado; `--approve-execution` lo aprueba por separado.
- **Quality:** los checks de calidad entran al ledger y se reutilizan por
  comando/inputs/impl.
- **QA:** puede ejecutar el broker (`harness qa-validate`) sin correr la suite
  directa; los tests directos se bloquean en wrappers de agente.
- **Capabilities:** registro formal por rol (`read_source`, `search_source`,
  `inspect_env`, `write_*`, `run_checks`, `read_execution`, `db_query`) con
  mapeo OpenCode/Claude y limitaciones explícitas.
- **E2E híbrido:** fixture determinista que cubre ledger, review snapshot y
  reutilización de quality checks.

### Changed

- El preflight de checks acepta `script` y `module`; el mismo archivo ya no es
  válido para uno e inválido para el otro.
- `qa_matrix.md` muestra `Base` y `Fuente` por test.
- El prompt del programador declara la matriz como aceptación, no como guía de
  programación.

## 1.54.1 — fix de prompts interactivos en setup (2026-11-30)

### Added

- **Contrato de reutilización/refactor** en discovery, impl y reviewer:
  - `reuse[]` con `reference | extend-in-place | extract-common | new`.
  - `reused[]`, `new_symbols[]` y `refactors[]` en `impl.json`.
  - `reference` exige usar el símbolo existente; `new` exige evidencia;
    `duplicate` requiere excepción explícita.
  - Gate 2 valida coherencia y call sites; Gate 1 exige `## Reuse plan` cuando
    discovery declara reuse/refactor.
- **Ruta canónica de core:** `progress/<ticket>/core/**/*.core.md` para
  componentes, decisiones, patrones, lecciones y guías.

### Fixed

- `promptInput`, `promptPassword` y `promptList` leían `{ value }`, pero
  Inquirer devuelve la respuesta bajo el nombre del prompt. Eso hacía que
  GitHub, Jira, deploy, n8n y Graphify recibieran `undefined`/`null`.
- El wizard de Graphify ahora recibe `context_window_tokens`,
  `max_context_fraction` y `max_items` numéricos y no serializa `null`.

---

## 1.54.0 — hallazgos de instrumentos, specs, git y estado (2026-11-30)

### Fixed

- **Placeholder falso positivo:** un check que detecta `TODO/TBD` con `new RegExp`
  o `/.../ ` ya no se rechaza. Se enmascaran strings y regex; un `TODO` desnudo
  sigue siendo placeholder.
- **Generador vs Gate 1:** las open questions generadas por el CLI llevan
  `[generated]` y el gate no las trata como deuda humana; tasks generadas no
  exigen traza R.
- **DA descartada:** las decisiones se resuelven contra `docs/architecture.md`;
  no se emiten DA inexistentes ni líneas marcadas como descartadas/superseded.
- **Branch vieja:** `start` valida `merge-base` y commits detrás de la base;
  bloquea una branch divergida/atrasada. `project.required_paths` verifica el
  árbol mínimo después del checkout. El mensaje refleja `created` vs `checkout`.
- **`--resume` selectivo:** fingerprint por TC/check con definición, inputs
  declarados, secciones R, tasks y DA. Un cambio en R2 no re-ejecuta el TC de
  R1; un input no declarado no invalida nada. El ledger guarda el hash por check.
- **Falso merge:** solo se declara merge con evidencia estructural (branch
  ancestro/base, PR). Una mención en un commit ajeno ya no alcanza. Si no está
  mergeado, sigue el flujo normal de branch/PR. Se elimina `PR #?`.
- **R18.13:** ruta canónica `progress/<ticket>/core/**/*.core.md` para
  componentes, decisiones, patrones, lecciones y guías. Solo avisa si hay un
  `.core.md` fuera de `core/`, no en cada ticket.
- **`status` vs `state.json`:** `state.json` es la fuente autoritativa; si la
  proyección `feature_list` difiere, se muestra el warning.
- **Review sin mtime:** sin `scope_hash`/`impl_hash` el review no es vigente; se
  invalida una vez y se estampa con hashes. No se usa mtime como sustituto.
- **Prompts:** checks deben verificar estado/exit code (no texto localizado),
  no usar paths/env del host sin declarar, y limitar el scope al archivo/sección;
  arquitecto re-promueve el core al enmendar una decisión; discovery inventaría
  `references_checked`.
- **`setup`:** nueva sección “Graphify / presupuesto de contexto” para
  habilitar Graphify, declarar la ventana del modelo, elegir 15 %/20 % y el
  máximo de artefactos inline. `setup --check` y `doctor` muestran el
  presupuesto efectivo.

---

## 1.53.0 — presupuesto de contexto Graphify (2026-11-30)

### Added

- **Presupuesto de contexto Graphify**: 15 %–20 % de la ventana del modelo,
  con fallback a 250 000 tokens (15 % = 37 500 tokens / 150 000 chars).
  Configurable en `graphify.context`.
- **Reconstrucción de artefactos lógicos**: los chunks se agrupan por
  `base_id` y se recuperan **todos** los chunks del artefacto. Una decisión o
  componente se inyecta completo, no el chunk más parecido.
- **Diferido a disco**: lo que no entra completo se escribe en
  `.harness/graphify/<ticket>/level-<n>/<id>.md` y se lista en
  `graphify_context.md`. Los roles sin shell lo leen con `Read`.
- `graphify_context.status.json` registra `budget`, `included`, `deferred`,
  `totals` y `errors`.

### Changed

- `formatSection` ya no recorta contenido ni descarta ítems en silencio.
- `max_items` cuenta artefactos lógicos completos, no chunks.
- `levels.<n>.max_items` permite cupo por nivel; los cupos libres pasan al
  siguiente según `order`.
- No hay modos `omit`/`inline`: lo que no entra se difiere.

### Fixed

- Una decisión que empezaba a mitad de frase ya no se inyecta incompleta.
- El agente puede validar funcionalidad porque tiene el artefacto completo en
  un archivo legible.

---

## 1.52.0 — agentes, instrumentos y Graphify (2026-11-25)

### Added

- **`progress/<ticket>/defects.json`** con defectos que tienen dueño:
  `check_defect`/`instrument_suspect` → QA; `product_failed` → implementer;
  `artifact_invalid` → el rol productor; `environment_blocked`/`not_run` →
  humano. Dedupe por tipo+dueño+comando/artefacto.
- **`harness qa-validate` pre-implementación**: si no existe `impl.json`, todo
  check que falla se clasifica como `instrument_suspect` (no producto). Gate 2
  reutiliza esa clasificación y trata esos comandos como `check_defect`.
- **Taxonomía de review**: `object` (`product|process|contract|tooling`) e
  `impact` (`blocks_verdict|conditions_interpretation|informational`);
  `limitations[]` separado de `findings[]`.
- **`open_questions[]`** compartido con `impact` y `owner` en discovery, impl,
  QA, review.
- **`context`** estructurado en discovery: `status`, `sources`, `missing`,
  `graphify`.
- **Graphify con estados reales**: `ready|empty|partial|degraded|unavailable|
  disabled|not_indexed`. Health compuesto (Chroma + Ollama + modelo +
  colección), retry solo para errores transitorios y cache con estado
  (`graphify_context.md` + `graphify_context.status.json`).
- `harness graphify-query --json`.

### Changed

- `harness status` ya no declara “Graphify activo” con un heartbeat aislado.
- `graphify-query` distingue `empty` de `degraded/unavailable` y sale con 1
  cuando la consulta no se pudo ejecutar.
- `harness doctor` muestra defectos abiertos con su dueño.
- El contrato de roles declara al **gate como único ejecutor autoritativo**;
  los checks del implementador son smoke advisory.
- El reviewer declara límites en `limitations[]`, no como findings de producto.
- `review.json` guarda `reviewed_scope[]` para auditar por qué se re-invocó.

### Fixed

- Una consulta Graphify fallida ya no se reporta como “no hay contexto”.
- Un check semánticamente roto ya no se atribuye al producto si falló antes de
  implementar.
- Un artefacto inválido genera un defecto dirigido al rol que lo produjo.

---

## 1.51.0 — setup post-init y plan revisable (2026-11-24)

### Added

- **`harness setup` es el asistente post-init**: completa y modifica frontera,
  Jira, GitHub, deploy y n8n, incluidos secretos. Escribe cada valor en su capa
  (`harness.config.json`, `harness.config.local.json` o `mcp.config.json`).
- **`.harness/setup/plan.json`** con `observations` / `proposal` / `decisions`.
  `--check` reescribe las dos primeras y **preserva** las decisiones; `--apply`
  consume el plan decidido y rechaza planes obsoletos por hash.
- **`project.merge_policy: "pr" | "local"`**: `pr` exige GitHub y no cae a merge
  local; `local` no abre PR; ausente mantiene la conducta histórica con aviso.
- **`harness doctor`** muestra un tablero de capacidades (read-only): Jira,
  GitHub, deploy y n8n con estado y acción.
- **`deploy-config --shared`**: los targets se escriben en local por defecto;
  `--shared` los publica en `harness.config.json`.

### Changed

- **`setup --apply` no recalcula**: aplica las decisiones aceptadas del plan y
  no escribe secretos. Si falta una decisión requerida, falla y la lista.
- **`base_branch`**: una observación (`origin/HEAD`) ya no pisa una base
  declarada. Si difieren, el conflicto se resuelve en `setup`.
- **`setup --check`** escribe solo `.harness/setup/*` y no modifica config, mcp
  ni `.gitignore`.
- **`.harness/tooling.json`** queda explícito en `.gitignore` además de
  `.harness/`.
- **`resources` y `graphify`** tienen default en el schema: una config parcial
  sigue siendo válida.

### Fixed

- `--check` dejaba `.gitignore` modificado al validar `mcp.config.json`; ahora
  la validación es read-only.
- El guard de árbol sucio ya no cuenta `.harness/`, config local ni mcp como
  trabajo pendiente.
- `setup --apply` es idempotente tras commitear el resultado.

## Unreleased — validación PRYE9Q2-550 (2026-11-18)

### Fixed

- **A-32:** Playwright ya no recibe `--headless`; el default del runner es
  headless y solo se añade `--headed` cuando se pide explícitamente.
- **A-42:** el resumen de merge cuenta el mismo conjunto scoped que se
  commitea, no `git diff HEAD`; el commit se verifica contra ese conjunto.
- **A-43:** `.env.example`, `.env.sample` y `.env.template` son plantillas
  commiteables; solo `.env` y sus variantes secretas se excluyen.
- **A-44:** el estado `merged:true` se persiste en la base antes del bump, para
  que el pre-commit de `doctor` no bloquee el cierre.
- **A-45:** `planBump` taggea la versión ya presente en el árbol si supera el
  último tag, en vez de volver a incrementarla.
- **A-49:** `planBump` detecta regresión de versión (`current < latest`) y
  normaliza la versión a `nextVersion(latest, bump)` antes de taggear. El
  cierre no crea un tag por debajo del último release ni queda bloqueado por la
  regresión.
- **Release por ticket:** la decisión nace en `discovery.json.release`
  (`none|patch|minor|major`) y puede corregirse en `review.json.release`.
  El CLI valida y ejecuta bump/tag; sin decisión no hay release
  (`release_skipped`). Corregir solo la decisión requiere únicamente re-correr
  `approve merge` (o `--resume-closure` si el cierre ya estaba completo sin
  tag). No hay labels, `--release`, `--no-release`, `--bump`,
  `release_policy`, `bump: auto` ni archivo por ticket.
- **A-50:** el dedup de tickets propuestos ya no asume `[]` si Jira falla;
  `getChildren` pagina y, si no puede verificar, no se crea nada. Aplica a
  `tickets_to_create` y al work item arquitectural.
- **A-51:** la Task arquitectural huérfana desaparece. Por defecto se comenta
  en el ticket padre; si el proyecto propone un work item, el leader decide
  `create`/`harness_ready` con `question` y el CLI exige descripción,
  acceptance y vínculos a `related_ticket`/`parent_feature`.
- **Tickets propuestos:** `discovery.json.tickets_to_create` y el bloque
  `harness:arch-work-item` de `arch_diff.md` no se crean hasta que el humano
  decida con `question`. Las decisiones se guardan en el mismo artefacto.
- **CLI-03/FLOW-03:** logs, evidencia, suites Playwright y archivos
  desconocidos bajo `progress/<ticket>/` son artifacts: se commitean, pero no
  entran en `files_modified` ni en la huella del review. `specs/`,
  `qa_matrix.json` y `arch_diff.md` conservan su gate propio.
- **CLI-01/CLI-02/CLI-06/CLI-07:** EARS acepta sujeto explícito; tasks
  reconocen borrado; `core-template` crea la carpeta; `promote` acepta el
  artefacto o el `.core.md` directo con un contrato único documentado.
- **CLI-04/CLI-05:** el fallo del comando global se informa separado de los
  tests del ticket; el mensaje de espera no pide abrir consola.
- **FLOW-01/FLOW-02/FLOW-04:** un ticket activo puede reanudar su propio
  `start`; un rerun no rebaja Gate 1 aprobado; la receta muestra
  `--test-command`.
- **H12:** el handoff de docs incluye la regla positiva de `design.md`
  (omitir archivos fuera de alcance; no usar "no tocar"/"fuera de alcance") y
  el validador devuelve la reforma esperada, no solo la prohibición. Sin
  comando nuevo.
- **H9:** extractor ADF único que conserva párrafos; `current.md` y
  `context.md` guardan la descripción completa sin `slice(0,1000)` ni colapso
  de espacios.
- **H10:** `command.end` registra `outcome: aborted` ante SIGINT/SIGTERM; el
  span de agente externo sigue siendo el observado por el CLI.
- **H11:** los `exit 2` emiten `HARNESS_PENDING_CHECKPOINT` con `reason`,
  `decision` y `artifact`; los checkpoints humanos siguen con
  `HARNESS_HUMAN_CHECKPOINT`/exit 3.
- **H6:** `mutates`/`requires_clean` en checks; Gate 1 exige `cleanup`
  ejecutable, el runner lo corre antes/después y registra un guard de señal para
  ejecutar cleanup ante SIGINT/SIGTERM. El cleanup de test corre una vez, no por
  entry. Sin snapshot universal: el proyecto declara cleanup/reset.
- **H8:** el error de `test_command` sugiere `--test-command`/`qa.test_command`
  con `${TICKET}`; `HARNESS_TICKET` se exporta a test_command y matrix checks.
  No se auto-scopea un framework de tests.
- **H4:** el review guarda `scope_hash` sobre el contenido revisado
  (`files_modified` + specs + matriz + arquitectura). Un doc fuera de alcance
  no lo invalida; un cambio dentro del scope sí. Compatibilidad con `impl_hash`.
- **H5:** `--resume` reutiliza matrix checks verdes cuyo `input_hash` no cambió;
  no hay caché automática sin el flag.
- **H7:** un mismo comando de matrix check se ejecuta una sola vez dentro de la
  corrida; Playwright puede precargar su comando exacto para evitar duplicado.
- **Arch diff simplificado:** el arquitecto edita `docs/architecture.md`
  directamente en la branch del ticket; `arch_diff.md` queda como racional y
  work item. El CLI valida el cambio real, lo commitea y ya no interpreta
  parches `Section Affected/Remove/Add`. Se elimina el parser y los tests de
  aplicación de diff; H1/H2/H3 quedan obsoletos.
- **Discovery activo:** `start` marca el ticket como `discovering` antes de
  lanzar discovery; `harness status` lo muestra como activo y `getActive` lo
  reconoce. Al completar discovery pasa a `spec_ready`. Antes quedaba `pending`
  y `status` decía “no active feature” mientras el subagente corría.
- **DOC-CONTRATOS:** `context_docs_by_role` permite lecturas por rol;
  `doc_maintenance` permite override de maintainer/trigger. Los context docs
  del CLI tienen lifecycle (propósito, readers, maintainer, `updateWhen`,
  template version), routing de información en los prompts y avisos de
  `doctor` por faltante, seed o template viejo. `docs/specs.md` v2 incorpora
  `THE <subject> SHALL`. Se validan tasks en requirements/design/architecture
  y definiciones R en tasks. El maintainer de `docs/architecture.md` usa el rol
  real `arquitecto` (no `architect`).
- **Tooling:** `regenerate-agents` reescribe `AGENTS.md`/`CLAUDE.md` desde el
  template y `--check` detecta su drift; el checkout también actualiza los
  existentes.
- **`regenerate-agents` / `--check`:** un `prompt_overrides` legacy ya no
  bloquea la actualización de prompts generados: si el hash coincide con el
  último generado por el CLI, se actualiza; si es una personalización real, se
  conserva y `--check` la reporta como no verificable (error). `doctor` también
  avisa.
- **CLI-OPEN-1/2:** el contrato del rol tiene precedencia explícita sobre
  instrucciones del leader y reportes externos. El handoff declara ticket
  contract / allowed inputs / reference; los reportes externos no crean
  requisitos. Un finding `blocking` fuera de `files_modified`/specs/DA se
  rechaza como fuera de `review_scope`.
- **CLI-OPEN-3:** `project.prompt_overrides` acepta overrides versionados
  (`{ rol: "path/source.md" }`). `regenerate-agents` compone prompt base +
  reglas del proyecto, escribe solo `.harness` y preserva overrides legacy.
  `doctor`/`--check` detectan drift.
- **D-1:** el cierre ya no declara mergeado por `git branch --merged` ni por un
  commit que solo toca bookkeeping. Exige un PR mergeado o un commit en la base
  que mencione el ticket y haya cambiado al menos un entregable.
- **D-2:** el cierre snapshot-ea `progress/<ticket>/` antes de cambiar a la base
  y lo restaura antes de escribir `merge_state`. `state.json` y
  `timeline.jsonl` no se reemplazan por defaults.
- **D-3:** `stash pop` decide por contenido aplicado, no por si el stash quedó
  en la lista. Distingue `ok`, `partial` y conflicto, e informa los paths que
  faltan.
- **D-4/O-2:** las tasks solo trazan a IDs de requisito que existen. Un behavior
  que repite un AC del ticket se mapea a su `R1` y no crea un `R3` duplicado.
- **D-5:** la timeline registra `agent.start`/`agent.end` para agentes
  spawneados y para esperas externas; el span es el observado por el CLI.
- **D-6:** el `command.end` del cierre se escribe antes del commit de
  bookkeeping, dentro del mismo commit.
- **PR-05:** QA conserva `bash: deny` y no ejecuta checks. Gate 1 corre el
  preflight estático de `expected`/`cleanup`; Gate 2 ejecuta los checks y
  devuelve `check_defect` si el contrato es inválido. Sin `qa.allow_shell` ni
  allowlist por runner.
- **FLOW-05:** Gate 3 verifica el sello de la matriz aprobada antes del merge.
  Si la matriz cambió después de Gate 2, bloquea con el delta por test; una
  aprobación con hashes por test manipulados también se rechaza. Los tickets
  legacy sin hash conservan el comportamiento anterior.
- **PR-01…PR-09:** discovery pregunta toda open question al humano (sin
  `blocking/no-blocking` ni defaults silenciosos); arquitecto barre
  consistencia y lee runbook; spec_author cubre caminos de error; QA exige
  `cleanup` ejecutable; reviewer usa findings estructurados
  (`severity: blocking|risk`); programador reconcilia la matriz completa antes
  de cerrar y Gate 2 rechaza `impl.json` si faltan tests automatizados.
- **Promote:** contrato único `artefacto + .core.md` (alias `.core.md`
  directo); help, receta, template, error y docs alineados.
- **A-39:** el handoff `WAITING_FOR_AGENT` explica la causa (sin TTY, no
  interactivo o sin worker) y las acciones posibles.
- **A-38 (doc):** `.harness/` es tooling generado y no se commitea; se corrigió
  la tabla de DOCS. Se agregó un test de invariante.

### Added

- **A-48:** `progress/<ticket>/timeline.jsonl` registra comandos/agentes con
  duración y outcome; `harness status` muestra el resumen.
- **A-33:** `qa.impact.include_ticket_artifacts` (default `false`) permite
  seleccionar matrix checks cuyo `artifact` vive bajo `progress/<ticket>/`.
- **A-34:** `qa.test_command` admite `${TICKET}` con validación del ID.
- **A-37:** `rollback` exige `--restore-confirmed` o `--backup <id>` cuando el
  target declara `requires_data_restore: true`.
- **A-40:** la re-aprobación muestra el delta de tests (nuevos/retirados/
  modificados), manteniendo la aprobación total.
- **A-41:** `jira.transitions_required` permite bloquear slots sin transición
  configurada.
- **A-47 (doc):** se explicita en la tabla de comandos, en help y en DOCS que
  la creación del ticket padre es externa y `scan` solo incorpora hijos
  existentes.

## Unreleased — hardening de cierre y genericidad (2026-11-10)

### Fixed

- **A-21 (fetch):** `ensureOriginBase` actualiza `origin/<base>` antes de
  reconciliar. Un PR mergeado después del último fetch ya no queda invisible.
- **A-21 (reason):** `detectMergedInGit` devuelve `reason` (`no-origin-ref`,
  `not-in-base`, etc.) y `approve merge` imprime la acción concreta.
- **A-21 (base):** sin `project.base_branch`, la base se resuelve desde
  `origin/HEAD` (soporta `develop`/`trunk`), no solo `main`/`master`.
- **A-20:** el bookkeeping detecta cualquier artefacto sucio bajo
  `progress/<T>/` y commitea toda la carpeta, excluyendo `fails/*.draft.json`.
- **A-19:** `verifyExistingTag` centraliza la validación local/remota del tag.
- **Genericidad:** `.twenty/output` sale de los defaults genéricos;
  `findBaseCheckoutBlockers` respeta `project.non_source_paths`.

### Added

- **Versionado configurable:** `project.versioning` con `provider: 'package.json'`
  (default) o `provider: 'file'` + `file`/`pattern` para `VERSION`,
  `pyproject.toml`, etc. Solo escritura declarativa: no ejecuta comandos
  arbitrarios; valida semver y que la versión cambie.

Validación: `npm test -- --runInBand` → **530/530**; `npm run test:integration`
→ **142/142**.

## Unreleased — cierre, review y specs (A-17…A-23)

### Fixed

- **A-17:** `syncImplFilesModified` no reescribe `impl.json` si no agregó
  archivos. `review.json` guarda `impl_hash`; `reviewIsCurrent` compara ese hash
  y deja de depender del mtime. El gate ya no invalida su propio review por una
  reescritura sin cambio de contenido.
- **A-18:** el cierre post-merge en `main` no se bloquea con el guard de
  ticket/branch: `ticketContext` marca `isClosing` cuando `state.gates.merge`
  ya está mergeado y el doctor no lo trata como mismatch.
- **A-19:** el tag se crea localmente en el commit del bump y se publica
  después de empujar la base. Se verifica el ref local y que el tag remoto
  apunte al commit esperado; el mensaje "Tag creado" solo aparece tras esa
  verificación.
- **A-20:** si el bookkeeping ya estaba registrado pero hay archivos sucios
  posteriores, el CLI vuelve a commitear en vez de omitirlo.
- **A-21:** la detección de merge desde git usa `origin/<base>` cuando existe;
  no declara mergeado un trabajo que solo está en `main` local. El cierre
  empuja la base y falla/pendiente si el push no se completa.
- **A-22/A-23:** Gate 1 rechaza tasks de implementación en tickets
  read-only/spike y tasks que modifican archivos inexistentes sin verbo de
  creación. Un spike puede crear documentación; "investigación" sola no lo
  marca read-only; y una task puede modificar un archivo que otra task de la
  misma spec crea.
- **A-26 (auditoría):** `project.tracker.issue_types` ahora está declarado en
  `HarnessConfigSchema`; antes zod lo descartaba y el override nunca se aplicaba.
- **A-27 (auditoría):** `fails/*.md`, `fails/*.json`, `roast.md`, `blocked.md` y
  `proposals.md` se clasifican como evidencia/derivados. Se commitean, pero no
  invalidan el review.
- **A-19 (auditoría):** un tag preexistente solo se acepta si apunta al commit
  del bump. Si apunta a `origin/<base>` (bug histórico), el cierre falla
  accionable en vez de declarar Done. Sin `origin` se verifica el tag local.
- **Cierre parcial (auditoría):** un fallo del cierre posterior al merge ya no
  marca `done`/`markTicketDone`; el feature queda `in_progress` y
  `closure_pending` hasta completar tag/publicación/bookkeeping.

Validación: `npm test -- --runInBand` → **513/513**; `npm run test:integration`
→ **142/142** (ver `TICKETS.md`, Fase K).

## Unreleased — guardia de contexto de ticket y solapamiento (2026-11-09)

### Fixed

- **G-01:** guardia única `ticketContext`: resuelve ticket, branch actual,
  branch esperada, otro `in_progress`, estado de Git y cambios locales. Los
  comandos alinean la branch automáticamente solo si es determinista y seguro;
  si hay merge/rebase/conflictos/otro ticket activo/branch inexistente, fallan
  antes de tocar el árbol.
- **G-02:** `qa-validate` exige branch correcta para ejecutar checks. `--check`
  estático avisa si está en otra branch y no escribe artefacto.
- **G-03:** `doctor --fix` alinea la branch solo si es seguro; sin `--fix` avisa
  y no muta. Un mismatch de ticket/branch cuenta como hallazgo duro.
- **G-04:** `approve`, `resume`, `pause`, `fail`, `unblock`, `roast` y `recover`
  validan precondiciones antes del checkout. Si otro ticket está `in_progress`,
  fallan sin stashear ni cambiar de branch.
- **G-05:** `harness status` sigue simple: branch actual, ticket activo, branch
  esperada, resumen de pausados y solapamiento. Sin `status <ticket>` ni detalle
  por ticket.
- **G-06:** solapamiento advisory entre tickets `paused`/`in_progress` por
  archivos, componentes, migraciones, lockfiles, docs y contratos. Se muestra en
  `status`, `start`, `resume` y preflight de `approve`; nunca bloquea.
- **G-07:** `harness list` sigue siendo solo Jira; no se sobrecarga con
  solapamiento ni branch.
- **G-08:** test de cobertura de comandos: todo comando de `bin/harness.js` debe
  tener política en `COMMAND_CONTEXT` o el test falla.

Validación: `npm test -- --runInBand` y `npm run test:integration` (ver
`TICKETS.md`, Fase J).

## Unreleased — validación de campo 2026-11-07 (A-01…A-13)

### Fixed

- **A-01:** `doctor --fix` ya no sobrescribe prompts personalizados sin
  confirmación explícita. `.harness/tooling.json` registra hashes de lo que
  escribió el CLI: un prompt con hash distinto (o sin hash) se conserva; uno
  generado obsoleto se actualiza. Vía no interactiva: `--force-prompts`.
- **A-02/A-03/A-06:** `init` persiste `project.base_branch` con el default real
  del remoto; `setup --check`, `doctor` y `start` comparan contra `origin/HEAD`.
  `setup --apply` migra el valor y elimina `default_branch`. `start` bloquea si
  `harness.config.json` tiene cambios sin commitear (la config no se stashea).
- **A-04:** `doctor` propaga exit ≠ 0 ante hallazgos duros (manifiesto, Git,
  `base_branch`), incluso sin `--fix`.
- **A-05:** se registra el parche tri-state `resolveMatrixApproval`
  (`valid`/`changed`/`missing` + auto-curación desde `state.json`), activo en
  Gate 1, Gate 2, Gate 3 y `reconcile.js`.
- **A-07/A-08:** `setup` impone precedencia de `source_exceptions` sobre
  `non_source_paths` y recalcula excepciones contra rutas existentes.
  `setup --check` reporta rutas fantasma, excepciones faltantes y listas
  contradictorias.
- **A-09:** `deploy.enabled` distingue “no aplica” de “targets vacío”. `init`
  crea la sección desactivada y `deploy-config --disable` permite marcarla sin
  editar JSON a mano; `deploy` bloquea con `enabled=false`.
- **A-10:** `setup --apply` exige árbol limpio con `require_clean_base=true`;
  la excepción es explícita (`--allow-dirty`). `--check` avisa del árbol sucio.
- **A-11:** tickets cerrados legacy sin `state.json`/`qa_approval.json` quedan
  documentados y visibles en `doctor`; no se re-validan.
- **A-12:** `doctor` y `qa-validate` extraen los paquetes invocados con `npx`
  y comparan versión declarada contra `node_modules`; si falta, intentan
  nombrar la versión encontrada en `PATH`.
- **A-13:** `qa-validate --check` es preflight estático: valida forma,
  preflight, `expected` y `cleanup` sin ejecutar checks ni escribir
  `qa_validation.json`. La etapa QA completa sigue ejecutando y persistiendo.
- **A-14:** `feature_list.json` y `progress/current.md` ya no entran al
  auto-stash: son estado local, no trabajo de rama. `start` no choca al volver
  de un checkout ni revierte la proyección. Los stashes legacy se reconcilian
  tras el pop: se restaura la proyección actual, se destrackea el estado local
  (`reset` + `rm --cached`, incluido `DU`/`A`) y se dropea el stash si solo
  contenía estado. `doctor --fix` destrackea estado local y `setup --apply`
  resuelve índices unmerged. `stash prune` reconoce stashes de solo estado como
  redundantes.
- **A-15:** `restoreStashOnReturn` ya no identifica stashes por texto. Cada
  auto-stash se registra en `.git/harness-stash-state.json` con id, commit,
  `session_id` y fecha; solo se restaura el registro de la rama **creado por la
  sesión CLI actual**, y los stashes legacy sin registro no se tocan. Un
  registro de más de 7 días tampoco se restaura. Excepción deliberada: si la
  rama corresponde a un ticket `paused`, su stash registrado sí se restaura al
  hacer `harness resume`, aunque venga de otra sesión. `resume` reconstruye
  `progress/current.md` para el ticket retomado desde `state.json`, en vez de
  dejar el snapshot del ticket pausado anterior. Si hay stashes viejos con el
  mismo mensaje, `start` no los consume ni deja sus archivos en el índice.
- **A-16:** el resumen ticket/branch también se muestra en `start`, `resume` y
  el preflight de `approve`. En `start` indica si la branch se creará; en
  `resume`/`approve` muestra branch actual, ticket y branch esperada. `status`
  sigue siendo el resumen simple, sin `status <ticket>`.

Validación: `npm test -- --runInBand` y `npm run test:integration` (ver
`TICKETS.md`, Fase I).

## Unreleased — checkpoints humanos como menú compacto

### Fixed

- **Una sola ficha de checkpoint:** todos los comandos que piden una decisión
  humana emiten un resumen corto (qué se decide, conteos y ruta del artefacto),
  las opciones reales y una línea `HARNESS_HUMAN_CHECKPOINT` para que el agente
  abra `question` sin improvisar. El detalle vive en el archivo; no se vuelca
  la matriz, la lista de checks, los specs ni el `.core.md` en el chat.
- **Recetas de sesión alineadas:** `/harness-docs`, `/harness-tests`,
  `/harness-start`, `/harness-run`, `/harness-fail` y `/harness-core-template`
  distinguen checkpoint humano de fin de comando de sesión y prohíben pegar
  artefactos completos.
- **`SESSION_BEHAVIOR`:** excepción explícita para checkpoints, para que no
  contradiga la regla de “no resumir” del trabajo de archivos.
- **Salida compacta en gates:** `approve docs/tests` muestra tests, checks y
  TCs en una ficha; `approve merge` muestra resumen de diff, tests y review.
  Se eliminó el volcado de 1.000 caracteres de matriz contra 16.000 de checks.
- **Prompts y help:** se corrigieron contradicciones de TTY/terminal y la
  codificación rota de `menú` en `harness approve --help` / `run --help`.
- **`/harness-start`:** el árbol de hijos y el diff arquitectural se resumen;
  el detalle queda en `context.md` / `arch_diff.md`.

Validación: `npm test` 271/271 y `npm run test:integration` 141/141.

## 1.50.0 — 2026-11-03

### Fixed — decisiones en OpenCode, Playwright, estado y backups (OBS-39 a OBS-46)

- **OBS-42/41/43:** se eliminó la exigencia de TTY para avanzar los gates.
  El líder presenta el menú con la herramienta `question` de OpenCode y
  re-corre el comando con la opción elegida, usando las flags que ya existían
  (`--approve-matrix`, `--confirm-merge`, etc.). No se añadió un comando ni
  un artefacto nuevo. Las recetas de sesión ya no piden abrir una terminal.
- **OBS-39:** la validación Playwright rechaza `test.only`, `expect()` sin
  matcher, tautologías `toBeNull`/`toBeTruthy`/etc., y acepta `assert.*`.
  Los helpers externos no se infieren: la aserción debe ser inline o vía
  `assert.*`; se documenta esa frontera.
- **OBS-40:** si el test command del proyecto ejecuta Playwright pero el
  ticket no tiene suite, se omite para no correr la suite de otro ticket ni
  fallar con “No tests found”. La detección recorre scripts npm encadenados;
  los matrix checks siguen ejecutándose.
- **OBS-44:** se eliminó `qa_matrix.approved.json`. El hash y el modo de
  aprobación viven en `feature_list.json` → `qa_approval`, un archivo de
  estado que ya existía y se sobrescribe.
- **OBS-45:** `qa_matrix.md` es una vista, no estado: Gate 1/Gate 2 la
  regeneran desde `qa_matrix.json` antes de mostrarla. No se añadió un
  comando de sincronización.
- **OBS-46:** `regenerate-agents` guarda un único snapshot en
  `.harness/agents/backup/latest`, sobrescrito en cada corrida; no acumula
  backups con timestamp. La carpeta se ignora en `.gitignore`.

Validación: `npm test` 265/265 y `npm run test:integration` 141/141.

## 1.49.0 — 2026-11-03

### Fixed — consistencia del rol QA y suites Playwright reales (OBS-37/38)

- **OBS-37:** el rol QA tiene una sola instrucción: escribe únicamente
  `qa_matrix.json`; el CLI genera `qa_matrix.md`. Los tests automatizados
  exigen `artifact` y `covers` explícitos; el fallback de texto queda solo
  para tests manuales. Se alinearon también leader, programador y recetas.
- **OBS-38:** la suite Playwright se analiza con AST (`@babel/parser`), no por
  búsqueda textual. Gate 1 rechaza tests con cuerpo vacío, `skip`/`fixme`/`todo`,
  sin aserciones `expect`/`assert` o con tautologías de literales.
- La suite aprobada se hashea en `qa_matrix.approved.json`; Gate 2 y Gate 3
  comparan el hash y exigen re-aprobación humana si cambió. El programador no
  puede modificar la suite sin que el gate lo detecte.

Validación: `npm test` 260/260 y `npm run test:integration` 141/141.

## 1.48.0 — 2026-11-03

### Fixed — matriz QA estricta, vista consistente y suite Playwright (OBS-32 a OBS-36)

- **OBS-32:** Gate 1 exige `artifact` no vacío y `covers` explícito en cada
  test automatizado cuando hay `requirements.md`. El texto libre ya no
  sustituye la trazabilidad; el tope de 3 por artefacto aplica a toda matriz
  nueva. Una matriz legacy sin esos campos debe regenerarse.
- **OBS-33:** el prompt QA ya no afirma una restricción de lectura que el
  permiso no impone. Bash sigue denegado; Read queda permitido por contrato
  para specs/design/discovery, con la prohibición explícita de leer `.env`,
  secretos, `node_modules` y código del CLI como regla de rol, no sandbox.
- **OBS-34:** `qa_matrix.md` se genera desde `qa_matrix.json` en Gate 1 y
  Gate 2 (`src/qa/matrixMarkdown.js`). La vista humana ya no puede divergir de
  la matriz validada; la cobertura y los checks salen del JSON.
- **OBS-35:** la aprobación/re-aprobación de matriz que crea o reconcilia TCs
  y el merge final exigen terminal interactiva. `--approve-matrix` /
  `--confirm-merge` ya no permiten cerrar esos checkpoints sin TTY; el agente
  no puede sustituirlos por flags. La aprobación de matriz queda registrada
  con `mode: interactive|non-interactive`.
- **OBS-36:** QA es el dueño único de `progress/<ticket>/playwright/` para
  tests automatizados de UI (`ui: true` o `harness:tc-ui`). Gate 1 exige la
  suite real, sin TODOs y con los nombres de test; Gate 2 la ejecuta. Se
  eliminó el scaffold TODO que el programador podía rellenar, y spec_author
  ya no asigna la autoría de Playwright al programador.

Validación: `npm test` 257/257 y `npm run test:integration` 141/141.

## 1.47.0 — 2026-11-03

### Fixed — checkpoints humanos y calidad de la matriz QA (OBS-30/31)

- **OBS-30:** la ausencia de TTY ya **no** activa el modo no interactivo por sí
  sola. Con terminal se conservan los menús; sin terminal, sin
  `--non-interactive` y sin decisión explícita, el comando se detiene con
  exit 3 en vez de exigir una flag que el agente pueda ejecutar solo.
  Aplica a `start`, `approve`, `run`, `fail`, `unblock`, `resume` y
  `promote`. `harness run` dejó de inyectar `--approve-matrix` y
  `--non-interactive` en los gates: si falta aprobación de matriz,
  re-aprobación de una matriz cambiada o confirmación de merge, el pipeline
  se detiene y espera al humano. Los TCs se crean recién después de la
  aprobación humana de matriz.
- **OBS-31:** el rol QA ya no tiene Bash: no puede crear generadores
  (`gen.js`, `g*.js`) ni sondear el entorno (`curl`, `docker`, `psql`,
  `.env`, `node_modules`, código del CLI). La matriz se escribe directamente.
  Nuevo schema: `artifact` agrupa por artefacto/flujo, `covers` declara los
  requisitos y `checks` permite varios asserts dentro de un mismo TC.
  Gate 1 valida cobertura completa de `R{n}`, trazabilidad por test y máximo
  de 3 tests automatizados por `artifact` **antes** de crear TCs en Jira;
  Gate 2 aplica la misma validación. Se mantienen la cobertura 48/48, los
  destructivos y la aprobación humana.

Validación: `npm test` 251/251 y `npm run test:integration` 141/141.

## 1.46.4 — 2026-11-03

### Fixed — specs, grafo e índice (OBS-27/28/29)

- **OBS-28:** `start` ya no crea `<spec>.generated.md` cuando el spec canónico
  existe. El canónico es la fuente de verdad; las copias generadas por
  versiones anteriores se eliminan. `--force-specs` sigue sobrescribiendo.
- **OBS-27:** el frontmatter del `.core.md` solo crea aristas para claves de
  relación conocidas (`related`, `depends_on`, `justifies`, ...). `scope`,
  `category`, `version` y demás metadata ya no generan nodos fantasma.
  `core graph` reconstruye desde disco antes de mostrar.
- **OBS-29:** el índice de proyecto excluye `specs/<TICKET>/` legacy (detectado
  por `feature_list.json` o patrón de ticket), `test-results/`,
  `playwright-report/`, `coverage/`, `dist/`, `build/`, `out/`, `target/`,
  `.next/` y `.cache/`. También incluye archivos no versionados que no estén
  en `.gitignore` (por ejemplo `docs/core/*.md` recién creados).

Validación: `npm test` 239/239 y `npm run test:integration` 141/141.

## 1.46.3 — 2026-11-02

### Fixed — purga real del índice (OBS-26)

- `graphify-index --level 2` ahora purga de la colección del proyecto:
  - chunks de archivos que dejaron de ser indexables (`.claude`, `.opencode`,
    tooling, `progress/`, etc.);
  - ids legacy sin chunk que fueron reemplazados por `archivo#0`;
  - entradas de archivos que ya no existen o no se procesaron.
- La purga conserva los chunks de archivos que se intentaron indexar pero
  fallaron, para no borrar lo último bueno por un error transitorio.
- El resumen muestra `N purgado(s)`.
- Test puro de `staleCollectionIds`.

Validación: `npm test` 239/239 y `npm run test:integration` 141/141.

## 1.46.2 — 2026-11-02

### Fixed — indexado y estándar del core (OBS-20..25)

- **OBS-20:** `could not be found` de Chroma se clasifica como
  `collection_not_found`, no como `query_failed`.
- **OBS-21:** chunking determinístico (3500 caracteres, 200 de solape) para
  archivos, fichas y artefactos. Se eliminó el límite de 50 KB que omitía
  archivos completos. El resumen de indexado muestra todos los fallos (hasta
  20 y luego el resto), no solo 5.
- **OBS-22:** `isIndexableFile` excluye `.claude`, `.opencode`, `.harness`,
  `.git`, `node_modules`, `progress/`, `AGENTS.md`, `CHECKPOINTS.md`,
  `CLAUDE.md`, `opencode.json`, `harness.config.json`, `feature_list.json` y
  `mcp.config.json`.
- **OBS-23:** `promote` guarda `source_version`, `artifact_sha256`,
  `artifact_size` y permite `--source-version`; el estándar de la ficha ahora
  tiene metadata verificable del artefacto.
- **OBS-24:** se indexa también el contenido del artefacto, no solo la ficha,
  con chunks separados (`kind: core|artifact`). Una ficha corta ya no oculta
  el código real.
- **OBS-25:** árbol canónico `docs/core/` para fichas `.core.md`; `promote`
  busca la ficha junto al artefacto o en `docs/core/`. El scaffold crea
  `docs/core/README.md`.
- **Tests:** chunking, exclusiones, clasificación de error y hooks.

Validación: `npm test` 237/237 y `npm run test:integration` 141/141.

## 1.46.1 — 2026-11-02

### Fixed — cierre de conocimiento (OBS-17/18/19)

- **OBS-17:** `harness core audit` detecta documentos de conocimiento
  (`docs/lecciones.md`, `docs/architecture.md`, ...) sin artefactos en el core.
  `/harness-tests` ejecuta `core audit` y pide bootstrap de esos artefactos
  existentes en vez de esperar a que el ticket produzca uno. `harness run`
  recuerda el cierre del core al terminar.
- **OBS-18:** `core relate` entra en las recetas de `/harness-tests` y
  `/harness-core-template`; un artefacto promovido antes de `--related` puede
  enlazarse sin volver a promover.
- **OBS-19:** `harness doctor --fix` instala/repara los hooks de indexación sin
  TTY. `installGitHooks` conserva hooks existentes y solo crea los faltantes.
- **Cobertura:** test de `installGitHooks` sin TTY.

Validación: `npm test` 234/234 y `npm run test:integration` 141/141.

## 1.46.0 — 2026-11-02

### Added — grafo real y contexto en todos los flujos

- **Grafo de artefactos (`src/graphify/graph.js`):** nodos y aristas reales en
  `~/.harness_core/graph.json`. Las aristas salen de `related`, frontmatter
  (`depends_on`, `justifies`, ...), metadata de promoción y `core relate`.
  Las aristas no resueltas se conservan marcadas, no se descartan.
- **Expansión de contexto:** nivel 3 usa búsqueda semántica como semilla y
  expande un salto por el grafo, con detección de ciclos y presupuesto de
  caracteres. El contexto ya no es solo el encabezado del artefacto.
- **`core`:** `core list`, `core show <nombre>` (con relaciones),
  `core graph` y `core relate <origen> <destino> --type <tipo>`.
- **`promote`:** `--name`, `--applies-to`, `--related` con sintaxis
  `tipo:nombre` o `nombre`; persiste la relación en `meta.json` y reconstruye
  el grafo. El nombre ya no queda atado al archivo de origen.
- **Handoffs de sesión:** `progress/<ticket>/graphify_context.md` se cachea y
  se inyecta en `current.md` para discovery, arquitecto, spec review, QA,
  programador, reviewer, fail, re-fix y pause. Los roles con `## Input` leen
  el archivo; los roles con Bash pueden usar `harness core show`.
- **Recetas de sesión:** `/harness-start`, `/harness-docs`, `/harness-tests`,
  `/harness-run`, `/harness-fail` y `/harness-core-template` documentan el
  contexto y los comandos del core.
- **`graphify-index --level 3`:** reindexa el core y reconstruye el grafo
  desde el disco.

### Notas

- El grafo es explícito: no inventa relaciones entre proyectos. Si no hay
  aristas declaradas, el contexto no agrega relacionados.
- El core sigue siendo local (`~/.harness_core`); exportación/remoto es un
  alcance distinto.

Validación: `npm test` 231/231 y `npm run test:integration` 141/141.

## 1.45.3 — 2026-11-02

### Fixed — core/Graphify (OBS-11..16)

- **OBS-12:** el contexto inyectado ya no recorta a 3 líneas/200 caracteres.
  Nivel 3 incluye hasta 6000 caracteres del artefacto; nivel 2 hasta 1200.
- **OBS-13:** nuevos comandos `harness core list` y
  `harness core show <nombre>` (`--category`, `--version`, `--json`). Leen el
  disco del core, no solo Chroma.
- **OBS-15:** `promote` acepta `--name` (identidad independiente del archivo de
  origen) y `--applies-to` (`any`, `object`, `field`, `project`, ...). Ambos se
  guardan en `meta.json` y en la metadata del índice.
- **OBS-16:** `promote --related <names>` guarda relaciones entre artefactos;
  `core list`, `core show` y el contexto inyectado las muestran.
- **OBS-14:** `graphify-index --level 3` reconstruye el índice desde todas las
  versiones del disco; `core list` permite comparar disco vs índice.
- **OBS-11:** sin cambio de código: el core solo contiene lo que el proyecto
  promueve. El checkpoint de `/harness-tests` ya pregunta por la promoción.

Validación: `npm test` 227/227 y `npm run test:integration` 141/141.

## 1.45.2 — 2026-11-02

### Fixed — observaciones PRYE9Q2-18

- **OBS-1 / OBS-6 (aclaración):** `start` ya advierte prompts desactualizados
  desde 1.45.1; Gate 2 ya no acepta un verde global no atribuible desde 1.45.1.
  Si la observación se hizo por lectura de código, corresponde a una versión
  anterior.
- **OBS-4:** una colección inexistente se reporta como
  `collection_not_found`, distinta de `query_failed`.
- **OBS-8:** el índice de proyecto excluye `progress/` (estado de tickets) para
  no mezclar specs/discovery de otros tickets. `queryLevel2` consulta las
  categorías `component`, `decision`, `lesson`, `guideline` y `general`; los
  índices viejos sin `category` tienen una consulta de fallback única.
- **Cobertura:** test unitario de `categoryForFile`.

### Notas de diseño (sin cambio de código)

- **OBS-2:** `component` sigue siendo el bucket para código reutilizable
  (`Cómo instanciar`, zonas mutables/estables). Un tipo `template` requeriría
  un contrato de secciones propio.
- **OBS-3:** `/harness-tests` ya incluye el checkpoint de promoción al core y
  Gate 2 advierte si falta `.core.md`; no se auto-promueve por diseño.
- **OBS-5:** no hay hooks de validación por gate; el único contrato ejecutable
  del proyecto sigue siendo `qa.test_command`/`check` por test.
- **OBS-7:** `--level 4` falla con exit 1 a propósito: un nivel no soportado no
  debe fingir éxito.

Validación: `npm test` 223/223 y `npm run test:integration` 141/141.

## 1.45.1 — 2026-11-02

### Fixed — issues abiertos tras 1.45.0

- **`fail` sin TTY:** nuevas flags `--non-interactive`, `--reason`, `--actual`,
  `--environment`, `--proceed` y `--parent`. La evidencia puede venir de flags;
  si no, sigue vigente el draft. Los prompts existentes solo se usan con TTY.
- **Gate 2 — pertenencia de la suite:** un verde global ya no basta para
  aprobar si no identifica los tests de la matriz. Gate 2 falla indicando los
  nombres sin evidencia, salvo `--trust-global-tests`.
- **Graphify indexado:** `graphify-index` informa indexados/omitidos/fallos;
  sale con código 1 si hubo fallos. Los hooks ausentes se advierten también
  desde `graphify-index`, no solo desde `doctor`.
- **Graphify nivel 3:** `graphify-index --level 3` reindexa el core global
  (`~/.harness_core`). Nivel 4 sigue fallando con mensaje explícito hasta que
  exista un path corporativo configurado.
- **Base branch en checkout:** `checkoutTicketBranch` acepta
  `project.base_branch`; `start`, `approve`, `fail`, `unblock`, `resume` y
  `pause` lo pasan. El merge ya lo usaba.
- **Retry loop:** además de no esperar sin TTY/worker, respeta
  `HARNESS_NONINTERACTIVE=1`.

### Nota de validación

`OPEN-4` del reporte estaba desactualizado: 1.45.0 ya hacía un solo intento sin
TTY/worker. 1.45.1 refuerza la detección con `HARNESS_NONINTERACTIVE=1`.

Validación: `npm test` 223/223 y `npm run test:integration` 141/141.

## 1.45.0 — 2026-11-02

> Release de consolidación sobre 1.44.0. Incluye los cambios que estaban en
> `Unreleased` (matriz/TCs, no interactivo, specs desde discovery, stash,
> deploy, Playwright, Jira y prompts) más la validación PRYE9Q2-18.
> Validación: `npm test` 223/223 y `npm run test:integration` 140/140.

### Release highlights

- **Gates más estrictos y honestos:** specs/tasks/manual tests, contrato de
  discovery, evidencia por test y exención de matriz vacía registrada.
- **Menos pérdida de trabajo:** specs existentes conservados, tooling de
  agentes protegido del auto-stash, backup en `regenerate-agents`.
- **Operación sin TTY más clara:** exit code 2 para handoff, retry loop sin
  bloqueo de 30 min, `promote --approve`, Playwright headless.
- **CLI más portable:** base branch configurable, context docs configurables,
  Graphify con reindexado real y errores visibles.

### Fixed — validación PRYE9Q2-18

- **Gate 1 (specs/tasks):** parser de tasks acepta complejidad `(M)`/`[M]`,
  trazas múltiples (coma/`;`/`cubre`) y `[x]`; rechaza `open question` en
  aprobación y trazas a requisitos inexistentes.
- **Gate 2 (QA matrix):** valida `manual_tests[].steps/expected` y nombres
  duplicados. `selectPassedAutomated` ya no marca todos los TCs por un verde
  global; exige evidencia por nombre o `--trust-global-tests` explícito.
- **Gate 3 (merge):** una matriz vacía exige exención registrada en
  `qa_matrix.approved.json`; una matriz con tests exige al menos un TC activo.
- **Discovery:** `fields/functions/contracts/behavior/tasks` son claves
  requeridas (arrays vacíos permitidos) y `current.md` las documenta.
- **Specs:** `start` no sobrescribe specs existentes; deja `*.generated.md` y
  `--force-specs` para pisar. Rerun de arquitectura ya aplicada no repite
  `--arch`; `arch_signals` no se vuelcan como R2 si el diff se aplicó.
- **Git/tooling:** el auto-stash protege prompts, wrappers, comandos y
  `harness.config.json`; `stash apply` exige `--include-tooling` para pisarlos;
  `regenerate-agents` hace backup y `--check`; `doctor` detecta deriva.
- **Operación:** Playwright headless por defecto (`--headed` explícito);
  retry loop no bloquea 30 min sin TTY/worker; `promote --approve` para no
  interactivo; base branch configurable (`project.base_branch`) en
  PR/diff/checkout/tag; exit code `2` para handoff de `approve --no-wait`.
- **Graphify:** `upsert` al reindexar, metadata `category` por ruta, consulta
  nivel 2 con fallback para índices viejos, `git ls-files` completo y error
  visible si la consulta falla.

### Added

- **Ciclo de vida matriz ↔ TCs (`src/jira/reconcile.js`):** la matriz aprobada
  es el contrato vivo. Gate 1 crea/actualiza/retira TCs y guarda
  `qa_matrix.approved.json`; Gate 2 detecta una revisión de matriz
  (impl/QA), exige `--approve-matrix` y reconcilia antes de ejecutar checks;
  Gate 3 valida el hash aprobado y solo los TCs de la matriz. Un test retirado
  se deslinkea, se etiqueta `harness:retired` y se comenta, sin borrar el issue.
  Los TCs manuales fuera de la matriz se advierten y no se tocan.
- **Modo no interactivo para `start`/`approve`/`run` (`src/cli/prompt.js`,
  `bin/harness.js`):** una sola regla: con TTY pregunta; sin TTY o con
  `--non-interactive` cada decisión exige flag/env. Precedencia flag > env >
  prompt > error claro. `--no-wait` solo controla esperas (no prompts) y
  `--yes` solo aporta defaults seguros fuera de gates. Elimina defaults
  dispersos y la autoaprobación accidental de la matriz. Resuelve el bloqueo de
  agentes/CI sin TTY (`ExitPromptError`).
- **Contexto del proyecto en los roles (`src/scaffold/agentRoles.js`):** todos
  los roles con `## Input` reciben `docs/conventions.md`, `docs/specs.md` y
  `docs/verification.md`; el leader los lee en su primer paso. El scaffold ya
  los creaba, pero ningún rol los leía.
- **Resolución única de test command (`src/qa/testCommand.js`):**
  `--test-command` > `harness.qa.test_command` > `package.json harness:test` >
  `scripts.test`, usada por `approve` y `fail`. Un proyecto ya no necesita
  editar configuración generada para declarar su comando de tests.
- **Validación de artefactos (`src/qa/artifactValidator.js`):** Gate 1 valida
  `requirements/design/tasks` (R{n} real, sin “no tocar”, tasks con traza) y
  Gate 2 exige `check` no vacío y no-placeholder en el 100% de los
  `automated_tests`.
- **`harness deploy --dry-run` con preflight real (`src/deploy/preflight.js`,
  `src/deploy/adapters/{root,restricted}.js`):** el dry-run imprimía una línea y
  no validaba nada, así que un token de GitHub vencido o un VPS inalcanzable se
  descubrían recién en el deploy real, ya tocando el servidor. Ahora muestra
  todos los campos del target y valida en solo lectura: llave SSH local,
  handshake SSH, ruta/repo git en el VPS, `git ls-remote` desde el VPS (acceso
  real al repo privado), docker/compose, disco y health actual. Falla con
  exit ≠ 0 para que sirva en CI. `--offline` omite los checks de red y lo marca
  como aviso (nunca un verde falso).
- **`harness stash` (`src/commands/stash.js`, `bin/harness.js`):** el
  auto-stash previo a cada checkout solo se restauraba en ramas de ticket; los
  stashes de la rama base quedaban huérfanos y el trabajo desaparecía de la
  vista. `harness stash` lista refs con rama de origen y fecha, muestra el patch
  y aplica con `stash apply` (nunca `drop`), con `--dry-run` y guarda de árbol
  sucio limitada a archivos versionados.

### Fixed

- **`applyArchDiff` corrompía `architecture.md` (`src/architecture/detector.js`):**
  el diff se concatenaba al final del documento. Ahora se aplica por ancla
  `## Section Affected`: `Remove` debe existir (no se ignora en silencio),
  `Add` se inserta dentro de la sección y un diff inaplicable falla sin escribir.
  Reaplicar el mismo diff no duplica contenido. Un `Add` con headings de sección
  falla explícitamente en vez de truncarse:
  un diff = una sección.
- **Deadlock de Gate 2 con `jira_test_case_id` (`src/commands/approve.js`,
  `src/jira/testCases.js`, `src/config/schema.js`):** los TCs ahora se crean en
  Gate 1 al aprobar la matriz y `qa_matrix.json` queda anotado con
  `jira_test_case_id`. El programador implementa contra IDs reales; Gate 2 solo
  ejecuta/marca y vuelve a exigir el ID. Desaparecen la hidratación tardía y el
  schema laxo.
- **Gate 2 decidía por regex sobre el `.md` (`src/gates/checkpoint.js`):** una
  matriz válida con encabezados en español fallaba. Ahora la fuente de verdad es
  `qa_matrix.json`; el `.md` queda como artefacto humano.
- **Specs inútiles desde discovery (`src/specs/generator.js`,
  `src/scaffold/agentRoles.js`, `src/config/schema.js`):** `discovery.json` es el
  contrato máquina (`fields`, `functions`, `contracts`, `behavior`, `tasks`); el
  generador ya no infiere archivos desde prosa. El rol discovery exige esas
  claves y el schema las acepta. Corregido además `sectionBody`, que devolvía el
  grupo de captura del header ("Edge") en vez del cuerpo.
- **Ruido y jerarquía al crear TCs (`src/jira/testCases.js`):** los TCs se crean
  siempre linkeados con `tests`, nunca con `parent`. Desaparecen el 400 bajo
  Story, el retry y los avisos por TC; la trazabilidad sigue siendo el link.
- **Scripts de `package.json` ejecutados fuera de npm (`src/qa/testCommand.js`):**
  el fallback devolvía el cuerpo de `scripts.test`/`scripts["harness:test"]` y
  `runShellCommand` lo ejecutaba sin `node_modules/.bin` en el PATH, así que
  `playwright test`/`jest` fallaban con “not recognized”. Ahora se ejecuta
  `npm run <script>`, que prepara el entorno de npm.
- **Falsos positivos del validador de `check` (`src/qa/artifactValidator.js`):**
  `PLACEHOLDER_RE` trataba cualquier `<...>` como placeholder y marcaba
  comparadores JS, datos de fuzz y ramas legítimas `process.exit(0)`. Ahora
  solo rechaza marcadores explícitos y no-ops de comando completo.
- **Contrato de formato de specs documentado (`src/scaffold/agentRoles.js`):**
  el rol `spec_author` repite las reglas que valida Gate 1 (`- R{n}.{m}:`,
  design sin “no tocar”, tasks con `(traza: R{n})`) y un test verifica que el
  generador emite specs válidos.
- **Restore del stash en el orden equivocado (`src/git/branches.js`,
  `start/resume/approve/fail/unblock`):** los comandos restauraban el stash de
  la rama DESTINO **antes** del checkout, así que el trabajo de un ticket se
  aplicaba sobre la rama actual y el checkout siguiente lo volvía a guardar
  como `dirty on <base>`. Eso es lo que generaba un stash nuevo por cada ticket
  (7 acumulados sobre `main`) y el trabajo "desaparecía". Ahora
  `checkoutTicketBranch()` restaura la rama destino **después** del checkout, y
  `restoreCurrentBranchStash()` recupera el trabajo pendiente de la rama actual
  al inicio de start/resume/approve/fail/unblock/deploy/deploy-config.
  `harness doctor` lista los stashes del CLI pendientes.
- **El auto-stash secuestraba `harness.config.json` (`src/git/branches.js`):**
  antes de cada checkout se stasheaba TODO el árbol sucio, incluida la config
  del proyecto. `restoreStashOnReturn` solo restaura ramas de ticket, así que
  un stash creado en `main` quedaba huérfano para siempre y el proyecto perdía
  `deploy.targets` sin aviso (pasó en producción: el target del VPS estuvo
  semanas en un `stash@{1}`). Ahora `stashDirtyTree()` deja
  `AUTO_STASH_KEEP` (`harness.config.json`) en el árbol y solo recurre al stash
  completo si la rama destino cambia ese archivo, con reintento automático.
- **Error de acceso a GitHub indistinguible (`src/deploy/adapters/root.js`):**
  todo fallo de la API se reportaba como `repo no existe o el token no tiene
  acceso (scope repo)`. Un PAT vencido devuelve **401** y mandaba a revisar
  permisos. `githubAccessError()` distingue 401 (token inválido/expirado),
  403 (permisos o rate limit) y 404 (repo invisible), con la acción concreta.
- **Crash `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` al fallar
  deploy/rollback (`src/commands/deploy.js`, `src/commands/rollback.js`):**
  `process.exit(1)` con sockets SSH/undici abiertos dispara el assert de libuv
  en Windows/Node 25. Se usa `process.exitCode`.
- **Sin targets de deploy (`src/deploy/index.js`):** el error ahora indica
  `harness deploy-config --add` y sugiere revisar `git stash list` cuando la
  config existía antes.

### Fixed

- **Playwright Gate 2 (`src/qa/playwright.js`):** el filtro posicional usaba una
  ruta absoluta de Windows (backslashes) y Playwright respondía `No tests found`;
  ahora usa una ruta relativa POSIX escapada. El parser también falla con
  `exitCode ≠ 0`, `errors` o cero specs, y aplana suites anidadas. Gate 2 y
  `unblock` verifican `exitCode`, y un fallo total de creación de TCs bloquea el
  gate en vez de dejar pasar un falso verde.
- **Jira test cases (`src/jira/testCases.js`):** se filtran labels inválidos de
  `granularity` (espacios) con aviso; el mensaje de error usa `errors`/HTTP/body
  en vez de quedar vacío; el retry sin `parent` solo se hace cuando el 400 es por
  parent. Gate 3 bloquea una matriz con tests si no hay TCs linkeados en Jira.
- **Leader prompt (`src/scaffold/agentRoles.js`):** permite los comandos `harness`
  de la receta activa y aclara que el estado persistido de sesiones previas es
  contexto válido.

### Added

- **`npm run test:all` (`scripts/test-all.js`):** corre Jest verboso + integración
  en secuencia y, si una suite falla, la otra sigue igualmente. El resumen final
  muestra el estado de ambas y el exit code global.
- **`npm test` compatible con Windows:** usa `node_modules/jest/bin/jest.js` en
  vez del shim `.bin/jest`, que es un script de shell.

## 1.43.2 — deploy privado sin permiso Administration: fallback HTTPS con token

### Fixed

- **Fallback cuando el token no puede gestionar deploy keys
  (`ensureVpsRepoAccess` en `root.js`):** si `list/createDeployKeys` falla
  por falta de `Administration:read-write`, ya no aborta; clona por
  `https://x-access-token:TOKEN@github.com/owner/repo.git` (solo pide
  scope `repo`/`contents:read`) y repara el `remote` existente. Token
  sanitizado en errores (`***`). Cubre primer `clone` y `fetch`/`pull`
  existentes en `root` y `panel`.

## 1.43.1 — deploy privado: clone con deploy key automática + error auth accionable

### Fixed

- **`ensureVpsRepoAccess()` nunca se llamaba (`src/deploy/adapters/root.js`,
  `src/deploy/adapters/panel.js`):** el SSH al VPS funcionaba pero el
  `git clone`/`fetch` desde el VPS a GitHub fallaba en repos privados.
  Ahora `root` y `panel` lo llaman cuando hay `github.token`: registra la
  deploy key read-only, deja `known_hosts` + `~/.ssh/config` y clona por SSH.
  Sin token, el fallo de auth sale como `git clone falló (auth): … — repo
  privado sin acceso desde el VPS (owner/repo): configura github.token…`.
- **`isRepoAuthError()` sin uso + `resolveRepo()` privado:** se exportan y se
  usan en clone/fetch/pull (`root`/`panel`) vía nuevo `repoAuthHint()`.
- **`mcp.config.json → deploy.password` se perdía:** `McpConfigSchema`
  lo stripaba (solo permitía `ssh_key`/`passphrase`); se añade `password`
  al schema. Sin esto el auth por password nunca llegaba al adapter.

## 1.43.0 — deploy/rollback con --verbose y traza SSH

### Added

- **Flag `--verbose` en `deploy` y `rollback` (`bin/harness.js`,
  `src/commands/deploy.js`, `src/commands/rollback.js`,
  `src/deploy/index.js`, `src/deploy/adapters/root.js`,
  `src/deploy/adapters/panel.js`):** activa la traza del handshake SSH
  (  `conn.debug` → líneas `[ssh]`) e imprime el stack completo del error.
  Sin el flag, la salida sigue resumida.
- **`hintSshError()` ampliado:** `All configured authentication methods
  failed` indica que el servidor rechazó la llave (agregar `.pub` al
  `authorized_keys` o usar password) y `password` ahora también acepta
  `mcp.config.json → deploy.password` (antes solo en el target commiteado).
- **ssh-copy-id automático (`ensureRemoteAuthorizedKey` en `root`/`panel`):**
  tras conectar, el deploy autoriza tu `.pub` en el servidor si falta.
  Con password configurado una vez, el primer deploy deja la llave lista
  y los siguientes entran solo con llave.

## 1.42.0 — passphrase SSH en asistentes y errores de conexión accionables

### Added

- **Passphrase y password en `init` y `deploy-config` (`src/deploy/passphrase.js`,
  `src/commands/init.js`, `src/commands/deploy-config.js`):**
  `maybePromptSshPassphrase()` pregunta si la llave tiene passphrase y
  `maybePromptSshPassword()` ofrece password SSH como respaldo
  (adapters `root`/`panel`/`restricted`). Ambos se guardan en
  `mcp.config.json` (`deploy.passphrase`, `deploy.password`, no commiteado),
  nunca en el target. Si `ssh_key` es un directorio lanza error claro
  en vez del `EISDIR` crudo.
- **Errores SSH accionables (`src/deploy/adapters/root.js`,
  `src/deploy/adapters/panel.js`):** `hintSshError()` traduce los fallos
  de `node-ssh`: llave cifrada sin passphrase → dónde ponerla;
  llave inválida → que apunte al archivo privado (sin `.pub`).
  Validación previa `assertSshKeyFile()` (existe + es archivo) en `root`
  y `panel` (deploy y rollback).

## 1.41.0 — help reescrito: valores estilo npm, comando sessions y flujo sin motor visible

### Added

- **Nuevo comando `harness sessions [nombre]` (`src/commands/sessions.js`):**
  lista los 6 flujos de sesión con qué datos debes dar, qué te va a pedir
  y qué deja creado en Jira. Con nombre (`run|start|docs|tests|fail|core-template`)
  muestra la ficha completa. Los flujos solo piden identificadores
  (`<TICKET-ID>`, `[TICKET-ID]`, `<TEST-CASE-ID>`, `<RUTA> --category <TIPO>`);
  el ajuste fino se hace vía decisiones en checkpoints, no vía flags.
- **Helpers por comando terminal estilo npm (`bin/harness.js`):**
  cada `description` anuncia sus valores (`--env prod|staging`,
  `--target <nombre>`, `--ticket <TICKET-ID>`, `--fix`, `--dry-run`,
  `--list|--add|--remove <nombre>`, etc.) y cada submenú
  (`harness <comando> --help` / `harness help <comando>`) trae
  Uso, Opciones con valores y para qué sirven, Ejemplos y Siguiente paso.
  Cubiertos: `init`, `list`, `sync`, `deploy`, `rollback`, `deploy-config`,
  `doctor`, `migrate`, `resume`, `unblock`, `recover`, `scan`, `roast`, `sessions`.
- **Bloque general reescrito:** descripción ampliada del orquestador,
  sección de sesión con `/harness-*` y puntero a `harness sessions [nombre]`,
  sección de ayuda detallada (`help <comando>`, `<comando> --help`,
  `sessions [nombre]`) y flujo típico completo sin `init`
  (`list` → `/harness-run <TICKET-ID>` → `status` → `deploy --dry-run` → `deploy`).

### Changed

- **Descripciones de terminal a español con valores visibles** (`status`,
  `list`, `sync`, `roast`, `pause`, `resume`, `unblock`, `recover`, `doctor`,
  `migrate`, `scan`, `deploy`, `rollback`, `deploy-config`,
  `regenerate-agents`, `review-decisions`, `graphify-index/query`).
- **`scan` ya no referencia el motor oculto:** el siguiente paso se indica
  como `/harness-start <TICKET-ID>` en sesión.
- **Lenguaje de test cases:** `TEST-CASE-ID` / `test cases` en menús visibles
  (sin abreviatura `TC`).

### Fixed

- **Motor sigue oculto (`start`, `approve`, `run`, `fail`, `promote`,
  `core-template`):** no aparecen en el listado ni en los flujos; la guía
  al usuario se hace solo vía flujos `/harness-*` + `harness sessions`.
  Sus ayudas propias (`<motor> --help`) se conservan para debug
  (`draft.json`+`unblock` en `fail`, selección en `approve`, `arch_diff` en `start`).
- **Tests de integración (`tests/integration_v1.js`):** lista esperada
  actualizada con `deploy-config` y `sessions`; el parseo de `--help`
  ignora líneas de ejemplo (`harness ...`) para no confundirlas con comandos.

## 1.40.0 — files_modified completo, stash seguro y guardrails anti `reset --hard`

### Added

- **Auto-sync de `files_modified` (`src/state/progress.js`,
  `src/gates/checkpoint.js`, `src/commands/approve.js`,
  `src/commands/fail.js`):** `syncImplFilesModified()` fusiona en
  `progress/<T>/impl.json` TODOS los archivos bajo `progress/<T>/` (specs,
  discovery, qa_matrix, playwright, context, arch_diff, review, fails...)
  con lo ya declarado (código, migraciones, config). Solo añade, nunca
  borra; excluye el propio `impl.json` y los drafts `fails/*.draft.json`.
  Corre en Gate 2, en la validación de output de implementer/programador y
  antes de calcular el scope del merge. Handoffs (`approve docs`, `fail`)
  exigen ambos grupos.
- **Prompts programador/implementer (`src/scaffold/agentRoles.js`):** el
  programador declara código + carpeta del ticket con merge (nunca
  overwrite al retomar un impl previo); el implementer fusiona ciclos de
  programador + ediciones propias + carpeta del ticket en `files_modified`.
- **Stash pop con verificación por estado real (`src/git/branches.js`,
  `src/git/recover.js`, `src/commands/approve.js`):**
  `popStashWithAutoResolve()` como punto único — `git stash pop` en
  conflicto puede salir con código 0 dejando UU + marcadores
  (`<<<<<<<`) con el stash conservado (caso real: `feature_list.json` con
  entradas de dos tickets), así que jamás se confía en el exit code: se
  verifica `diff --diff-filter=U` + `stash list`, se auto-fusiona el estado
  (`mergeFeatureLists`/`mergeHistories`/`mergeCheckpoints`, unión por
  `jira_id`: ambas entradas se conservan) y se dropea el stash ya aplicado.
  `restoreStashOnReturn` y el `popStash` de `recover` delegan en él; los 4
  pops crudos de `approve merge` (post-pull, pre-checkout de main, merge
  local ×2) usan el helper. `checkoutTicketBranch` se niega si ya hay
  marcadores sin resolver (antes stasheaba encima y componía el daño).
- **Puerta pre-transición y guards anti-marcadores
  (`src/commands/approve.js`, `src/commands/start.js`,
  `src/git/branches.js`):** `filesWithConflictMarkers()`; el commit scoped
  y el de bookkeeping abortan/omiten si hay `<<<<<<<` (no se fosilizan
  marcadores en la historia); `approve merge` sale limpio y re-ejecutable
  si `feature_list.json` trae marcadores post-merge (antes reventaba con
  stack crudo en `transition` después del merge exitoso); los commits de
  arquitectura en `start` omiten el commit con aviso (el diff lo escribe un
  agente y se aplica a ciegas); el merge local sugiere `git merge --abort`
  y `harness recover <T>`; `recover` verifica que no queden UU tras
  commitear antes de declarar éxito.
- **Guardrails anti git-destructivo a nivel plataforma
  (`src/scaffold/guardrails.js`, `src/scaffold/generator.js`,
  `src/commands/regenerate-agents.js`, `src/scaffold/templates.js`):**
  reglas `deny` fusionadas sin destruir config del usuario (JSON inválido
  → backup + aviso + skip) en `opencode.json` (`permission.bash`
  granular, impone incluso en `--auto`), wrappers
  `.opencode/agents/*.md` (`bash: ask` → objeto con denies al final,
  last-match-wins; `arquitecto` queda en `deny` total) y
  `.claude/settings.json` (`permissions.deny` con `Bash(...)`, aplican sin
  workspace trust) contra `reset*`, `clean*`, `checkout -- *`,
  `checkout -f*`, `restore*`, `stash drop/clear*`, `push --force/-f`.
  Veto además en prompts (programador/implementer/leader), recetas de
  sesión (`start/docs/tests/run/fail`) y `AGENTS.md`/`CLAUDE.md`.
  Activación: `harness regenerate-agents` + commitear esos archivos.

### Fixed

- **`generateAgentWrappers` con `force=true` crasheaba
  (`src/scaffold/generator.js`):** la rama force de los wrappers OpenCode
  referenciaba `wrapper` (variable del loop de Claude, fuera de scope) en
  vez del frontmatter → `ReferenceError` en cada `regenerate-agents`.
  Ahora serializa el frontmatter en ambas ramas.

### Tests

- 101 unitarios (nuevos: `tests/scaffold/guardrails.test.js` con merge,
  idempotencia, preservación de config, inválidos y wrappers; cobertura
  stash 237-vs-258, checkout bloqueado y `filesWithConflictMarkers` en
  `tests/git/branches.test.js`) + 140 integración en verde.

## 1.39.0 — carpeta por ticket: todo el trabajo en `progress/<TICKET>/`

### Added

- **Layout por ticket (`progress.js`, `approve/start/fail/run/gates`, `qa`,
  `specs`, `discovery`, `status`):** todo lo de un ticket vive en
  `progress/<TICKET>/` (discovery, context, proposals, arch_diff,
  `specs/requirements|design|tasks.md`, qa_matrix, `playwright/`,
  impl.json, review.json, roast, blocked, `fails/<TC>.md`). Globales que se
  quedan: `progress/current.md`, `progress/history.md`, `feature_list.json`,
  `CHECKPOINTS.md`. El código fuente (`src/`, `scripts/`) no se mueve.
- **Commit-total (`mergeScope.js`, `approve.js`):** el squash lleva
  `files_modified` + TODA la carpeta del ticket (salvo drafts
  `fails/*.draft.json`, que se purgan al cerrar); el bookkeeping suma
  `current.md` a su lista. Nada de otro ticket entra.
- **Nuevo comando `harness migrate [--dry-run]` (`migrate.js`,
  `tests/commands/migrate.test.js`):** mueve layout plano a carpetas por
  ticket (planos, `playwright_<T>/`, `specs/<T>/`, `fail_<TC>` resolviendo
  padre por `test_cases`/cabecera). Exige árbol limpio (git es el backup),
  aborta por ticket ante colisión, usa `git mv` si está trackeado, verifica
  con `doctor` al final.
- **Prompts y recetas alineados (`agentRoles.js`, `sessionCommands.js`,
  handoffs):** todas las rutas apuntan al nuevo layout.
- **Mapa de código obligatorio (`architecture/map.js`, `approve.js`,
  `wizard.js`, `agentRoles.js`, `tests/architecture/map.test.js`):**
  `docs/architecture.md` debe declarar la estructura de folders (sección
  `Mapa de código` o equivalente: el humano la define, el CLI la exige pero
  jamás la inventa) — Gate 1 falla sin ella; `init` genera el scaffold de la
  sección vacía. En el merge, archivos NUEVOS fuera del mapa y no declarados
  en `tasks.md` se listan y piden confirmación (default no); legacy
  modificado exento (cláusula de abuelo). El reviewer rechaza lo no
  conforme con finding específico.

## 1.38.0 — gates sin runner, fail seguro y Jira honesto

### Added

- **Programador cubre todo `tasks.md` (`src/scaffold/agentRoles.js`):**
  cada ítem del checklist debe quedar reflejado en `files_modified`
  (migraciones, DDL, seeds, config, deploy — todo lo que prod necesite).
  Omitirlo en silencio es fallo de implementación; si un ítem no aplica se
  explica en una línea. El reviewer rechaza si algún ítem de tasks.md no
  mapea a `files_modified`. El handoff de review en `approve tests` incluye
  `tasks.md` como input.

- **Flags `impl_done`/`review_done` sin runner (`src/commands/approve.js`):**
  en modo sin runner y en `--no-wait`, si `impl_<T>.json` / `review_<T>.json`
  ya existen y validan, se marcan los flags al re-correr en vez de quedar en
  `false` para siempre (antes `approve merge` pedía docs → tests eternamente
  aunque Gates 1/2 estuvieran en verde).

- **Preview de test cases en código (`src/commands/approve.js`):**
  `approve tests` lista auto/manual completa y pide confirmación ANTES de
  crear nada en Jira (en `--no-wait` solo la anuncia). El checkpoint que era
  solo texto de receta ahora es prompt del CLI.

- **Exención de matriz vacía (`src/gates/checkpoint.js`, `approve.js`):**
  ticket no-código (documentación o similar) con matriz sin tests continúa
  solo con exención humana explícita + motivo obligatorio en el historial.
  Sin humano (`--no-wait`) no hay exención.

- **Bookkeeping con artefactos del ticket (`src/commands/approve.js`):**
  el commit post-merge en main incluye, además de `feature_list.json`,
  `history.md` y `CHECKPOINTS.md`, los artefactos del ticket que existan
  (`impl`, `qa_matrix` md+json, `review`, `discovery` md+json, `arch_diff`,
  `context`, `proposals`) para análisis posterior. Solo los de ese ticket.

- **`sync [L]` empuja de verdad (`src/jira/diff.js`):** mapea estado local a
  slot real (`spec_ready→in_review`, `in_progress→in_progress`, `done→done`);
  donde no hay equivalente, comenta + avisa sin romper.

- **`scan` filtra por `harness:ready` (`src/commands/scan.js`):** solo
  incorpora hijos marcados listos; el resto se reporta como omitido.

- **`init` instala git hooks (`src/commands/init.js`):** `installGitHooks`
  (post-commit, post-merge) ahora sí se invoca; el schema conserva
  `graphify.chromadb_url/ollama_url` en vez de eliminarlos (`zod` los
  strippeaba en cada carga).

### Fixed

- **`fail` en re-validación crasheaba siempre (`src/commands/fail.js`):**
  la rama `validate-only` usaba `bugKey`, `runMachineChecks` y
  `finishManual` antes de su declaración (TDZ). Declaración leída del
  registro y helpers hoisted a `function`.
- **Semántica `fail`/`unblock` (`src/commands/fail.js`):** ticket bloqueado
  → solo añade contexto al registro, jamás valida en automático; sin
  actualización se pide `unblock` primero; desbloqueado + actualización →
  valida el fix y cierra los TCs pre-merge (el merge solo verifica).
- **Dedupe único creación = marcado (`src/jira/testCases.js`):** ambas usan
  `normalizeTCName`; antes normalizaban distinto y cada re-run duplicaba.
- **Rollback honesto (`src/deploy/index.js`, `commands/rollback.js`):**
  `rollbackAll` retorna resultados por target; el comando reporta fallos y
  sale `exit(1)` si algo falló o si no hubo nada que revertir. Antes siempre
  imprimía éxito.
- **Fallback Jira visible (`src/jira/transitions.js`):** sin transición
  configurada se anuncia en pantalla (antes era silencioso); el flujo sigue
  sin romperse y queda en historial. El cierre de TCs reporta el estado
  realmente aplicado por TC.
- **Gate 2 exige paths reales (`src/gates/checkpoint.js`):** lo declarado en
  `files_modified` debe existir en disco o el gate falla con la lista.
- **Checkout a `main` con bookkeeping sucio (`src/commands/approve.js`):**
  el propio run ensucia `progress/history.md` (appendHistory en fallbacks)
  después del scoped-commit y el checkout abortaba con "would be
  overwritten" aunque el squash ya quedó mergeado (caso PRYE9Q2-54).
  Ahora hace stash pre-checkout + pop tras el pull (path GitHub y fallback
  local); si el pop choca, mensaje accionable sin abortar el flujo.
- **`start` con cambios sin mergear (`src/commands/start.js`):** era el
  único comando con checkout crudo y fallaba con "guarda o commitea" ante
  cualquier dirty tree de otro ticket. Ahora usa `checkoutTicketBranch`
  (stash automático + restauración al volver, igual que
  approve/fail/unblock/pause/resume/roast).
- **Merge self-healing de flags (`src/commands/approve.js`):** si
  `impl_<T>.json` / `review_<T>.json` existen y validan, `approve merge`
  marca `impl_done`/`review_done` en el acto en vez de exigir re-correr
  docs/tests a mano. Solo bloquea si el output falta o es inválido.
- **Squash con artefactos del ticket (`src/commands/approve.js`):**
  además de `files_modified` + specs + playwright, el squash incluye los
  artefactos harness del ticket que existan (discovery, qa_matrix, impl,
  review, arch_diff, context, proposals — solo ese ticket; se excluyen
  `current.md` e `history.md`, que van en bookkeeping).
- **Lectores que no revientan (`featureList.js`, `progress.js`):**
  `readList`/`readOutput` ante JSON corrupto (marcadores de merge, escritura
  a medias) hacen backup y lanzan error accionable con ruta y remedio, en
  vez de `SyntaxError` crudo. Tests en `tests/state/featureList.test.js`.
- **Pops que nombran sus marcadores (`branches.js`, `recover.js`,
  `approve.js`):** nuevo `findConflictMarkers(cwd)`; todo `stash pop`
  fallido lista los archivos con `<<<<<<<` en vez de dejarlos en silencio
  para que el siguiente comando explote. `approve merge` omite el
  bookkeeping si el pop falló (no fosiliza marcadores en main).
- **`recover` sin huecos (`src/git/recover.js`):** no entra si ya hay un
  merge a medias; distingue fast-forward de fallo; respaldo entre stages
  (`:2:`/`:3:`) para alta/baja; avisa si el push falla; unión por líneas
  solo-docs con aviso cuando `architecture.md` choca en la misma sección.
- **`transitions` nunca revienta (`src/jira/transitions.js`):** ni el
  comentario de fallback puede tumbar el flujo (red caída → aviso +
  historial local).
- **Merge protegido ante commits manuales (`src/commands/approve.js`):**
  antes del squash lista los archivos del PR fuera del scope del ticket
  (el squash mete TODA la branch, incluidos commits hechos a mano) y pide
  confirmación explícita (default no). Si el squash choca con main, da los
  pasos exactos de resolución (merge origin/main, qué conservar por archivo,
  push y re-correr — el re-run retoma el PR abierto).
  Con árbol sucio hace stash automático y lo restaura al final (éxito o
  aborto); jamás exige árbol limpio ni deja el repo a medias. Reglas por
  tipo: archivos del ticket (specs, progress, playwright, current,
  test-results) manda la branch; scaffolding generado manda main;
  `docs/architecture.md` se une por secciones `##` (si ambos tocaron la
  misma sección distinto, unión por líneas solo-docs con aviso en voz alta
  para revisión en el PR).
- **Prevención de conflictos (`start.js`, `approve.js`, `branches.js`):**
  `start` hace fetch y crea la branch desde `origin/<base>` fresco (antes
  nacía de un main local desactualizado = PR condenado a chocar);
  `checkoutTicketBranch` acepta `fromRef` opcional con fallback a base.
  `approve merge` mide atraso vs `origin/main` tras pasar gates y ofrece
  traerlo con recover automático antes del squash (default sí); si lo
  rechazas, el fallo trae pasos. Tests de fromRef en `branches.test.js`.
- **Fusión con decisión por entrada (`recover.js`):** si la branch sabe algo
  más nuevo de OTRO ticket (por `last_synced`, o hay un bloqueo de por
  medio), no se revierte en silencio: se pregunta por entrada (default
  main). Si `main` tocó archivos propios del ticket o scaffolding
  customizado tras el corte, se muestra el diff y se elige lado (defaults:
  branch para lo propio, main para scaffolding). Sin TTY aplican defaults
  avisando. Tests en `recover.test.js`.
- **`doctor` dual in_progress (`doctor.js`):** detecta >1 en progreso y lo
  cruza con Jira vivo (`status_map` de tu config) para proponer el real;
  con `--fix` en terminal resuelve guiado (los demás vuelven al estado que
  dice Jira). Sin Jira/TTY solo diagnostica.
- **Hook pre-commit (`graphify/hooks.js`):** `init` instala pre-commit que
  corre `harness doctor` y bloquea commits con estado corrupto o dual
  in_progress (bypass consciente: `--no-verify`). No pisa un pre-commit
  existente.
- **Nuevo comando `harness doctor [ticket] [--fix]` (`src/git/doctor.js`,
  `src/commands/doctor.js`, `tests/state/doctor.test.js`):** diagnostica
  estado corrupto (JSON ilegible, marcadores de conflicto en feature_list,
  history, checkpoints, current y progress/*.json). Sin `--fix` no escribe
  nada; con `--fix` reconstruye lo reparable fusionando el stash
  harness-auto-stash contra HEAD (mismas reglas de `recover`) con backup
  previo, y verifica al final que el proyecto se lee limpio.
- **Nuevo comando `harness recover [ticket]` (`src/git/recover.js`,
  `src/commands/recover.js`, `tests/git/recover.test.js`):** fusiona
  `origin/main` a la branch del ticket y auto-resuelve solo conflictos de
  estado (`feature_list.json` por ticket en curso/main, `history.md` por
  unión, `CHECKPOINTS.md` por fecha mayor), commitea el merge y pushea.
  Código en conflicto queda para el humano con pasos exactos (aborta el
  merge antes, no deja el repo a medias). Con árbol sucio hace stash
  automático y lo restaura al final.
- **Falsos positivos de impacto arquitectónico (`src/architecture/detector.js`,
  prompt discovery):** el escaneo por regex sobre todo el markdown disparaba
  el loop del arquitecto con menciones operacionales ("new service" en un
  runbook de backup). Ahora cada match se evalúa por línea y se descarta si
  es contexto operacional (backup/restore/runbook/deploy/monitoreo/cuentas/
  certificados); el agente discovery tampoco debe marcarlos como
  `arch_impact`. Función pura `detectSignals` con 5 tests
  (`tests/architecture/detector.test.js`).

## 1.37.0 — Automatización de test cases manuales en QA Matrix

### Added

- **Guía de automatización para QA Agent** (`specs/v1/prompts/qa_automation_guide.md`):
  Árbol de decisión obligatorio (5 preguntas) para clasificar cada test case:
  tests destructivos → siempre `automated`; side-effects observables (BD, API, archivos, logs) → `automated` + `check`; UI/UX subjetivo → `manual` justificado.
  Reglas de oro para `check`: valores concretos del discovery (puertos, rutas, queries), exit code determinista, nada de placeholders.
  Lista de tests que DEBEN quedar manuales (UX, exploratorio, hardware, aprobación humana).

- **Script analizador de QA Matrix** (`scripts/analyze-qa-matrix.js`):
  Escanea `progress/qa_matrix_*.json` y detecta:
  - Tests `automated` sin `check` (no se validan en Gate 2)
  - Tests `manual` automatizables con patrón detectado + `check` sugerido
  - Tests `manual` justificados correctamente
  - Tests ambiguos para revisión humana
  - Tasa de automatización potencial
  Uso: `node scripts/analyze-qa-matrix.js progress/qa_matrix_XXX.json` o `--all`.

- **Prompts actualizados en `src/scaffold/agentRoles.js`**:
  - **QA agent**: Árbol de decisión obligatorio, prioridad destructivo → automated, side-effect observable → automated, subjetivo → manual justificado.
  - **Spec Author**: Criterios EARS deben ser verificables por máquina (referencia a guía).
  - **Discovery**: Sección obligatoria con detalles concretos para `check` (endpoints API, queries BD, rutas archivos, health checks, comandos CLI).

### Fixed

- Analizador no marcaba como "truly manual" tests que contenían "humano" en contexto de automatización (ej. "valida persona programáticamente"). Ajustado patrón con word boundaries.

## 1.36.0 — checkout sin commitear, commit scoped, bump + bookkeeping atómicos

### Fixed

- **Cambio de branch sin commitear bookkeeping.** `checkoutTicketBranch`
  (en `src/git/branches.js`) detecta árbol sucio antes del checkout, hace
  `git stash push -u` con marcador `harness-auto-stash: dirty on <branch>
  before checkout`, cambia de branch, y `restoreStashOnReturnForBranch`
  restaura el stash al volver a la branch origen. Cableado en `resume`,
  `approve`, `fail`, `unblock`. El usuario ya no ve "Your local changes
  would be overwritten" tras un `approve merge` que dejó `package.json`,
  `feature_list.json`, `CHECKPOINTS.md`, `history.md` sin commitear.
  Tests puros: `stashDirtyTree`, `restoreStashOnReturn`, `checkoutTicketBranch`,
  `restoreStashOnReturnForBranch` (16 tests en `tests/git/branches.test.js`).

- **Auto-commit SCOPED al ticket (no contamina el squash).** `approve merge`
  ahora lee `progress/impl_<T>.json → files_modified` + `specs/<T>/*` +
  `progress/playwright_<T>/*` para construir la lista de paths a commitear.
  Filtra `node_modules/`, `.env*`, `index-queue.json`. Archivos sucios fuera
  del scope se reportan como warning (no se commitean; el humano decide).
  Antes el squash de PRYE9Q2-53 metió specs de 54/55 y node_modules.
  Lógica pura en `src/commands/mergeScope.js` (testeable sin git).
  Tests: `EXCLUDED_RE`, `listFilesRecursive`, `computeScopedPaths`,
  `partitionDirty` (15 tests en `tests/commands/mergeScope.test.js`).

- **Bump de versión y bookkeeping commiteados atómicamente.** `approve merge`
  ahora: (1) commitea el trabajo scoped → `feat(<T>): <summary>`. (2) Bumpea
  `package.json` y commitea `chore(<T>): bump vX.Y.Z`. (3) Crea el tag contra
  ese commit (que ya incluye el bump). (4) Commitea bookkeeping
  `feature_list.json` + `progress/history.md` + `CHECKPOINTS.md` como
  `chore(<T>): mark done - sync feature_list and history`. main queda limpio;
  el siguiente `harness <cmd>` no explota con "Your local changes would be
  overwritten".

- **Pull post-merge con manejo de conflictos.** `git pull origin main` tras
  el merge: si falla, hace `merge --abort` (por si quedó en estado
  conflicted), `stash`, `pull`, `pop`. Si el pop tiene conflicto (bump local
  pisa versión remota), muestra mensaje accionable con pasos exactos para
  resolver. No aborta el flujo — el feature ya está mergeado.

### Added

- Tests unitarios Jest para `src/git/branches.js` (16 tests) y
  `src/commands/mergeScope.js` (15 tests). Primera suite Jest real del
  proyecto (antes solo `integration_v1.js`).

## 1.35.4 — la máquina marca los automáticos que verifica

### Fixed

- **Verde en disco, In Progress eterno en Jira.** `approve tests` crea los
  TCs ANTES de validar (mismo run, mismo código) y marca a Done con
  evidencia cada automático verificado — aunque otros fallen (granular por
  test: Playwright por título, checks por nombre, verde total cubre el
  resto). `fail` automático marca su TC tras reviewer aprobado. Solo
  automáticos: los manuales los marca el humano. Pass con fallback Done,
  siempre con comentario o no se marca. Sin comandos, flags ni deps nuevas.

## 1.35.3 — Playwright en Windows: shell + causa real visible

### Fixed

- **Gate en rojo por el harness, no por el código.** `spawn('npx', …)`
  sin `shell:true` es ENOENT siempre en Windows (verificado empíricamente:
  mismo comando falla sin shell y pasa con shell). Ahora con `shell:true`
  como `src/qa/shell.js`, testDir entrecomillado (nuevo
  `buildPlaywrightArgs` puro + tests) y `show-report` igual. Además la
  causa real (`pw.error`, ej. npx ausente) llega a los errores de
  `approve tests` y `unblock` en vez del genérico "1 test(s) fallaron"
  (`fail` ya la propagaba). Nuevo `parsePlaywrightOutput` exportado +
  tests del parse honesto.

## 1.35.2 — `fail` con modo de entrada único: fin de bugs duplicados

### Fixed

- **Re-runs sobre cierres creaban bugs y re-bloqueaban.** Nuevo
  `decideFailEntry` puro (registro × estado del TC → fresh, regresión,
  continue-open, validate-only) centraliza la decisión antes dispersa en
  tres puntos. En `validate-only` no nace ningún Bug ni se toca el
  bloqueo: solo se valida. La reutilización empieza por el bug bloqueante
  activo del padre (caso 223 ignorado → 224 espurio). Sin fases, flags ni
  comandos nuevos.

## 1.35.1 — `fail` valida sin movimiento; registros heredados no abortan

### Fixed

- **Trampa del baseline.** Fase 2 exigía movimiento en el repo antes de
  leer Jira o validar máquina: con el fix anterior a la foto, cada re-run
  pedía implementar eternamente. Ahora la falta de movimiento nunca
  bloquea — deciden máquina + Jira (nuevo `decidePhase2Outcome` puro +
  tests). Fase 1 persiste la foto y continúa a validación en el mismo run.
- **Registros heredados sin baseline abortaban exigiendo draft.** Ahora
  reutilizan su evidencia y entran a validación; `finishManual` cierra
  validado con el TC ya en Done en vez de mandar a re-ejecutar.

## 1.35.0 — sesión completa: recetas, prompts alineados y help por audiencia

### Added

- **Comandos de sesión** (misma vía que `harness-fail`, salen por
  `regenerate-agents` a `.opencode/commands/` y `.claude/commands/`):
  `/harness-start` (discovery hasta specs revisadas, con decisión
  arquitectural, coordinación, tickets tildados y preguntas abiertas),
  `/harness-docs` (matriz completa con checks visibles, aprobación y rama
  implementer), `/harness-tests` (máquina primero, TCs y huérfanos con
  visto, revisión del Bug de máquina y cierre del ciclo core),
  `/harness-run` (meta-loop sin HITL propio) y `/harness-core-template`
  (llenado por agente, validación y aprobación humana). Recetas fieles al
  CLI (draft en fail, Bug ya escrito tras retries). Sin comandos, flags ni
  dependencias nuevas del CLI.

### Fixed

- **Prompts alineados a flujos (loops hasta ronda limpia).**
  `spec_author` refinador de specs generados (permiso bash coherente);
  `leader` con secuencia de recetas y checkpoints humanos; `reviewer` con
  modo bugfix y permiso de escritura coherente; `implementer` alineado al
  retry loop; `programador` con alcance de comandos del fix y remisión a
  `/harness-core-template`; `qa` sin modo fijo, checks con valores
  concretos y campo n8n coherente con el esquema; veto de secretos en
  programador y discovery; esquema de `tickets_to_create` y formato de
  `proposals` anunciados donde se piden; roast en handoffs de approve y
  fail; referencia muerta `spec_*.json` en `status` corregida.
- **Help por audiencia.** `--help` anuncia los 6 `/harness-*` y oculta el
  motor (`start`, `approve`, `run`, `fail`, `promote`, `core-template`,
  operativos con su propio help); descripciones de cobertura completa y
  concisa; help propio con convenciones (draft, selección, retoma,
  categorías).
- **Seguridad.** `sanitizeTicketDef`: padre forzado al ticket en curso y
  labels filtrados al espacio `harness:`; lista completa de checks antes
  del sí; esquemas huérfanos (`ProposalsSchema`, `ArchDiffSchema`)
  eliminados.

## 1.34.0 — ciclo core cerrado: disparo desde tests y prompt sin línea stale

### Fixed

- **El `.core.md` quedaba huérfano.** `/harness-tests` cierra con pregunta
  única por ticket ("¿esto merece el core global?"); con su sí la sesión
  invoca `/harness-core-template`, con su no queda registrado. El prompt
  del programador remitía al humano a ejecutar `promote` (línea stale que
  contradecía el motor oculto): ahora reporta la ruta y se detiene; la
  sesión promueve con su aprobación. Redacción sin dudas en help general,
  receta core y `core-template --help` (quién ejecuta cada paso). Sin
  comandos, flags ni dependencias nuevas del CLI.

## 1.33.0 — help por audiencia: sesión anunciada, motor oculto

### Fixed

- **El help ofrecía el motor junto a la vía sana.** `--help` ya no lista
  `start`, `approve`, `run`, `fail`, `promote` ni `core-template` (siguen
  operativos: la sesión los invoca y cada uno conserva su `harness <cmd>
  --help`); en su lugar anuncia los 6 `/harness-*` con uso y criterio de
  invocación. Descripciones corregidas a cobertura completa y concisa
  (`init`, `list`, `approve`, `unblock`, `scan`, `promote`,
  `core-template`, `regenerate-agents`) y help propio por comando con las
  convenciones que la línea no cubre (draft de `fail`, selección de
  `approve`, retoma de `start`, categorías del core). Sin comandos, flags
  ni dependencias nuevas.

## 1.32.0 — `/harness-core-template`: promoción al core con criterio

### Added

- **Comando de sesión `/harness-core-template`** (misma vía que
  `harness-fail`): `core-template` genera la plantilla, el llenado se
  delega a ayudante visible (contenido real por sección, nada de relleno),
  `promote` valida por ejecución (secciones faltantes o vacías devuelven el
  error exacto) y solo el humano aprueba el contenido (aprobar, editar o
  cancelar) antes de versionar e indexar. El prompt A/E/X del CLI muere sin
  TTY; la sesión lo presenta. Sin comandos, flags ni deps nuevas del CLI.

## 1.31.0 — `/harness-run`: pipeline continuo en sesión

### Added

- **Comando de sesión `/harness-run`** (misma vía que `harness-fail`):
  meta-loop sin HITL propio — encadena `/harness-start` → `/harness-docs`
  → `/harness-tests` → `approve merge` en orden, una etapa a la vez, con
  los checkpoints humanos de cada receta intactos. Si un artefacto cambia,
  las etapas siguientes re-validan; si se interrumpe, retoma desde la
  primera etapa no cerrada. Sin comandos, flags ni deps nuevas del CLI.

## 1.30.0 — `/harness-docs` + `/harness-tests`: gates que caminan solos

### Added

- **Comando de sesión `/harness-docs`** (misma vía que `harness-fail`):
  loop correr → delegar QA visible → re-correr → checkpoint humano aprobar
  matriz (COMPLETA, con la lista de `check`s que Gate 2 ejecutará — corrige
  el preview truncado) → delegar programador visible → re-correr. La matriz
  exacta aprobada queda registrada: si cambia, se re-pide (corrige el
  re-run sin re-confirmar). Sin comandos, flags ni deps nuevas del CLI.
- **Comando de sesión `/harness-tests`**: el CLI corre máquina primero
  (Playwright/test_command/matrix checks); en rojo delega con errores
  reales. Checkpoints humanos: test cases antes de crear en Jira (descartar
  inventos), tests huérfanos (aceptar o devolver), y parada ANTES del Bug
  auto al agotar retries (el humano aprueba el texto o pide intento
  dirigido). Cierra delegando reviewer visible y sigue a `approve merge`.
  Sin comandos, flags ni dependencias nuevas del CLI.

## 1.29.0 — `/harness-start`: discovery que camina solo hasta spec review

### Added

- **Comando de sesión `/harness-start`** (nuevo `buildHarnessStartCommand`,
  sale por `harness regenerate-agents` y en `init` a `.opencode/commands/` y
  `.claude/commands/` con el mismo contenido): la receta del loop completo —
  correr start, delegar discovery/arquitecto a ayudante visible, re-correr,
  validar ejecutando (specs verificados en disco), parar solo en checkpoints
  humanos. Cubre los huecos auditados: spec review obligatoria antes de docs
  (el gate solo exigía existencia), tildado humano de tickets nuevos del
  discovery, preguntas abiertas a mitad de flujo (nunca inventar respuesta),
  decisión arch A/R/X con validación post-commit, y elección de hijo/bloqueos
  en coordinación. Re-invocable sin perder nada (estado + archivos son el
  token). Sin comandos, flags ni dependencias nuevas del CLI.

## 1.28.1 — tests de espera deterministas en cualquier terminal

### Fixed

- **La suite se trababa en PowerShell interactiva.** Los tests "modo
  no-TTY" asumían entorno sin terminal; con TTY real tomaban la rama de
  loops y colgaban el run. Cada test ahora fuerza el modo que prueba
  (`isTTY` true/false explícito). Solo tests, cero cambio en el CLI.

## 1.28.0 — `/harness-fail`: el loop que camina solo + prompts que delegan

### Added

- **Comando de sesión `/harness-fail`** (nuevo `src/scaffold/sessionCommands.js`,
  sale por `harness regenerate-agents` y en `init` a `.opencode/commands/` y
  `.claude/commands/` con el mismo contenido): la receta del loop completo —
  correr fail, delegar el fix a ayudante visible, re-correr, validar
  ejecutando, parar solo en checkpoints humanos (Pass manual, approve).
  Re-invocable sin perder nada (el registro es el token).
- **Prompts que delegan en vez de reportar.** `programador.md`: sección de
  delegación fail (implementar ejecutando DDL/comandos y re-corriendo el
  query; lo escrito no cuenta). Handoff Bugfix de `fail`: criterios de listo
  por ejecución. Sin comandos, flags ni dependencias nuevas del CLI.

## 1.27.0 — decisión automática: TTY o worker, cero config

### Fixed

- **El protocolo rápido exigía marcadores que nadie debe configurar.**
  Corrección sobre 1.24/1.26: la decisión es automática y sin marcadores —
  si se spawneó un worker headless, los waits acotados tienen sentido; si no
  lo hay y no hay TTY, retener es morir por timeout del runner y se sale
  rápido con el siguiente paso; con TTY se espera (el humano sostiene el
  proceso). `fail` decide por el resultado del spawn (no por env), los 6
  puntos de `start`/`approve`/`run` propagan `workerSpawned`, y las
  recursiones infinitas por marcador desaparecen (bajo tool-kill nunca
  sobreviven; en TTY siguen los loops con humano). Funciona en la misma
  terminal opencode sin configurar nada. Sin comandos, flags ni deps nuevas.

## 1.26.0 — protocolo rápido: el CLI nunca retiene en agent-led no-TTY

### Fixed

- **La herramienta que ejecuta al CLI mata procesos largos.** Corriendo
  `harness` bajo opencode/claude, cualquier wait interno muere con el tool
  call — ningún loop sobrevive ahí. Ahora, en agent-led no-TTY, el CLI jamás
  retiene: `fail` trabaja por fases rápidas (fase 1 registra + persiste
  fingerprint base en el `.md` y sale; fase 2 valida contra ese base sin
  pedir nada — sin draft, con evidencia del registro, y el Pass ya es señal
  esperada, no regresión), y `waitForAgentFilesLoop`/`run` devuelven false
  inmediato con el siguiente paso en vez de colgar o caer a un prompt que
  revienta sin TTY (eso también se corrige en CI). TTY y headless con runner
  conservan sus esperas. El registro es el token de reanudación: matar el
  proceso entre fases no pierde nada. Sin comandos, flags ni deps nuevas.

## 1.25.0 — la espera muestra si el programador se mueve

### Fixed

- **N archivos sin commit no prueban trabajo en vivo.** El heartbeat de
  `fail` solo decía "esperando cambios", indistinguible entre programador
  trabajando y repo abandonado. Ahora reporta evolución por beat (archivos
  tocados + hace cuántos segundos fue el último cambio) y avisa a los 5 min
  sin movimiento (`¿sigue corriendo el programador?`). El base se toma
  post-handoff (la suciedad previa es línea base, nunca dispara) y el
  movimiento real es lo único que avanza (nuevo `nextRepoBeat` puro +
  tests). Sin comandos, flags ni dependencias nuevas.

## 1.24.0 — las esperas no cortan con agente en curso

### Fixed

- **El CLI cortaba la sesión antes de que el programador actuara.** En
  no-TTY (Bash de opencode/claude) cada espera moría al primer budget con
  "re-corre", y `waitForAgentFilesLoop` caía a un prompt imposible sin TTY.
  Ahora, en modo agent-led (`HARNESS_NO_SPAWN=1`, hijo propio o sesión
  detectada — nuevo `isAgentLed` puro + tests), todas las esperas repiten
  ciclos con heartbeat en vez de soltar el flujo o preguntar: aplica al loop
  compartido (`start`/`approve`), a las 3 esperas de `fail` (fix, evidencia
  Jira, veredicto) y al orquestador `run`. Sin agente conduciendo, todo
  sigue acotado como antes. Sin comandos, flags ni dependencias nuevas.

## 1.23.0 — no spawnear si ya hay agente presente

### Fixed

- **El CLI spawneaba aunque corrieras dentro de una sesión de agente.**
  Si ejecutas `harness` desde el Bash de Claude, ahora lo detecta por
  `CLAUDECODE=1` (marcador oficial: Claude lo pone en todo subproceso suyo
  justo para este caso) y no spawnea — el agente presente trabaja y el CLI
  solo espera sus archivos (nuevo `detectAgentSession` puro + tests).
  `HARNESS_AGENT_RUN=1` sigue cubriendo hijos propios y se suma opt-out
  explícito `HARNESS_NO_SPAWN=1` (la vía para modo opencode-led: opencode
  no publica marcador propio y no se inventa ninguno). Sin comandos, flags
  ni dependencias nuevas.

## 1.22.0 — el CLI lanza agentes (opencode/claude), humano solo en checkpoints

### Added

- **Backend ejecutor de agentes (`src/agents/runner.js`, nuevo, testeado).**
  Con `agents.runner` en `harness.config.json` (`opencode` | `claude`, default
  `''` = conducta de siempre), el CLI LANZA el agente como subproceso
  no-interactivo con la tarea del handoff (`opencode run` / `claude -p`,
  argv verificados contra `--help` real, spawn sin shell) y espera sus
  archivos con el budget del comando. Cableado en los 9 puntos donde ya se
  esperaba trabajo de agente: `start` (discovery), `approve docs` (QA,
  programador), `approve tests` (reviewer), `fail` (fix + reviewer + re-fix)
  y `run` (orquesta sus etapas). Sin runner configurado todo sigue idéntico.
- **Reglas duras:** `--no-wait` nunca spawnea (solo prepara y sale);
  anti-recursión por `HARNESS_AGENT_RUN=1` (un harness dentro de una sesión
  de agente espera como antes); runner inválido/ausente o handoff vacío =
  aviso + espera externa, nunca adivinar; en re-runs con nada faltante ni
  siquiera spawnea (`expectFiles`). Sin comandos, flags ni dependencias
  nuevas. Ambos runners verificados desde el inicio con el mismo contrato.

## 1.21.0 — `fail` espera el fix antes de soltar al humano

### Fixed

- **`fail` pedía validación humana sobre un fix que no existía.** El modo
  manual salía tras el handoff sin esperar al programador: el humano recibía
  "re-ejecuta el TC" cuando nada se había corregido, y lo ejecutable
  (Playwright/`test_command`/matrix checks) nunca corría. Ahora AMBOS modos
  esperan el fix en el repo (fingerprint git, mismo patrón que los re-fix) y
  corren la verificación máquina de inmediato: el manual sale solo con el
  fix en verde (o en rojo reportado para iterar con re-run, que reutiliza el
  bug); el automático sigue a la espera del Pass en Jira + reviewer como
  antes. Nadie valida sobre nada — ni la máquina ni el humano.

## 1.20.0 — `fail` solo espera en TCs automáticos

### Fixed

- **`fail` se quedaba esperando el fix aunque nadie lo había implementado.**
  Tras el handoff entraba siempre en espera Jira (bug Done o TC en Pass),
  también para TCs manuales que solo un humano puede re-ejecutar en Jira —
  el proceso quemaba ciclos en heartbeats sin que ningún programador hubiera
  corrido. Ahora los manuales registran (Bug + registro + bloqueo + handoff)
  y salen con los siguientes pasos; solo los automáticos esperan evidencia
  y validan (máquina + reviewer) en proceso. Jira manda (labels
  `harness:tc-automated`/`harness:tc-manual`), la matriz del padre es
  fallback por nombre, un manual con `check` espera como automático, y ante
  duda se espera con aviso (nuevos `findMatrixTestForTC`/`shouldWaitForFix`
  puros + tests).

## 1.19.0 — checks ejecutables por test de la matriz

### Added

- **Campo `check` por test en la QA matrix.** Cada item de
  `automated_tests` / `manual_tests` acepta `check: string` (default `''`,
  sin `check` todo sigue igual). Un manual con `check` se vuelve
  auto-verificable. La QA lo define en el JSON; el programador lo hace
  pasar; el CLI lo ejecuta (`src/qa/matrixChecks.js`, nuevo, testeado).
- **Gate 2 ejecuta los matrix checks.** Entran al retry loop con la misma
  fusión que Playwright/`test_command` (exit ≠ 0 = fail con nombre del
  test, cada comando se imprime antes de correr). El loop ahora también se
  activa si solo hay `test_command` o matrix checks (antes se omitía sin
  Playwright/n8n).
- **El loop de `fail` verifica la matriz del padre.** `runMachineChecks`
  corre los checks de `qa_matrix_<padre>.json` junto a Playwright y
  `test_command` antes de molestar al reviewer.
- **Prompt QA documenta `check`** con ejemplos (`node -e`, `curl`,
  `docker exec ... psql -tAc`), y el handoff al programador aclara que los
  checks los ejecuta el CLI en verde real (el exit code decide, no su JSON).

## 1.18.0 — resultado real sobre cada cambio (mitigación, no aviso)

### Fixed

- **Gate 2 materializa el harness.** Si la matriz trae automatizados y no hay
  cómo correrlos (ni `progress/playwright_<ID>/` ni `qa.test_command`),
  `approve tests` genera el scaffold (`matrix.spec.ts` con TODOs que fallan en
  rojo honesto) en vez de exigir escribirlo a mano o bloquear. Nunca pisa un
  dir existente. Nuevo `src/qa/scaffold.js` testeado.
- **Gate 2 corre `qa.test_command`.** El comando del proyecto entra al retry
  loop como cualquier harness (antes solo existía para `fail`).
- **Cruce impl↔matrix.** Los `tests_run` declarados que no existen en la
  matriz se advierten como posible invento (aviso visible, no bloqueo).
- **Propiedad asignada.** El handoff del programador exige implementar los
  cuerpos del scaffold: nadie es dueño antes, ahora sí.

## 1.17.0 — Jira manda: links reales antes de crear

### Fixed

- **Crear sin mirar Jira.** Antes de crear un Bug, `fail` lista los bugs
  abiertos linkeados HOY al TC (`findOpenBugsForTestCase`) y reutiliza el
  primero; solo sin ninguno mira el registro (Done/borrado ⇒ nuevo,
  abierto ⇒ reuso, red caída ⇒ abortar en vez de adivinar). Nuevo
  `filterOpenBugs` puro + tests. La cabecera del registro se sincroniza al bug
  vigente para no revivir huérfanos.

## 1.16.1 — `blockFeature` idempotente en blocked

### Fixed

- **Re-run de `fail` moría con bug distinto al registrado.** Si el feature ya
  estaba `blocked` por otro bug (duplicado histórico), `blockFeature` lanzaba
  transición inválida y el loop se detenía en el paso 6. Ahora re-apunta
  motivo+bug al loop activo, comenta "superado" en el bug viejo y continúa al
  handoff + espera. `shouldSkipBlock` sigue cubriendo el mismo-bug.

## 1.16.0 — auto-checkout unificado en todos los flujos

### Fixed

- **Inconsistencia: unos cambiaban de branch y otros se negaban.** Ahora
  todos hacen auto-checkout (`approve` docs/tests/merge, `fail`, `pause`,
  `roast`, más `start`/`resume`/`unblock` que ya lo hacían): con árbol limpio
  cambian solos, con árbol sucio salen fatal sin efectos. Se eliminó
  `requireTicketBranch` (negar era peor UX sin más seguridad).
- **Proyectos sin git ya no rompen.** `checkoutTicketBranch` retorna `norepo`
  y el flujo sigue (los asserts anteriores habrían salido con error).
- **Fallback local coherente.** Como `approve` ya te para en la branch del
  feature, el merge local vuelve a base antes de mergear (evita el noop).

## 1.15.0 — `approve <gate> [ticketId]` explícito

### Added

- **Ticket opcional en `approve`.** En vez de picker interactivo (inútil sin
  TTY para agentes): `approve docs PRYE9Q2-54` opera determinista sobre ese
  ticket; sin ID mantiene el más reciente pero **siempre anuncia** sobre cuál
  opera y avisa si hay rivales en el mismo estado. `run` propaga su ticket a
  cada subetapa.

## 1.14.0 — barrido transversal: mismos fixes en todos los flujos

### Fixed

- **Asserts de branch en docs/tests/fail/pause/roast** (nuevo
  `isTicketBranch`/`requireTicketBranch` en `src/git/branches.js`): ningún
  gate escribe estado/archivos desde la branch equivocada. `merge` ya lo
  tenía; `resume`/`unblock` hacen checkout.
- **`start` continuo + flags.** Tras discovery espera los archivos y sigue a
  post-discovery en el mismo run; incompleto (md sin json) espera el json;
  arch_diff faltante espera al arquitecto. `--timeout/--no-wait` como en
  `approve`.
- **Sin duplicados en reruns.** `tickets_to_create` y Dev Task arquitectural
  omiten summaries existentes (`filterNewTickets`, testeado).
- **Raíz centralizada en `bin`.** Hook `preAction` sube a la raíz con
  `harness.config.json` para todos los comandos menos `init`.

## 1.13.0 — validación máquina real en `fail`

### Fixed

- **El loop era solo criterio humano + agente.** Ahora cada ronda corre
  primero verificación máquina determinística (exit codes): Playwright del
  feature si existe + `harness.qa.test_command` si está configurado (nuevo
  campo, default vacío). Si falla, ni se molesta al reviewer: directo al
  programador con la salida real como findings. El reviewer queda como segunda
  capa. Nuevo `src/qa/shell.js` testeado (exit 0/1/127).

## 1.12.0 — `fail` valida el fix con reviewer (loop)

### Fixed

- **El programador no se auto-cierra el fix.** Tras la evidencia, `fail`
  pide revisión del fix al reviewer (`review_<padre>.json`, que además
  refresca lo que verá Gate 3); si rechaza, regresa al programador con los
  findings y espera cambios (fingerprint git). Máx 3 rondas, luego override
  manual. Solo `approved: true` cierra (`reviewBugfixVerdict` testeado).

## 1.11.4 — re-run de `fail` idempotente de punta a punta

### Fixed

- **Re-correr `fail` moría en el paso 6.** Si el feature ya estaba `blocked`
  por el mismo bug, `blockFeature` lanzaba transición inválida y salía 1 sin
  llegar al handoff/wait. Ahora `shouldSkipBlock()` lo detecta y continúa.

## 1.11.3 — crash TDZ en `fail` no-TTY

### Fixed

- **`fail` sin TTY reventaba siempre.** `fail.js` usaba `tcId` antes de su
  `let` (TDZ, `ReferenceError`, cero efectos). Ahora usa el parámetro vía
  `requireTestCaseId()` (puro y testeado). Gracias al reporte con stack
  exacto — `node --check` no detecta esta clase.

## 1.11.2 — mensajes de funcionalidad en `fail`

### Fixed

- La espera hablaba de "evidencia del fix" (confuso); ahora habla de
  funcionalidad: espera a que el TC vuelva a Pass (o se cierre el bug).

## 1.11.1 — mensaje de orden en `fail`

### Fixed

- Aclarado en salida que el handoff al programador ya quedó listo y lo que
  sigue es esperar su evidencia en Jira (el orden se malinterpretaba).

## 1.11.0 — `fail` sin duplicados + espera el fix

### Fixed

- **Duplicar Bugs ya no es posible.** `resolveBugReuse`: con registro previo
  cuyo bug sigue abierto se reutiliza siempre (se eliminó la opción [N];
  antes un N manual duplicó PRYE9Q2-220/221). Solo con bug Done se crea otro.
- **`fail` llega hasta el programador.** Tras el handoff espera evidencia de
  fix en Jira (bug Done o TC en Pass) con heartbeat cada 60s; por ciclos de
  30 min pregunta seguir/salir (en no-TTY sale con mensaje de re-ejecución,
  que reutiliza el bug). Al verificarse indica `unblock → approve merge`.

## 1.10.2 — reporte honesto sin estado Fail

### Fixed

- **`fail` mentía con workflows sin Fail.** Si tu Jira solo tiene In
  Progress/Done, el paso 3 imprimía "✓ marcado" sin cambiar nada.
  `updateTestCaseStatus` ahora retorna `{transitioned, commented}` y `fail`
  reporta `○ ... el fallo queda en Bug + comentario + registro`. El merge gate
  ya funciona con tu workflow (Done = pass, resto = pendiente).

## 1.10.1 — `fail` idempotente + padre verificado

### Fixed

- **Re-correr `fail` duplicaba Bugs.** Ahora detecta `progress/fail_<TC>.md`
  existente y reutiliza su bug (pregunta R/N en interactivo, auto en no-TTY);
  solo agrega línea de re-registro. Sin esto, tu caso PRYE9Q2-187 habría
  creado un segundo Bug huérfano de PRYE9Q2-220.
- **Padre por fallback podía ser otro ticket.** Si el TC no está en
  `test_cases` de nadie, pide confirmación del padre asumido (aborta en
  no-TTY) en vez de bloquear al equivocado.

## 1.10.0 — `fail` sin flags + agnóstico a status + `unblock` completo

### Fixed

- **Sin proliferación de flags.** `harness fail` no-interactivo por convención
  de archivo: el agente escribe `progress/fail_<TC>.draft.json`
  (`{reason*, actual?, environment?, proceed?}`) y corre `harness fail <TC>`
  pelado; el draft se consume y borra. Interactivo sigue con prompts.
- **Agnóstico al status del TC.** La fuente de verdad del fallo es Bug +
  `fail_<TC>.md` + bloqueo, nunca el status Jira (hay workflows sin Fail).
  Transición a Fail best-effort; en no-TTY, regresión requiere
  `"proceed": true`.
- **`paused → blocked` en la máquina.** Un TC puede fallar con el feature
  estacionado; el `fail` ya no muere ahí.
- **`unblock` con checkout + tolerante a `paused`.** Vuelve a la branch antes
  de operar y acepta `paused` (retoma y valida) además de `blocked`.

## 1.9.0 — `harness fail`: flujo de fallo manual

### Added

- **Nuevo comando `harness fail [testCaseId]`.** Flujo aparte (no dentro de
  `approve merge`) para TCs manuales en Fail: resuelve TC + padre (por arg,
  por `test_cases` locales o feature activo con picker), confirma si ya estaba
  en Pass, pide evidencia, marca Fail en Jira (best-effort), crea Bug
  `[harness:fail]` linkeado a TC y padre (`src/jira/bugs.js`, builder puro
  testeado), escribe `progress/fail_<TC>.md`, bloquea al estilo R10.4 y deja
  handoff al implementador. Cierre con el `unblock` existente → `approve
  merge`. `approve merge` ahora sugiere `harness fail` al declinar manuales.

## 1.8.1 — `resume` vuelve a la branch

### Fixed

- **`resume` no cambiaba de branch.** Retomaba el estado pero seguías parado
  donde estabas, contaminando otra branch. Ahora hace checkout a la branch del
  ticket (la crea desde base si falta, helper compartido
  `src/git/branches.js`) antes de transicionar; si el checkout es imposible
  sale en fatal quedando `paused` (reintentable).

## 1.8.0 — los gates no se pausan solos

### Fixed

- **La espera era muda y se rendía.** `waitForAgentFiles` no imprimía nada en
  30 min (parecía congelado) y al timeout salía. Ahora tiene heartbeat cada
  60s (qué falta y cuánto lleva) y `waitForAgentFilesLoop` pregunta
  seguir/salir al agotar presupuesto en vez de soltar el flujo solo.
- **`approve` llega hasta el siguiente comando.** docs espera matriz (+ loop)
  e impl (+ loop); tests espera review (+ loop). `--no-wait` conserva el modo
  anterior.
- **Re-run de `approve docs` sin re-confirmar.** Si Gate 1 ya se aprobó
  (in_progress + matriz), salta preview/confirm y continúa — re-correr para
  retomar ya no duplica la aprobación humana.

## 1.7.2 — `status` muestra todo

### Fixed

- **pending/blocked/done invisibles.** Sin feature activo, `status` solo decía
  "No active feature". Ahora muestra el desglose por estado y detalla cada
  bloqueado con su motivo. Verificado en fixture sin red.

## 1.7.1 — `status` sin ambigüedad

### Fixed

- **`status` presentaba un pausado como "el" activo.** Con varios `paused`
  (o `spec_ready`), mostraba el más reciente sin decir que había más. Ahora
  lista todos los candidatos, indica cuál se muestra y cómo elegir
  (`harness resume` / `approve docs` sobre el más reciente).

## 1.7.0 — cada comando llega hasta el siguiente

### Added

- **`approve` espera a su fase de agente por defecto.** `approve docs` ya no
  suelta tras encargar la QA: espera la matriz y sigue al approval en el mismo
  run; tras aprobar espera `impl_<ID>.json`. `approve tests` espera
  `review_<ID>.json` tras encargar al reviewer. Nuevo helper compartido
  `src/gates/agentWait.js` (también usado por `run`); flags `--timeout <min>`
  (default 30) y `--no-wait` (comportamiento anterior: solo preparar y salir).
  `run` pasa `--no-wait` a sus subetapas y sigue orquestando él.

## 1.6.3 — `start` completa y demuestra

### Fixed

- **"Complete" sin specs en disco.** `runPostDiscovery` ahora re-lee los 3
  archivos tras escribirlos y solo declara complete si están verificados, con
  rutas absolutas visibles; si no, fallo ruidoso `exit(1)`.
- **cwd en subdirectorio.** `resolveProjectRoot()` (nuevo en
  `config/loader.js`, testeado) sube hasta la raíz con `harness.config.json`;
  `start` opera ahí y lo anuncia. Sin cambios si ya estás en la raíz.

## 1.6.2 — `start` narra su diagnóstico

### Fixed

- **`start` divergía en silencio según cwd/estado.** Ahora imprime siempre:
  proyecto + cwd efectivos, estado local del ticket
  (`status/discovery_done` o "sin registro") y presencia de archivos de
  discovery (`md/json`), más la ruta tomada (resume post-discovery, aviso de
  discovery incompleto, o fresh). Un run en directorio equivocado o con estado
  inesperado queda evidente en la salida.

## 1.6.1 — pulido del generador

### Fixed

- EARS con etiqueta previa (`CRITERIOS: THE SYSTEM SHALL...`) quedaba pegada
  al criterio; ahora se limpia.
- DAs citadas de todo `docs/architecture.md` (ruido: 14 DAs); ahora solo
  ticket + discovery.

## 1.6.0 — `start` autogenera los specs

### Added

- **Generador determinístico de specs** (`src/specs/generator.js`, puro y
  testeado): `requirements.md` (EARS del ticket → R{n}.{m} vía patrones de
  `validator.js`, ahora exportados como `extractEARSLines`), `design.md`
  (archivos/funciones/DA-xxx solo del discovery), `tasks.md` (checklist por
  secciones, S/M por conteo). Cero inventos: sin dato va a `Open questions`.
- **`runPostDiscovery` invoca al generador** (`src/commands/start.js`):
  escribe `specs/<ID>/{requirements,design,tasks}.md` (sobrescribe) con fuente
  EARS = descripción Jira (ADF→texto, fallback discovery) y deja `current.md`
  apuntando a revisar + `harness approve docs`. El agente spec_author queda
  como refinamiento opcional; roles/prompts intactos.

## 1.5.0 — `harness run`: pipeline continuo

### Added

- **Nuevo comando `harness run <TICKET-ID> [--timeout <min>]`.** Atraviesa el
  flujo completo en una sola invocación: `start` → `approve docs` →
  `approve tests` → `approve merge`, ejecutando cada etapa como subproceso y
  esperando los archivos del agente (poll 10s, default 30 min por agente,
  mismo patrón que el retry loop). Reanuda donde quedó (todo es idempotente),
  conserva tus confirmaciones humanas en cada gate, aborta limpio si una etapa
  falla o el agente no responde, y corta-guardas a 12 etapas. No toca los
  comandos existentes.

## 1.4.10 — handoff a spec_author al completar discovery

### Fixed

- **`start` se detenía tras discovery sin continuar.** Al completar
  post-discovery solo imprimía pasos y no dejaba `progress/current.md` para
  `spec_author` (misma raíz que los handoffs 1.4.9). Ahora escribe las
  instrucciones del spec_author (inputs discovery/context/architecture,
  outputs `specs/<ID>/{requirements,design,tasks}.md`). Re-correr `start`
  sobre un ticket con discovery hecho también deja el handoff listo.

## 1.4.9 — handoff a agentes al aprobar gates

### Fixed

- **Gate aprobado detenía el flujo.** `approve docs` y `approve tests` solo
  imprimían "Next: ..." sin escribir `progress/current.md`, así que ningún
  agente sabía que le tocaba (programador tras docs, reviewer tras tests).
  Ahora cada gate deja sus instrucciones staged (mismo patrón que
  discovery/QA) apuntando al prompt del rol correspondiente.

## 1.4.8 — ciclo 5: último falso-Done + barrido cero

### Fixed

- **Fallback sin GitHub: merge noop.** Si estabas en la branch del feature, el
  merge local era noop exitoso → Done sin mergear. Ahora exige estar en la
  base (ej. `main`) y sale en `in_progress` si no.
- **TDZ por `git` duplicado.** La reestructuración dejó `const git` sombreado
  en el mismo bloque (rompía el pre-check); queda una sola declaración por
  función (verificado por barrido).

## 1.4.7 — ciclo 4: checkpoints + show-report

### Fixed

- **`updateCheckpoints` nunca actualizaba fechas.** El regex esperaba em-dash
  (`— | —`) inexistente en el formato real (`| Docs | cmd | fecha | autor |`);
  reemplazo verificado empíricamente fila por fila (solo la del gate cambia).
- **`show-report` fire-and-forget podía crashear.** `spawn` sin handler `error`
  ante `npx` ausente → agregado handler noop.

## 1.4.6 — ciclo 3: máquina de estados + n8n seguro + tags honestos

### Fixed

- **`blockFeature` burlaba la máquina de estados.** Escribía `blocked` desde
  cualquier estado (incluso `done`). Ahora valida `VALID_TRANSITIONS` (que a su
  vez admite `pending/spec_ready → blocked` para el rechazo arquitectural de
  `start`, único camino legítimo pre-`in_progress`).
- **Sin `package.json` ya no se inventa tag.** Antes creaba `v0.0.1` sin
  sentido; ahora omite bump+tag con mensaje claro.
- **`testWorkflow` apagaba workflows de producción.** Desactivaba siempre al
  final, incluso si estaba activo antes. Ahora lee `active` y solo restaura
  (desactiva) lo que él activó.
- **Silencio si no hay QA matrix.** `approve tests` decía "Test cases created"
  aunque no hubiera matriz; ahora advierte explícitamente.

## 1.4.5 — ciclo 2: compat Windows + robustez spawn/deploy

### Fixed

- **Spawn sin handler `error` crasheaba (ENOENT).** `gcloud`/`aws`/`az`/`sh`/
  `npx` inexistentes lanzaban excepción no manejada en vez de error claro.
  Agregado `proc.on('error')` en gcp/aws/azure/restricted/playwright.
- **`init --remote` con SSH truena en Windows.** `ls ~/.ssh/*.pub` es Unix-only
  → reemplazado por `fs.readdir(os.homedir()/.ssh)` filtrando `*.pub`.
- **Clone SSH duplicaba `.git`.** URLs ya terminadas en `.git` quedaban
  `.git.git`; el replace ahora es idempotente.
- **Campos de target sin validar.** `aws`/`azure`/`gcp`/`root`/`panel`/
  `restricted` pasaban `undefined` a los binarios/SSH con errores crípticos;
  ahora exigen sus campos (cluster/service, app_name/resource_group, service,
  host/user/path) con mensaje claro.
- **Historial con usuario `unknown` en Windows.** `process.env.USER` no existe
  en win32 → fallback a `USERNAME` en los 3 gates.

## 1.4.4 — auditoría completa contra documentación real

Scan de todos los flujos vs docs oficiales de cada herramienta/función
(simple-git, octokit, Jira Cloud v3, n8n Public API, node-ssh, chromadb).
Cada hallazgo verificado empíricamente o contra docs antes de arreglar.

### Fixed

- **n8n: errores HTTP tratados como éxito.** El helper `req()` hacía
  `.then(r => r.json())` sin chequear `r.ok` (key inválida, workflow
  inexistente → "éxito" falso). Ahora falla claro con status + detalle
  (`src/qa/n8n.js`).
- **n8n: `testWorkflow` evaluaba ejecuciones ajenas.** Activaba el workflow,
  dormía 4s fijos y leía la última ejecución — sin disparar nada, calificando
  ejecuciones viejas de otros. La API pública no tiene "ejecutar workflow":
  ahora toma baseline, hace poll 60s por una ejecución NUEVA y terminada, y si
  no aparece (manual/schedule) retorna `triggered: false` → `approve tests`
  advierte "validar manualmente" y NO lo cuenta como fallo.
- **retryLoop no esperaba al agente.** `waitForAgentFix` tenía
  `|| modified.length > 0`: con árbol sucio (casi siempre) retornaba al
  instante, quemando los 5 intentos en segundos → bloqueo + Bug espurios.
  Ahora compara fingerprint completo (modified/created/deleted/renamed/
  not_added) y solo avanza ante cambio real.
- **Link Bug→Story nunca se creaba.** `addIssueLink(..., 'relates to')` usa la
  descripción, no el nombre (`Relates`) → 404 silencioso (best-effort).
  `resolveLinkTypeName()` ahora matchea nombre + `outward` + `inward`
  (campos confirmados en docs de Atlassian), insensible a mayúsculas.
- **Graphify indexaba 0 archivos.** `git.log(['--name-only'])` nunca puebla
  `commit.diff` en simple-git 3.x (verificado empíricamente en 3 variantes) —
  el loop `diff?.files ?? []` siempre vacío, en silencio. Ahora parsea
  `git raw log --pretty=format: --name-only` con fallback a `ls-files`
  (verificado: 61 archivos donde antes 0).
- **Deploy SSH roto en Windows.** `process.env.HOME` es `undefined` en Windows
  → `privateKeyPath` inválida en root/panel. Ahora `os.homedir()` + permite
  `target.ssh_key` por target.
- **Deploy root: rama duplicada + rollback con éxito falso.** Bloque if/else
  con chequeo duplicado (limpiado) y `rollback()` no verificaba códigos de
  `fetch/checkout/up` — un tag inexistente "completaba" OK. Ahora verifica
  cada paso (con `fetch --tags` previo).
- **Playwright: parseError contado como pass.** `JSON.parse` fallido →hora
  `failed: 0` → el retry loop lo daba por pasado aunque el proceso fallara.
  Ahora propaga fallo si `exitCode !== 0`.
- **`sync [L]` reportaba "Jira updated" aunque solo comentara.** Estados sin
  slot (pending/spec_ready/paused/blocked) caen a comment fallback;
  `applyResolution` retorna `{feature, method}` y `sync` lo reporta honesto.

### Verificado sin cambios

- chromadb `^1.9.2` (caret 1.x no instala v2; API v1 usada es correcta),
  JQL `POST /search/jql`, ADF de comentarios, `POST transitions`,
  API node-ssh v13 (`connect/execCommand/dispose`), inquirer v10,
  cobertura de fields en `getChildren`/`search` para list/scan.

## 1.4.3 — fix de raíz del flujo de merge

El flujo asumía commits que nadie creaba: ningún paso del CLI commiteaba el
trabajo de los agentes, así que CADA ticket moría en `No commits between`
salvo commit manual. Además el trabajo podía generarse en la branch equivocada
sin que nada lo detectara.

### Fixed

- **`approve merge` auto-commitea el trabajo** (`src/commands/approve.js`,
  antes del push): commitea los cambios pendientes como
  `feat(<TICKET>: <summary>)`. Guardado: excluye secretos (`.env*`) y ruido
  local (`index-queue.json`); si no hay nada, sigue sin hacer nada.
- **`approve merge` exige estar en la branch del ticket**: si corres desde otra
  branch, sale con `exit(1)` en `in_progress` con instrucciones de mover el
  trabajo (stash → checkout → pop) en vez de contaminar el branch equivocado.
- **Pre-check de commits corregido**: usaba `simple-git log({from, to})`, que
  cuenta con three-dot (diferencia simétrica) y daba falsos negativos cuando
  `main` avanzó y la branch está estancada — por eso el 422 se coló. Ahora usa
  `rev-list --count main..<branch>` (two-dot, la misma semántica de GitHub).
- **`harness start` no sigue en branch equivocada**: si el checkout falla, sale
  con `exit(1)` antes de escribir estado (antes advertía y contaminaba la
  branch actual con upsert/discovery del ticket).
- **Coordinación de Epic arranca el hijo**: `start` sobre Epic con hijos elegía
  ticket pero solo imprimía `harness start <hijo>` y te dejaba en `main`; ahora
  continúa el flujo (`startCommand(hijo)`) automáticamente. También corregido:
  elegir `[R]` imprimía literal `harness start R`.
- **TCs bajo Story (400)**: `createIssue` con `parent` solo funciona bajo Epic;
  bajo Story con tipo `Test` estándar Jira responde 400. Ahora reintenta sin
  `parent` (el issuelink `tests` mantiene trazabilidad) y un test problemático
  ya no aborta el batch (se reporta y continúa; solo falla si cero se crearon).

## 1.4.2

### Fixed

- **Reruns de `approve tests` duplicaban test cases.** `createTestCasesFromMatrix()`
  (`src/jira/testCases.js`) no verificaba existencia antes de crear. Ahora
  omite TCs cuyo nombre ya existe como linkeado (issuelink "tests") o como hijo
  (campo parent — cubre huérfanos sin link), más guard intra-run si la matriz
  repite nombres.
- **`approve merge` marcaba Done aunque GitHub fallara.** Cualquier error en el
  bloque de PR/merge/tag se tragaba con un warning y el feature quedaba `done`
  sin código mergeado. Ahora esos fallos salen con `exit(1)` quedando en
  `in_progress`, y el rerun es seguro: recupera el PR abierto existente
  (`findPRByHead`), completa bookkeeping si el PR ya fue mergeado
  (`findMergedPR` — cubre push fallido por branch local ausente y merge manual),
  y el tag de versión es idempotente (`tagExists`).

## 1.4.1

### Fixed

- **Gate 1 deadlock (`No active feature` tras discovery).** `getActive()`
  (`src/state/featureList.js`) solo reconocía `in_progress`/`paused`, pero
  post-discovery deja el feature en `spec_ready` — ningún gate lo encontraba.
  Ahora reconoce `spec_ready` (prioridad: `in_progress` → `spec_ready` →
  `paused`). `pending`/`blocked`/`done` siguen sin ser "activos".
- **Gate 1 no avanzaba el estado.** `approve docs`
  (`src/commands/approve.js`) solo aplicaba `pending → spec_ready` (no-op en el
  flujo normal) y nunca `spec_ready → in_progress`, transición que solo existía
  dentro de `approveTests` — que a su vez exigía un feature activo. Ahora
  `approve docs` mueve `spec_ready → in_progress` al aprobar la QA matrix,
  según D11 (`spec_ready → in_progress` al iniciar implementación).
- **404 al crear test cases en Jira.** `addIssueLink()` mandaba
  `type: { name: 'tests' }` pero Jira compara el nombre exacto y en muchas
  instancias existe como `Tests`. Nuevo `resolveLinkTypeName()`
  (`src/jira/client.js`): resuelve vía `GET /issueLinkType` sin importar
  mayúsculas, con fallback best-effort al nombre dado.
- **422 `head invalid` en `approve merge`.** `start` crea la branch solo en
  local y el merge a GitHub pedía el PR sin subirla (la branch nunca aparecía
  en origin). Ahora hace `push` a `origin` antes de `createPR`, con error claro
  y salida limpia si el push falla (el estado queda en `in_progress`).
