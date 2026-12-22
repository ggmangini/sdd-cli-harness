# Requirements — Phase 1: Core Orchestrator
> Notación EARS estricta. Versión 4 — spec final para implementación.

---

## R1 — Inicialización del paquete

R1.1 — THE SYSTEM SHALL instalarse globalmente vía `npm install -g harness-sdd-cli` y exponer el binario `harness` en el PATH.

R1.2 — WHEN el usuario ejecuta `harness` sin argumentos THE SYSTEM SHALL mostrar la lista de comandos disponibles con descripción de una línea cada uno.

R1.3 — WHEN el usuario ejecuta `harness --version` THE SYSTEM SHALL imprimir la versión actual del paquete.

---

## R2 — harness init (4 modos)

R2.1 — WHEN el usuario ejecuta `harness init` en un directorio vacío THE SYSTEM SHALL ejecutar el modo **Desde Cero** en el siguiente orden obligatorio:
1. Leer credenciales Jira desde `mcp.config.json`.
2. Ejecutar wizard de statuses Jira (R4.4).
3. Ejecutar wizard de transiciones Jira (R4.5).
4. Ofrecer vinculación de repositorio GitHub (R2.8).
5. Verificar/crear Epic de Arquitectura Base en Jira (R2.10).
6. Ejecutar Arquitecto para crear `docs/architecture.md` base (R2.11).
7. Generar scaffold del arnés.

R2.2 — WHEN el usuario ejecuta `harness init --remote <url>` THE SYSTEM SHALL ejecutar el modo **Clon Remoto**: autenticar con GitHub (R2.8), clonar el repositorio, inyectar el arnés sin modificar otras carpetas del sistema, verificar/crear Epic de Arquitectura Base (R2.10), ejecutar Arquitecto sobre el código existente (R2.11).

R2.3 — IF el repositorio de R2.2 es privado y no existe token PAT ni llave SSH configurada THE SYSTEM SHALL pausar y presentar:
```
[T] Ingresar Token PAT
[K] Usar llave SSH existente (lista llaves en ~/.ssh/)
[M] Configurar manualmente
```

R2.4 — WHEN el usuario ejecuta `harness init --oss <url>` THE SYSTEM SHALL ejecutar el modo **OSS/Fork**: clonar sin write access, ejecutar Discovery profundo comparando stack del repo contra entorno local, generar `ADAPTATION.md`, verificar/crear Epic de Arquitectura Base (R2.10), ejecutar Arquitecto (R2.11).

R2.5 — WHEN el usuario ejecuta `harness init --retrofit` en un directorio con código existente THE SYSTEM SHALL ejecutar el modo **Retrofit**: analizar infraestructura, generar `ADAPTATION.md` con semáforo 🟢/🟡/🔴, inyectar arnés sin sobreescribir, verificar/crear Epic de Arquitectura Base (R2.10), ejecutar Arquitecto (R2.11).

R2.6 — WHEN el modo Retrofit detecta conflictos 🔴 THE SYSTEM SHALL bloquear la inicialización y ofrecer:
```
[A] Resolver manualmente
[B] Que el agente proponga solución
```

R2.7 — IF el usuario selecciona `[B]` en R2.6 THEN THE SYSTEM SHALL escribir el conflicto en `progress/current.md` para que el agente proponga cambios y espere aprobación humana antes de aplicarlos.

R2.8 — WHEN cualquier modo de init es ejecutado THE SYSTEM SHALL ofrecer vincular un repositorio GitHub antes de finalizar:
```
¿Deseas vincular un repositorio GitHub?
[S] Sí   [N] No, después
```
Si `[S]`: wizard de auth `[T] Token PAT / [K] SSH / [M] Manual`.

R2.9 — WHEN la inicialización concluye sin errores THE SYSTEM SHALL verificar entorno (node version, git disponible, conexión Jira) y reportar resultado.

R2.10 — WHEN cualquier modo de init es ejecutado THE SYSTEM SHALL verificar si existe un Epic con label `harness:architecture` en el proyecto Jira:
- Si existe → descargarlo y guardarlo en `harness.config.json` bajo `jira.architecture_epic_id`.
- Si no existe → preguntar al usuario:
```
No se encontró Epic de Arquitectura Base.
[C] Crear ahora (recomendado)
[M] Lo crearé manualmente en Jira y ejecutaré harness scan
```
Si `[C]`: CLI crea el Epic con título `Arquitectura: Base del proyecto`, label `harness:architecture`, y lo vincula en config.

