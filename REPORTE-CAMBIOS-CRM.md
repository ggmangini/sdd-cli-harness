# Reporte de cambios CLI → criterios que debe documentar el proyecto CRM

**Fecha:** 2026-11-21  
**Origen:** validación de los hallazgos A-xx / CLI-xx / FLOW-xx / PR-xx y del reporte de cierre D-1…D-6 sobre `harness-sdd-cli`  
**Alcance:** cambios en el árbol de trabajo, versión `1.50.0`, sin commit ni bump de versión  
**Validación:** 91 suites / 612 tests unitarios en verde; 143/143 tests de integración

---

## 1. Resumen ejecutivo

El CLI dejó de intentar adivinar políticas del proyecto. Ahora **valida y ejecuta** lo que el proyecto declara, y exige que esa declaración sea explícita y verificable.

Los cinco cambios que más impactan la documentación del CRM son:

1. **Release:** la decisión vive en `discovery.json.release`, opcionalmente corregida por `review.json.release`. No hay labels, flags ni archivo por ticket. Sin decisión no hay tag.
2. **Reviewer:** los findings son estructurados (`severity: blocking|risk`). El reviewer decide la severidad aplicando el criterio del proyecto; el CLI la hace cumplir. `approved: true` con un `blocking` es inválido.
3. **QA:** no tiene shell. El CLI corre el preflight estático en Gate 1 y los checks reales en Gate 2. QA es dueño de la autoría de la matriz y de Playwright, no de la ejecución.
4. **Artefactos:** logs, evidencia, Playwright y archivos desconocidos bajo `progress/<ticket>/` son artefactos: se commitean, pero no son entregables ni entran en la huella del review. `specs/`, `qa_matrix.json` y `arch_diff.md` siguen siendo contratos.
5. **Cierre:** Gate 3 verifica que la matriz aprobada no haya cambiado después de Gate 2. Si cambió, bloquea y muestra el delta por test.

El CRM debe convertir estos puntos en **criterios de proyecto**: qué bump corresponde a cada cambio, qué es blocking, cómo se levanta el entorno QA, qué es un artefacto y qué es un entregable, y qué debe cumplir una spec para aprobar Gate 1.

---

## 2. Cambios del CLI, por hallazgo

### 2.1 Hallazgos A-xx

| ID | Cambio en el CLI | Efecto para el proyecto |
|---|---|---|
| A-32 | Playwright ya no recibe `--headless`; el default es headless y solo se agrega `--headed` si se pide. | Documentar cuándo un test UI necesita modo headed y cómo se solicita. |
| A-33 | `qa.impact.include_ticket_artifacts` (default `false`) permite seleccionar checks cuyo `artifact` vive bajo `progress/<ticket>/`. | Decidir si algún check del CRM apunta a artefactos del ticket; si no, dejarlo en `false`. |
| A-34 | `qa.test_command` admite `${TICKET}` y valida el ID antes de interpolar. | Definir el comando de test por ticket del CRM. |
| A-37 | `rollback` exige `--restore-confirmed` o `--backup <id>` cuando el target declara `requires_data_restore: true`. | Marcar targets con restauración de datos y documentar el procedimiento. |
| A-38 | `.harness/` es tooling generado y no se commitea; los prompts viven en el repo del CLI. | No documentar `.harness/` como fuente del proyecto ni editar prompts generados a mano. |
| A-39 | El handoff `WAITING_FOR_AGENT` explica la causa (sin TTY, no interactivo o sin worker) y las acciones posibles. | Documentar cómo se ejecutan agentes y qué hacer cuando no hay TTY. |
| A-40 | La re-aprobación muestra el delta de tests (nuevos/retirados/modificados). | Usarlo como insumo de revisión; la aprobación sigue siendo del conjunto. |
| A-41 | `jira.transitions_required` permite bloquear slots sin transición configurada. | Declarar las transiciones obligatorias del CRM. |
| A-42 | El resumen de merge cuenta el mismo conjunto scoped que se commitea. | Definir qué archivos pertenecen al ticket y cuáles son bookkeeping. |
| A-43 | `.env.example`, `.env.sample` y `.env.template` son plantillas commiteables; `.env` y variantes secretas no. | Mantener plantillas de entorno y documentar que los secretos no se commitean. |
| A-44 | El estado `merged:true` se persiste antes del bump. | No requiere acción; evita que el pre-commit de `doctor` bloquee el cierre. |
| A-45 / A-49 | `planBump` taggea la versión ya presente si supera el último tag y normaliza una regresión por encima del último release. | Prohibir bumps/tags manuales; documentar que el CLI normaliza. |
| A-47 | La creación del ticket padre es externa; `scan` solo incorpora hijos existentes. | Documentar cómo se crea el padre y cómo se incorporan sus hijos. |
| A-48 | `progress/<ticket>/timeline.jsonl` registra comandos/agentes con duración y outcome. | Definir política de retención/evidencia si el CRM la necesita. |
| A-50 | El dedup de tickets propuestos pagina y no asume `[]` si Jira falla; si no puede verificar, no crea nada. | Asegurar permisos/visibilidad de Jira para que el dedup sea confiable. |
| A-51 | El work item arquitectural es opcional: por defecto se comenta en el padre; si se propone, el humano decide `create`/`harness_ready` y el CLI exige metadata, links y dedup. | Definir cuándo el CRM quiere work item arquitectural y con qué datos. |

