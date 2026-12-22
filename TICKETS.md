# Backlog local simulado — hallazgos PRYE9Q2-17

> **Naturaleza del documento:** backlog local en Markdown. **No** crea issues en Jira, **no** invoca `harness`, **no** modifica código. Simula la creación de tickets para triaje, priorización y planificación.
>
> **Proyecto analizado:** `harness-sdd-cli` **1.44.0** (base del reporte). Implementación consolidada en **1.45.0**.
> **Fuente:** informe PRYE9Q2-17 + validación estática contra `src/`.
> **Fecha:** 2026-10-30.
> **Entorno reportado:** Node v25.8.2 · Windows 11 · agente sin TTY.
> **Alcance:** solo defectos y features del CLI. El conocimiento del proyecto de origen (Twenty, convenciones de campos, operativa de install) queda fuera.
>
> **Actualización de implementación (2026-11-01):** BUG-2, BUG-3, BUG-1, BUG-4, BUG-5, BUG-5b, BUG-6, BUG-10, BUG-12, BUG-13 y GAP-11 corregidos con solución raíz y tests de regresión. FEATURE-7, FEATURE-8 y FEATURE-9 también implementadas. Ver “Implementación realizada” al final.

---

## Resumen del backlog

| Orden | ID local | Tipo | Prioridad | Severidad | Título | Estado |
|---:|---|---|---|---|---|---|
| 1 | **BUG-2** | Bug | P0 | Blocker | El flujo no se puede ejecutar sin TTY | **Fixed** |
| 2 | **BUG-3** | Bug | P0 | Blocker | `approve tests` valida `impl.json` antes de crear los TCs (deadlock) | **Fixed** |
| 3 | **BUG-1** | Bug | P1 | High | `applyArchDiff` concatena el diff al final de `architecture.md` | **Fixed** |
| 4 | **BUG-4** | Bug | P1 | High | Gate 2 decide por regex sobre el markdown de la matriz | **Fixed** |
| 5 | **BUG-5** | Bug | P1 | High | El generador de specs produce `design.md`/`tasks.md` inútiles | **Fixed** |
| 6 | **BUG-5b** | Bug | P2 | Medium | `sectionBody` devuelve el grupo de captura del header, no el cuerpo | **Fixed** |
| 7 | **BUG-6** | Bug | P2 | Medium | `createIssue` con `parent` bajo una Story devuelve 400 y reintenta en ruido | **Fixed** |
| 7b | **BUG-10** | Bug | P1 | High | `PLACEHOLDER_RE` daba falsos positivos en checks reales | **Fixed** |
| 7c | **GAP-11** | Gap | P2 | Medium | El contrato de formato de `validateSpecs` no estaba en el rol | **Fixed** |
| 7d | **BUG-12** | Bug | P1 | High | `scripts.test` se ejecutaba como cuerpo suelto, sin PATH de npm | **Fixed** |
| 7e | **BUG-13** | Bug | P1 | High | Ciclo de vida TC incompleto: no reconcilia update/retire en impl/QA | **Fixed** |
| 8 | **FEATURE-7** | Feature | P1 | High | Punto de extensión para instrucciones del proyecto | **Fixed** |
| 9 | **FEATURE-8** | Feature | P1 | High | Gates declarados por el proyecto | **Fixed** |
| 10 | **FEATURE-9** | Feature | P2 | Medium | Validar los artefactos que el CLI genera | **Fixed** |

**Convenciones de este backlog simulado**

- **P0:** bloquea el uso del CLI desde agentes/CI o deja el flujo sin salida.
- **P1:** corrompe artefactos, produce documentación incorrecta o hace fallar un gate de forma injustificada.
- **P2:** ruido operativo, pérdida de jerarquía o defecto acotado.
- Los IDs (`BUG-2`, `FEATURE-7`, …) son referencias locales del informe; si algún día se migran a Jira, son solo trazabilidad.
- Los comandos de reproducción son **ilustrativos**: no se han ejecutado en este repo.
- Cada ticket incluye evidencia en código, impacto, propuesta no prescriptiva, criterios de aceptación y tests sugeridos.

---

## BUG-2 — El flujo no se puede ejecutar sin TTY

| Campo | Valor |
|---|---|
| **ID local** | BUG-2 |
| **Tipo** | Bug |
| **Prioridad** | P0 |
| **Severidad** | Blocker |
| **Componente** | CLI / prompts interactivos |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `non-interactive`, `agent`, `tty`, `blocker` |
| **Bloquea** | Uso del CLI desde agentes, CI y `harness run` |

### Contexto

Todos los puntos de decisión del flujo usan `inquirer.prompt`. En un proceso sin TTY (agente, CI, shell con stdin cerrado), el prompt aborta el comando completo con `ExitPromptError: User force closed the prompt with 0 null` y el proceso sale con código 1 sin ejecutar el resto del flujo. No existe una ruta de respuesta no interactiva para esas decisiones.

### Reproducción

1. Preparar un proyecto con `harness.config.json`, un ticket con discovery/specs y una `qa_matrix.md` + `qa_matrix.json` ya generados.
2. Ejecutar el CLI con stdin no interactivo, por ejemplo:

```js
import { spawnSync } from 'node:child_process'

spawnSync(process.execPath, [
  'bin/harness.js', 'approve', 'docs', 'PROJ-1', '--no-wait',
], {
  stdio: ['ignore', 'pipe', 'pipe'], // stdin cerrado: simula agente sin TTY
})
```

3. Alternativa mínima: un ticket con `arch_impact: true` y `arch_diff.md` generado, seguido de `harness start PROJ-1`.

### Observado

- `inquirer` aborta con `ExitPromptError`.
- El proceso termina con código 1.
- Las fases posteriores no se ejecutan.
- `--no-wait` **no** evita todos los prompts: el de aprobación de la QA matrix se ejecuta igual.

### Esperado

Una ruta no interactiva explícita para cada decisión, sin valores por defecto peligrosos. Ejemplos de superficie posible:

- `--yes` para decisiones no destructivas.
- `--arch <A|R|X>` para el diff arquitectural.
- `--approve-matrix` / `--reject-matrix` para Gate 1.
- La creación de test cases se resuelve en Gate 1 al aprobar la matriz (sin flag extra).
- `--confirm-merge` / `--no-confirm-merge` para Gate 3.
- `--accept-off-map` para archivos fuera del Mapa de código.
- Variables de entorno equivalentes, documentadas.

Regla de diseño: en modo no interactivo, una decisión sin flag/env debe **fallar con un error claro** (“falta `--arch`”), no asumir “sí” ni lanzar `ExitPromptError`.

### Evidencia en código

| Archivo | Líneas | Prompt |
|---|---|---|
| `src/commands/start.js` | 454-463 | `[A] Aprobar / [R] Revisar / [X] Rechazar` del diff arquitectural |
| `src/commands/start.js` | 515-523 | Decisión final tras revisión con el arquitecto |
| `src/commands/start.js` | 663-668 | Selección del hijo de épica |
| `src/commands/start.js` | 683-692 | Acción ante hijo bloqueado (`E/S/I`) |
| `src/commands/approve.js` | 184-188 | Aprobación de la QA matrix |
| `src/commands/approve.js` | 337-350 | Exención de matriz vacía + motivo |
| `src/commands/approve.js` | 416-420 | `tcApproved` (sí respeta `--no-wait`) |
| `src/commands/approve.js` | 755-759 | Traer `main` antes del merge |
| `src/commands/approve.js` | 816-821 | Tests manuales completados |
| `src/commands/approve.js` | 830-835 | Confirmación final del merge |
| `src/commands/approve.js` | 909-913 | Mergear con archivos fuera del mapa |

`bin/harness.js` solo declara `--timeout` y `--no-wait` para `start` y `approve` (líneas 70-71 y 94-95). No hay `--yes`, `--arch`, `--create-tcs` ni equivalentes.

**Agravante:** `run.js:19` pasa `--no-wait` a `approve`, pero el prompt de `approve.js:184` está fuera del guard de `noWait`. Por tanto `harness run` también se bloquea en un entorno sin TTY cuando la matriz ya existe y el gate docs aún no está aprobado.

### Impacto

- Impide operar el CLI desde agentes y CI.
- Obliga a escribir un workaround (loader ESM que sustituye `inquirer` por un stub).
- Rompe la promesa de `--no-wait` (“solo preparar instrucciones y salir”).
- Es la causa raíz de gran parte del coste de re-trabajo reportado.

### Propuesta de corrección

1. Introducir un helper único de decisión (`askChoice`, `askConfirm`) que resuelva en este orden: flag explícita → variable de entorno → prompt interactivo → error claro.
2. Marcar cada prompt con un identificador estable (`arch`, `qa-matrix`, `merge-confirm`, …).
3. Hacer que `--no-wait` implique “no pedir nada”: si falta una decisión obligatoria, salir con instrucciones y código 0; si falta una decisión destructiva, fallar con código ≠ 0.
4. Documentar todas las flags/env en la ayuda de `start`, `approve` y `run`.
5. Añadir tests que ejecuten los comandos con `stdio: ['ignore', …]`.

### Criterios de aceptación

- [ ] Cada `inquirer.prompt` del flujo tiene una flag o env equivalente.
- [ ] `harness start <T>` puede ejecutarse de principio a fin sin TTY usando flags/env.
- [ ] `harness approve docs --no-wait` no muestra ningún prompt, incluido el de la QA matrix.
- [ ] `harness approve docs --approve-matrix` crea los TCs en Gate 1 sin TTY; `approve tests` ya no los crea.
- [ ] `harness approve merge` puede completarse con flags explícitas sin TTY.
- [ ] En modo no interactivo, una decisión destructiva sin flag falla con un mensaje accionable y código ≠ 0; nunca asume “sí”.
- [ ] El comportamiento interactivo no cambia cuando hay TTY y no se pasan flags.
- [ ] `--no-wait` está documentado como “no prompts” y se cumple en `start`, `approve` y `run`.

### Tests sugeridos

- Unitario: stub de `inquirer` que falle si se invoca cuando hay flag/env.
- Integración: `spawnSync` con `stdio: ['ignore', 'pipe', 'pipe']` para `start`, `approve docs`, `approve tests` y `approve merge`.
- Regresión: mismo comando con TTY simulado y sin flags debe seguir preguntando.

### Workaround actual del proyecto

Loader ESM que sustituye `inquirer` por un stub con las respuestas ya aprobadas. Es frágil: depende de la forma interna de cada prompt y no cubre prompts nuevos.

### Notas de validación

Confirmado por inspección de código. No se reprodujo el `ExitPromptError` en este entorno, pero no existe ninguna ruta que evite los prompts citados. El defecto es independiente de `agents.runner`: el runner puede lanzar agentes no interactivos, pero los prompts del propio CLI siguen bloqueando.

---

## BUG-3 — `approve tests` valida `impl.json` antes de crear los test cases (deadlock)

| Campo | Valor |
|---|---|
| **ID local** | BUG-3 |
| **Tipo** | Bug |
| **Prioridad** | P0 |
| **Severidad** | Blocker |
| **Componente** | Gate 2 / creación de test cases |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `gate-2`, `jira`, `deadlock`, `schema` |
| **Bloquea** | Avance de `approve tests` cuando el programador declara tests ejecutados |

### Contexto

El schema de salida del programador exige `jira_test_case_id` en cada entrada de `tests_run`. Ese ID solo puede conocerse después de crear los test cases en Jira. Pero `approve tests` valida el schema **antes** del bloque que crea los TCs. El flujo queda en un deadlock lógico: no se pueden crear los TCs porque el gate falla, y no se puede pasar el gate porque los TCs no existen.

### Reproducción

1. Tener Gate 1 aprobado y una `qa_matrix.json` con tests.
2. Tener un `impl.json` con implementación hecha y tests declarados:

```json
{
  "feature": "PROJ-1",
  "files_modified": ["src/foo.js"],
  "tests_run": [
    { "name": "login ok", "status": "passed" }
  ]
}
```

3. Ejecutar `harness approve tests PROJ-1`.

### Observado

```text
Invalid progress/PROJ-1/impl.json:
  tests_run.0.jira_test_case_id: Required
```

El gate corta antes de crear los TCs. Además, aunque se moviera la creación, existe una **segunda** validación del mismo schema después de crear los TCs (`approve.js:582`), así que el problema reaparece.

### Esperado

Alguna de estas dos estrategias, o una combinación:

1. **Crear primero, validar después:** ejecutar la creación de TCs y el mapeo nombre → ID antes de validar `tests_run[].jira_test_case_id`.
2. **Permitir ID vacío y rellenarlo:** aceptar `jira_test_case_id: ""` en la validación previa y completarlo tras la creación, antes de la validación final y del merge.

En ambos casos, si la creación de TCs falla, Gate 2 debe fallar; nunca declarar verde sin trazabilidad.

### Evidencia en código

| Archivo | Líneas | Qué hace |
|---|---|---|
| `src/commands/approve.js` | 331 | Llama a `checkTestsGate` al inicio de `approveTests` |
| `src/gates/checkpoint.js` | 83-91 | Valida `impl.json` contra `ImplOutputSchema` |
| `src/config/schema.js` | 157-161 | `TestRunSchema.jira_test_case_id: z.string()` obligatorio |
| `src/commands/approve.js` | 430-464 | Crea los test cases en Jira |
| `src/commands/approve.js` | 582 | Segunda validación del mismo `impl.json` |
| `src/commands/approve.js` | 727-730 | `approve merge` vuelve a validar `impl_done` |

No hay ningún escritor de `jira_test_case_id` después de crear los TCs: solo aparece en el schema, en el prompt del programador y en `fail.js`.

### Impacto

- El flujo no puede avanzar por sí solo.
- Obliga a inventar IDs o a editar `impl.json` a mano.
- Bloquea también el merge por la validación de `impl_done`.
- Es especialmente grave porque el CLI ya conoce el mapeo nombre → ID durante la creación (`createdTCs`).

### Propuesta de corrección

1. Separar la validación de `impl.json` en dos fases:
   - **Pre-creación:** `feature`, `files_modified`, existencia de archivos, `tests_run[].name/status`.
   - **Post-creación:** `tests_run[].jira_test_case_id`.
2. Tras crear los TCs, resolver el ID por nombre normalizado (misma regla que `matchMatrixTcId`) y actualizar `impl.json` o el objeto en memoria.
3. Reutilizar ese mapeo en la validación de `approve.js:582` y en `ensureFlag('impl_done')` del merge.
4. Mantener la idempotencia: un rerun no debe duplicar TCs ni IDs.

### Criterios de aceptación

- [ ] Con `tests_run` sin `jira_test_case_id`, Gate 2 crea los TCs antes de exigir el ID.
- [ ] Tras la creación, el ID queda resuelto y la validación de `approve.js:582` pasa.
- [ ] `approve merge` acepta el `impl.json` actualizado y no vuelve a bloquear.
- [ ] Un rerun de `approve tests` no duplica TCs ni cambia IDs ya resueltos.
- [ ] Si la creación de TCs falla, Gate 2 falla con el error de Jira y no marca verde.
- [ ] Se conserva la validación de `files_modified` y de existencia real de archivos.
- [ ] Test de orden: el gate no valida `jira_test_case_id` antes de la creación.
- [ ] Test de integración con Jira mockeado: creación → mapeo → validación final.

### Tests sugeridos

- Unitario de `checkTestsGate` o del schema partido: `tests_run` sin ID no debe fallar en la fase pre-creación.
- Integración de `approveTests` con `jira.createIssue` y `jira.addIssueLink` mockeados; verificar que el ID se escribe antes de la segunda validación.
- Regresión: si `createTestCasesFromMatrix` lanza, el gate termina en error y no en verde.

### Workaround actual del proyecto

Rellenar `jira_test_case_id` a mano o dejar `tests_run` vacío hasta después de crear los TCs. Ambos degradan la trazabilidad y obligan a re-ejecutar.

### Notas de validación

Deadlock confirmado por orden de llamadas y por el schema. La segunda validación (`approve.js:582`) no se menciona en el informe original, pero es relevante: mover solo la primera no resuelve el problema.

---

## BUG-1 — `applyArchDiff` concatena el diff al final de `architecture.md`

| Campo | Valor |
|---|---|
| **ID local** | BUG-1 |
| **Tipo** | Bug |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | Arquitectura / aplicación de diffs |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `architecture`, `diff`, `data-integrity` |
| **Bloquea** | Actualizaciones correctas de `docs/architecture.md` |

### Contexto

El CLI pide un `arch_diff.md` con `## Section Affected`, `### Remove` y `### Add`, y pide “cambios quirúrgicos, no reescribas secciones”. Sin embargo, `applyArchDiff` ignora la sección y hace un append del bloque `### Add` al final del documento.

### Reproducción

1. Ticket con `arch_impact: true`.
2. `arch_diff.md` con:

```md
## Section Affected
API

## Proposed Change
### Add
- Nuevo endpoint `POST /v1/things`.
```

3. `harness start PROJ-1` → opción `[A] Aprobar`.
4. Revisar `docs/architecture.md`.

### Observado

El contenido de `### Add` aparece al final del archivo, como apéndice. No se inserta bajo la sección `API` ni modifica la sección existente. Si hay `### Remove`, se aplica un `replace` silencioso: si el texto no coincide, no pasa nada y el diff se considera aplicado.

### Esperado

- Aplicar por anclas (sección o línea) usando `## Section Affected`.
- Insertar el `Add` en la sección correcta, preservando la jerarquía.
- Si el diff no es texto plano aplicable, **fallar** con un mensaje claro y no escribir.
- Si `Remove` no encuentra su objetivo, fallar o pedir confirmación explícita; nunca ignorarlo en silencio.

### Evidencia en código

| Archivo | Líneas | Qué hace |
|---|---|---|
| `src/architecture/detector.js` | 79-97 | Formato solicitado del `arch_diff.md` |
| `src/architecture/detector.js` | 121-123 | Extrae `Add`, `Remove` y `Section Affected` |
| `src/architecture/detector.js` | 134-139 | `arch.replace(toRemove, '')` sin verificar |
| `src/architecture/detector.js` | 143 | `arch = arch.trimEnd() + '\n\n' + toAdd + '\n'` |

### Impacto

- `architecture.md` se convierte en un registro de apéndices, no en una arquitectura vigente.
- Las decisiones nuevas no quedan donde los agentes las buscan.
- Un `Remove` fallido deja texto obsoleto y da falsa sensación de aplicación.
- El commit automático del CLI fosiliza el resultado.

### Propuesta de corrección

1. Parsear `## Section Affected` y localizar el heading correspondiente en `architecture.md`.
2. Aplicar `Remove` solo si el texto existe; si no, abortar con el fragmento buscado.
3. Insertar `Add` al final de la sección afectada, antes del siguiente heading de nivel igual o superior.
4. Si no hay sección, hay ambigüedad o el `Add` no es texto plano, abortar sin escribir.
5. Registrar en historial qué sección y qué acción se aplicaron.
6. Considerar idempotencia: si el mismo diff se aplica dos veces, no duplicar.

### Criterios de aceptación

- [ ] Un diff con `Section Affected: API` inserta el `Add` dentro de `## API`, no al final del archivo.
- [ ] Un `Section Affected` inexistente o ambiguo aborta con error claro y no modifica el archivo.
- [ ] Un `Remove` que no encuentra su texto aborta o exige confirmación; no se ignora.
- [ ] Un `Add` vacío o con placeholders (`{text to add}`) no se aplica.
- [ ] Reaplicar el mismo diff no duplica contenido.
- [ ] El historial registra sección, acción y resultado.
- [ ] Tests con fixtures: sección existente, sección inexistente, `Remove` fallido, diff duplicado.