R2.11 — WHEN el Epic de Arquitectura Base es identificado o creado (R2.10) THE SYSTEM SHALL ejecutar el Arquitecto para generar o validar `docs/architecture.md`:

**Proyecto desde cero:** Arquitecto entrevista al usuario con preguntas clave (stack, patrones, integraciones conocidas, restricciones de infraestructura) y genera `docs/architecture.md` completo. Humano revisa y aprueba antes de continuar.

**Proyecto con código existente:** Arquitecto analiza el codebase real y genera `docs/architecture.md` documentando lo que ya existe. Humano corrige y aprueba.

En ambos casos, el flujo no avanza hasta que `docs/architecture.md` esté aprobado.

---

## R3 — Scaffold del arnés

R3.1 — THE SYSTEM SHALL generar los siguientes archivos en todo proyecto inicializado:
`AGENTS.md`, `CLAUDE.md`, `CHECKPOINTS.md`, `feature_list.json`, `harness.config.json`, `progress/current.md`, `progress/history.md`, `.gitignore`, `docs/architecture.md`, `docs/conventions.md`, `docs/specs.md`, `docs/verification.md`.

R3.2 — THE SYSTEM SHALL generar prompts de rol en `.harness/agents/prompts/` como fuente única de verdad sin configuración de plataforma ni modelo: `discovery.md`, `arquitecto.md`, `implementer.md`, `qa.md`, `programador.md`, `reviewer.md`.

R3.3 — THE SYSTEM SHALL generar wrappers para Claude Code en `.claude/agents/` referenciando los prompts de R3.2.

R3.4 — THE SYSTEM SHALL generar wrappers para OpenCode en `.opencode/agents/` con frontmatter YAML (`description`, `mode`, `permission`) sin campo `model`, referenciando los prompts de R3.2.

R3.5 — THE SYSTEM SHALL generar `CLAUDE.md` y `AGENTS.md` con instrucciones de proyecto referenciando `.harness/agents/prompts/`.

R3.6 — WHERE el proyecto contiene `docker-compose.yml` THE SYSTEM SHALL crear `.harness/mcp.config.json` (template vacío) y `.harness/index-queue.json` (array vacío).

R3.7 — THE SYSTEM SHALL generar `harness.config.json` sin referencias a modelos:
```json
{
  "project": { "name": "", "jira_project": "" },
  "resources": { "min_free_ram_gb": 4 },
  "jira": {
    "filter_by_assignee": true,
    "status_map": {},
    "excluded_statuses": [],
    "architecture_epic_id": null,
    "transitions": {
      "in_review":   null,
      "in_progress": null,
      "qa_status":   null,
      "reopen":      null,
      "done":        null
    }
  },
  "graphify": { "enabled": false }
}
```

---

## R4 — Convención de labels Jira

R4.1 — THE SYSTEM SHALL consumir únicamente tickets con label `harness:ready`. Sin este label el ticket es invisible al CLI.

R4.2 — THE SYSTEM SHALL reconocer los siguientes labels de comportamiento:

| Label | Comportamiento |
|---|---|
| `harness:ready` | Condición de entrada obligatoria |
| `harness:dev` | Discovery técnico de desarrollo |
| `harness:design` | Discovery orientado a assets y specs UI |
| `harness:spike` | Agente read-only, sin modificar código |
| `harness:architecture` | Marca el Epic de Arquitectura Base |
| `harness:blocked` | Gestionado por CLI únicamente, nunca manualmente |

R4.3 — THE SYSTEM SHALL usar la siguiente JQL base para todas las consultas:
```js
`project = "${config.jira.project}"
AND labels = "harness:ready"
AND assignee = currentUser()
AND statusCategory != done
AND status not in ("${config.jira.excluded_statuses.join('","')}")
ORDER BY priority DESC`
```
Con flag `--all` omite el filtro de `assignee`.

R4.4 — WHEN `harness init` es ejecutado THE SYSTEM SHALL consultar todos los statuses del proyecto con su categoría y preguntar si hay statuses adicionales a excluir. Las exclusiones se guardan en `jira.excluded_statuses`.

R4.5 — WHEN `harness init` es ejecutado THE SYSTEM SHALL consultar las transiciones disponibles del proyecto y mapear cada una a los slots de `jira.transitions`. Si un slot no tiene equivalente en el proyecto, se guarda como `null` y el CLI añade comentario en Jira en su lugar.