**Fuera de alcance:** A-35 y A-36 no se implementaron. A-46 no es una operación del CLI; se resuelve del lado del proyecto.

### 2.2 Hallazgos CLI-xx

| ID | Cambio en el CLI | Efecto para el proyecto |
|---|---|---|
| CLI-01 | EARS acepta sujeto explícito: `THE <subject> SHALL ...`. | Escribir los requisitos con sujeto explícito, no solo `SHALL`. |
| CLI-02 | El validador de tasks reconoce verbos de borrado/eliminación. | Documentar cómo se declara una tarea que borra o renombra archivos. |
| CLI-03 / FLOW-03 | Logs, evidencia, suites Playwright y archivos desconocidos bajo `progress/<ticket>/` son artefactos; no entran en `files_modified` ni en la huella del review. | Separar en la documentación “entregable” de “artefacto del ticket”. |
| CLI-04 | El fallo del `test_command` global se informa separado del fallo de los tests del ticket. | Definir qué comando es global y cuáles son checks del ticket. |
| CLI-05 | El mensaje de espera ya no pide abrir una consola; apunta al canal `question`/runner. | No documentar “abre una terminal” como acción del humano. |
| CLI-06 | `core-template` crea la carpeta padre si no existe. | No requiere acción. |
| CLI-07 | `promote` acepta el artefacto o su `.core.md` directo; contrato único en help, receta, template, error y docs; no genera `.core.core.md`. | Documentar el contrato “artefacto + `.core.md` hermano”. |

### 2.3 Hallazgos FLOW-xx

| ID | Cambio en el CLI | Efecto para el proyecto |
|---|---|---|
| FLOW-01 | `start` permite reanudar el mismo ticket `in_progress`. | Documentar que un reinicio no exige crear otro ticket. |
| FLOW-02 | Un rerun de discovery/arquitectura no rebaja un Gate 1 ya aprobado. | No volver a pedir aprobación de docs si nada cambió. |
| FLOW-03 | Ver CLI-03: clasificación de artefactos. | Ver CLI-03. |
| FLOW-04 | La receta muestra `--test-command`, logs a temp y la distinción review vs bookkeeping. | Documentar el comando de test y qué se revisa vs qué se commitea. |
| FLOW-05 | Gate 3 verifica el sello de la matriz aprobada; si cambió después de Gate 2, bloquea con el delta por test. Una aprobación con hashes manipulados también se rechaza. Tickets legacy sin hash conservan el comportamiento anterior. | Documentar que la matriz es un contrato y que no se edita después de Gate 2 sin re-aprobación. |

**Modelo de aprobación:** se mantiene **una sola aprobación del conjunto** (sello). Los hashes por test se usan para mostrar el delta y verificar integridad; no hay aprobaciones parciales por test.

### 2.4 Hallazgos PR-xx (prompts y contratos)