### Tests sugeridos

- Unitario puro de `applyArchDiff` con un filesystem temporal.
- Caso feliz: `architecture.md` con dos secciones; el `Add` queda en la primera.
- Caso de error: no se escribe nada y se lanza un error accionable.

### Workaround actual del proyecto

Aplicar el diff con el agente arquitecto y dejar un marcador inocuo. Es manual y no escala.

### Notas de validación

Confirmado exactamente en `detector.js:143`. El `Remove` silencioso es un defecto adicional del mismo ticket.

---

## BUG-4 — Gate 2 decide por regex sobre el markdown de la matriz

| Campo | Valor |
|---|---|
| **ID local** | BUG-4 |
| **Tipo** | Bug |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | Gate 2 / QA matrix |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `gate-2`, `qa-matrix`, `false-negative` |
| **Bloquea** | Aprobación de matrices válidas con encabezados no ingleses |

### Contexto

`qa_matrix.json` ya se parsea para detectar matriz vacía, pero la decisión de “hay tests” se toma con una regex sobre `qa_matrix.md`. El formato del `.md` no está definido en el rol QA: el rol solo especifica el JSON. Por eso una matriz válida puede fallar por cómo se titula una sección.

### Reproducción

`qa_matrix.json`:

```json
{
  "feature": "PROJ-1",
  "automated_tests": [{ "name": "AT-1" }],
  "manual_tests": []
}
```

`qa_matrix.md`:

```md
# QA Matrix

## Matriz automatizada (1)
- AT-1 ...
```

Ejecutar `harness approve tests PROJ-1`.

### Observado

```text
QA matrix must contain at least one test (automated or manual)
```

La regex `/automated.tests?|automated_tests/i` no coincide con “Matriz automatizada”, y la de manual tampoco. El JSON sí tiene tests, pero el gate no lo usa para esta decisión.

### Esperado

Decidir por el JSON parseado:

- `automated_tests.length + manual_tests.length > 0` → hay tests.
- `=== 0` → matriz vacía, con la exención humana actual.

El `.md` puede seguir existiendo como artefacto para humanos, pero no debe decidir el gate. Si se mantiene, definir una plantilla canónica y no depender de palabras en inglés.

### Evidencia en código

| Archivo | Líneas | Qué hace |
|---|---|---|
| `src/gates/checkpoint.js` | 48-50 | Regex `automated.tests?` / `manual.tests?` sobre el `.md` |
| `src/gates/checkpoint.js` | 55-59 | Parsea el JSON solo para `emptyMatrix` |
| `src/scaffold/agentRoles.js` | 533-543 | El rol QA define el JSON, no el formato del `.md` |

### Impacto

- Falso negativo del gate: una matriz con 85 tests puede bloquearse por el título de una sección.
- El proyecto aprende a escribir “Automated Tests” para contentar al CLI, no por claridad.
- Es un fallo de robustez barato de corregir.

### Propuesta de corrección

1. Usar el JSON como única fuente de verdad para “hay/no hay tests”.
2. Mantener la comprobación de existencia del `.md` solo si se considera un artefacto humano obligatorio.
3. Si se mantiene el `.md`, documentar una plantilla y validarla por estructura, no por regex de palabras.
4. Conservar la semántica de exención humana para matriz vacía.

### Criterios de aceptación

- [ ] Matriz con tests en JSON y `.md` en español/inglés/otro idioma → Gate 2 pasa.
- [ ] Matriz vacía en JSON → Gate 2 exige exención humana, sin importar el texto del `.md`.
- [ ] Un `.md` que dice “automated tests” pero un JSON vacío **no** pasa como si tuviera tests.
- [ ] Tests con encabezados “Automated Tests”, “Matriz automatizada”, “Pruebas manuales” y sin encabezados.
- [ ] La decisión queda aislada en una función pura testeable.

### Tests sugeridos

- Unitario de la función de decisión con matrices JSON y `.md` variados.
- Regresión del caso reportado: 85 tests + “Matriz automatizada (85)”.
- Caso matriz vacía + `.md` con texto “automated”.

### Workaround actual del proyecto

Renombrar las secciones del `.md` a “Automated Tests” / “Manual Tests”. Es frágil y depende de un formato no documentado.

### Notas de validación

Confirmado. El agravante del formato no definido en el rol QA es clave: el gate exige algo que el propio CLI no especifica.

---

## BUG-5 — El generador de specs produce `design.md`/`tasks.md` inútiles

| Campo | Valor |
|---|---|
| **ID local** | BUG-5 |
| **Tipo** | Bug |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | Generación determinística de specs |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `specs`, `discovery`, `data-quality` |
| **Bloquea** | Specs útiles para implementar y revisar |

### Contexto

`generateSpecs` corre siempre al final de `harness start` y sobrescribe `requirements.md`, `design.md` y `tasks.md`. El generador no usa una fuente estructurada: aplica regex amplias al discovery completo. El resultado contiene rutas que no son archivos, prosa, archivos “no tocar” y tasks que son copias de encabezados.

### Reproducción

`discovery.md` de ejemplo:

```md
## 1. files impacted
- `src/foo/bar.js` (crear)
- `docs/architecture.md` (no tocar)
- `(triggers cron/databaseEvent/...) y`
- `00.000.000/0000-00`

## 2. functions impacted
- `doThing()`

## 7. DoR
- listo cuando todo pase
```

Ejecutar `harness start PROJ-1` y abrir `progress/PROJ-1/specs/`.

### Observado

`design.md`:

```md
### Archivos impactados
- `src/foo/bar.js`
- `docs/architecture.md`
- `(triggers cron/databaseEvent/...) y`
- `00.000.000/0000-00`
```

`tasks.md`:

```md
- [ ] T1: 1. files impacted — `src/foo/bar.js`, `docs/architecture.md`, `(triggers cron/databaseEvent/...) y` (M)
- [ ] T2: 2. functions impacted — ... (M)
- [ ] T3: 7. DoR — ... (M)
```

Problemas concretos:

- `PATH_RE` considera “archivo” cualquier backtick con `/`, sin extensión ni existencia.
- `buildDesign` aplica esa extracción al discovery completo, sin acotar a “files impacted”.
- Incluye archivos marcados “no tocar” y prosa con `/`.
- `buildTasks` convierte **cada** `##` en una task, incluidas “DoR”, “Edge cases”, etc.
- Todas las tasks reciben los mismos 3 primeros paths.
- `buildRequirements` solo usa EARS del ticket, `arch_signals` y `DA-xxx`; no incluye campos, firmas, contratos ni comportamiento.

### Esperado

Una de estas dos rutas:

1. **Fuente estructurada:** `discovery.json` con `fields[]`, `functions[]`, `contracts[]`, `tasks[]`, y que el generador consuma eso.
2. **Extracción acotada:** limitar `design` a la sección “files impacted” y a líneas que indiquen creación/modificación; excluir “no tocar”, prosa, fechas, IDs y ejemplos.

Además:

- `requirements.md` debe incluir criterios reales o “open question” explícita, no remitir todo a `architecture.md`.
- `tasks.md` debe contener tasks accionables, cada una trazable a un `R{n}`.
- Si no hay datos suficientes, es mejor fallar o marcar “open question” que generar ruido.

### Evidencia en código

| Archivo | Líneas | Qué hace |
|---|---|---|
| `src/specs/generator.js` | 8 | `PATH_RE`: cualquier backtick con `/` |
| `src/specs/generator.js` | 12-22 | `extractPaths` sin filtro de sección ni existencia |
| `src/specs/generator.js` | 65-95 | `buildRequirements` limitado a EARS + `arch_signals` + `DA-xxx` |
| `src/specs/generator.js` | 99-132 | `buildDesign` aplica `extractPaths` a todo el discovery |
| `src/specs/generator.js` | 136-162 | `buildTasks`: un `##` = una task; `paths.slice(0, 3)` |
| `src/commands/start.js` | 344-369 | `generateSpecs` corre siempre y sobrescribe los 3 archivos |

### Impacto

- El programador y el reviewer reciben specs que mezclan alcance real con ruido.
- Tasks no accionables y sin trazabilidad.
- El humano descubre el problema ticket a ticket.
- Al sobrescribirse siempre, no hay forma de que el agente corrija y persista sin pelear con el CLI.

### Propuesta de corrección

1. Definir el contrato de `discovery.json` con campos estructurados (`fields`, `functions`, `contracts`, `tasks`, `arch_signals`).
2. Hacer que `buildDesign`/`buildTasks` prefieran el JSON; el markdown queda como fallback.
3. Si se usa markdown, acotar por sección canónica (`files_impacted`, `functions_impacted`) y filtrar:
   - solo paths con extensión reconocible o existentes en el repo;
   - excluir líneas con “no tocar”, “do not touch”, “out of scope”;
   - excluir prosa, IDs, fechas y ejemplos.
4. Generar tasks desde `tasks[]` o desde acciones de creación/modificación, no desde headings.
5. Añadir trazabilidad `Task → R{n}` o marcar “open question”.
6. Evaluar `--force`/`--no-overwrite` para no pisar specs editados por un humano.

### Criterios de aceptación

- [ ] `design.md` solo lista archivos existentes o a crear; no incluye “no tocar”, prosa ni fechas.
- [ ] `design.md` acota la extracción a las secciones de archivos/funciones impactadas.
- [ ] `requirements.md` incluye campos, firmas o contratos relevantes, o “open question” explícita.
- [ ] `tasks.md` no genera una task por cada `##`; las tasks son accionables.
- [ ] Cada task traza a al menos un `R{n}` o queda marcada como open question.
- [ ] El fixture del ticket real produce specs sin ruido.
- [ ] Si no hay datos suficientes, el CLI falla o advierte; no inventa.
- [ ] Tests unitarios de `extractPaths`, `buildDesign`, `buildRequirements` y `buildTasks`.

### Tests sugeridos

- Fixture con backticks de prosa, “no tocar”, fechas y secciones DoR.
- Caso `discovery.json` estructurado: design/tasks salen del JSON, no del markdown.
- Caso sin `discovery.json` estructurado: fallback acotado y warnings.
- Regresión: no se pierden archivos reales de creación/modificación.

### Workaround actual del proyecto

Corregir los specs a mano después de `harness start`. El CLI los sobrescribe en el siguiente run.

### Notas de validación

Confirmado con una reproducción local del generador. El defecto es determinista y afecta a todos los tickets, no solo al caso reportado. Ver BUG-5b para un defecto adicional de la misma función.

---

## BUG-5b — `sectionBody` devuelve el grupo de captura del header, no el cuerpo

| Campo | Valor |
|---|---|
| **ID local** | BUG-5b |
| **Tipo** | Bug |
| **Prioridad** | P2 |
| **Severidad** | Medium |
| **Componente** | Generación de `design.md` |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `specs`, `regex`, `design` |
| **Bloquea** | Sección “Edge cases” correcta en `design.md` |

### Contexto

`buildDesign` extrae la sección de edge cases con `sectionBody(discoveryMd, '.{0,40}(edge|error|borde)s?.{0,40}')`. `sectionBody` construye una regex y devuelve `m[1]` asumiendo que es el cuerpo. Pero el header recibido contiene un grupo de captura `(edge|error|borde)`, que pasa a ser `m[1]`. El cuerpo real queda en `m[2]`.

### Reproducción

Discovery con:

```md
## 8. Edge cases
- vacío
- otro
```

Ejecutar el generador.

### Observado

La sección “Edge cases” de `design.md` contiene:

```text
Edge
```

No contiene `- vacío` ni `- otro`.

### Esperado

El cuerpo real de la sección (`- vacío`, `- otro`), o “open question” si no hay contenido.

### Evidencia en código

| Archivo | Líneas | Qué hace |
|---|---|---|
| `src/specs/generator.js` | 50 | `sectionBody` devuelve `m[1]` |
| `src/specs/generator.js` | 126 | Pasa un header con grupo de captura |

### Impacto

- `design.md` pierde los edge cases, que son justamente el contexto que el programador necesita.
- Es un falso “contenido” (la palabra “Edge”) que parece una sección válida.

### Propuesta de corrección

- Usar un grupo no capturante en el header: `(?:edge|error|borde)`.
- O hacer que `sectionBody` devuelva siempre el último grupo (`m[m.length - 1]`).
- O separar el header de la regex de cuerpo y no permitir grupos en el header.

### Criterios de aceptación

- [ ] `design.md` incluye el cuerpo de “Edge cases”, no la palabra del header.
- [ ] Si la sección no existe, se emite “open question”.
- [ ] Test de regresión con `## 8. Edge cases` y contenido.
- [ ] Test con “errors”, “bordes” y variantes en inglés/español.

### Tests sugeridos

- Unitario de `sectionBody` con headers que contienen grupos.
- Snapshot de `buildDesign` para un discovery con edge cases.

### Workaround actual del proyecto

Editar `design.md` a mano. Se pierde en el siguiente `start`.

### Notas de validación

Defecto no incluido en el informe original; detectado durante la validación. Conviene crearlo como ticket separado o como subtarea de BUG-5.

---

## BUG-6 — `createIssue` con `parent` bajo una Story devuelve 400 y reintenta en ruido

| Campo | Valor |
|---|---|
| **ID local** | BUG-6 |
| **Tipo** | Bug |
| **Prioridad** | P2 |
| **Severidad** | Medium |
| **Componente** | Jira / creación de test cases |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `jira`, `test-cases`, `hierarchy`, `noise` |
| **Bloquea** | No bloquea el merge; degrada jerarquía y logs |

### Contexto

Al crear test cases bajo una Story, el CLI envía `parent: { key: <Story> }`. Jira rechaza `parent` para ciertos tipos de issue (Test estándar bajo Story) con 400. El CLI reintenta sin `parent` y emite un aviso por cada TC. Con 87 TCs, son 87 peticiones fallidas y 87 avisos.

### Reproducción

1. Ticket padre de tipo Story (`PROJ-1`).
2. `qa_matrix.json` con varios tests.
3. `harness approve tests PROJ-1`.

### Observado

- Primer intento con `parent`: HTTP 400.
- Reintento sin `parent`: el TC se crea como issue de nivel superior.
- Un aviso por TC: `parent no soportado bajo PROJ-1 — creando <test> sin parent`.
- `getChildren(PROJ-1)` no devuelve esos TCs.
- El link `tests` sí se crea.

### Esperado

- Decidir por el `issuetype` del padre **antes** de crear: si no soporta `parent`, crear sin `parent` desde el primer intento.
- Si el padre es Epic (o un tipo que sí lo soporta), mantener `parent`.
- Un solo aviso resumen, no uno por TC.
- Mantener el link `tests` como fuente de trazabilidad.
- Exponer/documentar el mapeo nombre → `jira_test_case_id` por link.

### Evidencia en código

| Archivo | Líneas | Qué hace |
|---|---|---|
| `src/jira/testCases.js` | 163-177 | Intenta con `parent` y reintenta sin él si el 400 es por `parent` |
| `src/jira/testCases.js` | 179 | Crea el link `tests` |
| `src/jira/testCases.js` | 267-287 | `getLinkedTestCases` recupera TCs por link o por `issuetype Test` |
| `src/jira/testCases.js` | 229-235 | `matchMatrixTcId` mapea nombre normalizado → ID |
| `src/commands/approve.js` | 315-326 | `markGate2Automated` usa `createdTCs` + `linkedTcs` |

### Corrección al informe original

El informe afirma que “no hay mapeo nombre → `jira_test_case_id`”. **En 1.44.0 eso no es cierto:** el mapeo existe por link (`getLinkedTestCases`) y por `createdTCs` en el mismo run. El defecto real es el 400 + ruido + jerarquía plana, no la pérdida total de trazabilidad. No se debe “arreglar” un mapeo que ya funciona; sí se debe evitar el reintento fallido y preservar el link.

### Impacto

- 87 peticiones fallidas y 87 avisos por ticket.
- TCs fuera de la jerarquía de la Story.
- `getChildren` no los ve, lo que confunde a humanos y a herramientas que miran la jerarquía.
- El merge sigue funcionando porque usa links, pero el ruido oculta problemas reales.

### Propuesta de corrección

1. Consultar el `issuetype` del padre (ya se obtiene en otros flujos) y decidir:
   - si soporta `parent` → enviarlo;
   - si no → omitirlo desde el primer intento.
2. Centralizar la regla en una función pura `supportsParent(parentIssueType)` testeable.
3. Resumir los TCs sin `parent` en un solo aviso: `N test cases creados sin parent (Story no lo soporta); link tests aplicado`.
4. Mantener y testear el link `tests` y el mapeo por nombre.
5. Si el link falla, no dejar el TC huérfano silenciosamente: registrar el fallo.

### Criterios de aceptación

- [ ] Crear TCs bajo Story **no** genera un 400 por TC.
- [ ] Crear TCs bajo Epic sigue usando `parent`.
- [ ] Todos los TCs quedan linkeados con `tests`.
- [ ] `getLinkedTestCases` y el merge gate ven todos los TCs.
- [ ] El log tiene un resumen, no un aviso por TC.
- [ ] Rerun idempotente: no duplica TCs.
- [ ] Tests con Jira mockeado: padre Story, padre Epic, 400 real por label (no debe reintentar).

### Tests sugeridos

- Unitario de `isParentUnsupportedError` (ya existe) y de la nueva decisión por `issuetype`.
- Integración con `createIssue` mockeado: Story no llama con `parent`; Epic sí.
- Regresión: un 400 por label no se confunde con `parent`.

### Workaround actual del proyecto

Aceptar los avisos y la jerarquía plana; el link `tests` mantiene la trazabilidad. El informe original lo describe como falta de mapeo, pero el mapeo por link ya existe.

### Notas de validación

Confirmado el comportamiento de reintento. Corregida la consecuencia sobre el mapeo: sí existe en 1.44.0.

---

## FEATURE-7 — Punto de extensión para instrucciones del proyecto

| Campo | Valor |
|---|---|
| **ID local** | FEATURE-7 |
| **Tipo** | Feature |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | Scaffold / prompts de agentes |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `scaffold`, `agents`, `context`, `extensibility` |
| **Bloquea** | Que un proyecto declare sus propias convenciones sin editar prompts generados |

### Contexto

El scaffold crea `docs/conventions.md`, `docs/specs.md` y `docs/verification.md`, pero ningún rol los lee. Los prompts solo incluyen `docs/architecture.md` como documento de proyecto. Además, los roles dicen “si la información no está en los archivos listados bajo `## Input`, no existe para esta tarea”, así que `conventions.md` queda explícitamente fuera. Editar los prompts generados no es estable: se regeneran desde `src/scaffold/agentRoles.js`.

### Evidencia

| Archivo | Líneas | Qué hace |
|---|---|---|
| `src/scaffold/templates.js` | 59 | Declara `docs/conventions.md` |
| `src/scaffold/templates.js` | 97 | Declara `docs/specs.md` |
| `src/scaffold/templates.js` | 108 | Declara `docs/verification.md` |
| `src/scaffold/generator.js` | 16-18 | Escribe todas las plantillas |
| `src/scaffold/agentRoles.js` | 17, 25, 86, 204, 409, 500, 650 | Solo referencia `docs/architecture.md` |
| `src/config/loader.js` | 13-27 | Solo lee `harness.config.json`; no hay contexto de proyecto |

El hash `4935d1a` citado en el informe no es verificable en este entorno: no hay `.git` en `D:\github\harness-sdd-cli-v1.2` ni en el subdirectorio. El fondo del feature se confirma por código.

