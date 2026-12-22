# Reporte al proyecto del CLI — Análisis de causa raíz: PRYE9Q2-25

**Ticket:** PRYE9Q2-25 — Lead: objeto con pipeline de 8 estados y campos de calificación
**Ventana analizada:** 2026-12-10 10:31:41Z → 12:37:52Z (126 min)
**Fuentes:** `session_v2`/`session_message` de `opencode.db` (12 sesiones, razonamiento y tool calls), `.harness/telemetry/tools.jsonl` (timings por tool), `progress/PRYE9Q2-25/timeline.jsonl` (26 invocaciones del CLI), `execution.jsonl`, `qa_validation.json`, `defects.json`, `review.json`, `qa_matrix.json`, `impl.json` y `state.json`.

---

## 1. Presupuesto real de las 2h06

| Bloque | Min | % | Evidencia |
|---|---:|---:|---|
| Agentes subordinados (11 sesiones) | **79.8** | 63% | suma de llamadas `subagent` del líder |
| — QA (5 sesiones) | **43.2** | 34% | 19.5 creación + 12.2 dedup + 4.7 + 3.4 + 3.5 |
| — Programador | 14.4 | 11% | 861 s, 50 shell, 98 s de tools |
| — Discovery + Arquitecto + Spec | 12.9 | 10% | 6.3 + 3.1 + 3.5 |
| — Reviewers (2) | 9.3 | 7% | 4.0 + 5.3 |
| Humano (13 preguntas) | **12.5** | 10% | 751 s de `question` |
| CLI/máquina (gates, install, plan) | 11.0 | 9% | 657 s de `shell` del líder |
| Razonamiento/orquestación del líder | 22.7 | 18% | residual 126 − 79.8 − 12.5 − 11 |

Los **19.5 min de creación de la matriz QA son tiempo aceptable**: es trabajo sustantivo del rol, no un desperdicio. El re-trabajo QA son **23.7 min** (12.2 de deduplicación + 11.5 de correcciones de checks).

Dentro de los subagentes, el tiempo de tools es ~0: QA#1 usó **5 s de tools en 1 167 s de sesión**. Es decir, **~99% es generación/razonamiento del modelo**, no ejecución.

Métricas que explican el resto:

- **26 invocaciones de `harness`**: 6 errores reales, 7 checkpoints, 2 review-pending.
- **13 preguntas humanas**; 751 s.
- **`qa_matrix.json` = 93 951 bytes**, 22 checks; **9 comandos >2 000 caracteres**, máximo **4 216**, promedio 1 993.
- Menciones de **“truncated”** en logs: QA#2 **138**, reviewer#2 **115**, programador **111**, QA#1 **97**.
- Caracteres de razonamiento: QA#1 **253 735**, QA#2 160 162, programador 126 985, discovery 64 197.

**Conclusión del presupuesto:** el producto (código, build, install, merge) no fue el cuello de botella. El costo fue **validación y re-trabajo en serie**: QA 43.2 min, con 19.5 de creación aceptable, y **~55 min (44%) de ciclos de re-trabajo** provocados por defectos de instrumento y contradicciones de contrato.

---

## 2. Registro de issues con causa raíz

### I1. Duplicación en la matriz QA — ~14 min de re-trabajo

**Hecho:** la creación de la matriz tomó 19.5 min (aceptable). La primera versión tenía 23 checks y 94 KB; el humano detectó solapamiento static/live; una segunda sesión QA (12.2 min) la redujo a 22 checks. El gate la había aceptado.

**5 porqués:**
1. ¿Por qué 12.2 min de revisión? La primera versión duplicaba aserciones entre capa estática y viva; hubo que editarlas.
2. ¿Por qué duplicó? Los mismos valores (orden, colores, defaults, UUID) se afirmaban en archivo fuente y otra vez en PostgreSQL/metadata.
3. ¿Por qué el prompt lo permitió? Exige cubrir todo R y reportar “cobertura viva”, pero no asigna cada aserción a **una** capa; la consolidación es consejo, no regla verificable.
4. ¿Por qué el gate no lo detectó? Valida contrato y cobertura, no redundancia semántica entre capas.
5. ¿Por qué el sistema premia eso? La métrica del CLI es conteo de tests/checks y % de cobertura viva; añadir capas sube la métrica sin aportar señal nueva.

**Causa raíz:** contrato del rol QA (sin regla de propiedad por capa ni presupuesto de tamaño) + métrica del CLI que incentiva volumen. **Categoría: agente (prompt), con CLI como contribuyente.**