| Área | Cambio | Efecto para el proyecto |
|---|---|---|
| PR-01 | Toda open question se pregunta al humano con `question` antes de continuar; no se clasifica como `blocking/no-blocking` ni se resuelve con un default silencioso. `blocking|risk` es exclusivo de los findings del reviewer. | Documentar que ninguna OQ se resuelve por default y que el humano siempre responde. No crear un criterio de “OQ blocking”. |
| PR-02 | El arquitecto barre consistencia, lee el runbook y declara señales de impacto. | Documentar el runbook y el formato de `arch_signals`. |
| PR-03 | El spec_author cubre caminos de error, no solo el happy path. | Exigir en la plantilla de specs los errores, validaciones y estados límite. |
| PR-04 | QA exige `cleanup` ejecutable (string o array), nunca prosa. | Documentar el contrato de cleanup y cuándo un check muta estado. |
| PR-05 | QA no tiene shell; Gate 1 corre el preflight estático de `expected`/`cleanup`; Gate 2 ejecuta y devuelve `check_defect`. | Documentar el entorno QA y el contrato de checks; no dar shell a QA. |
| PR-06 | Se mantiene la política de volumen: ≥100MB y ≥50 requests concurrentes. | Incluirla en los tests destructivos obligatorios. |
| PR-07 | Reviewer con findings estructurados `blocking|risk`; `approved: true` + blocking es inválido; strings legacy se tratan como blocking; el PR y los mensajes de fallo muestran severidad. | Crear el rubric de severidad del CRM. |
| PR-08 | El programador reconcilia la matriz completa antes de cerrar; Gate 2 rechaza `impl.json` si falta declarar un test automatizado de la matriz. | Documentar que `impl.tests_run` debe cubrir toda la matriz, no solo los tests que fallaron. |
| PR-09 | Criterios de prompt restantes validados en bloque; sin cambio funcional adicional en el árbol. | Revisar que la documentación del CRM no contradiga los puntos anteriores. |

### 2.5 Defectos de cierre y timeline (D-1…D-6)

Estos defectos no son de documentación: son del motor de cierre. Aplican a cualquier tipo de ticket; documentación/arquitectura/settings quedan más expuestos porque el entregable no es código.

| ID | Cambio en el CLI | Aplica a | Efecto para el proyecto |
|---|---|---|---|
| D-1 | Una branch en el mismo SHA que la base, o un commit que solo toca `progress/`, ya no cuenta como merge. Se exige PR mergeado o commit en la base que mencione el ticket y haya cambiado un entregable. | Todos; más riesgo en docs/arquitectura/settings | El cierre no puede saltarse el merge de un doc/config que quedó fuera de la base. |
| D-2 | El cierre snapshot-ea `progress/<ticket>/` antes de cambiar a la base y lo restaura antes de escribir `merge_state`. | Todos | `state.json` y `timeline.jsonl` conservan gates e historial; no vuelven a defaults. |
| D-3 | `stash pop` decide por contenido aplicado, no por si el stash quedó en la lista. Distingue `ok`, `partial` y conflicto. | Todos; más probable en docs por archivos untracked | El cierre informa exactamente qué falta y no omite bookkeeping por un falso fallo. |
| D-4 | Las tasks solo trazan a IDs que existen; una referencia inválida queda como open question. | Todos | Gate 1 no falla por trazas `R2`/`R4` inexistentes. |
| D-5 | La timeline registra `agent.start`/`agent.end` para agentes spawneados y esperas externas. | Todos | `status` puede atribuir tiempo a discovery/QA/reviewer/programador. |
| D-6 | El `command.end` del cierre se escribe antes del commit de bookkeeping, dentro del mismo commit. | Todos | El timeline de un ticket cerrado queda completo y limpio. |

**O-2:** un behavior que repite un AC del ticket se mapea a su `R1` y no crea un `R3` duplicado. Aplica a todos los tickets.

**O-1/O-3/O-4:** no son defectos de código. Son criterios de gobernanza/proporcionalidad del proyecto; el CLI no debe ramificar por `ticket_type` ni hardcodear `docs/`.

### 2.6 Observaciones que quedan como criterio del proyecto

| ID | Qué observar | Criterio project-agnostic |
|---|---|---|
| O-1 | El orquestador puede ampliar el alcance del reviewer. | El CLI no impone qué lee un agente. El proyecto define el `review_scope` (entregables, requisitos, matriz) y exige evidencia por finding; un finding fuera de scope no es `blocking` automático. |
| O-3 | QA puede sobredimensionar un ticket de documentación. | Sin caps ni `ticket_type` en el CLI. El proyecto define QA proporcional por entregable; para docs: secciones, links, ejemplos y placeholders, sin runtime. |
| O-4 | El leader puede reenviar reportes externos. | El proyecto decide si un reporte externo es contexto o requisito. El leader debe tratarlo como referencia, no como alcance. |