### Problema

Un proyecto no puede decir “lee también `docs/conventions.md`” sin editar prompts que el CLI regenera. El CLI crea documentación de convenciones y luego la ignora.

### Esperado

Que el proyecto declare sus documentos de contexto en un archivo **del proyecto**, por ejemplo:

```json
{
  "harness": {
    "context": ["docs/conventions.md", "docs/verification.md"]
  }
}
```

en `package.json`, o un `.harness/project.json` que el CLI mergee con su configuración. Los roles deben recibir esas rutas como input.

Alternativa mínima: que el propio scaffold haga que los roles lean los tres documentos que él mismo crea.

### Propuesta de corrección

1. Definir una fuente de contexto de proyecto (preferentemente `.harness/project.json` para no mezclar con `package.json`).
2. Validar que las rutas existan y estén dentro del repo.
3. Inyectar las rutas en los prompts generados, bajo `## Input` / `## Context scope`.
4. Hacer que `harness regenerate-agents` preserve la configuración del proyecto (no la pise).
5. Si un documento declarado no existe, advertir o fallar en `harness init` / `start`, no ignorarlo.
6. Documentar que el contexto es contenido del proyecto, no instrucciones del CLI; no debe poder sobrescribir guardrails.

### Criterios de aceptación

- [ ] Un proyecto puede declarar `context: ["docs/conventions.md"]` en `.harness/project.json` o `package.json`.
- [ ] Los prompts generados incluyen esas rutas en el input de los roles correspondientes.
- [ ] `harness regenerate-agents` no borra la configuración del proyecto.
- [ ] Una ruta inexistente produce un warning o error accionable.
- [ ] El scaffold, por defecto, hace que los roles lean los tres documentos que crea (o documenta claramente por qué no).
- [ ] Tests de merge de configuración y de generación de prompts.
- [ ] No se permite que el contexto del proyecto desactive guardrails del CLI.

### Tests sugeridos

- Unitario: merge de `.harness/project.json` + `harness.config.json`.
- Snapshot de prompt generado con `context` declarado.
- Caso ruta inexistente.
- Regresión: sin `context`, el prompt actual no cambia.

### Workaround actual del proyecto

Editar los prompts generados y volver a aplicarlos tras cada regeneración. Es frágil y no escala.

### Notas de validación

Confirmado por código. La evidencia del commit no es verificable aquí; no afecta al diagnóstico.

---

## FEATURE-8 — Gates declarados por el proyecto

| Campo | Valor |
|---|---|
| **ID local** | FEATURE-8 |
| **Tipo** | Feature |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | Configuración / Gate 1 y Gate 2 |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `config`, `gates`, `test-command`, `extensibility` |
| **Bloquea** | Verificaciones propias del proyecto sin editar un archivo generado |

### Contexto

`qa.test_command` se lee solo de `harness.config.json` (archivo del CLI). Un proyecto no puede añadir verificaciones propias sin editar un archivo generado, y no hay flag para pasar un comando puntual.

### Evidencia

| Archivo | Líneas | Qué hace |
|---|---|---|
| `src/commands/approve.js` | 378 | `hasTestCmd = Boolean(harnessForTests.qa?.test_command)` |
| `src/commands/approve.js` | 513 | `const testCmd = harnessForTests.qa?.test_command` |
| `src/commands/fail.js` | 606 | También lee solo `qa.test_command` |
| `src/config/schema.js` | 34-38 | `qa.test_command` con default `''` |
| `bin/harness.js` | 70-71, 94-95 | Solo `--timeout` y `--no-wait`; no hay `--test-command` |

No hay fallback a `package.json → scripts.test`. La única extensión existente es el `check` por test de `qa_matrix.json` (`matrixChecks.js`), que cubre verificaciones por test, no gates globales del proyecto.

### Esperado

- Si `qa.test_command` está vacío, usar `package.json → scripts.test` o `scripts["harness:test"]`.
- Aceptar `--test-command "<cmd>"` en `harness approve tests` (y evaluar `approve docs` / `fail`).
- Documentar la precedencia.

### Propuesta de corrección

Precedencia sugerida:

```text
--test-command  >  harness.config.json:qa.test_command  >  package.json:scripts["harness:test"]  >  package.json:scripts.test
```

Reglas:

1. Mostrar el comando efectivo antes de ejecutarlo (seguridad: se ejecuta con privilegios del usuario).
2. Si el comando falla, Gate 2 falla con salida recortada y código.
3. Si no hay comando y hay tests automatizados, mantener el scaffold Playwright rojo o exigir checks por test.
4. `--test-command ""` debe poder desactivar explícitamente el comando (si se decide soportarlo).
5. Aplicar la misma resolución en `fail` para que el loop de corrección use el mismo comando.

### Criterios de aceptación

- [ ] `qa.test_command` vacío + `scripts.test` presente → se usa `scripts.test`.
- [ ] `scripts["harness:test"]` tiene prioridad sobre `scripts.test`.
- [ ] `--test-command "<cmd>"` tiene prioridad sobre la configuración.
- [ ] El comando efectivo se imprime antes de ejecutarse.
- [ ] Un fallo del comando bloquea Gate 2 con diagnóstico.
- [ ] `fail` usa la misma resolución de comando.
- [ ] Tests de precedencia y de ausencia de comando.
- [ ] Documentación de la precedencia y del riesgo de ejecutar comandos del proyecto.

### Tests sugeridos

- Unitario de la función de resolución con combinaciones de flag/config/package.json.
- Integración de `approve tests` con un comando que falla y otro que pasa.
- Regresión: sin flag y sin config, se mantiene el comportamiento actual.

### Workaround actual del proyecto

Editar `harness.config.json` o confiar en los `check` por test de la matriz. El primero es un archivo del CLI; el segundo no cubre gates globales.

### Notas de validación

Confirmado. El `check` por test es un punto de extensión parcial que conviene mencionar, pero no sustituye esta feature.

---

## FEATURE-9 — Validar los artefactos que el CLI genera

| Campo | Valor |
|---|---|
| **ID local** | FEATURE-9 |
| **Tipo** | Feature |
| **Prioridad** | P2 |
| **Severidad** | Medium |
| **Componente** | Validación de specs y QA matrix |
| **Versión afectada** | 1.44.0 |
| **Estado** | Open |
| **Labels** | `cli`, `validation`, `specs`, `qa-matrix`, `guardrail` |
| **Bloquea** | Detección temprana de BUG-4 y BUG-5 |

### Contexto

El CLI escribe `specs/*.md` y `qa_matrix.md`/`qa_matrix.json` y no valida su forma. Los defectos de BUG-5 y de las matrices (checks vacíos, placeholders, `|| true`, asserts imposibles) se descubren a mano, ticket a ticket. `checkDocsGate` solo verifica que los archivos existan.

### Evidencia

| Archivo | Líneas | Qué hace |
|---|---|---|
| `src/gates/checkpoint.js` | 11-30 | `checkDocsGate` solo comprueba existencia |
| `src/config/schema.js` | 169-195 | `QAMatrixSchema`; `check` tiene default `''` |
| `src/qa/matrixChecks.js` | 14 | Omite silenciosamente tests sin `check` |
| `src/specs/generator.js` | 166-175 | Genera specs sin validar su forma |

Mitigación parcial existente: si hay tests automatizados y no hay `test_command`, se crea un scaffold Playwright que falla hasta implementarlo (`src/qa/scaffold.js:40-48`). No valida la forma de los artefactos ni los `check` vacíos.

### Esperado

Validación integrada al escribir/leer:

- `requirements.md` con requisitos reales, no solo placeholders.
- `design.md` solo con archivos existentes o a crear.
- `tasks.md` con traza a `R{n}`.
- `qa_matrix.json` con `check` no vacío y ejecutable en el 100% de los `automated_tests`.
- Fallar en el gate con el defecto exacto, no generar el archivo y dejar que el humano lo note.

### Propuesta de corrección

1. Añadir una capa de validación pura (`validateSpecs`, `validateQaMatrix`) que devuelva errores estructurados.
2. Ejecutarla:
   - al escribir los specs en `start`;
   - al leer la matriz en Gate 2;
   - en `harness check`/`doctor` si existe un comando de diagnóstico.
3. Reglas mínimas:

| Artefacto | Regla | Dónde falla |
|---|---|---|
| `requirements.md` | Al menos un `R{n}` con criterio verificable; sin placeholders | Gate docs |
| `design.md` | Solo archivos existentes o marcados como “a crear”; sin “no tocar” | Gate docs |
| `tasks.md` | Cada task traza a `R{n}` o es open question | Gate docs |
| `qa_matrix.json` | 100% de `automated_tests` con `check` no vacío | Gate tests |
| `qa_matrix.json` | `check` sin placeholders (`TBD`, `TODO`, `<...>`, `|| true`, `exit 0` sin assert) | Gate tests |

4. Si la validación falla, no escribir el archivo o escribirlo en cuarentena y bloquear el gate con el defecto exacto.
5. Permitir una excepción humana explícita y registrada, igual que la matriz vacía.

### Criterios de aceptación

- [ ] `start` no escribe specs inválidos sin avisar; el gate los rechaza con detalle.
- [ ] `design.md` con “no tocar” o prosa falla.
- [ ] `tasks.md` sin traza `R{n}` falla o marca open question.
- [ ] `qa_matrix.json` con un `automated_test.check` vacío falla en Gate 2.
- [ ] `check` con placeholders conocidos falla con el nombre del test y el comando.
- [ ] La exención humana queda registrada en el historial.
- [ ] Tests de cada regla con fixtures positivos y negativos.
- [ ] La validación es pura y reutilizable por `start`, `approve docs`, `approve tests` y `doctor`.

### Tests sugeridos

- Fixtures de specs válidos/inválidos.
- Matriz con 85 tests y uno sin `check`.
- Matriz con `check: "true"`, `check: "|| true"`, `check: "exit 0"`.
- Regresión: una matriz vacía sigue permitiendo la exención humana.

### Workaround actual del proyecto

Revisión manual de cada ticket. Es exactamente el coste que el informe quiere eliminar.

### Notas de validación

Confirmado. Esta feature es la red de seguridad que habría cazado BUG-4 y BUG-5; conviene implementarla después de corregirlos para no validar contra un generador defectuoso.

---

## Dependencias y secuencia sugerida

1. **BUG-2** — desbloquea ejecutar el resto en agentes/CI.
2. **BUG-3** — desbloquea el avance de Gate 2 y el merge.
3. **BUG-1** — evita corromper `architecture.md`.
4. **BUG-5 + BUG-5b** — evita generar specs inútiles desde el inicio.
5. **BUG-4** — barato y elimina falsos negativos del gate.
6. **BUG-6** — reduce ruido y mejora jerarquía; no bloquea el merge.
7. **FEATURE-7** — contexto de proyecto, independiente.
8. **FEATURE-8** — gates de proyecto, independiente.
9. **FEATURE-9** — validación preventiva; hacerla después de BUG-4/BUG-5 para no fijar reglas sobre artefactos defectuosos.

## Fuera de alcance

- La fricción de `twenty-sdk@2.29.0` y el conocimiento operativo del proyecto de origen.
- La creación real de issues en Jira.
- La ejecución del CLI o de sus tests.
- Estimaciones de esfuerzo y asignaciones.

---

## Implementación realizada

| Ticket | Cambios principales | Tests |
|---|---|---|
| **BUG-2** | `src/cli/prompt.js`: una sola regla (TTY pregunta; no interactivo exige flag/env). Sin defaults dispersos. `--no-wait` solo controla esperas; `--yes` solo defaults seguros fuera de gates. Flags en `start`, `approve` y `run`. | `tests/cli/prompt.test.js` |
| **BUG-3** | Gate 1 crea los TCs al aprobar la matriz y anota `qa_matrix.json` con `jira_test_case_id`; Gate 2 solo ejecuta/marca. `impl.json` vuelve a exigir el ID. | `tests/gates/checkTestsGate.test.js`, `tests/jira/testCases.test.js`, `tests/jira/createTestCases.test.js` |
| **BUG-1** | `applyDiffToArchitecture` aplica por `## Section Affected`; `Remove` obligatorio si se declara; `Add` dentro de la sección; falla explícitamente si el `Add` trae headings de sección o si `Section Affected` lista varias; idempotente. | `tests/architecture/applyDiff.test.js` |
| **BUG-4** | Gate 2 decide por `qa_matrix.json`; el `.md` deja de decidir. JSON ilegible falla con error accionable. | `tests/gates/checkTestsGate.test.js` |
| **BUG-5** | `discovery.json` es el contrato máquina (`fields/functions/contracts/behavior/tasks`); el generador no infiere archivos desde prosa. Rol discovery y schema actualizados; sin fallback regex. | `tests/specs/generator.test.js`, `tests/integration_v1.js` |
| **BUG-5b** | `sectionBody` devuelve el cuerpo real (sin depender de grupos de captura del header) y acepta encabezados numerados. | `tests/specs/generator.test.js` |
| **BUG-6** | TCs siempre link `tests`, nunca `parent`: desaparecen el 400, el retry y los avisos por TC. | `tests/jira/createTestCases.test.js`, `tests/jira/testCases.test.js` |
| **FEATURE-7** | Los roles con `## Input` reciben `docs/conventions.md`, `docs/specs.md` y `docs/verification.md`; el leader los lee en su primer paso. Sin manifest nuevo. | `tests/scaffold/prompts.test.js` |
| **FEATURE-8** | `src/qa/testCommand.js`: `--test-command` > `qa.test_command` > `package.json harness:test` > `scripts.test`, usado por `approve` y `fail`. | `tests/qa/testCommand.test.js` |
| **FEATURE-9** | `src/qa/artifactValidator.js`: Gate 1 valida specs (R{n}, sin “no tocar”, traza) y Gate 2 exige `check` no vacío/no-placeholder en automated. | `tests/qa/artifactValidator.test.js`, `tests/gates/checkTestsGate.test.js` |
| **BUG-10** | El validador solo rechaza placeholders explícitos (`<placeholder>`, `<...>`, `...` solo, `TODO`/`TBD`) y no-ops de comando completo; ya no confunde comparadores JS, datos de fuzz ni ramas `process.exit(0)`. | `tests/qa/artifactValidator.test.js` |
| **GAP-11** | `spec_author` documenta el formato obligatorio de requirements/design/tasks; test de que `generateSpecs` emite specs que cumplen `validateSpecs`. | `tests/scaffold/prompts.test.js`, `tests/specs/generator.test.js` |
| **BUG-12** | Los scripts de `package.json` se ejecutan como `npm run <script>` (no el cuerpo suelto), para que npm prepare `node_modules/.bin` en el PATH. | `tests/qa/testCommand.test.js` |
| **BUG-13** | Ciclo de vida matriz↔TC: hash de matriz aprobada, reconciliación create/update/retire en Gate 1/2, Gate 3 valida solo la matriz y bloquea hash obsoleto. Retiro = deslinkear + `harness:retired` + comentario, sin borrar. Sin comando nuevo. | `tests/jira/reconcile.test.js`, `tests/jira/applyReconciliation.test.js`, `tests/gates/checkMergeGate.test.js` |

También actualizados `DOCS.md`, `CHANGELOG.md` y las recetas de `sessionCommands.js`.

---

## Implementación PRYE9Q2-18 — validación del reporte de bugs

Fecha: 2026-11-03. Versión: **1.50.0**. Alcance: CLI (Jira + Git se mantienen).

| Ticket | Cambio | Tests |
|---|---|---|
| BUG-14/15/27 | `artifactValidator`: parser de tasks con complejidad/trazas múltiples/`[x]`; rechazo de open questions y trazas inexistentes; validación de manuales (steps/expected) y nombres duplicados. | `tests/qa/artifactValidator.test.js` |
| BUG-17 | `discovery/validator`: claves machine requeridas (arrays vacíos válidos); `runner.js` las documenta en `current.md`. | `tests/discovery/validator.test.js` |
| BUG-16 | `specs/writer`: specs existentes se conservan sin copia paralela; `*.generated.md` viejos se limpian; `--force-specs`. | `tests/specs/writer.test.js` |
| BUG-28 | Gate 3 exige exención registrada para matriz vacía y usa `matrixDeclaresTests` para matrices con tests. | `tests/gates/checkMergeGate.test.js` |
| PREV-1 | `selectPassedAutomated` no marca todos por verde global; `--trust-global-tests` explícito. | `tests/jira/selectPassed.test.js`, `tests/integration_v1.js` |
| BUG-13 | Tooling protegido en auto-stash; `stash apply --include-tooling`; fallback de checkout falla claro; `regenerate-agents` backup/`--check`. | `tests/git/branches.test.js`, `tests/scaffold/agentArtifacts.test.js` |
| BUG-22 | `doctor` y `start` detectan deriva de prompts; `regenerate-agents --check`. | `tests/scaffold/agentArtifacts.test.js` |
| FEATURE-21/BUG-18 | Rerun de arch aplicado no pide `--arch`; `arch_signals` no se vuelcan como R2 si se aplicó. | `tests/architecture/applyDiff.test.js`, `tests/specs/generator.test.js` |
| BUG-26 | `promote --approve`/`--non-interactive`. | `tests/graphify/promote.test.js` |
| PREV-2/PREV-3 | Playwright headless por defecto; retry no bloquea sin TTY/worker. | `tests/qa/playwright.test.js`, `tests/gates/retryLoop.test.js` |
| A4/FEATURE-20 | Base branch configurable; `context_docs` configurable y lecciones incluidas. | `tests/git/branches.test.js`, `tests/scaffold/prompts.test.js` |
| BUG-19/23/24 | Graphify: error visible, `upsert`, metadata `category`, fallback de nivel 2, índice completo con `git ls-files`. | suite + integración |
| NOTE-1/2/3, A5/A8 | Checklist de Gate 1, nivel no soportado con exit 1, doctor de hooks, hooks no destructivos, aviso de `main` local adelantado. | suite + integración |
| OBS-30 | Menús interactivos restaurados en todos los flujos de sesión. Sin TTY, sin `--non-interactive` y sin decisión explícita se sale con exit 3; `run` ya no autoaprueba matriz, re-aprobación ni merge. | `tests/cli/prompt.test.js`, `tests/commands/runArgs.test.js`, `tests/scaffold/prompts.test.js` |
| OBS-31 | QA sin Bash: no genera scripts ni sondea el entorno. Matriz consolidada por `artifact`, con `covers` obligatorio para cobertura y `checks` múltiples dentro de un TC; Gate 1 valida antes de crear TCs. | `tests/qa/artifactValidator.test.js`, `tests/qa/matrixChecks.test.js`, `tests/scaffold/prompts.test.js` |

Validación ejecutada: `npm test` (223 tests) y `npm run test:integration` (140 checks) en verde.

También implementado: exit code `2` para handoff (“instrucciones escritas, esperando agente”) en
`approve docs/tests --no-wait`; `run` lo trata como espera, no como fallo.

### Cierre de issues abiertos tras 1.45.0

| ID | Estado | Cambio |
|---|---|---|
| OPEN-1 | Fixed | `fail` acepta `--non-interactive`, `--reason`, `--actual`, `--environment`, `--proceed` y `--parent`; sin TTY usa flags o draft. |
| OPEN-2 | Fixed | Gate 2 falla si un verde global no identifica los tests de la matriz; `--trust-global-tests` es la excepción explícita. |
| OPEN-3 | Fixed | `graphify-index` informa indexados/omitidos/fallos y sale con código 1 si hubo fallos. |
| OPEN-4 | Ya corregido en 1.45.0 | Sin TTY/worker hace un intento; 1.45.1 además respeta `HARNESS_NONINTERACTIVE=1`. |
| OPEN-5 | Fixed parcial | `graphify-index --level 3` reindexa el core global; nivel 4 sigue no soportado con error explícito. |
| OPEN-6 | Fixed | `graphify-index` y `doctor` advierten hooks ausentes/desactualizados. |
| OPEN-7 | Fixed | `project.base_branch` se pasa a `checkoutTicketBranch` en `start`, `approve`, `fail`, `unblock`, `resume` y `pause`. |