**Costo oculto:** la segunda sesión gastó 27 ediciones y 138 menciones de truncamiento: no fue “pensar la deduplicación”, fue **pelearse con líneas de 4 KB que no podía leer completas**.

---

### I2. Check defect A: cross-import `./hermano.field` — ~10.6 min

**Hecho:** el programador ejecutó el check y falló (11:55); QA lo corrigió (11:56–12:00); el cambio invalidó la review (reviewer#1, 4 min); Gate 2 falló después (1.9 min).

**5 porqués:**
1. ¿Por qué falló? El regex aceptaba `./base` o `./base.ts`, pero el repo usa `./base.field`.
2. ¿Por qué el regex estaba mal? QA escribió el instrumento desde una suposición, no desde el patrón real del repositorio.
3. ¿Por qué no lo comprobó? Su contrato solo permite `harness qa-validate`, que valida forma del check, **no ejecuta la lógica**; ejecutar el comando del check no estaba permitido.
4. ¿Por qué no pudo ni intentarlo? El runtime le negó el shell: las reglas `allow` quedaron sepultadas por el `*: deny` final (ver I4).
5. ¿Por qué no se detectó antes de implementar? Gate 1 **no ejecuta** ningún check; el primer contacto con la realidad es Gate 2, después de 14 archivos implementados.

**Causa raíz:** no existe validación ejecutable del instrumento antes de Gate 2 + el contrato prohíbe al QA ejecutar sus propios checks. **Categoría: CLI (diseño de Gate 1) + agente (contrato QA).**

---

### I3. Check defects B/C: campos de plataforma y relaciones del lado lead — ~14.4 min

**Hecho:** Gate 2 falló con `campo inesperado: agentChatThreadTargets`; luego, tras el primer parche, con `empresa`. Dos sesiones QA (3.4 + 3.5 min), review#2 (5.3 min) y dos corridas de Gate 2.

**5 porqués:**
1. ¿Por qué falló? El TC pedía validar **solo los 5 campos custom**; el check marcó como inesperados los campos de plataforma que Twenty agrega a todo objeto (`agentChatThreadTargets`, `attachments`, `noteTargets`, `taskTargets`, `timelineActivities`) y también las 3 relaciones del ticket (`persona`, `empresa`, `opportunityOrigen`).
2. ¿Por qué? El check se escribió como inventario del **conjunto completo** de campos, no como validación de un subconjunto custom con allowlist de plataforma.
3. ¿Por qué? QA modeló el objeto desde el manifest/design, no desde la metadata viva.
4. ¿Por qué no consultó la metadata viva? Sin acceso a datos/shell (ver I4).
5. ¿Por qué dos rondas? El CLI clasificó el fallo como **`product_failed`**; no hubo señal de `check_defect`, así que cada iteración se diagnosticó como producto y se corrigió incrementalmente.

**Causa raíz:** error de alcance del check (debía validar solo los campos custom, no el conjunto completo) + QA sin acceso a datos + clasificador del CLI que atribuye todo fallo de check al implementador. **Categoría: agente (check) + CLI (clasificación); QA sin datos como contribuyente.**

---

### I4. Permisos de shell de subagentes: el bug que multiplica todo — raíz de I2/I3 y de discovery

**Hecho:** discovery (1 shell fallido), spec_author (2), QA#1 (2), QA#2 (2), QA#3 (5 + 8 tools fallidos), QA#4 (6 + 7), QA#5 (2 + 3), reviewer (sin shell por diseño). QA#3 intentó `node --version`, `harness qa-validate --status`, `harness --help`, un subagente y `webfetch`.

**5 porqués:**
1. ¿Por qué se negó el shell? `permission.rejected: shell`.
2. ¿Por qué si el frontmatter tiene `"harness qa-validate*": allow`? Porque la regla `"*": deny` está **después** y el motor V2 evalúa la lista ordenada con **last-match-wins**.
3. ¿Por qué se generó en ese orden? El generador recorre el mapa `bash` en orden de inserción y añade las denies anti-git al final; el comodín final también matchea los comandos permitidos.
4. ¿Por qué nadie lo notó? No hay smoke test de permisos de subagentes; los prompts asumen que los comandos permitidos funcionan.
5. ¿Por qué importa? Sin shell: discovery no pudo usar graphify/core, QA no pudo validar checks, spec_author no pudo leer docs, reviewer no pudo re-medir gates. Todos los defectos de instrumento de I2/I3 son consecuencia directa.

**Causa raíz verificada en código:** `opencodeV2PermissionsForRole` emite `allow` y luego el `*: deny` del rol; el comentario del generador dice explícitamente “last-match-wins: las denies van últimas”. **Categoría: CLI (generador de agentes).**

---

### I5. Specs contradictorios/obsoletos — ~4.3 min + re-aprobación

**Hecho:** `requirements.md` mantuvo “vista Kanban creada en UI” tras aprobar `defineView` por código; `tasks.md` citaba OQ-3 resuelta; `design.md` tenía `seg?n` y edge cases `[generated]`.

**5 porqués:**
1. ¿Por qué hubo que pulir? El generador copió el texto del ticket/discovery sin reconciliar con el diff arquitectónico aprobado.
2. ¿Por qué no reconcilió? La generación de specs corre después de aprobar arquitectura, pero **no lee `arch_diff.md`**.
3. ¿Por qué quedaron referencias a OQ resueltas? Las decisiones humanas viven en la conversación/`discovery.json`, y el discovery no se reescribe después de cada decisión.
4. ¿Por qué no hay paso de normalización? El diseño del flujo separa discovery/arquitectura/specs sin una pasada que resuelva contradicciones.
5. ¿Por qué se aceptó inicialmente? El gate valida forma y trazabilidad, no consistencia semántica con la arquitectura aprobada.

**Causa raíz:** el generador de specs no consume el resultado de arquitectura. **Categoría: CLI; agente (discovery) como contribuyente.**

---

### I6. `tasks.md` rechazado por gramática del parser — ~0.2 min, pero round-trip

**Hecho:** `approve docs` falló (10:56:02) con 8 errores: “la tarea modifica un archivo inexistente… usa `Crear <path>`”. El spec_author había escrito “Declarar el par… — `path`”.

**5 porqués:**
1. ¿Por qué falló? El parser exige el verbo literal “Crear” junto al path para archivos nuevos.
2. ¿Por qué no lo escribió así? `docs/specs.md:53` y `cli-criteria.md:210` dicen “verbo (crear, modificar…) y el archivo existente o declarado como creado”, sin gramática exacta.
3. ¿Por qué la ambigüedad? La documentación describe semántica, no el contrato del parser.
4. ¿Por qué no se validó antes? El spec_author no tiene acceso al validador; el primer chequeo es el gate.
5. ¿Por qué el gate es el único punto? La validación está centralizada en Gate 1.

**Causa raíz:** contrato de `tasks.md` impreciso en docs. **Categoría: documentación; CLI por validación tardía.**

---

### I7. Bug del CLI: `durationHistory is not defined` — ~3 min + parche manual

**Hecho:** `approve docs` (11:16:07) lanzó `ReferenceError` en `approve.js:570`; la misma variable faltaba en `approveTests` (línea 978).

**5 porqués:**
1. ¿Por qué se bloqueó? `approveDocs`/`approveTests` referencian `durationHistory` fuera de su alcance.
2. ¿Por qué? La variable se declara solo en `approveCommand` (línea 193), no en las funciones.
3. ¿Por qué se publicó así? El camino de “costo estimado p95” se añadió sin cubrir los dos gates con test.
4. ¿Por qué no lo detectó la suite? No hay smoke test de `approve docs/tests` con matriz y plan.
5. ¿Por qué apareció en este ticket? Es la primera corrida que ejecuta el resumen de costo con TCs pendientes en esta versión 1.55.1.

**Causa raíz:** regresión del CLI. **Categoría: CLI.**

---

### I8. Install no idempotente + bump manual — ~5.8 min + 2 correcciones humanas

**Hecho:** `AT-LEAD-INSTALL` quedó `not_run` porque 0.0.73 ya estaba instalada; el humano corrigió la lectura de la política de bump; se bumpeó a 0.0.74 y se publicó; Gate 2 instaló; corridas posteriores volvieron a `not_run` y se aceptó con motivo.

**5 porqués:**
1. ¿Por qué `not_run`? `app:install` rechaza reinstalar la misma versión.
2. ¿Por qué el check usa install? DA-017 lo define como el gate real y el check lo replica.
3. ¿Por qué hubo bump manual? Para publicar una versión nueva; el bump manual está prohibido y el humano autorizó la excepción.
4. ¿Por qué volvió a `not_run` tras instalar? La precondición compara versión de `package.json` vs instalada y no existe mecanismo para consumir la evidencia de un install ya exitoso; se resolvió con `--accept-not-run`.
5. ¿Por qué no hay mecanismo? El contrato de checks asume verificaciones repetibles; el install es una operación de una sola ejecución.

**Causa raíz:** el contrato de checks del CLI no modela gates de una sola ejecución. **Categoría: CLI; decisión de política humana como contexto.**

---

### I9. `version_decisions` inválido detectado en el merge — ~2 min, con merge ya ejecutado

**Hecho:** el cierre falló (12:36:58): targets `package.json (app)` y `docker-compose.yml TAG` desconocidos; se corrigió a `repo-release` y se reanudó con `--resume-closure`.

**5 porqués:**
1. ¿Por qué falló? El CLI solo acepta `repo-release` o targets declarados en `project.versioning.targets`; no había ninguno configurado.
2. ¿Por qué se inventaron? El schema de discovery dice `<target id>` sin enumerar valores válidos.
3. ¿Por qué se validó tan tarde? `normalizeVersionDecisions` corre en `approve merge`, no en discovery ni docs.
4. ¿Por qué no hay contrato? Ni `docs/architecture.md` ni `cli-criteria.md` definen los IDs de versión; DA-023 solo habla del bump de release.
5. ¿Por qué importa? El merge ya estaba hecho; el fallo dejó el cierre en `closure_pending` y exigió una corrida extra.

**Causa raíz:** prompt de discovery sin enum + validación tardía del CLI + ausencia de contrato documental de targets. **Categoría: agente + CLI + documentación (las tres).**

---

### I10. Review acoplada a la matriz y review sin capacidad de verificación — 9.3 min, 2 revisiones

**Hecho:** cada cambio de `qa_matrix.json` invalidó la review (12:12 y 12:27); reviewer#1 y #2 releyeron todo. Además, reviewer#2 declaró 3 limitaciones: sin shell, lecturas truncadas y sin diff.

**5 porqués:**
1. ¿Por qué dos reviews? El `scope_hash` incluye la matriz; corregir un check de instrumento cambia el hash.
2. ¿Por qué se re-revisa todo? El contrato del reviewer cubre el scope completo; no hay modo “solo delta”.
3. ¿Por qué la review es débil? El reviewer no puede ejecutar gates ni comparar contra main: su config tiene `bash: deny`, aunque su prompt permite `graphify-query` y `core show`.
4. ¿Por qué no lee completo? Los comandos de 4 KB se truncan a 2 000 caracteres; verificó por sondas de subcadena.
5. ¿Por qué se aceptó? El sistema valida que exista un `review.json`, no la profundidad de la verificación.

**Causa raíz:** acoplamiento review↔matriz en el CLI + contrato/config del reviewer incoherentes. **Categoría: CLI + agente (config).**

---

### I11. Dependencia `Campana` (PRYE9Q2-46) — ~5 min + pregunta humana + ticket derivado

**Hecho:** discovery dejó OQ-1 bloqueante: no existe objeto destino; el humano tuvo que indicar PRYE9Q2-46; se verificó en Jira que crea `campana` pero no la relación; se creó PRYE9Q2-731.

**5 porqués:**
1. ¿Por qué bloqueó? El ticket pide Lead→Campana, pero el objeto no existe en el repo.
2. ¿Por qué no existe? Lo crea PRYE9Q2-46 (Marketing), cuyo alcance no incluye la relación con Lead.
3. ¿Por qué discovery no lo resolvió? No tiene acceso a Jira; solo lee el repo y el contexto cacheado.
4. ¿Por qué no hay mapa de dependencias? La documentación describe el estado actual, no qué ticket futuro crea cada objeto.
5. ¿Por qué no se detectó al planear? El ticket se redactó asumiendo un objeto que aún no existe y no declara la dependencia.

**Causa raíz:** ausencia de mapa de dependencias/ownership entre tickets en la documentación. **Categoría: documentación; agente sin acceso a Jira como contribuyente.**

---

### I12. Ruido operativo del CLI (menor, ~1-2 min)

- `approve docs` re-emitió instrucciones del programador **10 veces**; el estado permaneció `spec_ready` hasta `impl_done`.
- `CHECKPOINTS.md` y `progress/history.md` quedaron “fuera de scope” en el merge, aunque el propio CLI los escribe.
- `git tag --sort…` (lectura) fue denegado por el guardrail anti-destructivo; hubo que usar `git describe`.
- Tres `shell` fallidos por quoting de psql (12:04).

**Causa raíz:** máquina de estados y scope del CLI no distinguen “escribí esto yo” de “lo escribió el ticket”; guardrails por prefijo bloquean lecturas. **Categoría: CLI.**

---

## 3. Causas raíz sistémicas

1. **El sistema valida el instrumento recién cuando ya hay producto.** Gate 1 aprueba checks que nunca se ejecutan; Gate 2 es el primer contacto con la realidad. 3 defectos de check → ~25 min y 2 reviews completas.
2. **Los permisos de subagentes no cumplen el contrato que los prompts prometen.** El generador pone el `*: deny` al final y el motor usa last-match-wins: QA, discovery y spec_author quedan sin shell; el reviewer lo tiene denegado por diseño aunque su prompt lo permita. Esto causó discovery incompleto, checks no validados y review débil.
3. **El formato del artefacto choca con la herramienta de lectura.** 9 comandos >2 000 chars (máx 4 216) en un archivo de 94 KB; el `read` trunca a 2 000. Los agentes no pueden inspeccionar su propio artefacto: 97-138 menciones de truncamiento por sesión y edición quirúrgica de 12 min.
4. **Cada corrección de instrumento cuesta un ciclo completo.** `scope_hash` incluye la matriz; el check de install no es repetible; no hay revisión por delta. Un cambio de 1 check = QA + review entera + Gate 2.
5. **Contratos fragmentados entre docs, prompts y CLI.** bump manual prohibido vs necesario; targets de versión; gramática de tasks; UI vs código. Cada fragmento produjo un round-trip humano.
6. **El razonamiento del modelo amplifica la fricción, no la causa.** QA#1: 253 735 caracteres de razonamiento y 5 s de tools en 19.5 min; el modelo piensa muchísimo porque los contratos son ambiguos y los artefactos ilegibles, no porque el ticket sea complejo.

---

## 4. Veredicto por categoría

### Agente (prompt/config) — primario en I1 e I3; contribuyente en I2, I5, I9, I10, I11
- **QA** diseñó checks desde supuestos (specifier, inventario completo de campos) y no pudo ejecutarlos; generó duplicación static/live. Es el rol más costoso: **43.2 min (34%), de los cuales 19.5 son creación aceptable**.
- **Discovery** no tuvo Jira ni shell; dejó una OQ bloqueante y no actualizó sus artefactos tras las decisiones.
- **Arquitecto** aplicó `docs/architecture.md` pese a que el comando pedía proponer; conflicto contrato vs instrucción.
- **Spec_author** usó una gramática de tasks que el parser no acepta.
- **Reviewer** no pudo verificar nada (sin shell, lecturas truncadas) y aun así firmó “approved”.
- **Configuración del modelo:** variante `high` en todos los agentes; razonamiento de 64k-254k caracteres por sesión.

### CLI — primario en I2, I4, I5, I7, I8, I10 e I12; contribuyente en I1, I3, I6, I9
- **Bug de permisos:** orden `allow` → `* deny` con last-match-wins; deja sin shell a 3 roles.
- **Bug `durationHistory`** en 1.55.1.
- **Validación tardía** de `version_decisions` (en merge).
- **Acoplamiento review↔matriz**; sin modo delta.
- **Gate 1 sin dry-run** de checks.
- **Contrato de check no idempotente** para install.
- **Generador de specs sin arch_diff.**
- **`approve docs` re-emite instrucciones** y no avanza por estado.
- **Truncamiento de 2 000 chars** frente a comandos inline de 4 KB; scope incoherente (`CHECKPOINTS.md`).

### Documentación de proyecto — primario en I6 e I11; contribuyente en I9
- Sin mapa de dependencias entre tickets (Campana/PRYE9Q2-46).
- Prohibición de bump manual sin ruta operativa documentada para instalar una versión nueva.
- Contrato de **tasks.md** impreciso.
- Sin contrato de **version targets** (`repo-release`).

### Lo que **no** falló
- El código: 14 archivos, `tsc` 0, `dev:build` 0, `app plan` 0, install 0.0.74 exit 0.
- La máquina: gates y merge ~11 min.
- El humano: 12.5 min de 126 (9.9%); no fue el cuello de botella.
- La complejidad del ticket: 1 objeto + 5 campos + 3 pares + 1 vista no justifica 2h.

**Veredicto final:** el ticket tardó 2h06 no por el producto ni por el humano, sino por un **stack de validación que descubre los defectos después de implementar** y por **contratos que se contradicen entre documentación, prompts y CLI**. El 63% del tiempo fue generación de agentes; el 34% se concentró en QA (19.5 de creación aceptable); y **~55 min (44%)** fueron ciclos de re-trabajo originados en un bug de permisos del CLI, un formato de artefacto que la propia herramienta no puede leer, y contradicciones de contrato (bump, targets, gramática).