---

## 3. Criterios que el CRM debe crear como documentación del proyecto

Esta es la sección para copiar/adaptar en el repo del CRM. El CLI no debe contener lógica específica del CRM; estos criterios viven en la documentación y configuración del proyecto.

### 3.1 Política de release

**Qué debe quedar documentado**

- Tabla `tipo de cambio → bump`, con ejemplos reales del CRM:
  - `none`: solo documentación, tests, refactor interno sin cambio observable.
  - `patch`: corrección compatible, ajuste de validación, bugfix sin cambio de contrato.
  - `minor`: funcionalidad nueva compatible, endpoint/campo nuevo, nueva pantalla.
  - `major`: cambio incompatible de API/contrato, migración destructiva, cambio de comportamiento obligatorio.
- Quién propone (`discovery`) y quién puede corregir (`review`), y que el humano **no** decide el bump en el checkpoint de merge.
- Que no se usan labels de release, `--release`, `--bump`, `release_policy`, `bump: auto` ni `release.json` por ticket.
- Que el CLI ejecuta bump/tag; nadie taggea ni cambia la versión a mano.
- Qué hacer si la versión del árbol está adelantada o atrasada: no tocarla; el CLI normaliza contra el último tag.
- Cómo corregir solo la decisión: actualizar `discovery.json.release` o `review.json.release` y re-correr `approve merge` (o `--resume-closure` si el cierre ya estaba completo sin tag).

**Aceptación**

- Todo ticket tiene `discovery.release` (o `review.release` que lo corrige).
- No existe ningún label/flags/archivo por ticket para release.
- La tabla cubre al menos un ejemplo de `none`, `patch`, `minor`, `major` del CRM.
- Un ticket sin decisión termina en `release_skipped`, no en un tag inventado.

### 3.2 Rubric de severidad del reviewer

**Qué debe quedar documentado**

- Definición de `blocking`, con ejemplos:
  - un `R{n}` sin cubrir o implementado parcialmente;
  - una decisión arquitectural `DA-NNN` violada;
  - pérdida/corrupción de datos, problema de seguridad, migración irreversible;
  - cambio incompatible de contrato/API no declarado;
  - evidencia insuficiente para afirmar que el requisito se cumple.
- Definición de `risk`, con ejemplos:
  - deuda técnica, performance mejorable, caso borde no cubierto;
  - documentación incompleta que no impide el merge;
  - follow-up recomendado.
- Formato obligatorio del finding:
  ```json
  {
    "id": "F-1",
    "severity": "blocking",
    "requirement": "R2.4",
    "description": "qué incumple",
    "evidence": "archivo/línea/salida",
    "action": "qué corregir"
  }
  ```
- Regla: `approved: true` no puede convivir con un `blocking`; el CLI invalida el output.
- Regla: un string legacy sin severidad se interpreta como `blocking`.
- Regla: los `risk` se muestran y quedan registrados, pero no bloquean Gate 2.
- Quién resuelve una clasificación discutida: el humano devuelve el review; el CLI no reclasifica.

**Open questions: no son findings y no se clasifican**

- Toda open question —de discovery, arquitectura, spec_author o QA— se pregunta al humano con `question` antes de continuar.
- No existe `blocking/no-blocking` para open questions, ni un `default` que permita avanzar sin respuesta.
- `blocking|risk` es exclusivo de los findings del reviewer.
- Si una open question afecta un requisito, el reviewer puede levantarla como finding `blocking`; la open question igual se pregunta al humano.

**Aceptación**

- El rubric permite clasificar dos casos reales del CRM sin ambigüedad.
- Todo finding del reviewer tiene `severity`, `description` y, si aplica, `requirement`/`evidence`/`action`.
- La documentación no promete que el CLI “decide” severidad: la decide el reviewer aplicando el rubric.
- La documentación no define severidad ni default para open questions: toda OQ tiene respuesta humana registrada.

### 3.3 Contrato de QA y entorno

**Qué debe quedar documentado**

- QA **no tiene shell**. No ejecuta checks ni comandos.
- El CLI corre:
  - **Gate 1:** preflight estático de `expected`/`cleanup` + forma de la matriz + cobertura + suite Playwright.
  - **Gate 2:** ejecución real de los checks.