Validación final (1.50.0): `npm test` 265/265 y `npm run test:integration` 141/141.

### Grafo real (1.46.0)

| Cambio | Estado |
|---|---|
| Nodos/aristas en `~/.harness_core/graph.json` | Implementado |
| Aristas desde `related`, frontmatter y `core relate` | Implementado |
| Expansión 1-hop con ciclos y presupuesto | Implementado |
| `core list/show/graph/relate` | Implementado |
| `promote --name/--applies-to/--related` | Implementado |
| Contexto inyectado en todos los handoffs | Implementado |
| Core remoto/exportación | Fuera de alcance (sigue local) |
| OBS-17 | Fixed: `core audit` + `/harness-tests` pide bootstrap de docs existentes. |
| OBS-18 | Fixed: `core relate` en recetas de tests y core-template. |
| OBS-19 | Fixed: `doctor --fix` instala hooks sin TTY. |
| OBS-20 | Fixed: `could not be found` → `collection_not_found`. |
| OBS-21 | Fixed: chunking + resumen completo de fallos; sin límite 50 KB. |
| OBS-22 | Fixed: tooling/estado excluido del índice. |
| OBS-23 | Fixed: metadata `source_version` y hash del artefacto. |
| OBS-24 | Fixed: se indexa ficha + artefacto por chunks. |
| OBS-25 | Fixed: árbol canónico `docs/core/` para fichas. |
| OBS-26 | Fixed: `graphify-index --level 2` purga chunks de archivos excluidos/legacy; conserva los de archivos que fallaron. |
| OBS-27 | Fixed: frontmatter solo crea aristas de claves de relación; `scope` ya no genera nodo fantasma. |
| OBS-28 | Fixed: `start` no crea `*.generated.md`; conserva el canónico y limpia copias previas. |
| OBS-29 | Fixed: excluye specs legacy por ticket, test-results/build y indexa archivos no versionados. |
| OBS-30 | Fixed: menús interactivos conservados en todos los flujos de sesión; sin TTY y sin decisión explícita, checkpoint exit 3. `run` no autoaprueba matriz, re-aprobación ni merge. |
| OBS-31 | Fixed: QA sin Bash, matriz por artefacto con `covers`/`checks`; Gate 1 valida cobertura y trazabilidad antes de crear TCs. |
| OBS-32 | Fixed: Gate 1 exige `artifact` no vacío y `covers` explícito en tests automatizados; el fallback de texto ya no aplica. |
| OBS-33 | Fixed: prompt QA declara que Read sigue permitido; la prohibición de leer secretos/node_modules/CLI es de contrato, no sandbox. |
| OBS-34 | Fixed: `qa_matrix.md` se genera desde el JSON en Gate 1/Gate 2; la cobertura humana coincide con la validada. |
| OBS-35 | Reabierto y corregido en 1.50.0: la aprobación usa el menú OpenCode y las flags existentes; ya no exige TTY. |
| OBS-36 | Fixed: QA es dueño único de Playwright para UI automatizada; Gate 1 exige suite real sin TODOs y se eliminó el scaffold que el programador rellenaba. |
| OBS-37 | Fixed: QA escribe solo `qa_matrix.json`; el CLI genera el `.md`. `artifact`/`covers` son obligatorios en automatizados y el fallback de texto queda solo para manuales. |
| OBS-38 | Fixed: validación AST de Playwright (cuerpo vacío/skip/sin aserciones/tautologías) y hash de suite aprobada comparado en Gate 2/3; un cambio exige re-aprobación. |
| OBS-39 | Fixed: rechaza `test.only`, `expect()` sin matcher y tautologías null/boolean; acepta `assert.*`. Helpers externos: aserción inline documentada. |
| OBS-40 | Fixed: si el test command resuelto ejecuta Playwright y el ticket no tiene suite, se omite; los matrix checks siguen. |
| OBS-41/42/43 | Fixed: gates sin TTY; menú OpenCode vía question y las flags existentes, sin comando ni artefacto nuevo. Recetas actualizadas. |
| OBS-44 | Fixed: sin `qa_matrix.approved.json`; hash/modo en `feature_list.json` → `qa_approval`. |
| OBS-45 | Fixed: `qa_matrix.md` es una vista generada por Gate 1/2 desde el JSON; no es estado ni requiere comando de sync. |
| OBS-46 | Fixed: un solo backup `.harness/agents/backup/latest` sobrescrito; `.gitignore` incluye la carpeta. |

### Observaciones PRYE9Q2-18 en 1.45.2

| ID | Estado | Nota |
|---|---|---|
| OBS-1 | Sin cambio (ya cubierto) | `start` advierte drift de prompts desde 1.45.1; la observación corresponde a lectura de código anterior. |
| OBS-2 | Diseño | `component` cubre código reutilizable; un tipo `template` requiere contrato propio. |
| OBS-3 | Diseño | `/harness-tests` pide promoción al core y Gate 2 advierte `.core.md` ausente; no se auto-promueve. |
| OBS-4 | Fixed | `collection_not_found` separado de `query_failed`. |
| OBS-5 | Feature pendiente | No hay hooks de validación por gate; sigue `qa.test_command`/`check`. |
| OBS-6 | Sin cambio (ya cubierto) | Gate 2 falla un verde global no atribuible desde 1.45.1. |
| OBS-7 | Intencional | `--level 4` falla con exit 1; un nivel no soportado no debe fingir éxito. |
| OBS-8 | Fixed | `progress/` excluido del índice; nivel 2 consulta component/decision/lesson/guideline/general. |
| OBS-11 | Datos del proyecto | El core solo tiene lo que se promueve; `/harness-tests` ya pregunta por la promoción. |
| OBS-12 | Fixed | Contexto nivel 3 hasta 6000 caracteres; nivel 2 hasta 1200. |
| OBS-13 | Fixed | `harness core list` y `harness core show <nombre>`. |
| OBS-14 | Parcial | `graphify-index --level 3` reindexa todas las versiones; `core list` muestra disco. El core sigue siendo local. |
| OBS-15 | Fixed | `promote --name` y `--applies-to`; metadata en disco e índice. |
| OBS-16 | Parcial | `promote --related` y visualización de relaciones; no hay grafo automático. |

---

_Documento generado como backlog local simulado. Los IDs y campos imitan un sistema de tickets, pero no crean ni modifican issues en Jira._

---

# Backlog local — PRYE9Q2-18: robustez de ejecución y validación

> **Naturaleza:** backlog local en Markdown. No crea issues en Jira, no invoca `harness`, no modifica código.
> **Fuente:** reporte `/harness-tests PRYE9Q2-18`, validación de sesión, logs de shell y estado del repo.
> **Versión analizada:** `harness-sdd-cli` **1.50.0**; OpenCode **2.0.29**; proyecto `mm-crm-v1`.
> **Fecha:** 2026-11-05.
> **Regla de tiempo:** espera de cola sin proceso: **120 s**; proceso huérfano: **10-30 s**; ejecución: **60-180 s** según tipo. Ningún tool puede quedar 30-50 minutos.
> **Regla de atribución:** un timeout de infraestructura **no** es fallo de código y **no** dispara un agente de corrección.

## Convenciones

- **P0:** bloquea el cierre, pierde estado o deja el flujo en una espera irrecuperable.
- **P1:** produce falsos verdes/rojos, repite trabajo o bloquea la validación normal.
- **P2:** ruido, acoplamiento o deuda operativa.
- Los comandos de reproducción son ilustrativos.
- Los tickets de infraestructura se clasifican como `tool_queue_timeout`, `tool_timeout`, `environment_blocked` o `validator_false_positive`; **no** como `test_failed`.
- Los IDs de esta sección son nuevos y no colisionan con el backlog anterior: `BUG-47` a `BUG-56`, `FEATURE-22` a `FEATURE-24`.

### Política de tiempos

| Situación | Límite | Acción |
|---|---:|---|
| Tool encolado sin PID raíz | **120 s** | Abortar la llamada, liberar cola, marcar `tool_queue_timeout` |
| Proceso padre terminó y un hijo mantiene stdio | **10-30 s** | Matar árbol, devolver exit del padre |
| Comando estático/lectura | **60 s** | Matar árbol, marcar `tool_timeout` |
| Check DB/API | **120 s** | Matar árbol, diagnóstico de entorno |
| Migración/build/install | **180 s** | Matar árbol; solo ampliable con `long_running` explícito |
| Lock de base | **15-30 s** | Fallar como `environment_blocked`, no como test |

Ningún ticket acepta 30-50 minutos por defecto.

## Resumen del backlog

| Orden | ID local | Tipo | Prioridad | Severidad | Título | Reporte |
|---:|---|---|---|---|---|---|
| 1 | **BUG-47** | Bug | P0 | Blocker | El runner de shell confunde cola/stdio con ejecución y bloquea 30-50 min | Tiempos |
| 2 | **BUG-48** | Bug | P0 | Blocker | `approve merge` falla después de mergear y deja el ticket fuera del tablero | §7 |
| 3 | **BUG-49** | Bug | P0 | High | El auto-stash arrastra `node_modules` y oculta el estado del ticket | #6/#12 |
| 4 | **BUG-50** | Bug | P1 | High | Los checks de matriz no explican por qué fallan | #4 |
| 5 | **BUG-52** | Bug | P1 | High | La matriz re-ejecuta 54 checks sin selección por impacto | #2 |
| 6 | **BUG-53** | Bug | P1 | High | Graphify indexa todo el repo de forma bloqueante en cada commit | #1 |
| 7 | **BUG-54** | Bug | P1 | High | El validador de requisitos produce falsos positivos por formato | #9 |
| 8 | **BUG-55** | Bug | P1 | High | Los checks no se validan antes de ejecutarse | #10 |
| 9 | **BUG-56** | Bug | P2 | Medium | No hay detección de checks duplicados y el reporte exagera el solapamiento | #7 |
| 10 | **FEATURE-22** | Feature | P1 | High | La cobertura no distingue prueba viva, estática y manual | #3/#8 |
| 11 | **FEATURE-23** | Feature | P2 | Medium | Los checks dependen de contenedores, DB, token y schema hardcodeados | #11 |
| 12 | **FEATURE-24** | Feature | P2 | Medium | Telemetría de cola/ejecución/modelo y clasificación sin auto-agente | Tiempos |
| 13 | **BUG-57** | Bug | P1 | High | Un check con precondición no cumplida se reporta como fallo del producto | #13 |
| 14 | **BUG-58** | Bug | P2 | Medium | Los stashes del CLI se acumulan sin limpieza segura | #12 |

---