---

## R5 — Naming convention de objetos Jira (guía, no restrictiva)

R5.1 — THE SYSTEM SHALL documentar en `docs/conventions.md` la siguiente guía de títulos. El CLI usa estos patrones como pista contextual en Discovery, no como regla de ejecución:

| Tipo | Estructura | Ejemplo |
|---|---|---|
| Epic | `{Área}: {Objetivo macro}` | `Autenticación: Sistema de login multi-factor` |
| Feature | `{Módulo}: {Capacidad que habilita}` | `Pagos: Suscripciones recurrentes con Stripe` |
| Story/US | `{Funcionalidad}: {Resultado esperado}` | `Recuperación de contraseña: Restablecimiento via email` |
| Bug | `{Componente}: {Qué falla} en {contexto}` | `Login: Token expira antes de tiempo en Safari móvil` |
| Dev Task | `{Módulo}: {Acción técnica concreta}` | `Auth: Implementar refresh token con rotación automática` |
| Design Task | `{Componente}: {Entregable visual}` | `DatePicker: Soporte para rangos de fecha y estado disabled` |
| Spike | `{Tema}: {Pregunta a responder}` | `Fetch API: ¿Podemos reemplazar Axios sin romper interceptors?` |

---

## R6 — Estructura de objetos Jira (lectura y escritura)

R6.1 — **EPIC** — El CLI lee: `summary`, `description`, `status`, `labels`, `issuelinks` (hijos). El CLI escribe: `labels` (harness:blocked si aplica), `comment` (motivo de bloqueo/resolución).

R6.2 — **FEATURE** — El CLI lee: `summary`, `description` (capacidad + integraciones), `status`, `labels`, `parent` (Epic), `issuelinks` (hijos). El CLI escribe: `labels`, `comment`.

R6.3 — **STORY/US** — El CLI lee: `summary`, `description` (Como {rol} quiero {acción} para {beneficio} + DoR + DoD), campo de criterios de aceptación en EARS, `status`, `labels`, `parent`, `issuelinks`. El CLI escribe: `status` (transiciones in_review/in_progress/qa_status/done), `labels` (harness:blocked añadir/remover), `comment`.

R6.4 — **BUG** — El CLI lee: `summary`, `description` (1.Pasos 2.Esperado 3.Actual 4.Entorno), `status`, `labels`, `issuelinks`. El CLI escribe: `status`, `labels` (harness:blocked), `comment` (stack trace, motivo de bloqueo, resolución).

R6.5 — **DEV TASK / DESIGN TASK / SPIKE** — El CLI lee: `summary`, `description` (contexto técnico + criterios; Design añade specs/Figma; Spike añade pregunta + scope), `status`, `labels` (harness:dev | harness:design | harness:spike), `parent`. El CLI escribe: `status` (Spike solo in_review→done, sin in_progress), `labels` (harness:blocked — NO aplica a Spike), `comment`.

R6.6 — **TEST CASE** — El CLI crea con: `issuetype: Test`, `summary` (descripción de la prueba), `description` (pasos + datos de entrada + resultado esperado), `labels` (set categoría + set granularidad), `parent`, `issuelinks` (link "tests" al ticket padre). El CLI actualiza: `status` (ciclo automáticos: Created→In Progress→Pass|Fail; ciclo manuales: Created→Ready for Testing→Pass|Fail), `comment` (detalle de ejecución, stack trace si Fail).

R6.7 — **CONTEXT TREE** — El CLI construye `progress/context_<feature>.md` con el árbol completo de jerarquía (Epic→Feature→Story→Tasks/Bugs), estado de cada nodo y siblings relevantes. Fuente: `GET /rest/api/3/issue/{id}?fields=parent,subtasks,issuelinks`.

---

## R7 — Validación de estructura de tickets

R7.1 — WHEN el CLI descarga tickets THE SYSTEM SHALL validar la estructura según tipo:
- Story/US: criterios de aceptación en sintaxis EARS.
- Bug: 4 campos obligatorios (Pasos/Esperado/Actual/Entorno), sin EARS.
- Epic: sin Phrasing Natural en título.
- Task: contexto técnico y criterios técnicos presentes.

R7.2 — IF la validación de R7.1 falla THE SYSTEM SHALL mostrar errores específicos por ticket y detener el flujo hasta que el usuario corrija en Jira y reintente.

---

## R8 — Discovery continuo