- Diferencia entre:
  - `check_defect`: el check está mal escrito (preflight, `expected`, `cleanup`). Bloquea y vuelve a QA.
  - `product_pending`: el check es válido pero el producto todavía no cumple. No es defecto de check.
  - `not_run`: precondición no cumplida (exit 78 + `{"harness":"not_run","reason":"..."}`).
  - `environment_blocked`: falta el entorno; no dispara un agente de corrección del producto.
- Contrato de cada check:
  - `expected`: `exit_code`, `stdout_contains` o `stdout_regex`.
  - `cleanup`: comando ejecutable (string o array), nunca prosa; obligatorio si muta estado.
  - `exclusive: true` si no puede solaparse.
  - `precondition`: comando que sale 0 cuando se puede ejecutar.
  - `artifact` no vacío o `global: true`.
- Entorno: `harness.config.json → qa.environment` (`container`, `database`, `schema`, `api_url`, `token_env`, `service`) o las variables `HARNESS_QA_*`. No hardcodear contenedor, DB, schema, API ni token.
- Playwright: QA escribe la suite real, sin TODOs, con los nombres de test de la matriz; el programador no la toca. El hash de la suite se aprueba en Gate 1 y se verifica en Gate 2/Gate 3.
- Comando de test del proyecto: `qa.test_command` (admite `${TICKET}`), precedencia `--test-command` > config > `package.json` (`harness:test` / `test`). Los scripts npm se ejecutan como `npm run <script>`.

**Aceptación**

- El CRM tiene un runbook de entorno QA: cómo levantar, sembrar, limpiar y verificar el entorno.
- Cada check del CRM declara `expected` y `cleanup` ejecutable cuando corresponde.
- La documentación distingue `check_defect` de `product_pending` y de `not_run`.
- No hay instrucciones que le pidan a QA ejecutar shell.

### 3.4 Política de matriz de tests

**Qué debe quedar documentado**

- Un test por **artefacto o flujo verificable**, no por requisito.
- Máximo 3 tests automatizados por `artifact`; para varios asserts se usa `checks` (siguen siendo un TC).
- Cada `R{n}` debe estar cubierto por al menos un test; Gate 1 rechaza requisitos sin cubrir y tests sin traza.
- Tests destructivos obligatorios:
  - fuzzing: inputs malformados, null/undefined, unicode extremo, SQLi, XSS;
  - volumen: ≥100MB, ≥50 requests concurrentes, respuesta < 2s bajo carga;
  - caos/timeout: servicios caídos, respuestas lentas, conexiones interrumpidas;
  - seguridad: auth bypass, path traversal, rate limit, tokens inválidos/expirados.
- Los destructivos son siempre automatizados.
- Manual vs automatizado: los manuales no cuentan como cobertura automatizada.
- Cobertura viva vs estática: un requisito de comportamiento no se reporta 100% si solo tiene checks estáticos.
- Nombres de test inmutables: no renombrar para “arreglar”; un rename se ve como retirado + nuevo.

**Aceptación**

- La matriz del CRM cubre todos los `R{n}` y declara los destructivos.
- No hay más de 3 automatizados por `artifact` sin justificación.
- Los tests UI tienen suite Playwright real y nombres alineados.
- La documentación explica qué hacer si un test cambia después de Gate 2: re-aprobar y re-correr.

### 3.5 Specs, EARS y tasks

**Qué debe quedar documentado**

- Formato EARS con sujeto explícito: `THE <subject> SHALL ...`.
- Numeración `R{n}` estable y trazable a tests.
- `requirements.md`: requisitos reales, medibles, sin placeholders.
- `design.md`: diseño, contratos, caminos de error, archivos que se tocan y que no se tocan.
- `tasks.md`: tareas con traza `R{n}`, verbos de creación/modificación/borrado, archivos existentes o declarados como creados.
- Sin open questions sin resolver en `tasks.md`.
- El spec_author debe cubrir caminos de error, validaciones y estados límite, no solo el happy path.

**Aceptación**

- Gate 1 acepta los specs sin correcciones manuales.
- Cada `R{n}` tiene al menos un test asociado.
- Las tasks de borrado/renombre se reconocen y no se marcan como “archivo inexistente”.

### 3.6 Arquitectura

**Qué debe quedar documentado**