> **Validación 2026-11-05:** los 12 tickets de este backlog se validaron contra `src/` de **1.50.0**. Resultado: 8 confirmados, 3 parcialmente mitigados y 1 pendiente de diseño. BUG-57 se añadió después desde el informe del proyecto (#13). Evidencia y criterios en “Validación de tickets pendientes” al final del documento.

## BUG-47 — El runner de shell confunde cola/stdio con ejecución y bloquea 30-50 min

| Campo | Valor |
|---|---|
| **ID local** | BUG-47 |
| **Tipo** | Bug |
| **Prioridad** | P0 |
| **Severidad** | Blocker |
| **Componente** | Runner de shell / tool execution |
| **Versión afectada** | 1.50.0 + OpenCode 2.0.29 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `tool-runner`, `stdio`, `timeout`, `queue`, `windows` |
| **Bloquea** | Subagentes, matriz, migraciones y diagnóstico de fallos |

### Contexto

El 52 % del tiempo de un subagente y el 30 m de una migración no fueron ejecución: fueron espera de la herramienta. El comando de migración generó su salida a las 19:32:22 y terminó a las 19:32:28 (**6 s reales**); el tool call figuraba iniciado desde las 19:01:51. El comando de Python se lanzó a las 18:57:04 y terminó a las 18:57:05 (**1 s real**), aunque el tool call figuraba iniciado a las 18:05:18.

La herramienta espera EOF de stdout/stderr, no el exit real del proceso. Si un hijo o alias de Windows mantiene los descriptores abiertos, el tool queda esperando y las llamadas siguientes se encolan.

### Condiciones observadas

- Windows + PowerShell 5.1.
- OpenCode 2.0.29.
- Comando con alias de Windows Store (`python` no instalado).
- Comando con `bash`/`docker exec` y procesos hijos.
- Sin timeout efectivo o con timeout que no mata el árbol completo.
- Subagente que espera el resultado y bloquea al padre.

### Observado

- `spec_author`: 52 m 38 s; 47 s de modelo; 51 m 49 s de cola/stdio; 1 s de ejecución.
- `programador`: 39 m 52 s; 1 m 58 s de modelo; 38 m 11 s de cola; migración real de 6 s.
- No hubo errores de PostgreSQL ni locks registrados; `log_lock_waits=off`.
- El reporte lo llamó “latencia de modelo”; era espera de herramienta.

### Esperado

- Si hay proceso real, mostrar avance y respetar el límite del tipo de comando.
- Si no hay proceso real, abortar a los **120 s**.
- Si el padre terminó y un hijo mantiene stdio, matar el árbol en **10-30 s**.
- Resolver por `exit`, no por `close`.
- No permitir 30-50 minutos por defecto.

### Propuesta de corrección

1. En `runShellCommand`:
   - resolver por `exit`;
   - cerrar/destruir stdout/stderr;
   - matar el árbol (`taskkill /T /F` en Windows);
   - timeout por check.
2. En OpenCode:
   - actualizar/verificar 2.2.5;
   - si persiste, watchdog de tool encolado;
   - no usar `python`, `Start-Process`, background ni here-strings interactivos.
3. Registrar `queued_at`, `spawned_at`, `finished_at`, PID raíz, hijos y comando exacto.
4. Clasificar `tool_queue_timeout`, `tool_timeout`, `environment_blocked` sin lanzar agente.

### Criterios de aceptación

- [ ] Tool encolado sin PID raíz se aborta a los 120 s.
- [ ] Hijo huérfano se mata en 10-30 s.
- [ ] Check estático >60 s, DB/API >120 s o migración/build/install >180 s se aborta con diagnóstico.
- [ ] Un proceso vivo y silencioso no se mata antes de su límite; se muestra progreso.
- [ ] Un timeout de herramienta no crea una tarea de corrección.
- [ ] El comando de Python inexistente falla en <2 s.
- [ ] Dos comandos consecutivos no generan una cola de 30 min.
- [ ] Se guarda el árbol de procesos y el comando exacto al abortar.

### Tests sugeridos

- Comando que lanza un hijo background y termina.
- Comando inexistente (`python`) y salida 1.
- Comando silencioso de 60 s con proceso vivo.
- Tool encolado sin proceso.
- Dos comandos consecutivos.
- Verificación de que no se invoca al agente en `tool_queue_timeout`.

### Workaround actual

Reintentar el comando después de matar procesos huérfanos; no es aceptable como solución.

### Notas de validación

Confirmado con timestamps de `session_message`, archivos `.out` y log de OpenCode. No se reprodujo el bug en un entorno controlado; sí se demostró que los comandos reales fueron de segundos.

---

## BUG-48 — `approve merge` falla después de mergear y deja el ticket fuera del tablero

| Campo | Valor |
|---|---|
| **ID local** | BUG-48 |
| **Tipo** | Bug |
| **Prioridad** | P0 |
| **Severidad** | Blocker |
| **Componente** | Gate 3 / cierre de ticket |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `merge`, `checkout`, `stash`, `atomicity`, `state` |
| **Bloquea** | Cierre correcto de tickets y continuidad del tablero |

### Contexto

El PR #17 está mergeado en `origin/main`, pero `approve merge` terminó con exit 1 porque el `checkout` local falló por `.claude/settings.json` y `opencode.json`. No se creó tag, no se marcó Done y el bookkeeping quedó pendiente. El registro de `PRYE9Q2-18` no está en la lista actual: quedó dentro de `stash@{0}` en estado `in_progress`.

### Esperado

- Antes del merge: verificar que se puede volver a la rama base, crear tag y completar bookkeeping.
- Si no se puede, **no iniciar el merge**.
- Después del merge: cerrar sí o sí; si falla una integración externa, reintentar automáticamente y dejar bloqueo visible.
- No aceptar “mergeado, cierre pendiente” como éxito.
- Reintento idempotente: detectar PR ya mergeado y completar cierre.

### Criterios de aceptación

- [ ] Un PR mergeado termina con Done, tag y bookkeeping.
- [ ] Si el workspace no permite el checkout, el merge no se inicia.
- [ ] Un fallo de checkout posterior no se reporta como “merge falló”.
- [ ] Un rerun detecta el PR mergeado y completa el cierre.
- [ ] El ticket queda visible en `feature_list.json`, nunca solo en un stash.
- [ ] Test con checkout bloqueado por untracked.

### Tests sugeridos

- Simular `.claude/settings.json` untracked y base que lo trackea.
- Simular PR ya mergeado y cleanup fallido.
- Verificar tag y Done.
- Verificar que no se duplica el merge.

### Workaround actual

Mover/eliminar los untracked, restaurar el stash y completar el cierre a mano. No es aceptable como flujo normal.

---

## BUG-49 — El auto-stash arrastra `node_modules` y oculta el estado del ticket

| Campo | Valor |
|---|---|
| **ID local** | BUG-49 |
| **Tipo** | Bug |
| **Prioridad** | P0 |
| **Severidad** | High |
| **Componente** | Git / auto-stash |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `git`, `stash`, `node_modules`, `state`, `recovery` |
| **Bloquea** | Continuidad del ticket y del entorno |

### Contexto

`stash@{0}` contiene 8.892 entradas, de las cuales 8.865 son `node_modules`. `node_modules/typescript` ya no existe y el siguiente chequeo de tipos puede dar rojo falso. Además, `feature_list.json` con `PRYE9Q2-18` quedó dentro del stash, no en el tablero actual.

### Esperado

- El stash no incluye `node_modules`, `test-results`, `.twenty/output` ni artefactos generados.
- El estado del ticket queda visible.
- Restaurar un stash no borra dependencias.
- `git status` y `git stash list` son claros.
- Los stashes aplicados se pueden limpiar de forma segura.

### Criterios de aceptación

- [ ] Auto-stash no incluye dependencias ni artefactos.
- [ ] `node_modules` está fuera del índice o ignorado.
- [ ] El ticket sigue visible durante el merge.
- [ ] Reinstalar dependencias es suficiente para volver a verificar.
- [ ] Test de stash con `node_modules` y `feature_list`.

### Tests sugeridos

- Stash con `node_modules` y un archivo de estado.
- Verificar que el stash no contiene `node_modules`.
- Verificar que `typescript` sigue disponible.
- Verificar que `feature_list` sigue visible.

---

## BUG-50 — Los checks de matriz no explican por qué fallan

| Campo | Valor |
|---|---|
| **ID local** | BUG-50 |
| **Tipo** | Bug |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | QA matrix / `runMatrixChecks` |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `qa`, `diagnostics`, `matrix`, `observability` |

### Contexto

Los 54 checks no emiten mensaje. El CLI muestra el comando y el exit code, pero no “qué se esperaba”, “qué se obtuvo” ni “dónde mirar”. En una corrida con 53 fallos, 53 fueron opacos.

### Esperado

- Cada check debe emitir un mensaje mínimo de fallo.
- El CLI debe imprimir nombre del check, esperado, obtenido y comando.
- Los checks que no puedan dar detalle deben declararlo y fallar con un mensaje explícito.

### Criterios de aceptación

- [ ] Un check que falla imprime una causa legible.
- [ ] El `current.md` conserva el detalle, no solo el comando.
- [ ] Un check sin salida no se considera “sin información”: el CLI lo marca.
- [ ] Test con un check que sale 1 sin salida.
- [ ] Test con un check que sale 1 con `expected/actual`.

### Tests sugeridos

- Check `exit 1` silencioso.
- Check con stderr.
- Check con JSON de error estructurado.

---

## BUG-52 — La matriz re-ejecuta 54 checks sin selección por impacto

| Campo | Valor |
|---|---|
| **ID local** | BUG-52 |
| **Tipo** | Bug |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | QA matrix / ejecución |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `qa`, `matrix`, `performance`, `impact-map` |

### Contexto

Cinco corridas completas costaron ~10 m 50 s. En varias, el único check con información nueva era `AT-GATE-INSTALL`; en otra no había cambios de código. `artifact`/`covers` existen, pero no se usan para decidir qué ejecutar.

### Esperado

- Mapa de impacto por archivo/artefacto.
- Ejecutar solo checks afectados y los globales mínimos.
- Reintentar solo los fallidos.
- Opción explícita de “correr todo”.

### Criterios de aceptación

- [ ] Cambiar solo `impl.json` no ejecuta los 54 checks.
- [ ] Cambiar una migración ejecuta los checks de esa migración y los DB afectados.
- [ ] Un retry no repite checks verdes.
- [ ] Existe `--full` para forzar todo.
- [ ] Test de mapa de impacto.

### Tests sugeridos

- Solo `impl.json`, solo una migración, solo `package.json`.
- Retry con un fallo.
- `--full` explícito.

---

## BUG-53 — Graphify indexa todo el repo de forma bloqueante en cada commit

| Campo | Valor |
|---|---|
| **ID local** | BUG-53 |
| **Tipo** | Bug |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | Graphify / hooks |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `graphify`, `hooks`, `performance`, `commit` |

### Contexto

`post-commit` y `post-merge` ejecutan `graphify-index --level 2`, que recorre todo el repo, parte en chunks y re-embebe sin caché. El commit queda bloqueado ~16 m; un merge puede pagar 3-4 pasadas.

### Esperado

- Indexar solo archivos modificados.
- Caché por hash/contenido.
- Indexación en segundo plano o cola.
- Commit no bloqueante.
- Estado del índice visible.

### Criterios de aceptación

- [ ] Un commit no espera el indexado.
- [ ] Solo se re-embeben archivos nuevos/modificados.
- [ ] Archivos borrados se purgan.
- [ ] Si Ollama/Chroma no están disponibles, el commit no se bloquea.
- [ ] Test de índice incremental.

### Tests sugeridos

- Commit de un archivo.
- Commit sin cambios.
- Archivo borrado.
- Servicio de embeddings caído.

---

## BUG-54 — El validador de requisitos produce falsos positivos por formato

| Campo | Valor |
|---|---|
| **ID local** | BUG-54 |
| **Tipo** | Bug |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | `artifactValidator` / requisitos |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `qa`, `validator`, `regex`, `false-positive` |

### Contexto

`- R4.16 (temporal):` es un requisito válido, pero el regex solo acepta `- R4.16:`. El CLI reporta “requisito inexistente” y manda a un agente a editar la spec. El síntoma actual está corregido, pero el validador sigue siendo frágil.

### Esperado

- Aceptar formatos razonables o diagnosticar “formato de requisito inválido”.
- Nunca reportar “requisito inexistente” por un paréntesis.
- El error debe indicar línea y formato esperado.

### Criterios de aceptación

- [ ] `- R4.16 (temporal):` se acepta o se reporta como formato, no como inexistente.
- [ ] El error incluye línea y patrón.
- [ ] No se crea una tarea de corrección por este falso positivo.
- [ ] Test con variantes de formato.

### Tests sugeridos

- `- R4.16:`, `- R4.16 (temporal):`, `- R4.16 - temporal:`.
- Requisito realmente inexistente.

---

## BUG-55 — Los checks no se validan antes de ejecutarse

| Campo | Valor |
|---|---|
| **ID local** | BUG-55 |
| **Tipo** | Bug |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | `artifactValidator` / `matrixChecks` |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `qa`, `checks`, `lint`, `preflight` |

### Contexto

Un `gate()` con aridad rota llegó a ejecución y produjo `42703 column "undefined"`. El CLI no valida sintaxis ni aridad antes de correr.

### Esperado

- Validar forma del check antes de ejecutarlo.
- Rechazar comandos mal formados con nombre de check y línea.
- Un check roto no debe parecer un fallo del producto.

### Criterios de aceptación

- [ ] Check con aridad rota falla en preflight.
- [ ] El error identifica check y comando.
- [ ] No se ejecuta ningún check inválido.
- [ ] Test de check válido, inválido y placeholder.

### Tests sugeridos

- `gate()` con 4 argumentos.
- `node -e` con sintaxis rota.
- Check válido.

---

## BUG-56 — No hay detección de checks duplicados y el reporte exagera el solapamiento

| Campo | Valor |
|---|---|
| **ID local** | BUG-56 |
| **Tipo** | Bug |
| **Prioridad** | P2 |
| **Severidad** | Medium |
| **Componente** | QA matrix / deduplicación |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `qa`, `duplicates`, `matrix`, `measurement` |

### Contexto

Hay solapamiento real entre V8/V9/V10 y entre vectores, pero no se reprodujo el Jaccard 1,00 del reporte. V7 ya no ejecuta sus 14 vectores; V8/V9/V10 comparten escenario pero validan cosas distintas.

### Esperado

- Detectar comandos idénticos y near-duplicates.
- No borrar pruebas que validan contratos distintos.
- Reportar el costo real antes de consolidar.

### Criterios de aceptación

- [ ] Comandos idénticos se marcan.
- [ ] Near-duplicates se reportan para revisión, no se borran solos.
- [ ] La consolidación conserva cobertura.
- [ ] Test con duplicado exacto y con checks distintos.

### Tests sugeridos

- Dos tests con el mismo comando.
- Dos tests con preludio común y asserts distintos.

---

## BUG-57 — Un check con precondición no cumplida se reporta como fallo del producto

| Campo | Valor |
|---|---|
| **ID local** | BUG-57 |
| **Tipo** | Bug |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | QA matrix / contrato de ejecución |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `qa`, `precondition`, `not-run`, `false-red` |

### Contexto

Un check que no puede ejecutarse porque su precondición de estado ya está satisfecha (versión ya instalada, migración aplicada, seed existente, lock de otra corrida) se contaba como `test_failed`. El gate quedaba rojo y el loop pedía a un agente corregir código sano.

### Resuelto

- La matriz puede declarar `precondition` (string o `{ command, reason }`). Si el comando sale ≠ 0, el check no se ejecuta y se reporta `not_run`.
- Un check puede salir con código `78` y `{"harness":"not_run","reason":"..."}` para declarar la misma condición.
- `retryLoop` devuelve `NOT_RUN`, no lanza agente y escribe un aviso de infraestructura/estado en `current.md`.
- Gate 2 no se pone verde por `not_run`: exige decisión humana con `--accept-not-run "<motivo>"`, que queda registrada en `history.md`.
- Una matriz sin `precondition` se comporta exactamente como antes.

### Criterios de aceptación

- [x] Un check con precondición no cumplida no cuenta como fallo del producto.
- [x] El gate no se marca verde; queda `not_run` explícito.
- [x] El humano ve el motivo y decide con `--accept-not-run`.
- [x] No se lanza un agente para corregir código sano.
- [x] Sin declaración, el comportamiento es el de 1.50.0.

### Tests

`tests/qa/matrixChecks.test.js`, `tests/qa/artifactValidator.test.js`, `tests/gates/retryLoop.test.js`.

---

## BUG-58 — Los stashes del CLI se acumulan sin limpieza segura

| Campo | Valor |
|---|---|
| **ID local** | BUG-58 |
| **Tipo** | Bug |
| **Prioridad** | P2 |
| **Severidad** | Medium |
| **Componente** | Git / auto-stash |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `git`, `stash`, `cleanup`, `safety` |

### Contexto

El CLI nunca hacía `stash drop` de sus propios `harness-auto-stash`; se acumulaban entradas huérfanas. Dejar el borrado solo al humano mantiene el riesgo y no escala.

### Resuelto

- `harness stash prune` borra solo stashes del CLI que sean **demostrablemente redundantes**:
  - su contenido ya está en `HEAD`, o
  - son duplicados exactos de otro stash más reciente.
- Nunca aplica, reemplaza ni borra archivos del working tree.
- Si el working tree está sucio o el stash contiene untracked, se conserva.
- `--dry-run` muestra qué borraría sin tocar nada.
- `harness doctor --fix` y el cierre de `approve merge` ejecutan la limpieza segura cuando el árbol está limpio.

### Criterios de aceptación

- [x] Un stash ya contenido en HEAD se elimina sin tocar archivos.
- [x] Un stash con cambios no integrados se conserva.
- [x] Un stash con untracked se conserva.
- [x] Un árbol sucio bloquea la limpieza automática.
- [x] `--dry-run` no borra.
- [x] La limpieza automática solo corre en puntos seguros.

### Tests

`tests/git/stashPrune.test.js`.

---

## FEATURE-22 — La cobertura no distingue prueba viva, estática y manual

| Campo | Valor |
|---|---|
| **ID local** | FEATURE-22 |
| **Tipo** | Feature |
| **Prioridad** | P1 |
| **Severidad** | High |
| **Componente** | QA matrix / cobertura |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `qa`, `coverage`, `static`, `live`, `manual` |

### Contexto

Hay 64 requisitos cubiertos nominalmente, 0 sin test, pero varios solo con checks estáticos. La UI, la autorización real y la idempotencia del install no tienen prueba automática viva. El reporte dice 7 requisitos solo estáticos; mi conteo actual da 9.

### Esperado

- Clasificar cada check como `static`, `live-db`, `live-api`, `live-ui` o `manual`.
- El reporte de cobertura muestra la categoría.
- No aceptar 100 % si un requisito de comportamiento solo tiene estático.
- Manual no cuenta como automatizado.

### Criterios de aceptación

- [ ] La matriz declara tipo de check.
- [ ] El resumen muestra cobertura por categoría.
- [ ] Un requisito de comportamiento sin check vivo no se reporta como 100 %.
- [ ] Test de varios tipos de cobertura.

### Tests sugeridos

- Requisito solo estático.
- Requisito con DB.
- Requisito solo manual.
- Requisito mixto.

---

## FEATURE-23 — Los checks dependen de contenedores, DB, token y schema hardcodeados

| Campo | Valor |
|---|---|
| **ID local** | FEATURE-23 |
| **Tipo** | Feature |
| **Prioridad** | P2 |
| **Severidad** | Medium |
| **Componente** | QA checks / entorno |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `qa`, `environment`, `config`, `portability` |

### Contexto

Los checks usan `twenty-db-1`, `twenty`, `default`, `localhost:3100`, token de `~/.twenty/config.json`, `ORDER BY nspname LIMIT 1` y labels con acento. Funciona en esta máquina; no necesariamente en otra.

### Esperado

- Configuración por proyecto para contenedor, DB, schema, API y token.
- Errores claros de “entorno no disponible”.
- Sin hardcodes en checks generados.

### Criterios de aceptación

- [ ] Los checks leen configuración del proyecto.
- [ ] Un entorno distinto funciona sin editar checks.
- [ ] Un entorno ausente falla como `environment_blocked`.
- [ ] Test con nombres de contenedor/DB alternativos.

### Tests sugeridos

- Config alternativa.
- DB apagada.
- Token ausente.

---

## FEATURE-24 — Telemetría de cola/ejecución/modelo y clasificación sin auto-agente

| Campo | Valor |
|---|---|
| **ID local** | FEATURE-24 |
| **Tipo** | Feature |
| **Prioridad** | P2 |
| **Severidad** | Medium |
| **Componente** | Observabilidad / ejecución |
| **Versión afectada** | 1.50.0 |
| **Estado** | Fixed — 2026-11-05 |
| **Labels** | `cli`, `observability`, `timeout`, `queue`, `telemetry`, `false-positive` |

### Contexto

El reporte llamó “latencia de modelo” a la duración total de un turno que incluía herramientas. No hay forma de distinguir cola, ejecución, modelo y humano. Un timeout de infraestructura se puede confundir con un test fallido.

### Esperado

- Registrar por separado `queued_at`, `spawned_at`, `finished_at`, `exit_code`, PID e hijos.
- Mostrar “encolada”, “ejecutando” o “bloqueada”, no “pensando”.
- Clasificar `tool_queue_timeout`, `tool_timeout`, `environment_blocked`, `test_failed`.
- No lanzar agente ante errores de infraestructura.
- Reporte de tiempos separado.

### Criterios de aceptación

- [ ] El usuario ve la diferencia entre cola y ejecución.
- [ ] Un timeout de infraestructura no abre tarea de código.
- [ ] El reporte separa modelo/tool/humano.
- [ ] Se guarda el árbol de procesos al abortar.
- [ ] Test de clasificación de estados.

### Tests sugeridos

- Tool encolado, tool ejecutando, tool fallido.
- Reporte con tiempos sintéticos.
- Verificar que no se invoca al agente en error de infraestructura.

---

## Dependencias y secuencia sugerida

1. **BUG-47 + BUG-49** — detener colas y recuperar estado/dependencias.
2. **BUG-48** — cierre atómico; no seguir mergeando con estado sucio.
3. **BUG-54 + BUG-55** — eliminar falsos positivos antes de más subagentes.
4. **BUG-50 + BUG-52 + BUG-53** — diagnóstico, matriz selectiva e indexado.
5. **FEATURE-22 + BUG-56** — cobertura real y deduplicación medida.
6. **FEATURE-23 + FEATURE-24** — portabilidad y observabilidad.

## Fuera de alcance

- Crear issues reales en Jira.
- Sincronizar con otro sistema.
- Investigar la espera de 60 m del menú: fue ausencia de respuesta, no un defecto del CLI.
- Estimar esfuerzo o asignar personas.
- Modificar código en esta propuesta.

---

## Validación de tickets pendientes (2026-11-05)

> **Alcance:** validación estática de `BUG-47`…`BUG-56` y `FEATURE-22`…`FEATURE-24` contra `src/` de **1.50.0**. No se reproducen los síntomas de runtime del proyecto `mm-crm-v1` (contenido del stash, tiempos de cola, 54 checks, versión 0.0.55, PR #17): este workspace no contiene ese proyecto ni su `.git`.
>
> **Tests de soporte:** `npm test -- --runInBand tests/qa/artifactValidator.test.js tests/qa/matrixChecks.test.js tests/gates/checkTestsGate.test.js tests/git/branches.test.js tests/graphify/indexer.test.js` → **5 suites · 61 tests · 61 passed**.

| Ticket | Veredicto | Evidencia estática | Criterio incumplido / qué falta |
|---|---|---|---|
| **BUG-47** | Confirmado | `src/qa/shell.js:6` timeout por defecto de **10 min**; `:24` solo `proc.kill()` (no mata el árbol); `:33` resuelve por `close`. `src/agents/runner.js:86` usa **30 min** y `:118` también resuelve por `close`. | Resolver por `exit`, matar el árbol, límites 60/120/180 s, watchdog de cola y timestamps. |
| **BUG-48** | Parcial | El merge ocurre en `src/commands/approve.js:1476` y el checkout a base recién en `:1508`. Persisten `exit 1` post-merge en `:1616` (bump) y `:1627` (catch general). Mitigaciones: `findMergedPR` (`:1426`), tag idempotente (`:1597`), detección de marcadores (`:1696`). | No se verifica el checkout a base **antes** de mergear; un fallo posterior deja Done/tag/bookkeeping pendientes. |
| **BUG-49** | Confirmado | `src/git/branches.js:215-221` excluye solo `AUTO_STASH_KEEP` y `PROTECTED_TOOLING_PATHS`; no excluye `node_modules`, `test-results`, `.twenty/output` ni artefactos. Con `stash push -u`, los archivos trackeados se arrastran. | Excluir dependencias/artefactos y cubrirlo con un test de stash. |
| **BUG-50** | Parcial | `src/qa/matrixChecks.js:51-57` guarda los últimos 500 caracteres en `failedTests`; `src/gates/retryLoop.js:167-173` los inyecta en `current.md`. En consola solo se imprime el comando (`matrixChecks.js:49`) y `errors` no incluye la salida. | Falta causa legible inmediata, `expected/actual` y marcar explícitamente un check sin salida. |
| **BUG-52** | Confirmado | `src/qa/matrixChecks.js:34-58` ejecuta todos los checks de la matriz. No hay mapa de impacto, retry selectivo ni flag `--full` en `src/`. | Mapa de impacto, ejecutar solo checks afectados/fallidos y `--full` explícito. |
| **BUG-53** | Confirmado | `src/graphify/hooks.js:21-22` instala `post-commit`/`post-merge` con `graphify-index --level 2` síncrono. `src/graphify/indexer.js:177-222` recorre todo `git ls-files` y re-embebe cada archivo; no hay caché por hash. | Indexación incremental, caché, ejecución en segundo plano y commit no bloqueante. |
| **BUG-54** | Confirmado | `src/qa/artifactValidator.js:11`: `REQUIREMENT_LINE_RE` exige `- R4.16:`. `- R4.16 (temporal):` no se reconoce y el error no indica línea ni patrón. El rol sí documenta el formato estricto (`src/scaffold/agentRoles.js:309`). | Aceptar formatos razonables o diagnosticar “formato inválido” con línea y patrón, sin reportar “inexistente”. |
| **BUG-55** | Confirmado | `src/qa/artifactValidator.js:169-171` solo rechaza placeholders/no-ops. `src/qa/matrixChecks.js:50` ejecuta el comando directamente, sin validar sintaxis ni aridad. La validación AST existente cubre Playwright (`src/qa/playwrightSuite.js`), no los checks de matriz. | Preflight de forma/sintaxis/aridad antes de ejecutar y error con check y comando. |
| **BUG-56** | Confirmado | `src/qa/artifactValidator.js:148,188` detecta solo nombres duplicados. No hay detección de comandos idénticos, near-duplicates ni reporte de solapamiento. | Detectar duplicados exactos y near-duplicates; reportar costo antes de consolidar. |
| **FEATURE-22** | Parcial | Ya existe separación `automated_tests`/`manual_tests`, pero `src/config/schema.js:199-234` no tiene categoría `static`/`live-db`/`live-api`/`live-ui`; `src/qa/matrixMarkdown.js:23-39` no reporta categoría. | Clasificar cada check y no reportar 100 % si un requisito de comportamiento solo tiene estático. |
| **FEATURE-23** | Pendiente de diseño | `src/config/schema.js:36-40` solo configura `qa.test_command`; no hay configuración de contenedor, DB, schema, API ni token para checks. | Configuración por proyecto y errores `environment_blocked` en lugar de hardcodes. |
| **FEATURE-24** | Confirmado | `src/qa/shell.js` y `src/agents/runner.js` devuelven solo `{ code, output }`; no registran `queued_at`/`spawned_at`/`finished_at`/PID/hijos ni clasifican `tool_queue_timeout` vs `test_failed`. | Telemetría separada de cola/ejecución/modelo y clasificación sin auto-agente. |

**Resumen:** 8 confirmados · 3 parciales · 1 no verificable en el CLI · 1 pendiente de diseño. Los 10 tickets del primer backlog siguen `Fixed` según su resumen e “Implementación realizada”; no se reabren.

---

## Orden de ejecución propuesto

> Criterio: primero desbloquear la ejecución y evitar pérdida de estado; después eliminar falsos positivos y mejorar el diagnóstico; al final, rendimiento, cobertura, portabilidad y telemetría. No se arregla rendimiento ni cobertura sobre un runner o un cierre de tickets que todavía no son confiables.

| # | Ticket | Por qué en este punto | Depende de |
|---:|---|---|---|
| 1 | **BUG-47** | Bloqueo raíz: sin resolver por `exit`, matar el árbol y respetar timeouts, cualquier validación posterior puede colgarse. Deja ya los campos mínimos de telemetría (`queued_at`, `spawned_at`, `finished_at`, PID). | — |
| 2 | **BUG-49** | Evita que el auto-stash siga arrastrando `node_modules` y estado del ticket. Se hace antes de BUG-48 para reducir los checkout fallidos que este tendrá que manejar. | BUG-47 |
| 3 | **BUG-48** | Cierre atómico: preflight del checkout **antes** de mergear y cierre idempotente después. No debe depender solo de BUG-49; es defensa en profundidad. | BUG-49 |
| 4 | **BUG-54** | Cambio pequeño y aislado: deja de mandar agentes a corregir requisitos que sí existen por un paréntesis. Reduce ruido antes de tocar la matriz. | — |
| 5 | **BUG-55** | Preflight de checks: rechaza comandos rotos antes de ejecutarlos. Debe ir antes de BUG-50/BUG-52 para no ejecutar ni seleccionar checks inválidos. | BUG-54 |
| 6 | **BUG-50** | Diagnóstico de checks: sin causa legible, BUG-52 solo haría más rápida la opacidad. Aprovecha la salida que ya captura `failedTests`. | BUG-55 |
| 7 | **BUG-52** | Selección por impacto y retry selectivo. Solo tiene sentido cuando los checks se validan y fallan con diagnóstico. | BUG-50, BUG-55 |
| 8 | **BUG-53** | Graphify incremental/no bloqueante. Es independiente del núcleo; puede ejecutarse en paralelo desde que termine BUG-48. | — (paralelo) |
| 9 | **BUG-56** | Duplicados/near-duplicates. Se apoya en el mapa de impacto y en el preflight para reportar solapamiento real, no para borrar cobertura. | BUG-52, BUG-55 |
| 10 | **FEATURE-22** | Clasificar cobertura `static`/`live-db`/`live-api`/`live-ui`/`manual`. Se hace cuando la matriz ya es estable y diagnosticable. | BUG-50, BUG-55 |
| 11 | **FEATURE-23** | Configuración portable de contenedor/DB/schema/API/token. Usa las categorías de FEATURE-22 para saber qué checks necesitan entorno vivo. | FEATURE-22 |
| 12 | **FEATURE-24** | Telemetría completa y clasificación sin auto-agente. Consolida los campos de BUG-47 y debe contemplar la indexación en background de BUG-53. | BUG-47, BUG-53 |
| 13 | **BUG-57** | Contrato `not_run` para precondiciones de estado; sin esto, `app:install` no repetible sigue pareciendo un fallo del producto. | BUG-55 |
| 14 | **BUG-58** | Limpieza segura de stashes redundantes; no aplica ni reemplaza archivos del working tree. | BUG-49 |

### Fases

1. **Fase 1 — Confiabilidad de ejecución (P0):** BUG-47 → BUG-49 → BUG-48. ✅ completada 2026-11-05.
2. **Fase 2 — Falsos positivos y diagnóstico (P1):** BUG-54 → BUG-55 → BUG-50. ✅ completada 2026-11-05.
3. **Fase 3 — Rendimiento y consistencia (P1/P2):** BUG-52 → BUG-53 → BUG-56. ✅ completada 2026-11-05.
4. **Fase 4 — Cobertura, portabilidad y observabilidad (P1/P2):** FEATURE-22 → FEATURE-23 → FEATURE-24. ✅ completada 2026-11-05.
5. **Fase 5 — Contratos de ejecución y limpieza (P1/P2):** BUG-57 → BUG-58. ✅ completada 2026-11-05.

### Pistas paralelas

- **BUG-53** puede ir en paralelo con la fase 2/3: toca `graphify/hooks.js` e `indexer.js`, no la matriz.
- **BUG-54** es independiente y puede adelantarse al inicio de la fase 2.
- **FEATURE-23** puede empezar como diseño mientras se implementa FEATURE-22.
- **No paralelizar BUG-48 con BUG-49:** comparten stash/checkout y conviene estabilizar primero el stash.
- **No empezar BUG-52 antes de BUG-55:** seleccionar checks sin validarlos propaga comandos rotos más rápido.

### Criterio de salida por fase

- **Fase 1:** un merge completo termina con Done/tag/bookkeeping; un comando con hijo huérfano se aborta en el límite; el stash no contiene `node_modules`.
- **Fase 2:** un requisito con formato válido no genera tarea; un check roto falla en preflight; un check que sale 1 explica esperado/obtenido.
- **Fase 3:** un cambio en `impl.json` no ejecuta 54 checks; un commit no espera 16 min de indexado; se reportan duplicados sin borrar cobertura.
- **Fase 4:** la cobertura distingue prueba viva/estática/manual; un entorno alternativo funciona sin editar checks; el reporte separa cola/ejecución/modelo.

---

## Implementación fase 1 (2026-11-05)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **BUG-47** | Fixed | `src/utils/process.js`: resolución por `exit`, stdio destruido, árbol matado (`taskkill /T /F` / grupo POSIX), timeouts 60/120/180 s, `idleTimeoutMs` (10 min por defecto para agentes), `queueTimeoutMs` (120 s), `outcome`, `signal`, `command`, `pid`, `queue_ms`, `exec_ms` y captura del árbol al abortar. `src/scaffold/watchdogArtifacts.js` genera plugin OpenCode (timeout de shell tools + telemetría) y hook Claude (`harness-tool-event.mjs` + settings). Telemetría JSONL opt-in con `HARNESS_TELEMETRY=1`. | `tests/qa/shell.test.js`, `tests/scaffold/watchdogArtifacts.test.js` |
| **BUG-49** | Fixed | `AUTO_STASH_EXCLUDE` + `isAutoStashExcluded`: `node_modules`, `test-results`, `playwright-report`, `coverage`, `dist`, `target`, `.next`, `.cache` y `.twenty/output` quedan fuera del stash. | `tests/git/branches.test.js` |
| **BUG-48** | Fixed | `findBaseCheckoutBlockers` / `preflightMergeClosure` bloquean el merge **antes** de iniciarlo; `progress/<ticket>/merge_state.json` persiste `merged/tag/done/bookkeeping/closure_pending`; `--resume-closure` completa el cierre sin repetir el merge; `retryTransient` reintenta solo errores transitorios de `createTag`; el cierre pendiente sale con código 1 y no imprime “Done”. | `tests/git/branches.test.js`, `tests/state/mergeState.test.js`, `tests/utils/retry.test.js` |

**Validación ejecutada:** `npm test` → **304/304**; `npm run test:integration` → **142/142**.

**Límites que quedan abiertos:**
- **BUG-47:** el plugin de OpenCode aplica timeout a shell tools, registra telemetría y vigila colas por eventos con política `observe`/`enforce`. Si la versión no expone el evento de tool pendiente, degrada sin romper la sesión; los agentes lanzados por el CLI sí tienen watchdog de inactividad y cola.
- **BUG-47 (Claude):** el hook registra telemetría; para enforcement de tools nativas hay que usar el runner del CLI o un wrapper. No se fuerza un timeout de tool nativa desde el hook.
- **BUG-48:** el reintento automático cubre solo errores transitorios del tag; una transición Jira fallida sigue resolviéndose con el rerun idempotente (`--resume-closure`).

---

## Implementación fase 2 (2026-11-05)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **BUG-54** | Fixed | `REQUIREMENT_LINE_RE` acepta `- R4.16:`, `- R4.16 (temporal):`, `- R4.16 [temporal]:` y `- R4.16 - temporal:`. `findMalformedRequirementLines` reporta “formato de requisito inválido” con número de línea y patrón, en vez de “requisito inexistente”. Se relajó la exigencia de encabezado `## R{n}` cuando ya hay líneas válidas. | `tests/qa/artifactValidator.test.js` |
| **BUG-55** | Fixed | `src/qa/checkPreflight.js` valida: `node -e` y archivos `.js` con Babel; `gate()` con más de 3 argumentos o `undefined`; SQL de `psql/mysql/sqlite -c/-e` (`undefined`, comillas y paréntesis); y `bash/sh -c` con `-n`. `runMatrixChecks` no ejecuta checks inválidos y `validateQaMatrix` los rechaza en Gate 1, antes de crear TCs. | `tests/qa/checkPreflight.test.js`, `tests/qa/matrixChecks.test.js`, `tests/qa/artifactValidator.test.js` |
| **BUG-50** | Fixed | `summarizeCheckOutput` extrae causa legible (últimas líneas o `expected/actual` de JSON); `runMatrixChecks` imprime la causa, la incluye en `errors` y en `failedTests`, y marca explícitamente `sin salida`. `retryLoop` ya la inyecta en `current.md`. | `tests/qa/matrixChecks.test.js` |

**Validación ejecutada:** `npm test` → **311/311**; `npm run test:integration` → **142/142**.

**Límite residual:**
- **BUG-55:** el validador SQL es conservador (no un parser SQL completo): cubre `undefined`, comillas y paréntesis, que es el fallo reportado. En Windows se valida `cmd /c` de forma conservadora y PowerShell con parse-only (`pwsh`/`powershell`); si el parser no está disponible, `runMatrixChecks` reporta `preflight omitido` y el check sigue con el watchdog normal. En POSIX se usa `bash -n`/`sh -n` cuando existe.

---

## Riesgo y mitigación — watchdog de cola OpenCode (Opción A)

El watchdog por eventos de OpenCode puede fallar si el evento de “tool pendiente” no existe, cambia de forma o llega tarde. Mitigaciones implementadas en `.harness/runtime/watchdog-policy.mjs` y el plugin generado:

1. **Modo observe por defecto:** `HARNESS_WATCHDOG_MODE=observe` registra `queued_at`/`started_at` sin interrumpir. Solo tras validar datos reales se activa `enforce`.
2. **Capability detection:** en `setup`, detectar versión/hooks/eventos disponibles. Si falta el evento de cola, el plugin degrada a timeout de shell + telemetría y `doctor` lo reporta; no rompe la sesión.
3. **Interrupción conservadora:** solo interrumpir si hay tool pendiente, no hay `execute.before`, no hay heartbeat y se superó `queue_timeout_ms`. Preferir cancelación de tool; `ctx.session.interrupt` es el último recurso.
4. **Idempotencia:** timers y marcas por `sessionID + toolCallID`; un solo intento por tool. Limpiar al recibir `execute.before`/`execute.after`/error.
5. **Circuit breaker:** máximo un interrupt por sesión cada 10 minutos; si se repite, desactivar enforcement para esa sesión y reportar `tool_queue_timeout` sin bucles.
6. **Nunca lanzar desde el hook:** si la interrupción falla, registrar telemetría y dejar que el CLI/doctor decida; un plugin no debe tumbar las tools.
7. **Exenciones explícitas:** `long_running`, `HARNESS_WATCHDOG_DISABLE=1` y sesiones pausadas por el usuario.
8. **Pruebas de política:** observer no interrumpe, enforce interrumpe una vez, circuit breaker corta el segundo intento, y un `queued` tardío tras `execute.before` se ignora. Cubierto en `tests/scaffold/watchdogArtifacts.test.js`.
9. **Rollback:** `harness regenerate-agents` restaura los artefactos; `doctor --fix` puede retirar el plugin si causa problemas.

---

## Deuda técnica registrada

| ID | Origen | Deuda | Por qué se difiere | Mitigación actual | Disparador para pagarla |
|---|---|---|---|---|---|
| **TD-1** | BUG-47 / Claude Code | Enforcement de timeout en tools nativas de Claude Code. El hook solo registra telemetría; no puede matar ni cancelar una tool nativa. | Los hooks de Claude no exponen PID/cancelación/timeout de la tool. El enforcement requiere un tool MCP propio (`harness_runtime_exec`) o reescritura de `Bash` en `PreToolUse`, y eso depende de la versión/API de Claude. | El runner del CLI (`agents.runner`) sí mata el árbol de los agentes que lanza. El hook deja evidencia en `.harness/telemetry/tools.jsonl` y `regenerate-agents --check` detecta deriva. | Cuando se use Claude Code en modo interactivo con tools nativas y se necesite un timeout duro; o cuando Claude exponga cancelación/timeout de tools. |
| **TD-2** | BUG-47 / OpenCode | Detección de cola **antes** de que OpenCode cree la shell si la versión no emite evento de tool pendiente. | Depende del contrato de eventos de OpenCode. El plugin puede degradar sin romper la sesión. | Política `observe`/`enforce`, capability detection, timeout de shell + telemetría; el CLI cubre sus propios procesos con idle/queue timeout. | Si se reproduce una espera de cola sin evento o si OpenCode publica el evento de tool pendiente. |

**Criterio de aceptación de TD-1:** un comando de Claude Code que queda colgado se aborta por el watchdog o se rechaza por permisos, con `outcome: tool_timeout|tool_queue_timeout` en telemetría y sin bloquear la sesión completa.

---

## Implementación fase 3 (2026-11-05)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **BUG-52** | Fixed | `src/qa/impact.js`: `changedFilesForImpact` y `selectMatrixTests`. Ignora `progress/`, `feature_list.json`, `.harness/`, artefactos; selecciona por `artifact` y mantiene globales los tests sin ruta o con flujo/endpoint. `--full` fuerza todo. El retry de Gate 2 conserva los verdes y re-ejecuta solo los tests fallidos. | `tests/qa/impact.test.js`, `tests/commands/runArgs.test.js` |
| **BUG-53** | Fixed | `fileContentHash` + `planIncrementalIndex` + estado `.harness/graphify-index.json`: solo re-embebe archivos nuevos/modificados, conserva sin cambios y purga borrados/excluidos. Los hooks `post-commit`/`post-merge` ejecutan el indexado en segundo plano. | `tests/graphify/indexer.test.js`, `tests/graphify/hooks.test.js` |
| **BUG-56** | Fixed | `src/qa/matrixDuplicates.js`: detecta comandos idénticos y near-duplicates por Jaccard. Gate 1 los muestra como aviso; no borra ni consolida automáticamente. | `tests/qa/matrixDuplicates.test.js` |

**Validación ejecutada:** `npm test` → **326/326**; `npm run test:integration` → **142/142**.

**Criterios de cierre (no pendientes):**
- **BUG-52:** el impact map es fail-open: un `artifact` de ruta que no existe se ejecuta en vez de omitirse. Los tests de flujo/endpoint y sin artifact son globales. `--full` sigue disponible para forzar todo.
- **BUG-53:** el hook llama a `graphify-index --background`; el CLI hace `spawn detached`, sin depender de `&` del shell. Un lock `.harness/graphify-index.lock` evita indexaciones concurrentes. Si se borra el estado, se reindexa todo (comportamiento seguro, no defecto).
- **BUG-56:** avisar sin borrar es el comportamiento pedido; el umbral 0.8 es política de reporte, no una tarea pendiente.

---

## Implementación fase 4 (2026-11-05)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **FEATURE-22** | Fixed | `qa_matrix.json` acepta `type`: `static`, `live-db`, `live-api`, `live-ui`, `manual`. `src/qa/coverage.js` infiere el tipo si falta y calcula cobertura viva/estática. `qa_matrix.md` muestra tipo por test, tabla por categoría y requisitos solo estáticos. Gate 1 avisa si la cobertura viva no es 100%; los manuales no cuentan como automatizados. | `tests/qa/coverage.test.js`, `tests/qa/matrixMarkdown.test.js` |
| **FEATURE-23** | Fixed | `qa.environment` en `harness.config.json`: `container`, `database`, `schema`, `api_url`, `token_env`, `service`, con fallback a `HARNESS_QA_*`. Los prompts QA prohíben hardcodes y piden `environment_blocked` si falta el entorno. `src/qa/environment.js` resuelve config/env. | `tests/qa/environment.test.js` |
| **FEATURE-24** | Fixed | `src/runtime/classify.js` clasifica `tool_queue_timeout`, `tool_stalled`, `tool_timeout`, `environment_blocked` y `test_failed`. `runProcess` guarda `queued_at`, `exit_code`, `children`, `model_ms` y `failureKind`. `retryLoop` no lanza agente ante infraestructura. `harness status` resume cola/ejecución/modelo desde `.harness/telemetry/tools.jsonl`. | `tests/runtime/classify.test.js`, `tests/runtime/telemetryReport.test.js` |

**Validación ejecutada:** `npm test` → **339/339**; `npm run test:integration` → **142/142**.

**Criterios de cierre (no pendientes):**
- **FEATURE-22:** si `type` falta, se infiere por comando/artifact; declararlo es el contrato recomendado para no depender de la heurística.
- **FEATURE-23:** los checks deben leer `qa.environment` o `HARNESS_QA_*`; el CLI no reescribe comandos opacos del proyecto.
- **FEATURE-24:** `model_ms` queda `null` si el runner no emite eventos de modelo; el reporte lo muestra como “sin dato”, no inventa tiempo.

---

## Implementación fase 5 — contrato de precondiciones (2026-11-05)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **BUG-57** | Fixed | `qa_matrix.json` acepta `precondition` (string o `{ command, reason }`). Si no se cumple, el check no se ejecuta y se reporta `not_run`; un check también puede salir con código `78` y `{"harness":"not_run","reason":"..."}`. `retryLoop` devuelve `NOT_RUN`, no lanza agente y escribe aviso en `current.md`. Gate 2 exige `--accept-not-run "<motivo>"` para la excepción humana y la registra en `history.md`. Sin declaración, el comportamiento es el de 1.50.0. | `tests/qa/matrixChecks.test.js`, `tests/qa/artifactValidator.test.js`, `tests/gates/retryLoop.test.js` |
| **BUG-58** | Fixed | `harness stash prune` y limpieza automática en `doctor --fix`/cierre de merge. Solo borra stashes `harness-auto-stash` cuyo contenido ya está en HEAD o que son duplicados exactos; nunca aplica ni reemplaza archivos. Con working tree sucio o untracked, conserva todo. | `tests/git/stashPrune.test.js` |

**Validación ejecutada:** `npm test` → **349/349**; `npm run test:integration` → **142/142**.

**Decisiones de diseño restantes (no fase CLI):**
- **#5 `app:install`:** el check del proyecto debe volverse repetible; el CLI ya distingue `not_run` de fallo.
- **#3, #7, #8, #11:** la detección/aviso ya está en el CLI; el contenido de la matriz y la consolidación siguen siendo trabajo de QA/proyecto.

---

# Backlog PRYE9Q2-549 — hallazgos del reporte del proyecto (2026-11-05)

> **Fuente:** reporte del proyecto `mm-crm-v1`, ticket `PRYE9Q2-549`, sesión del 2026-11-05.
> **IDs locales:** `HC-01`…`HC-25`, trazabilidad directa al reporte.
> **Naturaleza:** backlog local en Markdown. No crea issues en Jira ni modifica el proyecto.
> **Estado:** `HC-01` a `HC-25` implementados en fases A-G (2026-11-06). No quedan tickets `Open` en este backlog.
> **Regla:** cada ticket incluye cambio de código **y** de prompts/roles/session commands; no se cierra solo con lógica determinista.

## Resumen y orden recomendado

| Orden | ID | Tipo | Prioridad | Dueño | Título | Depende de |
|---:|---|---|---|---|---|---|
| 1 | **HC-09** | Bug/Feature | P1 | CLI + proyecto | Frontera source/no-source y setup único | — |
| 2 | **HC-03** | Bug | P0 | CLI | Aprobación de matriz fuera de `feature_list.json` | HC-09 |
| 3 | **HC-05** | Bug | P0 | CLI | Estado de ticket durable y atómico | HC-03 |
| 4 | **HC-01** | Bug | P0 | CLI | `approve merge` idempotente | HC-03, HC-05 |
| 5 | **HC-02** | Bug | P0 | CLI | Reanudar cierre desde remoto/git | HC-01 |
| 6 | **HC-04** | Bug | P0 | CLI | `doctor` cubre estado real de Git | HC-05 |
| 7 | **HC-24** | Bug | P2 | CLI | Mensajes derivados del estado del gate | HC-03, HC-05 |
| 8 | **HC-22** | Bug | P2 | CLI | `jira_status` como caché, no como fase local | HC-05 |
| 9 | **HC-06** | Bug | P1 | CLI | Migración de hooks de indexación existentes | HC-09 |
| 10 | **HC-07** | Bug | P1 | CLI | Tooling generado con un solo contrato de scope | HC-06, HC-09 |
| 11 | **HC-08** | Bug | P1 | CLI | Stash/checkout sin conflictos de tooling generado | HC-07 |
| 12 | **HC-11** | Bug | P1 | CLI | Estados reales en `impl.json` | — |
| 13 | **HC-12** | Bug | P1 | CLI | `behavior[]` con IDs y trazas válidas | — |
| 14 | **HC-19** | Bug | P2 | CLI | `files_modified` con borrados/renombrados | HC-11 |
| 15 | **HC-16** | Bug | P2 | CLI | Error de preflight con check, comando y línea | HC-11 |
| 16 | **HC-10** | Bug | P1 | CLI + QA | Impact map = commit scope; `artifact` obligatorio | HC-09, HC-11, HC-12 |
| 17 | **HC-25** | Bug | P2 | CLI | Duplicados por contrato, no por texto | HC-10, HC-12 |
| 18 | **HC-13** | Feature | P1 | CLI + QA | Etapa de validación QA de checks | HC-11, HC-12, HC-16 |
| 19 | **HC-17** | Bug | P2 | QA + CLI | Checks con `expected` y clasificación check/producto | HC-13 |
| 20 | **HC-18** | Bug | P2 | QA + CLI | Checks con estado compartido: `precondition`/`cleanup` | HC-13 |
| 21 | **HC-14** | Bug | P1 | CLI | Review antes de Gate 2 e invalidación selectiva | HC-05 |
| 22 | **HC-15** | Bug | P1 | CLI | Estrategia de rama explícita | HC-09 |
| 23 | **HC-23** | Bug | P2 | CLI | Progreso y logs en comandos largos | HC-05 |
| 24 | **HC-20** | Bug | P2 | QA + CLI | Requisitos medibles con fuente | HC-12 |
| 25 | **HC-21** | Bug | P2 | Proyecto | Lockfiles y scripts de scaffold coherentes | — |

## Fases de ejecución

1. **Fase A — Frontera y estado base:** HC-09 → HC-03 → HC-05.
2. **Fase B — Cierre y estado observable:** HC-01 → HC-02 → HC-04 → HC-24 → HC-22.
3. **Fase C — Tooling generado:** HC-06 → HC-07 → HC-08.
4. **Fase D — Contratos de artefactos:** HC-11 → HC-12 → HC-19 → HC-16 → HC-10 → HC-25.
5. **Fase E — QA y pipeline:** HC-13 → HC-17 → HC-18 → HC-14.
6. **Fase F — Rama y progreso:** HC-15 → HC-23.
7. **Fase G — Proyecto:** HC-20 → HC-21.

## Detalle por ticket

| ID | Solución | Criterios de aceptación |
|---|---|---|
| **HC-09** | Frontera `source_paths`/`source_exceptions`/`non_source_paths` + tooling manifest + `/harness-setup` único con LLM y confirmación. Runtime determinista con `git check-ignore` y scope. | Proyecto desde cero y existente quedan con `.gitignore`/config correctos; `progress/<ticket>/` obligatorio; `node_modules`/tooling no entran a commit/impact/stash; no hay fix por corrida. |
| **HC-03** | `qa_approval` en `progress/<ticket>/`, commit obligatorio; `feature_list.json` pasa a proyección local. | Gate 3 valida contra `progress/<ticket>/qa_approval.json`; un merge de `feature_list.json` no invalida la aprobación. |
| **HC-05** | `progress/<ticket>/state.json` con gates, hashes y fase de merge; escritura atómica; entrada creada en `start` y eliminada solo al `done`. | Una interrupción no pierde el ticket; `status` muestra la fase; rerun reanuda. |
| **HC-01** | Gate 3 como máquina de estados; reconciliación remota; no crear PR si ya hay uno mergeado. | Un rerun no crea PR nuevo; tag/Done/bookkeeping se completan sin repetir squash. |
| **HC-02** | Reconstruir estado desde `findMergedPR`/`origin/main`/git si falta `state.json`; `--resume-closure` siempre reconcilia. | Sin estado local, un PR mergeado se detecta y el cierre se completa. |
| **HC-04** | `doctor` incluye `git diff --diff-filter=U`, merge/rebase en curso y stash; `--fix` solo repara estado/tooling, nunca código. | `doctor` no dice “sano” con `UU`; `--fix` resuelve lo reparable y reporta lo manual. |
| **HC-24** | Mensajes derivados de `state.json`: fase alcanzada, pasos pendientes y si el rerun es necesario. | Nunca se imprime “re-corre” sin decir qué falta; no se induce otro PR. |
| **HC-22** | Separar `feature_list.status` (fase local) de `jira_status` (caché). Actualizar caché solo en transición exitosa o lectura; fallback no inventa estado. | Tras cerrar, `jira_status` coincide con Jira; un fallback por comentario no genera estado pendiente falso. |
| **HC-06** | Manifest de tooling con versión; `installGitHooks` reconoce hooks harness-owned viejos por firma y los actualiza; `doctor --fix` los migra. | Un proyecto con hook viejo migra a `--background` sin edición manual. |
| **HC-07** | Un solo manifest de tooling generado; el mismo conjunto se excluye de stash, commit scope y merge; no puede ser protegido y unscoped a la vez. | Los wrappers no aparecen como “fuera de scope” ni exigen `--proceed-anyway`. |
| **HC-08** | Checkout regenera tooling desde manifest; stash no incluye tooling generado. | No hay conflictos en `.harness/agents/prompts`, `.claude/*` ni `.opencode/*`. |
| **HC-11** | `TestRunSchema` acepta `passed`, `failed`, `skipped`, `manual`, `not_run`, `blocked`. | `impl.json` con `manual`/`not_run` valida; Gate 2 no los trata como verdes. |
| **HC-12** | `discovery.behavior[]` estructurado con IDs; generator emite `R` reales; tasks validan trazas. | Gate docs no devuelve trazas a `R` inexistentes; behavior aparece como requisito trazable. |
| **HC-19** | `files_modified` se valida contra `git diff --name-status`: existe, o fue borrado/renombrado por el ticket. | Un archivo declarado y eliminado por el ticket no bloquea; uno nunca existente sí. |
| **HC-16** | Error estructurado con `check`, `command`, `file`, `line`, `error`. | El humano localiza el check ofensor sin buscar offset. |
| **HC-10** | Impact map = commit scope; `artifact` obligatorio o `global: true`; resultados por check persistidos. | Cambiar solo estado no ejecuta 51 checks; retry solo fallidos/cambiados; `--full` fuerza todo. |
| **HC-25** | Duplicados por mismo `covers`/artifact, umbral 0.9, `duplicate_intentional`. | No se avisan contratos distintos; los duplicados reales se reportan sin borrar. |
| **HC-13** | Etapa QA de validación de checks + contrato declarativo (`command`, `expected`, `precondition`, `cleanup`, `type`, `exclusive`). | QA ejecuta/valida checks antes de Gate 2; un check imposible se corrige antes del gate. |
| **HC-17** | `expected` en el check y clasificación check/producto. | Un check que no puede pasar con la salida sana se reporta como defecto de check, no de producto. |
| **HC-18** | `precondition`, `exclusive`, `cleanup`; runner serializa/aisla checks que mutan estado. | Dos checks que instalan no se pisan; el estado se limpia. |
| **HC-14** | Pipeline `docs → implementación → review → validación QA → tests → merge`; invalidación selectiva. | Un finding de review no obliga a re-ejecutar todo Gate 2. |
| **HC-15** | `branch_source: local / origin` + `require_clean_base`; guard bloquea divergencia no resuelta. | `start` no crea desde `origin` ignorando commits locales; el humano elige. |
| **HC-23** | Log y eventos de progreso por fase; recetas sin pipes bufferizados. | Un comando largo no queda en silencio; `status` muestra fase y heartbeat. |
| **HC-20** | Requisito medible con `source` y `measured_at`; sin fuente = open question. | Gate docs no aprueba literales sin medición. |
| **HC-21** | Validación de manifiesto del proyecto: un lockfile, scripts existentes en la versión instalada. | No conviven lockfiles incompatibles; los scripts del scaffold existen o fallan en doctor. |

## Nota de prompts

Cada ticket de este backlog incluye, además del cambio determinista:

- actualización del rol correspondiente en `src/scaffold/agentRoles.js`;
- actualización de recetas en `src/scaffold/sessionCommands.js`;
- tests de prompts en `tests/scaffold/prompts.test.js` o equivalentes;
- `regenerate-agents`/`doctor` para detectar deriva.

Un ticket no se considera cerrado si solo cambia el código y el prompt sigue generando artefactos inválidos.

---

## Implementación Fase A — frontera y estado base (2026-11-05)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **HC-09** | Fixed | `src/project/scope.js` + `src/project/tooling.js`: frontera única `source_paths`/`source_exceptions`/`non_source_paths` + manifest `.harness/tooling.json`. `harness setup` recolecta hechos, acepta clasificación del LLM, aplica config/.gitignore/`git rm --cached`/manifest con backup y `--check` de deriva. El scope se aplica en Gate 2 (`files_modified`), merge (`computeScopedPaths`/`partitionDirty`), impact map, stash y `doctor`. `harness.config.json`/`harness.config.local.json`/`mcp.config.json` nunca se stashean: si la rama destino cambia la config, el checkout falla claro y conserva `deploy.targets`. | `tests/project/scope.test.js`, `tests/commands/setup.test.js`, `tests/gates/checkTestsGate.test.js`, `tests/git/branches.test.js` |
| **HC-03** | Fixed | `qa_approval` vive en `progress/<ticket>/qa_approval.json`; `feature_list.json` deja de cargarla y de committearse. Gate 3 lee el sidecar; un merge/rebase de `feature_list.json` no invalida la aprobación. Compatibilidad de lectura con aprobaciones legadas. | `tests/jira/qaApproval.test.js`, `tests/gates/checkMergeGate.test.js` |
| **HC-05** | Fixed | `progress/<ticket>/state.json` con gates, hashes, checks y fase de merge; escritura atómica con lock. `start` crea la entrada antes de discovery; `approve docs/tests/merge` registran el gate; `status` muestra fase y pendientes; `doctor --fix` reconstruye estados ausentes; `merge_state.json` queda como espejo legado. | `tests/state/ticketState.test.js`, `tests/state/mergeState.test.js`, `tests/state/doctor.test.js` |

**Prompts/roles actualizados:** `agentRoles.js` (leader, programador, QA, reviewer) y `sessionCommands.js` (`/harness-setup`, estado durable, `progress/<ticket>/` obligatorio, feature_list como proyección). Tests de prompts en `tests/scaffold/prompts.test.js` e integración.

**Validación ejecutada:** `npm test -- --runInBand` → **379/379**; `npm run test:integration` → **142/142**; smoke real de `harness setup --check/--apply` sobre repo temporal.

**Cambio de contrato deliberado:** el test de `checkoutTicketBranch` que esperaba stashear `harness.config.json` ahora espera un fallo accionable. Es la corrección de la pérdida de `deploy.targets`; no se conserva el reintento que stasheaba la config.

---

## Implementación Fase B — cierre, doctor y Jira (2026-11-06)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **HC-01** | Fixed | `src/state/closure.js`: máquina de estados `merge → tag → jira_done → bookkeeping → done`. `approve merge` reconcilia antes de actuar; si ya está mergeado no hace push, no crea PR ni repite squash: solo completa los pasos pendientes. `src/git/mergeDetection.js` detecta el merge en GitHub o git. | `tests/state/closure.test.js`, `tests/git/mergeDetection.test.js` |
| **HC-02** | Fixed | `reconcileClosureState` reconstruye `state.json` desde `findMergedPR`, `origin/<base>` o el commit del squash (`--grep <ticket>`). `approve merge` y `--resume-closure` reconcilian siempre; sin estado local, el cierre se completa igual. | `tests/git/mergeDetection.test.js`, `tests/state/closure.test.js` |
| **HC-04** | Fixed | `scanGitState` detecta `git diff --diff-filter=U`, merge/rebase/cherry-pick/revert en curso y stashes. `doctor` no declara “sano” con UU; `--fix` fusiona solo estado auto-mergeable (`feature_list`, `history`, `CHECKPOINTS`, `current`) y deja el código/merge a mano. | `tests/git/doctorGitState.test.js`, `tests/state/doctor.test.js` |
| **HC-24** | Fixed | `closureMessage`/`closurePendingLabels` derivan el mensaje de `state.json`: fase alcanzada, pasos que faltan y si hace falta reanudar. `status` muestra la fase y el cierre pendiente; `approve merge` no imprime un “re-corre” genérico sin decir qué falta. | `tests/state/closure.test.js`, `tests/scaffold/prompts.test.js` |
| **HC-22** | Fixed | `transition` devuelve método real (`transition`, `comment_fallback`, `comment_failed`) y `jira_status` leído de Jira. La caché `feature_list.jira_status` solo se actualiza con transición exitosa o lectura real; `feature_list.status` sigue siendo la fase local. Un fallback por comentario no inventa estado ni deja un pendiente falso. `sync` refresca la caché al leer. | `tests/jira/transitions.test.js`, `tests/jira/reconcile.test.js` |

**Prompts/roles actualizados:** `agentRoles.js` (líder: Gate 3 no crea otro PR) y `sessionCommands.js` (`/harness-run`: reanudar con `--resume-closure`; `doctor` para UU/merge/rebase). Tests en `tests/scaffold/prompts.test.js`.

**Validación ejecutada:** `npm test -- --runInBand` → **397/397**; `npm run test:integration` → **142/142**.

---

## Implementación Fase C — tooling generado (2026-11-06)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **HC-06** | Fixed | `installGitHooks` reconoce hooks harness-owned por firma (`harness graphify-index`, `harness doctor`, `harness-sdd-cli`) y migra los viejos a `--background` sin tocar hooks propios. `doctor` detecta hooks viejos/faltantes y `--fix` los migra. El manifest `.harness/tooling.json` tiene `version`; `doctor` y `regenerate-agents --check` detectan versión/deriva. | `tests/graphify/hooks.test.js`, `tests/scaffold/toolingLifecycle.test.js` |
| **HC-07** | Fixed | Un solo manifest de tooling (`src/project/tooling.js`) usado por stash, commit scope, merge e impact map. Los paths del manifest se suman a los canónicos: un path protegido nunca queda “fuera de scope” ni exige `--proceed-anyway`. | `tests/git/branches.test.js`, `tests/commands/mergeScope.test.js`, `tests/project/scope.test.js` |
| **HC-08** | Fixed | `ensureToolingAfterCheckout` regenera prompts, wrappers, comandos, guardrails, watchdog y `AGENTS.md`/`CLAUDE.md` desde el manifest al cambiar de branch. El stash nunca incluye tooling generado, incluido el declarado en el manifest. | `tests/git/branches.test.js`, `tests/scaffold/toolingLifecycle.test.js` |

**Prompts/roles actualizados:** el líder documenta el manifest, la regeneración en checkout y `harness regenerate-agents`; `/harness-setup` explica que el tooling no se edita a mano.

**Validación ejecutada:** `npm test -- --runInBand` → **405/405**; `npm run test:integration` → **142/142**.

---

## Implementación Fase D — contratos de artefactos (2026-11-06)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **HC-11** | Fixed | `TestRunSchema` acepta `passed`, `failed`, `skipped`, `manual`, `not_run`, `blocked` y `reason`. Gate 2 los reporta como no verdes; el resumen de merge los cuenta y no los confunde con un pass. | `tests/config/schema.test.js`, `tests/qa/matrixChecks.test.js` |
| **HC-12** | Fixed | `discovery.behavior[]` acepta objetos con `id` + `statement`/`description`; `validateDiscovery` exige ID único y statement. El generador emite `R3.{n}` reales y traduce las trazas `B1` de `tasks[].requirements` a su `R3.{n}`. | `tests/discovery/validator.test.js`, `tests/specs/generator.test.js` |
| **HC-19** | Fixed | `changedPathsForTicket` lee `git diff --name-status -M` + `git status --porcelain -z`. Gate 2 acepta un `files_modified` que existe o que el ticket borró/renombró, y rechaza uno nunca existente. | `tests/git/changedFiles.test.js`, `tests/gates/checkTestsGate.test.js` |
| **HC-16** | Fixed | `preflightCheckResult` devuelve `issues` estructurados con `check`, `command`, `file`, `line`, `column` y `error`; `runMatrixChecks` los propaga y `validateQaMatrix` los muestra con ubicación. | `tests/qa/checkPreflight.test.js`, `tests/qa/matrixChecks.test.js` |
| **HC-10** | Fixed | Impact map = `files_modified` declarado (commit scope), no todo el working tree. `artifact` es obligatorio o `global: true`. Cada ejecución guarda `results` por check en `state.json`; el retry solo repite fallidos/cambiados y `--full` fuerza todos. | `tests/qa/impact.test.js`, `tests/qa/matrixChecks.test.js`, `tests/qa/artifactValidator.test.js` |
| **HC-25** | Fixed | Duplicados solo entre tests con el mismo `artifact` o exactamente los mismos `covers`; umbral 0.9; `duplicate_intentional: true` silencia el par. Se reporta sin borrar nada. | `tests/qa/matrixDuplicates.test.js`, `tests/config/schema.test.js` |

**Prompts/roles actualizados:** discovery (`behavior[]` con ID/statement), QA (`artifact`/`global`/`duplicate_intentional`), programador (`manual`/`not_run`/`blocked`, borrados/renombrados) y reviewer (trazas `R3` y estados no verdes). Recetas `/harness-docs` y `/harness-tests` actualizadas.

**Validación ejecutada:** `npm test -- --runInBand` → **417/417**; `npm run test:integration` → **142/142**.

---

## Implementación Fase E — QA y pipeline (2026-11-06)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **HC-13** | Fixed | Etapa QA real: `harness qa-validate` y `validateQaChecks` ejecutan todos los checks antes de Gate 2, escriben `progress/<ticket>/qa_validation.json` y distinguen `check_defects` (bloquean) de `product_pending` (no bloquean). `approve tests` la ejecuta y reutiliza si la matriz no cambió. | `tests/qa/qaValidation.test.js`, `tests/qa/matrixChecks.test.js` |
| **HC-17** | Fixed | Contrato `expected` por check (`exit_code`, `stdout_contains`, `stdout_regex`, etc.). Si el comando sale 0 y la salida no cumple, se clasifica `check_defect`; si el producto falla con exit normal, sigue siendo fallo de producto. El retry no lanza agente de producto ante un check defect. | `tests/qa/matrixChecks.test.js`, `tests/gates/retryLoop.test.js` |
| **HC-18** | Fixed | `precondition` (existente), `cleanup` y `exclusive` en el contrato de check. El runner es secuencial, ejecuta cleanup incluso tras fallo y reporta cleanup fallido como defecto de check. | `tests/qa/matrixChecks.test.js` |
| **HC-14** | Fixed | Pipeline `docs → implementación → review → validación QA → tests → merge`. `approve tests` exige review vigente antes de Gate 2; si el retry cambia el impl, el review se invalida. `run` ejecuta review y luego tests. El impacto selectivo evita repetir checks no afectados. | `tests/commands/reviewInvalidation.test.js`, `tests/qa/impact.test.js` |

**Prompts/roles actualizados:** líder (orden del pipeline y check defect), QA (`expected`/`cleanup`/`exclusive`), programador y reviewer; nueva receta `/harness-qa-validate` y reglas en `/harness-tests`.

**Validación ejecutada:** `npm test -- --runInBand` → **427/427**; `npm run test:integration` → **142/142**.

---

## Implementación Fase F — rama y progreso (2026-11-06)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **HC-15** | Fixed | `project.branch_source: local|origin` + `require_clean_base`. `resolveBranchSource` bloquea si crear desde `origin/<base>` ignoraría commits locales no pusheados. `harness start` y `run` aceptan `--branch-source local|origin`; el humano elige explícitamente. | `tests/git/branches.test.js`, `tests/commands/runArgs.test.js` |
| **HC-23** | Fixed | `src/runtime/progressEvents.js`: eventos JSONL por ticket en `.harness/logs/`, heartbeat cada 15 s en `runStage` (spawn async, salida en vivo) y `status` muestra el último evento. Las recetas prohíben pipes bufferizados (`Select-Object -Last`) y piden `Tee-Object`/`Get-Content -Wait`. | `tests/runtime/progressEvents.test.js`, `tests/scaffold/prompts.test.js` |

**Prompts/roles actualizados:** líder (branch source y progreso en vivo) y reglas comunes de recetas (sin buffers; elección explícita de rama).

**Validación ejecutada:** `npm test -- --runInBand` → **433/433**; `npm run test:integration` → **142/142**.

---

## Implementación Fase G — proyecto (2026-11-06)

| Ticket | Estado | Cambio | Tests |
|---|---|---|---|
| **HC-20** | Fixed | Los `behavior[]` medibles exigen `source` y `measured_at`. El generador emite esos metadatos; si faltan, el requisito queda como open question y Gate 1 no lo aprueba. `validateSpecs` rechaza métricas sin fuente o con fecha inválida. | `tests/specs/generator.test.js`, `tests/discovery/validator.test.js`, `tests/qa/artifactValidator.test.js` |
| **HC-21** | Fixed | `validateProjectManifest` detecta lockfiles incompatibles, `package.json` ilegible/ausente y scripts npm referenciados que no existen (`qa.test_command`, deploy). `doctor` lo reporta y falla; no intenta reparar manifiestos automáticamente. | `tests/project/manifestValidation.test.js` |

**Prompts/roles actualizados:** discovery (métrica → `source`/`measured_at` u open question), líder (`doctor` valida lockfile/scripts).

**Validación ejecutada:** `npm test -- --runInBand` → **440/440**; `npm run test:integration` → **142/142**.

**Backlog:** `HC-01`…`HC-25` cerrados. No quedan fases pendientes.

---

## Fase H — validación de campo PRYE9Q2-549 (2026-11-06)

| ID | Estado | Cambio | Tests |
|---|---|---|---|
| **N-01** | Fixed | `doctor` sugiere el hook correcto: `harness graphify-index --level 2 --background`. | `tests/graphify/hooks.test.js` |
| **N-02** | Fixed | `doctor` devuelve exit ≠ 0 si hay hallazgos duros (manifiesto, findings o Git) incluso sin `--fix`. | `tests/project/manifestValidation.test.js` |
| **N-03** | Fixed | `harness qa-validate --check` hace preflight estático: no ejecuta checks ni escribe `qa_validation.json` (ampliado en A-13). | `tests/qa/qaValidation.test.js` |
| **N-04** | Fixed | `setup` declara `project.branch_source` y `require_clean_base`; el loader normaliza `default_branch` legado a `base_branch`. | `tests/commands/setup.test.js`, `tests/config/loader.test.js` |
| **N-05** | Fixed | `opencode.json` pasa a `source_exceptions`: se commitea porque contiene la política de seguridad. No se ignora ni sale del índice. | `tests/project/scope.test.js` |
| **N-06** | Fixed | `project.prompt_overrides` permite declarar roles con prompts personalizados; `doctor`, `regenerate-agents` y checkout no los marcan como deriva. | `tests/scaffold/agentArtifacts.test.js` |
| **N-07** | Fixed | `doctor` distingue “sección deploy ausente” de “deploy.targets vacío”. | — |
| **N-08** | Fixed | Gate 1 omite la regla de métricas para tickets ya `done` (`enforceMeasurable: false`), manteniendo legibles los specs cerrados. | `tests/qa/artifactValidator.test.js` |

**Validación ejecutada:** `npm test -- --runInBand` → **448/448**; `npm run test:integration` → **142/142**.

**Pendiente de campo:** aplicar `harness setup --apply` en `mm-crm-v1`, resolver el lockfile duplicado y ejecutar un ticket piloto para los contratos de merge/QA.

---

## Fase I — hallazgos abiertos A-01…A-13 (2026-11-07)

**Decisiones aplicadas (D-1…D-5):**

- **D-1:** `base_branch` distinto de `origin/HEAD` se **falla** en `start` y se reporta como hallazgo duro en `doctor`/`setup --check`; `setup --apply` migra al default real.
- **D-2:** `init` escribe `base_branch`; la edición posterior se marca en `doctor`/`setup --check` y `start` bloquea config modificada sin commitear.
- **D-3:** `doctor --fix` conserva prompts personalizados; solo sobrescribe con `--force-prompts` o confirmación interactiva. Los hashes del manifest distinguen generado obsoleto de personalizado.
- **D-4:** `doctor` sale con exit ≠ 0 ante hallazgos duros, sin depender de `--strict`.
- **D-5:** `setup --apply` persiste el default real y elimina `default_branch`; el CRM solo debe commitear la config resultante.
- **D-6:** el auto-stash deja de capturar `feature_list.json` y `progress/current.md`: son estado local, no trabajo de rama. Los stashes legacy se resuelven conservando la proyección actual y `doctor --fix` resuelve `DU` de estado local.
- **D-7:** el stash a restaurar se identifica por un registro por rama (`.git/harness-stash-state.json`) con id, commit, `session_id` y fecha, no por texto. Solo se restaura el registro de la sesión CLI actual; los stashes legacy sin registro no se restauran automáticamente y un registro de más de 7 días tampoco. Excepción: un ticket `paused` sí recupera su stash registrado al hacer `harness resume`.

| ID | Estado | Causa raíz corregida | Tests |
|---|---|---|---|
| **A-01** | Fixed | `doctor --fix` regeneraba todo el tooling sin distinguir prompts personalizados. Ahora `.harness/tooling.json` guarda hashes: se actualiza lo generado obsoleto y se preserva lo personalizado. | `tests/scaffold/toolingLifecycle.test.js`, `tests/scaffold/agentArtifacts.test.js` |
| **A-02** | Fixed | `base_branch`/`default_branch` no se contrastaba con `origin/HEAD`. `compareBaseBranch`/`checkBaseBranch` se aplican en `setup`, `doctor` y `start`. | `tests/git/branches.test.js`, `tests/commands/setup.test.js` |
| **A-03** | Fixed | `init` no escribía la base. Ahora la detecta del remoto y la persiste; `start` bloquea config sucia. | `tests/git/branches.test.js` |
| **A-04** | Fixed | `doctor` no propagaba fallo. Los hallazgos duros (manifiesto, Git, `base_branch`) producen exit ≠ 0. | — |
| **A-05** | Fixed | `resolveMatrixApproval` tri-state queda registrado en este backlog y en `CHANGELOG.md`. | `tests/jira/qaApproval.test.js` |
| **A-06** | Fixed | `harness.config.json` correcto pero sin commitear. `setup --apply` lo persiste; `start` bloquea si está modificado y `doctor` lo marca. | — |
| **A-07** | Fixed | `setup` emitía una ruta en `non_source_paths` y `source_exceptions`. La excepción gana y `setup --check` reporta contradicciones. | `tests/commands/setup.test.js` |
| **A-08** | Fixed | `source_exceptions` conservaba rutas inexistentes. El plan se recalcula contra archivos presentes y `--check` reporta fantasmas. | `tests/commands/setup.test.js` |
| **A-09** | Fixed | `init` no creaba `deploy` y `doctor` no distinguía ausencia de “no aplica”. `deploy.enabled=false` + `deploy-config --disable`. | `tests/config/schema.test.js` |
| **A-10** | Fixed | `setup --apply` aplicaba con árbol sucio. Con `require_clean_base=true` exige `--allow-dirty` explícito. | `tests/commands/setup.test.js` |
| **A-11** | Fixed | Tickets cerrados legacy sin `state.json`/`qa_approval.json` se documentan como legacy y no se re-validan; `doctor` los cuenta. | — |
| **A-12** | Fixed | No había preflight de herramientas `npx`. `doctor` y `qa-validate` comparan declarada vs instalada y nombran la encontrada en `PATH`. | `tests/project/manifestValidation.test.js` |
| **A-13** | Fixed | `qa-validate --check` ejecutaba todos los checks. Ahora es preflight estático; la ejecución completa sigue siendo el modo por defecto. | `tests/qa/qaValidation.test.js` |
| **A-14** | Fixed | El auto-stash capturaba `feature_list.json`/`progress/current.md` y el pop chocaba con la frontera. Ahora se excluyen siempre; los stashes legacy se reconcilian tras el pop (proyección actual + destrackeo, incluido `DU`/`A`), `doctor --fix` destrackea estado local, `setup --apply` resuelve índices unmerged y `stash prune` reconoce stashes de solo estado. | `tests/git/branches.test.js`, `tests/git/stashPrune.test.js` |
| **A-15** | Fixed | `restoreStashOnReturn` identificaba stashes por texto y podía consumir uno viejo. Ahora cada auto-stash se registra por rama en `.git/harness-stash-state.json` (id, commit, `session_id`, fecha); solo se restaura el registro de la sesión CLI actual y los legacy sin registro se ignoran. Un ticket `paused` recupera su stash registrado al hacer `resume`, y `resume` reconstruye `current.md` para el ticket retomado. | `tests/git/branches.test.js`, `tests/commands/resumeHandoff.test.js` |
| **A-16** | Fixed | El resumen ticket/branch se muestra también en `start`, `resume` y preflight de `approve`. En `start` indica si la branch se creará; en `resume`/`approve` muestra branch actual, ticket y branch esperada. | `tests/state/ticketContext.test.js` |

**Validación ejecutada:** `npm test -- --runInBand` → **488/488**; `npm run test:integration` → **142/142**.

---

## Fase J — guardia de contexto de ticket y solapamiento (2026-11-09)

| ID | Estado | Cambio | Tests |
|---|---|---|---|
| **G-01** | Fixed | `ticketContext` resuelve ticket, branch actual/esperada, otro `in_progress`, estado Git y cambios locales. Auto-alinea solo si es seguro; bloquea si no. | `tests/state/ticketContext.test.js` |
| **G-02** | Fixed | `qa-validate` exige branch correcta para ejecutar; `--check` estático avisa y no escribe. | `tests/state/ticketContext.test.js` |
| **G-03** | Fixed | `doctor --fix` alinea branch si es seguro; sin `--fix` avisa y no muta. Mismatch cuenta como hallazgo duro. | `tests/state/ticketContext.test.js` |
| **G-04** | Fixed | `approve`, `resume`, `pause`, `fail`, `unblock`, `roast` y `recover` validan precondiciones antes del checkout. | `tests/state/ticketContext.test.js` |
| **G-05** | Fixed | `status` simple: branch actual, ticket activo, branch esperada, pausados resumidos y solapamiento. Sin `status <ticket>`. | `tests/state/ticketContext.test.js` |
| **G-06** | Fixed | Solapamiento advisory por archivos, componentes, migraciones, lockfiles, docs y contratos; warning, no bloqueo. | `tests/project/overlap.test.js` |
| **G-07** | Fixed | `list` sigue siendo solo Jira; no se mezcla con overlap ni branch. | `tests/cli/commandContext.test.js` |
| **G-08** | Fixed | Test de cobertura: todo comando de `bin/harness.js` debe tener política de ticket/branch. | `tests/cli/commandContext.test.js` |

**Validación ejecutada:** `npm test -- --runInBand` → **488/488**; `npm run test:integration` → **142/142**.

---

## Fase K — cierre, review y specs (2026-11-09)

| ID | Estado | Cambio | Tests |
|---|---|---|---|
| **A-17** | Fixed | `syncImplFilesModified` no reescribe `impl.json` sin cambios; `review.json.impl_hash` evita invalidar por mtime. | `tests/commands/reviewInvalidation.test.js` |
| **A-18** | Fixed | `ticketContext.isClosing` evita que el bookkeeping post-merge en `main` choque con el guard de branch. | `tests/state/ticketContext.test.js` |
| **A-19** | Fixed | Tag local en el commit del bump + push verificado; el tag remoto apunta al commit correcto. | — |
| **A-20** | Fixed | Bookkeeping ya registrado se recommitea si hay archivos sucios posteriores. | — |
| **A-21** | Fixed | `detectMergedInGit` solo usa `origin/<base>` si existe; no declara mergeado trabajo solo local. | `tests/git/mergeDetection.test.js` |
| **A-22** | Fixed | Gate 1 rechaza tasks de implementación en tickets read-only/spike. | `tests/qa/artifactValidator.test.js` |
| **A-23** | Fixed | Gate 1 rechaza tasks que modifican archivos inexistentes sin verbo de creación. | `tests/qa/artifactValidator.test.js` |

**Validación ejecutada:** `npm test -- --runInBand` → **513/513**; `npm run test:integration` → **142/142**.

### Auditoría de A-24…A-31 (cambios del otro proyecto)

Los cambios externos se adoptan porque son genéricos y no dependen de `mm-crm-v1` ni de Twenty:
`artifacts`/`classifyTicketArtifact` separa contrato de estado sin tocar la frontera
source/non-source; el detector de arquitectura normaliza EOL y ancla por heading;
`resolveIssueType` es configuración (`project.tracker.issue_types`), no un hardcode;
`closure.complete` y `mergeState` canónico preservan los flags del cierre.

Correcciones aplicadas durante la auditoría:

| Punto | Corrección |
|---|---|
| **A-26 override** | `project.tracker.issue_types` no estaba en `HarnessConfigSchema` y zod lo descartaba. Ahora está declarado y `start.js` lee solo esa clave canónica. Test: `tests/config/schema.test.js`. |
| **A-27 evidencia** | `fails/*.md`, `fails/*.json`, `roast.md`, `blocked.md` y `proposals.md` se clasifican como evidencia/derivados, no como contrato: se commitean pero no invalidan el review. Test: `tests/state/progress.test.js`. |
| **A-19 tag preexistente** | Un tag ya existente solo se acepta si apunta al commit del bump; si apunta a `origin/<base>` (bug histórico) el cierre falla accionable en vez de declarar Done. |
| **A-19/A-21 sin remoto** | El push de base/tag solo se exige si existe `origin`; en proyectos locales se verifica el tag local. |
| **Cierre parcial** | Un fallo del cierre posterior al merge ya no marca `done`/`markTicketDone`: `closureFailure` mantiene `closure_pending` y el feature en `in_progress`. |
| **A-22/A-23 falsos positivos** | Un spike puede crear documentación (`docs/`, `*.md`); "investigación" sola no marca read-only; una task puede modificar un archivo que otra task de la misma spec crea. |
| **Prompts** | `agentRoles.js` (implementer/programador) ahora describe el split contrato/`artifacts`: el código va en `files_modified`; estado/evidencia/derivados los clasifica el CLI. |

**No se detectó** dependencia nueva del stack del proyecto: los fixtures son `PROJ-1`/`P-1`.
`.twenty/output` se sacó de los defaults genéricos: ahora se declara en
`project.non_source_paths` (ver Fase L).

---

## Fase L — hardening de cierre y genericidad (2026-11-10)

| ID | Estado | Cambio | Tests |
|---|---|---|---|
| **A-21 fetch** | Fixed | `ensureOriginBase` actualiza `origin/<base>` **antes** de reconciliar; sin esto un PR mergeado después del último fetch quedaba invisible. | `tests/git/mergeDetection.test.js` |
| **A-21 reason** | Fixed | `detectMergedInGit` devuelve `reason` (`no-origin-ref`, `not-in-base`, etc.) y `approve merge` imprime la acción (`git fetch origin <base>` / `project.base_branch`). | `tests/git/mergeDetection.test.js` |
| **A-21 base** | Fixed | Sin `project.base_branch`, la base se resuelve desde `origin/HEAD` (soporta `develop`/`trunk`), no solo `main`/`master`. | `tests/git/mergeDetection.test.js` |
| **A-20** | Fixed | El bookkeeping detecta cualquier artefacto sucio bajo `progress/<T>/` (no solo nombres canónicos) y commitea toda la carpeta, excluyendo `fails/*.draft.json`. | — |
| **Genericidad** | Fixed | `.twenty/output` sale de `DEFAULT_NON_SOURCE_PATHS`/`AUTO_STASH_EXCLUDE`. `findBaseCheckoutBlockers` respeta `project.non_source_paths`. | `tests/git/branches.test.js` |
| **A-19** | Fixed | `verifyExistingTag` centraliza la validación local/remota; el tag preexistente debe apuntar al commit del bump. | `tests/release/tag.test.js` |
| **3.1 versionado** | Fixed | `src/release/versioning.js`: `package.json` (default) o `file` + `pattern` (VERSION, pyproject, etc.). Solo escritura declarativa, sin comandos arbitrarios; valida semver y que la versión cambie. | `tests/release/versioning.test.js`, `tests/config/schema.test.js` |

**Validación ejecutada:** `npm test -- --runInBand` → **530/530**; `npm run test:integration` → **142/142**.

### Backlog — no implementado

| ID | Propuesta | Criterio de aceptación |
|---|---|---|
| **3.2** | `harness recover <TICKET> --confirm-merged`: reconciliación **humana** para merges que git no puede probar (merge manual/cherry-pick/squash sin el ticket en el mensaje). | Exige `origin/<base>` y muestra commits/diff; registra `reconciled_from: 'human'` con motivo/fecha; no marca Done si falta el ref. No es un bypass de checks. |
| **3.1+** | `versioning.provider: 'command'` (`read_command`/`bump_command`) para proyectos que versionan con una herramienta externa. | Opt-in explícito, comando declarado en config, salida semver validada, `files` obligatorio para commitear; documentado como ejecución de código del proyecto. |