R8.1 — THE SYSTEM SHALL ejecutar Discovery como paso obligatorio al inicio de cada `harness start <TICKET-ID>` antes de cualquier spec. Incluye: limpieza defensiva de `harness:blocked` huérfano, descarga del ticket, construcción del Context Tree, y análisis de profundidad por tipo.

R8.2 — THE SYSTEM SHALL determinar profundidad de Discovery según tipo:

| Tipo | Profundidad | Output principal |
|---|---|---|
| Epic sin hijos | Planning: propone descomposición en Features | `progress/discovery_<f>.md` + propuesta |
| Epic con hijos | Coordinación: muestra árbol + sugiere siguiente | `progress/context_<f>.md` |
| Feature sin hijos | Planning: propone descomposición en Stories/Tasks | `progress/discovery_<f>.md` + propuesta |
| Feature con hijos | Coordinación: árbol + dependencias entre hijos | `progress/context_<f>.md` |
| Story/US | Technical scoping: archivos, funciones, tests impactados | `progress/discovery_<f>.md` |
| Bug | Root cause: stack trace, entorno, reproducción mínima, test en rojo | `progress/discovery_<f>.md` |
| Dev Task | Contexto técnico: nodo afectado, herencia de arquitectura | `progress/discovery_<f>.md` |
| Design Task | Assets/UI: componentes visuales, tokens, specs de diseño | `progress/discovery_<f>.md` |
| Spike | Read-only: hallazgos, riesgos, recomendación, estimación | `progress/discovery_<f>.md` |

R8.3 — WHEN Discovery detecta impacto en `docs/architecture.md` THE SYSTEM SHALL pausar el flujo completamente y presentar:
```
⚠ Cambio arquitectural detectado
Ticket: <ID> "<título>"
Impacto: <descripción del cambio detectado>
Diff propuesto: progress/arch_diff_<ticket>.md

[A] Aprobar
[R] Revisar con el Arquitecto
[X] Rechazar
```

R8.4 — IF el usuario selecciona `[A]` en R8.3 THE SYSTEM SHALL crear Dev Task en el Epic de Arquitectura Base, aplicar el diff en `docs/architecture.md`, hacer commit vinculado al ticket actual y reanudar el flujo.

R8.5 — IF el usuario selecciona `[R]` en R8.3 THE SYSTEM SHALL abrir Modo A con el Arquitecto. El usuario itera libremente hasta estar conforme, momento en que el CLI presenta:
```
[A] Aprobar este diff
[X] Rechazar
```

R8.6 — IF el usuario selecciona `[X]` en R8.3 o R8.5 THE SYSTEM SHALL descartar el diff, marcar el ticket como `blocked` en `feature_list.json` y notificar:
```
Cambio arquitectural rechazado.
El ticket <ID> no puede proceder con el enfoque actual.

Actualiza el ticket en Jira con el nuevo enfoque y ejecuta:
harness scan <TICKET-ID>
```

R8.7 — WHEN Discovery está en modo Planning (Epic o Feature sin hijos) THE SYSTEM SHALL presentar tres opciones para la descomposición:
```
[A] El agente propone la descomposición completa
[M] Crearé los tickets manualmente en Jira
[H] Híbrido: el agente propone, yo decido cuáles crear
```

R8.8 — IF el usuario selecciona `[A]` en R8.7 THE SYSTEM SHALL generar propuesta completa y crear los tickets aprobados en Jira con sus labels correspondientes.

R8.9 — IF el usuario selecciona `[M]` en R8.7 THE SYSTEM SHALL entrar en modo espera e instruir al usuario a ejecutar `harness scan <TICKET-ID>` cuando haya creado los tickets en Jira.

R8.10 — IF el usuario selecciona `[H]` en R8.7 THE SYSTEM SHALL mostrar la propuesta del agente con checkboxes individuales. CLI crea solo los seleccionados. Los no seleccionados el humano los gestiona manualmente.

R8.11 — WHEN Discovery está en modo Coordinación (Epic o Feature con hijos) THE SYSTEM SHALL mostrar el árbol completo con estados y detectar dependencias via `issuelinks` de tipo `blocks`/`is blocked by`. Si el siguiente ticket recomendado tiene dependencias no resueltas THE SYSTEM SHALL advertir:
```
⚠ <TICKET-ID> depende de <OTRO-ID> que está en <estado>
[E] Esperar   [S] Saltar a otro sin dependencia bloqueante   [I] Ignorar dependencia
```