- `docs/architecture.md` con sección de **Mapa de código** (estructura de carpetas por módulo). Sin eso, Gate 1 falla.
- Decisiones arquitecturales `DA-NNN` con contexto, decisión y consecuencias.
- `arch_signals` y `new_integrations_detected` en discovery: qué señales obligan a revisar arquitectura.
- Runbook de operaciones que el arquitecto debe leer.
- Work item arquitectural:
  - por defecto se comenta en el ticket padre;
  - si el proyecto propone uno, debe tener descripción, acceptance, `related_ticket`/`parent_feature` y dedup;
  - el humano decide `create` y `harness_ready` con `question`.

**Aceptación**

- `docs/architecture.md` tiene mapa de código y decisiones vigentes.
- El reviewer puede verificar `architecture_compliance` contra `DA-NNN`.
- El CRM sabe cuándo abrir un work item arquitectural y cuándo basta un comentario.

### 3.7 Artefactos vs entregables

**Qué debe quedar documentado**

- Entregables: código, specs, `qa_matrix.json`, `arch_diff.md` y los contratos que el gate exige.
- Artefactos del ticket: logs, evidencia, `playwright/`, `timeline.jsonl`, archivos desconocidos bajo `progress/<ticket>/`. Se commitean, pero no entran en `files_modified` ni en la huella del review.
- `.harness/` es generado/local: no se commitea.
- `.env.example`, `.env.sample`, `.env.template` sí se commitean; `.env` y secretos no.
- Bookkeeping: `feature_list.json`, `progress/current.md`, estado del ticket; no es entregable del producto.
- Convención de nombres y retención de evidencia del CRM.

**Aceptación**

- La documentación del CRM no trata un log o una captura como “archivo modificado” del producto.
- No se commitea `.harness/` ni secretos.
- El equipo sabe qué carpetas puede tocar un agente y cuáles son solo artefactos.

### 3.8 Tickets propuestos y creación en Jira

**Qué debe quedar documentado**

- `discovery.tickets_to_create` requiere decisión humana `create` y `harness_ready`; se guarda en el mismo `discovery.json`.
- No se crea nada si Jira no se puede verificar (dedup).
- El ticket padre se crea fuera del CLI; `scan` solo incorpora hijos existentes.
- Convención de labels (`harness:ready`, tipo de TC, etc.) y de vínculos `parent`/`related_ticket`.
- Criterio para proponer subtickets: cuándo un hallazgo es un ticket nuevo y cuándo es una task del ticket actual.

**Aceptación**

- El CRM tiene una política escrita de cuándo discovery propone tickets.
- Las decisiones `create`/`harness_ready` quedan registradas en el artefacto.
- El equipo sabe que el padre no lo crea `scan`.

### 3.9 Runner, TTY y canal de decisión

**Qué debe quedar documentado**

- `agents.runner`: `""` (agente externo), `"opencode"` o `"claude"`.
- Sin TTY, el CLI no espera 30 minutos: emite `WAITING_FOR_AGENT` con causa (`no_tty`, no interactivo, sin worker) y acciones.
- El humano decide por `question`/checkpoint; no se le pide “abrir una consola”.
- `runtime.watchdog`: `idle_timeout_ms`, `queue_timeout_ms`; telemetría con `HARNESS_TELEMETRY=1`.
- Cómo se reanuda un ticket pausado o en espera.

**Aceptación**

- El runbook del CRM explica cómo correr con y sin runner.
- No hay instrucciones de “abrir terminal” para destrabar un gate.
- Los timeouts y la telemetría están configurados según el proyecto.

### 3.10 Merge y cierre

**Qué debe quedar documentado**

- Gate 3 exige:
  - matriz aprobada y sin cambios después de Gate 2 (sello + delta);
  - suite Playwright con el hash aprobado;
  - TCs de la matriz en estado que permite merge;
  - review aprobado sin `blocking`;
  - release decidido o `release_skipped`.
- El merge es scoped al conjunto del ticket; el bookkeeping no se mezcla con entregables.
- `jira.transitions_required` y transiciones obligatorias.
- `rollback` con `requires_data_restore` y confirmación/backup.
- Tickets legacy sin `qa_approval.json`: no se re-validan; no romper cierres viejos.

**Aceptación**

- El checklist de merge del CRM coincide con los gates del CLI.
- No hay pasos manuales de tag/bump.
- El equipo sabe qué hacer si la matriz cambió después de Gate 2: re-aprobar y re-correr Gate 2.

### 3.11 Promote y core del proyecto

**Qué debe quedar documentado**