---

## R9 — Test Cases en Jira

R9.1 — WHEN el agente QA genera la matriz de pruebas (Compuerta 2) THE SYSTEM SHALL crear en Jira un test case por cada prueba, vinculado al ticket padre, con los siguientes labels:

**Set de categoría (obligatorio, exactamente uno):**
```
harness:tc-automated    → ejecutado por el agente
harness:tc-manual       → ejecutado por el humano
```

**Set de granularidad (opcional, uno o más):**
```
harness:tc-unit         → test unitario
harness:tc-integration  → test de integración entre módulos
harness:tc-e2e          → end-to-end / browser
harness:tc-security     → fuzzing, penetración, validación de inputs
harness:tc-volume       → carga, estrés, datos masivos
```

R9.2 — THE SYSTEM SHALL gestionar ciclos de vida diferenciados:
- Automáticos: `Created → In Progress → Pass | Fail` (agente gestiona)
- Manuales: `Created → Ready for Testing → Pass | Fail` (solo humano gestiona)

R9.3 — WHEN el usuario ejecuta `harness approve merge` THE SYSTEM SHALL consultar todos los test cases vinculados al ticket. IF cualquier test case no está en `Pass`/`Done` THE SYSTEM SHALL bloquear el merge:
```
✗ Merge bloqueado. Test cases pendientes:
  [AUTOMATED] TC-23 Login inválido → Fail
  [MANUAL]    TC-31 Flujo móvil   → Ready for Testing

Resuelve todos los test cases antes de continuar.
```

R9.4 — THE SYSTEM SHALL NOT ofrecer ningún override o flag `--force` para saltarse R9.3.

---

## R10 — Máquina de estados

R10.1 — THE SYSTEM SHALL gestionar estados en `feature_list.json`:
```
pending → spec_ready → in_progress → done
                           ↕    ↕
                        paused  blocked
```

R10.2 — THE SYSTEM SHALL rechazar transiciones inválidas con error descriptivo.

R10.3 — THE SYSTEM SHALL rechazar iniciar nueva feature si existe alguna en `in_progress` o `paused`.

R10.4 — WHEN el bucle automatizado alcanza el intento 5 sin éxito THE SYSTEM SHALL:
1. Marcar feature como `blocked` en `feature_list.json`.
2. Añadir label `harness:blocked` al ticket en Jira.
3. Añadir comentario en Jira: `[harness:blocked] {motivo}. Referencia: progress/blocked_<feature>.md. Bug creado: <ID>`
4. Crear ticket Bug en Jira con stack trace completo.
5. Notificar al usuario con el ID del bug creado.

R10.5 — WHEN el usuario ejecuta `harness unblock <FEATURE-ID>` y el agente valida que el issue está resuelto (tests pasan) THE SYSTEM SHALL remover `harness:blocked` de Jira, añadir comentario de resolución y retornar la feature a `in_progress`.

R10.6 — IF el agente falla nuevamente durante `harness unblock` THE SYSTEM SHALL mantener `harness:blocked`, actualizar el comentario en Jira con el nuevo intento y notificar al usuario.

R10.7 — WHEN el CLI inicia y detecta `harness:blocked` en un ticket cuyo estado local no es `blocked` THE SYSTEM SHALL remover el label automáticamente y registrar la inconsistencia en `progress/history.md`.

R10.8 — WHEN el usuario ejecuta `harness pause` THE SYSTEM SHALL transicionar a `paused` y guardar el estado exacto en `progress/current.md`.

R10.9 — WHEN el usuario ejecuta `harness resume` THE SYSTEM SHALL retomar desde el último punto en `progress/current.md`.

---

## R11 — Flujo de transiciones Jira por etapa

R11.1 — THE SYSTEM SHALL ejecutar las siguientes transiciones en Jira en los momentos indicados:

| Momento | Transición Jira | Condición |
|---|---|---|
| Discovery completo, mostrado al usuario | `in_review` | Siempre |
| Usuario aprueba specs (`/approve_docs`) | `in_progress` | Siempre |
| Agente termina tests, solicita QA | `qa_status` | Si configurado, sino comment |
| Humano encuentra fallos en QA | `reopen` → `in_progress` | Si configurado, sino comment |
| `/approve_merge` completo | `done` | Siempre |

R11.2 — IF una transición configurada no está disponible desde el status actual del ticket THE SYSTEM SHALL añadir un comentario en Jira documentando el cambio esperado y registrar la inconsistencia en `progress/history.md`.