- Contrato: el **artefacto** es el entregable; su `.core.md` hermano es la metadata. También se acepta pasar el `.core.md` directo.
- Categorías: `component`, `lesson`, `guideline`, `decision`.
- `core-template` crea la carpeta padre.
- No se genera `.core.core.md`.
- Cuándo promover: componente reutilizable, lección aprendida, guideline o decisión que trasciende el ticket.
- Quién es dueño del core y cómo se revisa.

**Aceptación**

- El CRM sabe qué artefactos promueve y con qué categoría.
- La documentación no pide crear `.core.md` sueltos sin el artefacto.

---

## 4. Configuración mínima que el CRM debe declarar

Ejemplo orientativo; los valores son del CRM, no del CLI:

```json
{
  "project": {
    "base_branch": "main"
  },
  "qa": {
    "test_command": "npm test -- --testPathPattern=${TICKET}",
    "environment": {
      "container": "<contenedor>",
      "database": "<db>",
      "schema": "<schema>",
      "api_url": "<url>",
      "token_env": "CRM_QA_TOKEN",
      "service": "<servicio>"
    },
    "impact": {
      "include_ticket_artifacts": false
    }
  },
  "jira": {
    "transitions_required": ["qa_status"]
  },
  "agents": {
    "runner": "opencode"
  },
  "runtime": {
    "watchdog": {
      "idle_timeout_ms": 600000,
      "queue_timeout_ms": 120000
    }
  }
}
```

**Regla:** si un valor no existe, el CLI debe fallar claro o clasificar `environment_blocked`; el proyecto no debe depender de que el CLI invente el dato.

---

## 5. Criterios que el CRM ya NO debe documentar

Eliminar o corregir si existen en la documentación actual:

- Labels de release por ticket, `--release`, `--bump`, `release_policy`, `bump: auto` o `release.json` por ticket.
- Clasificar open questions como `blocking/no-blocking` o resolverlas con un default.
- Un shell para QA o `qa.allow_shell`.
- Aprobaciones parciales por test (el modelo es sello + delta).
- `.harness/` como código del proyecto o prompts editados a mano.
- Scripts generadores de la matriz (`gen.js`, `g*.js`) escritos por QA.
- “Abre una consola/terminal” como acción para destrabar un gate.
- `.core.md` suelto como entregable sin el artefacto.
- Creación del ticket padre por `scan`.
- Tratar logs, evidencia, Playwright o archivos desconocidos de `progress/<ticket>/` como `files_modified`.
- Bumps o tags manuales.

---

## 6. Checklist de validación para el CRM

- [ ] La política de release tiene tabla `cambio → bump` con ejemplos del CRM.
- [ ] Todo ticket declara `discovery.release`; el reviewer sabe cuándo corregirlo en `review.release`.
- [ ] El rubric de severidad distingue `blocking` y `risk` con ejemplos.
- [ ] La documentación exige findings estructurados y prohíbe `approved: true` con `blocking`.
- [ ] Toda open question se pregunta al humano; no hay `blocking/no-blocking` ni default de OQ.
- [ ] El runbook QA define entorno, seed, cleanup, credenciales y comandos.
- [ ] Cada check declara `expected` y `cleanup` ejecutable cuando muta estado.
- [ ] La matriz cubre todos los `R{n}` y los tests destructivos obligatorios.
- [ ] Los specs usan EARS con sujeto explícito y cubren caminos de error.
- [ ] `docs/architecture.md` tiene mapa de código y decisiones `DA-NNN`.
- [ ] La documentación separa entregables de artefactos y no commitea `.harness/`.
- [ ] La política de tickets propuestos registra `create`/`harness_ready`.
- [ ] El runbook de runner/TTY no pide abrir consola.
- [ ] El checklist de merge coincide con Gate 3 (sello, review, TCs, release).
- [ ] La documentación de promote usa “artefacto + `.core.md` hermano”.
- [ ] No quedan criterios de release por label/flag/archivo ni shell de QA.

---

## 7. Evidencia de validación del CLI

- `npm test -- --runInBand`: **91 suites, 612 tests, 0 fallos**.
- `npm run test:integration`: **143/143**.
- Versión reportada por el CLI: `1.50.0`.
- Cambios en árbol de trabajo; sin commit ni bump de versión.

Si el CRM valida estos criterios contra esta build, cualquier diferencia debe resolverse en la documentación/configuración del proyecto, no agregando lógica específica del CRM al CLI.