---

## R12 — Compuertas y flujo secuencial

R12.1 — THE SYSTEM SHALL implementar el siguiente flujo no saltable:
```
harness start
  → Limpieza defensiva harness:blocked huérfano
  → Validación estructura ticket
  → Discovery + Context Tree
  → Evaluación impacto arquitectural (si aplica)
  → Jira: in_review
  → Feedback humano sobre Discovery
  → spec_author escribe specs
  → Compuerta 1: harness approve docs → Jira: in_progress
  → implementer + programador
  → Compuerta 2: harness approve tests → crea test cases en Jira
  → Bucle automatizado → Jira: agente actualiza test cases
  → Compuerta 3: harness approve merge
      - Valida todos los TC en Pass (bloquea si no)
      - Muestra diff de código
      - Jira: qa_status (o comment)
      - Humano ejecuta TC manuales y los cierra en Jira
      - Humano confirma
      → git merge → Jira: done
      (si humano encuentra fallos → Jira: reopen → in_progress → bucle)
```

R12.2 — WHEN `harness approve docs` es ejecutado THE SYSTEM SHALL verificar existencia de `specs/<feature>/requirements.md`, `design.md` y `tasks.md`.

R12.3 — WHEN `harness approve tests` es ejecutado THE SYSTEM SHALL verificar existencia de `progress/qa_matrix_<feature>.md` y ejecutar R9.1.

R12.4 — WHEN `harness approve merge` es ejecutado THE SYSTEM SHALL ejecutar R9.3 antes de cualquier otra acción.

R12.5 — THE SYSTEM SHALL registrar en `progress/history.md` cada aprobación con comando, timestamp, usuario del sistema, estado anterior y nuevo.

---

## R13 — harness scan

R13.1 — WHEN el usuario ejecuta `harness scan <TICKET-ID>` THE SYSTEM SHALL descargar los hijos del ticket desde Jira, validar su estructura contra R7.1, incorporarlos a `feature_list.json` y mostrar el árbol resultante al usuario.

R13.2 — `harness scan` es utilizado cuando el usuario creó tickets manualmente en Jira (modo `[M]` de R8.7/R8.8) y desea incorporarlos al flujo del harness.

---

## R14 — Modos de feedback

R14.1 — THE SYSTEM SHALL soportar 4 modos en cualquier punto donde el agente haya entregado output:

**Modo A:** El usuario interactúa con el agente en su IDE. El CLI espera pasivamente.
**Modo B:** WHEN el agente escribe `progress/proposals_<feature>.md` THE SYSTEM SHALL mostrar opciones numeradas. `[D]` vuelve a Modo A.
**Modo C:** El usuario edita directamente archivos en disco. Sin comando especial.
**Modo D:** WHEN el usuario ejecuta `harness roast "<feedback>"` THE SYSTEM SHALL escribir en `progress/roast_<feature>.md` como contexto prioritario para el próximo ciclo.

R14.2 — WHEN el agente consume `progress/roast_<feature>.md` THE SYSTEM SHALL moverlo a `progress/history.md` con timestamp y eliminar el original.

---

## R15 — Contrato agente ↔ CLI

R15.1 — THE SYSTEM SHALL validar schema Zod de cada archivo de output antes de transicionar estado.
R15.2 — IF falla R15.1 THE SYSTEM SHALL notificar al agente para reintento, máximo 2 antes de escalar al humano.
R15.3 — THE SYSTEM SHALL NOT transicionar estado basándose en output de texto libre. Solo archivos de disco con schema validado.

---

## R16 — harness status

R16.1 — WHEN el usuario ejecuta `harness status` THE SYSTEM SHALL mostrar: feature activa + estado actual + paso actual en el flujo + último agente que escribió output + modos de feedback disponibles + test cases pendientes + estado de conexión Jira.

---

## R17 — Credenciales y seguridad

R17.1 — THE SYSTEM SHALL verificar en init que `mcp.config.json` está en `.gitignore` y añadirlo si no.
R17.2 — THE SYSTEM SHALL nunca escribir valores de credenciales en archivos versionables.
R17.3 — WHEN cualquier comando requiere Jira y `mcp.config.json` no existe o está incompleto THE SYSTEM SHALL mostrar campos requeridos y detener el flujo.
R17.4 — THE SYSTEM SHALL almacenar credenciales GitHub únicamente en `mcp.config.json`.
