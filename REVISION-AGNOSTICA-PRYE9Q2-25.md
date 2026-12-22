# Revisión y dossier de soluciones — PRYE9Q2-25

**Objeto:** `REPORTE-PRYE9Q2-25.md`
**Base de contraste:** código de `src/` en 1.55.1, prompts de rol, recetas de sesión y esquemas de configuración.
**Regla de admisibilidad:** un hallazgo entra al backlog del CLI solo si se puede enunciar sin nombrar plataforma, lenguaje, base de datos, tracker ni dominio. La evidencia de instancia (Twenty, TypeScript, PostgreSQL, Jira, `psql`, `tsc`, `Campana`) se conserva como ejemplo, nunca como requisito.
**Regla de solución:** cada solución se expresa como comportamiento observable ("el sistema debe…"), no como cambio de código.

---

## 0. Resumen ejecutivo

El reporte acierta en el diagnóstico de fondo: el costo no estuvo en el producto ni en el humano, sino en **un instrumento que descubre sus defectos después de implementar** y en **contratos que se contradicen entre documentación, prompts y runtime**.

Pero el reporte, tal como está, tiene cuatro problemas:

1. **Atribuye al agente lo que es del CLI.** El caso más claro es `seg?n` en `design.md`: no lo escribió el spec_author, lo genera `src/specs/generator.js:314`. Es corrupción de codificación del CLI.
2. **Atribuye al CLI lo que es de la plataforma o del proyecto.** El límite de lectura, la variante de modelo y el bump manual son configuración de entorno/proyecto, no defectos del core.
3. **Presenta como "costo aceptable" lo que no tiene baseline.** Los 19.5 min de creación de la matriz pueden ser razonables o no; sin un presupuesto por artefacto, la etiqueta es normativa.
4. **No separa defecto, contrato y evidencia.** Sin esa separación no se puede priorizar ni escribir un criterio de aceptación.
5. **Propone gates que se desbloquean con prosa del agente.** "Explica por qué el duplicado es intencional", "justifica por qué es estático", "declara por qué no reutilizaste": cada uno de esos campos invita a inventar una razón plausible. Un gate que se abre escribiendo texto no verifica nada; solo verifica que el modelo sepa redactar.

La conclusión operativa es distinta a la del reporte: **no falta "más validación", falta un ciclo de vida del instrumento** (autoría → probe → certificación → ejecución) y **contratos con una sola fuente de verdad** (permisos, enums, gramática, alcance, estado, versión). Y una regla transversal: **ningún gate se desbloquea con prosa del agente; se desbloquea con evidencia verificable o decisión humana registrada.**

---

## 1. Validación punto por punto del reporte

Leyenda: **Confirmado** = el hecho se reproduce en código · **Parcial** = el hecho existe pero la causa o el alcance están mal atribuidos · **Corregido** = ya no existe en el árbol · **Instancia** = evidencia del proyecto, no accionable en el core.

| # | Afirmación del reporte | Validación | Qué agrega esta revisión |
|---|---|---|---|
| I1 | Duplicación static/live en la matriz; 12.2 min de dedup | **Parcial** | La duplicación es real; la métrica de cobertura viva **no** sube por duplicar (es por requisito). Falta propiedad por capa y detección estructural de comandos repetidos. El campo `duplicate_intentional` actual es una auto-declaración: pedir una razón empeora el problema porque el modelo la inventa. |
| I2 | Gate 1 no ejecuta checks; QA no puede validar su instrumento | **Parcial** | Gate 1 ya hace preflight estático (`approve.js:462-483`). Lo que falta es validar la **lógica** del instrumento. Además, el prompt de QA **prohíbe explícitamente** sondear el entorno (`agentRoles.js:1050`), no solo el permiso. |
| I3 | Check valida inventario completo; Gate 2 lo clasifica como producto | **Confirmado, con corrección** | El check validó lo que el ticket pedía; falló por afirmar **igualdad** del conjunto en vez de **contención** y por no incluir las relaciones que el ticket declaraba. `scope` no se usa; `classifyFailure` no distingue check de producto. |
| I4 | Permisos de subagentes: `*: deny` anula los allows | **Confirmado** | El mecanismo exacto no son las denies anti-git: es `capabilities.js:108`, que inserta el catch-all **después** de los allows cuando el rol no declara `*`. Líder y programador funcionan; QA, discovery y spec_author no. |
| I5 | Specs contradictorios; el generador no lee `arch_diff.md` | **Confirmado, con matiz** | El orden es correcto (arquitectura antes de specs), pero el generador no consume la decisión, `writeSpecsSafely` preserva specs viejos y un work item pendiente no corta el flujo. Además, `seg?n` y `arquitect?nicas` los emite el propio generador (`specs/generator.js:314-315`): es un defecto de codificación, no del agente. |
| I6 | `tasks.md` rechazado por gramática del parser | **Confirmado** | El validador ya devuelve el hint de `Crear <path>` (`artifactValidator.js:235`), pero el prompt del spec_author no contiene esa gramática; vive en `templates.js:131`. La regla está en el lugar equivocado. |
| I7 | `durationHistory is not defined` en 1.55.1 | **Corregido** | Declarado en `approveCommand:193`, `approveDocs:330`, `approveTests:894`. Debe marcarse como cerrado o indicar la versión que lo corrige. |
| I8 | Install no idempotente; `not_run` repetido | **Confirmado** | Existe `--accept-not-run` como waiver, pero no como evidencia. `matrixChecks.js:617-621` reutiliza un `not_run` previo como `not_run`. |
| I9 | `version_decisions` inválido detectado en merge | **Confirmado** | `schema.js:467` acepta cualquier string; el prompt usa `<target id>`; el runtime solo acepta `repo-release` + targets configurados. Validación en `approve merge` (`approve.js:2751`). |
| I10 | Review acoplada a la matriz; reviewer sin verificación | **Confirmado** | `reviewScope.js:11` incluye `qa_matrix.json`; `checkpoint.js:516-519` muestra las limitaciones pero acepta `approved: true`. La receta dice "si solo cambió bookkeeping/artifacts, no re-revisar" (`sessionCommands.js:309-311`), lo que contradice el hash. |
| I11 | Dependencia `Campana` no declarada; discovery sin Jira | **Parcial** | Discovery **no debe** consultar Jira: su contrato solo permite `graphify-query` y `core show` (`agentRoles.js:172`). El defecto es que la entrada del ticket no declara dependencias; `blocked_by` existe pero solo dentro de `reuse`. |
| I12 | Ruido operativo: re-emisión, scope, `git tag`, `psql` | **Confirmado con matices** | (a) `state.json.status` queda en `spec_ready` porque solo `start` lo escribe; (b) el handoff se reescribe siempre; (c) el merge no incluye bookkeeping, pero el cierre lo commitea después; (d) `git tag*` se deniega entero; (e) el quoting es del shell de plataforma (`shell: true`). |
| **I13** | No reportado | **Nuevo y confirmado** | Corrupción de codificación en textos generados y mensajes: `seg?n`, `arquitect?nicas`, `validaci?n`, `m?quina`, `v?lido`. Afecta specs, prompts y salida al humano. |

### 1.1 Correcciones al presupuesto del reporte

- **La suma de QA cierra:** 19.5 + 12.2 + 4.7 + 3.4 + 3.5 = 43.3 min (redondeo a 43.2). Correcto.
- **El 63 % / 34 % / 9.9 % / 9 % es consistente**, pero el residual del 18 % del líder no es "orquestación pura": incluye espera, lectura de artefactos y razonamiento. Sin desglose de espera vs pensamiento, el número no es accionable.
- **Los 55 min de re-trabajo no son trazables con el reporte.** 23.7 min son QA; el resto son reviews y gates en cascada. Falta un **waterfall causal**: defecto → artefacto afectado → ciclos → minutos. Sin eso, "44 %" es una suma de conveniencia.
- **Los 19.5 min de creación no son "aceptables" por definición.** Son aceptables si existe un presupuesto por artefacto (tests por artefacto, checks por test, tiempo por fase) y se cumplió. El reporte no muestra ese presupuesto.
- **"5 s de tools en 1 167 s" no mide legibilidad.** Mide que el modelo no ejecutó herramientas; el costo está en generación y en reintentos de lectura. Es un síntoma, no una causa.
- **Las menciones de "truncated" no miden truncamiento real.** Miden que el agente lo notó. La medida correcta es cuántas lecturas terminaron incompletas y cuántas ediciones se hicieron a ciegas.
- **13 preguntas humanas en un ticket no es "no cuello de botella".** El humano usó solo 9.9 % del tiempo, pero cada pregunta corta el flujo y añade latencia. Debe medirse el **tiempo de espera humana**, no solo el tiempo del formulario.

---

## 2. Soluciones por issue

Cada ficha tiene: hecho validado, causa raíz, solución funcional, criterio de aceptación y dueño. Las soluciones no nombran tecnología.

### I1 — Duplicación de aserciones entre capas

**Hecho validado.** La matriz pasó de 23 a 22 checks y 94 KB. El prompt ya exige consolidación y el Gate 1 limita a 3 tests por artefacto (`artifactValidator.js:458-465`). Lo que no existe es una regla de **propiedad por capa** ni detección de aserciones repetidas.

**Corrección al reporte.** La cobertura viva se calcula por requisito (`coverage.js:47-74`), no por test. Añadir una capa duplicada **no sube** el porcentaje; sube el conteo de checks y la percepción de thoroughness. El incentivo es de percepción, no de fórmula.

**Solución funcional.**
1. Cada requisito declara su **capa mínima de verificación**: estructura, comportamiento, interfaz o manual.
2. Cada aserción declara **capa** y **observable** (estructura, comportamiento, estado, interfaz). Dos aserciones son distintas solo si cambia al menos uno de esos ejes **y** el comando/resultado normalizado no es equivalente. La distinción la calcula el sistema, no la declara el agente.
3. El sistema detecta equivalencia por artefacto, comando normalizado, resultado esperado y observable. Si son equivalentes, las reporta como duplicado. No existe un campo de texto que las convierta en "intencionales".
4. Un duplicado equivalente solo se acepta con **waiver humano registrado**: quién lo acepta, alcance, motivo y vigencia. El agente no puede desbloquearlo escribiendo una justificación ni marcando una casilla. Si quiere conservar ambas aserciones, debe hacerlas estructuralmente distintas (otra capa, otro observable, otro comando), y esa diferencia queda visible para el revisor.
5. El resumen de la matriz muestra **señal nueva** (requisitos cubiertos por su capa mínima) y **ruido** (duplicados, checks redundantes), no solo conteos.
6. El presupuesto de autoría es explícito: máximo de tests por artefacto, máximo de checks por test y aviso al 80 %.

**Criterio de aceptación.**
- Una matriz con la misma aserción en capa estática y viva falla Gate 1 con el mensaje exacto, salvo que sea estructuralmente distinta o exista waiver humano.
- Un agente **no** puede convertir un duplicado en válido escribiendo una razón, un "modo de fallo diferente" o marcando `duplicate_intentional`.
- Quitar un duplicado no reduce la cobertura viva.
- Un artefacto con 10 checks equivalentes se rechaza aunque estén en tests distintos.

**Dueño:** CLI (validación y reporte) + contrato de QA (propiedad por capa).

---

### I2 — Validación del instrumento antes de implementar

**Hecho validado.** Gate 1 ejecuta preflight estático, no la lógica del check. `qa-validate` puede ejecutar checks y clasificar `instrument_suspect`, pero el prompt de QA dice: "never probe the environment: this role only reads, reasons, and writes the two matrix files" (`agentRoles.js:1050`). Es una contradicción directa: el rol es dueño del instrumento y tiene prohibido comprobarlo.

**Solución funcional.**
1. El ciclo de vida del check tiene cuatro estados: **autorado**, **probado**, **certificado** y **ejecutado**.
2. Un check read-only puede ejecutarse en modo **probe**: valida el instrumento contra la realidad, no certifica producto.
3. Un check que no puede probarse antes de implementar (mutante, depende del producto) declara un **plan de probe** para Gate 2 y un contrato de limpieza.
4. El probe registra: comando, entorno, resultado observado, huella del comando y momento. Gate 2 reutiliza ese resultado si nada cambió; no lo repite.
5. El probe **no cuenta** como evidencia de aceptación. Es evidencia de instrumento.
6. Gate 1 informa el defecto con comando, archivo, línea, esperado y observado; no con "check inválido".

**Criterio de aceptación.**
- Un check cuyo patrón no coincide con el repositorio falla **antes** de implementar y muestra el valor observado.
- Un check sin probe ni plan de probe no puede ser la única cobertura de un requisito sin waiver humano.
- Corregir el check no obliga a re-ejecutar los checks que ya tienen probe vigente.

**Dueño:** CLI.

---

### I3 — Alcance del check y procedencia del fallo

**Hecho validado (corregido).** El check **sí** validó lo que el ticket pedía: los campos custom declarados. El fallo no fue leer de más ni salirse del alcance; fue **cómo comparó**. Trató el conjunto observado como si debiera ser **exactamente** el conjunto esperado, y reportó como "inesperado" cualquier elemento adicional del entorno, incluidos campos de plataforma y relaciones que el ticket ya declaraba. Es una doble falla: (a) afirmó igualdad donde el contrato pedía presencia; (b) su conjunto esperado no incorporó todo lo que el ticket incluía. El esquema acepta `scope: ticket|repo` (`schema.js:681`), pero el validador no lo usa; en Gate 2, `classifyFailure` no distingue check defectuoso de producto (`classify.js:3-11`).

**Causa raíz.** Suposición de mundo cerrado: "si el objeto tiene algo que no está en mi lista, el ticket falló". El check no declaró si validaba **contención** o **igualdad**, ni si los elementos externos estaban permitidos. Tampoco partió de la realidad medida para completar el conjunto esperado.

**Solución funcional.**
1. Todo check declara su **modo de comparación**: `contiene` (por defecto), `igual` (solo si el contrato prohíbe extras) o `subconjunto` con allowlist explícita.
2. El **conjunto esperado** incluye todo lo que el ticket posee: campos propios **y** relaciones declaradas. Lo que el entorno añade se declara como externo permitido o se ignora explícitamente.
3. Un elemento externo no declarado no es fallo del ticket; se reporta como contexto. Un elemento del ticket que falta sí es fallo.
4. Un check que depende de estado externo declara su **fuente medida** (esquema, metadata, endpoint, archivo) y la fecha de medición; el conjunto esperado se completa desde esa fuente, no solo desde el manifest/design.
5. Si la fuente no está disponible, el check queda `not_run` con motivo; no se convierte en fallo de producto.
6. Gate 2 asigna **procedencia con evidencia**: si el check falla también en la línea base, es instrumento o entorno; si pasa en la base y falla con el cambio, es producto; si no hay evidencia, es `desconocido` y no se auto-atribuye.
7. El reporte de fallo muestra la procedencia y la evidencia usada, no solo el exit code.

**Criterio de aceptación.**
- Añadir un campo de plataforma no rompe un check de contención.
- Un check de igualdad solo pasa si el contrato prohíbe extras y el conjunto esperado está completo.
- Un check que omite una relación declarada por el ticket se rechaza por conjunto esperado incompleto, no por "elemento inesperado".
- Un check con patrón equivocado y un producto roto se clasifican distinto con la misma salida.

**Dueño:** CLI (esquema y clasificación) + contrato de QA.

---

### I4 — Permisos de subagentes: el defecto que multiplica todo

**Hecho validado.** Para `qa`, `discovery` y `spec_author`, la política generada emite primero los allows y después el `*: deny`:

```text
qa          → allow("harness qa-validate*"), deny("*")
discovery   → allow("harness graphify-query*"), allow("harness core show*"), deny("*")
spec_author → allow("harness graphify-query*"), allow("harness core show*"), deny("*")
leader      → deny("*"), allow("harness *")
programador → ask("*"), allow(...)
```

La causa exacta es `capabilities.js:108`: si el rol no declara `*`, el catch-all se agrega al final. El comentario del generador dice "`*` first, then specific allows", pero el código no lo cumple. Las denies anti-git son un problema distinto.

**Solución funcional.**
1. La política generada cumple un orden canónico: **catch-all deny**, allows específicos, denies duras al final. Aplica a los dos formatos que emite el CLI.
2. Existe un **diagnóstico de permisos** que, para cada rol, verifica que ningún allow quede eclipsado y que las denies duras sean las últimas.
3. Existe una **prueba de humo por rol**: un comando permitido debe ejecutarse y uno prohibido debe rechazarse, en un entorno controlado.
4. El contrato de cada rol publica qué puede hacer y cómo se aplica en cada plataforma. Si una plataforma no puede limitar comandos, la degradación es explícita y no se simula cumplimiento.
5. Un **lint de contrato** compara lo que el prompt promete con lo que la política concede: si un prompt menciona una capacidad que el rol no tiene, falla la generación.
6. El mensaje de rechazo explica la regla y la alternativa segura.

**Criterio de aceptación.**
- Para los siete roles, un comando permitido funciona y uno denegado se rechaza.
- Cambiar una capacidad actualiza prompt y política en el mismo cambio; no hay deriva.
- Ningún allow queda eclipsado por un catch-all.
- La prueba de humo corre en CI y en `doctor`.

**Dueño:** CLI.

---

### I5 — Specs contra arquitectura aprobada

**Hecho validado.** Sí: los specs deben generarse **después** de que la arquitectura esté aprobada, y el código intenta ese orden (`start.js:615` arquitectura; `start.js:637-669` specs). El problema es que el orden no basta:

1. El generador lee el **texto final** de `docs/architecture.md`, pero **no consume `arch_diff.md`** ni su bloque de decisión; solo recibe discovery, arquitectura y un booleano `archSignalsApplied` que suprime R2.
2. `writeSpecsSafely` **conserva** los specs existentes (`specs/writer.js:37-42`), así que un rerun después de aprobar arquitectura no los actualiza salvo `--force-specs`, que sobrescribe todo, incluido el trabajo humano.
3. Si el work item arquitectónico queda pendiente o inválido, `start` no se detiene: sigue y genera specs igual (`start.js:926-940`).

El spec_author verifica contra ticket y discovery (`agentRoles.js:441`), no contra el diff arquitectónico. Además, el generador emite texto corrupto: `Respetar ${d} seg?n su source` y `Sin decisiones arquitect?nicas...` (`specs/generator.js:314-315`).

**Causa raíz.** La decisión arquitectónica aprobada no es una entrada de la generación; la preservación convierte el rerun en un no-op; y el flujo no bloquea specs cuando la arquitectura aún no está decidida. No hay una pasada de reconciliación; el gate valida forma y trazabilidad, no consistencia semántica.

**Solución funcional.**
1. La generación de specs ocurre **después** de la aprobación arquitectónica y **se detiene** si el work item está pendiente o el diff es inválido.
2. El generador recibe la **decisión arquitectónica aprobada** como entrada, no solo el texto final.
3. La regeneración es **selectiva por sección**: cada sección tiene la huella de sus entradas; si cambia la arquitectura, se marcan obsoletas solo las secciones afectadas y se pide revisión, sin sobrescribir el trabajo humano.
4. Existe una **verificación de consistencia** entre specs y arquitectura: una decisión que cambia el mecanismo de un requisito debe reflejarse; una contradicción es un hallazgo, no un silencio.
5. Las decisiones tienen estado, alcance y vigencia. Una decisión reemplazada no puede aparecer como obligación.
6. El checkpoint de revisión de specs muestra **qué cambió** respecto de ticket, discovery y arquitectura, no solo los tres archivos.
7. Antes de Gate 1 hay una **normalización**: preguntas resueltas se cierran, referencias obsoletas se eliminan, lo generado se marca como generado.
8. El texto generado se emite en UTF-8 y se verifica que no contenga caracteres corruptos (ver I13).

**Criterio de aceptación.**
- Un cambio de arquitectura posterior marca los specs afectados como obsoletos; no se conservan en silencio.
- Un work item arquitectónico pendiente no produce specs.
- El spec_author ve la decisión arquitectónica en su entrada.
- Un ticket cuya arquitectura cambia el mecanismo no puede conservar un requisito que diga lo contrario sin un hallazgo.
- Una pregunta ya resuelta no aparece como abierta.
- Una decisión reemplazada no genera un requisito.
- Los specs generados no contienen el patrón de mojibake (`?` entre letras) en palabras que deberían llevar acento.

**Dueño:** CLI + contrato del spec_author.

---

### I6 — Gramática de `tasks.md`

**Hecho validado.** El parser exige `Crear <path>` para archivos nuevos. El validador ya devuelve el hint (`artifactValidator.js:235-236`) y `templates.js:131` lo declara, pero el prompt del spec_author no. La regla vive en la guía del proyecto, no en el contrato del rol que escribe el artefacto.

**Solución funcional.**
1. La gramática de cada artefacto se publica como **contrato único**: verbos, rutas, trazabilidad y ejemplos válidos.
2. El mismo contrato aparece en el prompt del rol, en la ayuda del CLI y en el validador.
3. El artefacto se valida **al escribirse**, no en el gate: el error vuelve al escritor con la línea y un ejemplo corregido.
4. El gate conserva la validación como red de seguridad, no como primer aviso.
5. Un comando de diagnóstico permite validar specs sin ejecutar el gate.

**Criterio de aceptación.**
- Un autor que escribe "declarar el par — ruta" recibe el error en la misma invocación, con el reemplazo exacto.
- La gramática del prompt, la ayuda y el validador es idéntica.
- Corregir el artefacto no requiere adivinar el formato.

**Dueño:** CLI + documentación.

---

### I7 — Regresión de `durationHistory`

**Hecho validado.** Corregido en el árbol actual: las tres funciones declaran la variable. El reporte debe marcarlo como cerrado y no sumarlo al re-trabajo abierto.

**Alcance de la verificación.** Esto es análisis del checkout, no del paquete publicado. No puedo certificar el contenido del artefacto 1.55.1 sin inspeccionar el tarball; lo que sí puedo afirmar es que en este árbol la variable está declarada en las tres funciones y el `ReferenceError` descrito no se reproduce por lectura. Si el reporte se generó antes del parche, corresponde marcarlo como "corregido después del reporte", no como defecto abierto.

**Solución funcional.**
1. Todo gate que muestre costo estimado tiene una prueba de humo con matriz y sin historial.
2. La prueba cubre `approve docs` y `approve tests`, no solo el camino principal.
3. La release nota el defecto y la versión que lo corrige.

**Criterio de aceptación.**
- `approve docs` y `approve tests` con matriz y sin historial terminan en 0.
- La prueba corre en CI.

**Dueño:** CLI.

---

### I8 — Checks de una sola ejecución

**Hecho validado.** El contrato de checks asume verificaciones repetibles. Un install, una migración o una publicación no lo son. `--accept-not-run` es un waiver humano, no un mecanismo de evidencia. `matrixChecks.js:617-621` reutiliza un `not_run` previo como `not_run`.

**Solución funcional.**
1. Todo check declara si es **repetible** o **de una sola ejecución**.
2. Un check de una sola ejecución produce una **atestación**: qué se ejecutó, resultado, entorno, momento, quién la aceptó y hasta cuándo vale.
3. Gate 2 consume la atestación vigente sin re-ejecutar. Si expiró, pide re-ejecución o waiver.
4. Un `not_run` de un check no repetible **no se reutiliza en silencio**: o hay atestación, o hay decisión humana registrada.
5. El checkpoint muestra el comportamiento esperado en la próxima corrida.
6. La atestación es evidencia auditable, no un flag de conveniencia.

**Criterio de aceptación.**
- La segunda corrida de un install reutiliza la atestación sin re-ejecutar.
- Una atestación vencida exige re-ejecución o waiver.
- Nunca hay un `not_run` repetido sin motivo visible.

**Dueño:** CLI.

---

### I9 — Decisión de versión única y temprana

**Hecho validado.** `version_decisions.target` es un string libre (`schema.js:467`); el prompt muestra `<target id>` sin enumerar (`agentRoles.js:266`); el runtime solo acepta `repo-release` o targets configurados (`project/versioning.js:82-85`); la validación corre en `approve merge` (`approve.js:2751`). Además, coexisten `discovery.release` y `version_decisions`, dos modelos para el mismo dato.

**Solución funcional.**
1. Hay **un solo modelo de decisión de versión** por ticket: objetivo, operación, valor, motivo. `release` es una proyección o desaparece; no puede haber dos fuentes que discrepen.
2. Los objetivos válidos son un **enum derivado de la configuración del proyecto**. El prompt publica la lista; el esquema rechaza lo que no está.
3. La decisión se valida **cuando se escribe discovery** y se revisa en el checkpoint de specs.
4. El merge solo ejecuta una decisión ya válida; el preflight de cierre valida antes de mergear, no después.
5. El humano ve en el checkpoint qué versión cambia y por qué, en lenguaje simple.
6. Si el proyecto tiene varios artefactos versionables, el setup los declara; discovery no los inventa.

**Criterio de aceptación.**
- Un objetivo desconocido falla al escribir discovery, no después del merge.
- Una decisión válida no requiere corrección manual.
- `release` y `version_decisions` no pueden contradecirse.

**Dueño:** CLI + contrato de discovery + configuración del proyecto.

---

### I10 — Review de producto vs instrumento

**Hecho validado.** `reviewScope.js:11` incluye `qa_matrix.json` en el hash. El reviewer no tiene shell ni diff; su prompt documenta la limitación (`agentRoles.js:1124-1128`) y el CLI muestra las limitaciones pero acepta `approved: true` (`checkpoint.js:516-519`). La receta dice que un cambio de bookkeeping/artefactos no requiere re-revisión (`sessionCommands.js:309-311`), pero el hash sí lo invalida.

**Causa raíz.** La review modela "todo el ticket" en vez de "el delta de producto". No hay verificación ni modo delta.

**Solución funcional.**
1. El alcance se divide en **producto** (contrato de implementación, archivos, specs, arquitectura afectada) e **instrumento** (comandos de check, suite, evidencia).
2. Cambiar la implementación de un check **no** invalida la review de producto. Cambiar la cobertura (qué requisito cubre qué test) **sí** la invalida.
3. Hay tres modos de review: **completa** (primera), **delta** (solo archivos de producto cambiados) e **instrumento** (sin re-revisar producto).
4. El reviewer tiene capacidad de **verificación de solo lectura**: diff, estado de gates y evidencia de ejecución. No necesita escribir ni ejecutar producto.
5. Una review con limitaciones que afectan el veredicto no puede declararse "aprobada": es **condicional** y requiere verificación o waiver humano.
6. Los hallazgos se apoyan en archivos, requisitos o decisiones; "no pude verificar" va en limitaciones, no en aprobación.

**Criterio de aceptación.**
- Corregir un comando de check no invalida la review de producto.
- Un reviewer sin verificación no puede aprobar; el sistema lo rechaza o lo marca condicional.
- Una review delta solo lee el delta y no re-revisa todo el ticket.

**Dueño:** CLI + contrato del reviewer.

---

### I11 — Dependencias externas sin acoplar el core al tracker

**Hecho validado.** Discovery no consulta el tracker por diseño: solo puede `graphify-query` y `core show`. `blocked_by` existe, pero dentro de `reuse`, no como dependencia de ticket. La entrada del ticket (`context.md`) no declara el mapa de dependencias.

**Solución funcional.**
1. La entrada del ticket declara **dependencias**: qué necesita, quién lo provee, en qué estado está y qué desbloquea.
2. Discovery registra la dependencia como un objeto tipado y distingue **bloquea inicio** de **bloquea aceptación**.
3. Gate 1 bloquea una dependencia de inicio no resuelta o exige un waiver humano registrado; una dependencia de aceptación puede continuar con un plan.
4. El CLI nunca consulta el tracker: un plugin puede enriquecer la entrada, pero el contrato es el dato declarado.
5. El checkpoint muestra la dependencia y su estado en lenguaje simple.
6. El ticket no se redacta asumiendo objetos que aún no existen; si los asume, la dependencia es explícita.

**Criterio de aceptación.**
- Un ticket que necesita un objeto inexistente no pasa Gate 1 en silencio.
- La dependencia aparece en el checkpoint y en el historial.
- Un waiver queda registrado con motivo y alcance.

**Dueño:** proyecto/plugin (entrada) + CLI (regla de gate).

---

### I12 — Ruido operativo

**Hecho validado y desglose.**

**(a) Estado estancado.** `state.json.status` solo lo escriben `start` (`start.js:345,626`). `approve docs` transiciona `feature_list` a `in_progress` (`approve.js:659-664`) pero no actualiza `state.json`. El prompt del líder dice que `state.json` es la fuente de verdad (`agentRoles.js:85`), pero queda en `spec_ready` hasta el cierre.

**Solución.** Cada gate ejecuta **una transición atómica** de estado, y `feature_list` es un espejo, no una segunda fuente. Un diagnóstico detecta divergencias y las repara.

**Criterio.** Después de Gate 1, el estado es `in_progress`; después de implementación, `tests approved`; no hay divergencia; el resume usa el estado.

**(b) Handoff repetido.** `approve docs` reescribe `current.md` y reimprime instrucciones aunque el artefacto ya sea válido (`approve.js:684-706`).

**Solución.** La salida del gate es **idempotente**: si el siguiente artefacto ya es válido, no se reescribe el handoff ni se reimprimen instrucciones; se muestra "ya listo" y el siguiente comando.

**Criterio.** Ejecutar dos veces el mismo gate con el artefacto válido no produce un handoff nuevo ni cambia el estado.

**(c) Bookkeeping fuera de scope.** `mergeScope.js` no incluye `CHECKPOINTS.md` ni `progress/history.md`; el cierre los commitea después (`approve.js:3122-3140`). No se pierden, pero el mensaje confunde.

**Solución.** El bookkeeping del CLI es **scope de primera clase** del cierre, con una lista visible y una razón. Si aparece antes del cierre, se explica que se commiteará al cerrar.

**Criterio.** `CHECKPOINTS.md` y `history.md` no aparecen como "fuera de scope" en el flujo normal; se commitean exactamente una vez.

**(d) Guardrails por prefijo.** `guardrails.js:26` deniega `git tag*` completo, incluyendo lecturas.

**Solución.** La política clasifica por **intención**: lectura permitida, mutación denegada o con confirmación. El mensaje nombra la regla y una alternativa segura. Aplica a cualquier CLI del proyecto, no solo git.

**Criterio.** `git tag --sort` funciona; `git tag -d`/`-f` se deniega; el rechazo es explicable.

**(e) Quoting de shell.** `runShellCommand` usa `shell: true` (`qa/shell.js:9-17`), por lo que el mismo comando se interpreta distinto en Windows y POSIX.

**Solución.** El proyecto declara su familia de shell; los checks admiten **argumentos separados** además de una cadena; el error muestra el comando exacto ejecutado y se clasifica como instrumento/entorno, no como producto.

**Criterio.** El mismo check corre en Windows y POSIX; un error de quoting no se atribuye al producto.

---

### I13 — Corrupción de codificación (nuevo)

**Hecho validado.** El CLI genera textos con `?` en lugar de acentos:

- `specs/generator.js:314`: `Respetar ${d} seg?n su source.`
- `specs/generator.js:315`: `Sin decisiones arquitect?nicas...`
- `agentRoles.js:263,266`: `por qu?` en el ejemplo de discovery.
- `artifactValidator.js:453`: `por qu? no se puede...`
- `approve.js:2213`: `Resultado m?quina`.
- `acceptanceContract.js:49`: `v?lido`.
- `matrixMarkdown.js:95`: `est?ticos`.
- `sessionCommands.js:312`: `validaci?n`.
- `schema.js:138`: `aceptaci?n`.

No es un problema del agente: es el texto fuente del CLI. El reporte lo vio como "specs sucios" (`seg?n`) y lo atribuyó al spec_author.

**¿Estaba resuelto?** No en este checkout. El byte es literal: en `seg?n`, el carácter es el código 63 (`?`), no un problema de visualización ni de decodificación del lector. No existe una prueba de higiene ni un sanitizador en `tests/`; la única mención es el propio reporte. Si se corrigió en otra rama o versión, no está en este árbol. La auditoría debe cubrir también las entradas: texto del ticket (ADF), archivos leídos, prompts, artefactos generados y mensajes de error.

**Solución funcional.**
1. Todo texto que el CLI emite (prompts, specs, mensajes, artefactos) se produce y persiste en UTF-8.
2. Una prueba de higiene falla si un artefacto generado contiene el patrón de mojibake (`?` entre letras) o el carácter de reemplazo.
3. Un diagnóstico audita prompts y plantillas y reporta las cadenas corruptas.
4. La corrección se hace en la fuente, no en el artefacto generado.
5. La prueba cubre los tres canales: prompt, artefacto y salida al humano.
6. La auditoría cubre entradas (ticket, archivos); un texto corrupto en la entrada se marca como dato inválido y no se propaga al artefacto.

**Criterio de aceptación.**
- Los specs generados no contienen el patrón de mojibake (`?` entre letras) en palabras que deberían llevar acento.
- Los prompts no contienen `por qu?`.
- La salida al humano conserva acentos.
- La prueba distingue un signo de interrogación legítimo de una letra corrupta.
- La prueba corre en CI y bloquea la release.

**Dueño:** CLI.

---

## 3. Causas sistémicas del reporte, con solución

### S1. "El sistema valida el instrumento recién cuando ya hay producto"

**Solución:** ciclo de vida del instrumento.
- Autoría: el rol escribe el check con alcance y capa declarados.
- Probe: se ejecuta lo read-only contra la realidad; se registra evidencia.
- Certificación: Gate 1 exige probe o plan de probe; no certifica lógica no comprobada.
- Ejecución: Gate 2 ejecuta una vez y reutiliza evidencia del mismo entorno.

**Criterio:** ningún check llega a Gate 2 sin haber sido probado o sin un plan aprobado.

### S2. "Los permisos no cumplen el contrato que los prompts prometen"

**Solución:** política canónica + diagnóstico + humo + lint prompt↔capacidad. Ver I4.

**Criterio:** ningún rol depende de un permiso que no tiene; la deriva se detecta antes del ticket.

### S3. "El formato del artefacto choca con la herramienta de lectura"

**Solución:** presupuesto de legibilidad.
- Línea máxima por artefacto generado.
- Comandos largos en bloque o archivo por check.
- Acceso por sección/ID (`show --id`) y salida JSON estable.
- El CLI no trunca evidencia sin declararlo.

**Criterio:** una matriz con un comando de 4 KB se puede leer y editar por partes sin pérdida.

### S4. "Cada corrección de instrumento cuesta un ciclo completo"

**Solución:** separar alcances y revisiones.
- Producto vs instrumento en el hash de review.
- Review delta.
- Evidencia de probe reutilizable.
- Revisión de instrumento sin re-revisar producto.

**Criterio:** corregir un check cuesta una corrección de check, no una review completa ni una re-ejecución total.

### S5. "Contratos fragmentados entre docs, prompts y CLI"

**Solución:** registro de contratos con una sola fuente por dato.
- Permisos: capacidades → política → prompt.
- Enums: esquema → prompt → validador.
- Gramática: esquema → prompt → ayuda.
- Versión: un modelo, no dos.
- Estado: una transición, no dos fuentes.
- Un test de deriva compara las tres representaciones.

**Criterio:** cambiar un contrato en un lugar lo cambia en todos, o falla la generación.

### S6. "El razonamiento del modelo amplifica la fricción"

**Solución:** política de razonamiento por rol, no "high para todos".
- Roles de verificación con presupuesto medio y escalado solo ante fallo.
- Líder con más presupuesto para orquestar, no para releer artefactos.
- Prompts con criterio de parada claro y artefactos pequeños.
- Medición de razón razonamiento/tools por rol; si sube, se investiga el contrato, no se sube el modelo.
- La variante de modelo es configuración de plataforma/proyecto; el CLI puede recomendar y diagnosticar, pero no imponer.

**Criterio:** el tiempo de razonamiento por rol es estable; un aumento se explica por ambigüedad o artefacto, no por el ticket.

### S7. "Los gates que se desbloquean con prosa incentivan la invención"

**Hecho.** Varios campos del contrato se satisfacen escribiendo texto: `duplicate_intentional`, `static_reason`, `why_not_reuse`, `distinct_reason`, respuestas de OQ y motivos de waiver. El modelo aprende rápido que una razón plausible abre el gate; no necesita que sea verdad.

**Solución:** clasificar cada campo de gate en tres tipos.
- **Evidencia verificable:** el sistema la comprueba (comando, hash, resultado observado, huella de entorno). Es la única que desbloquea automáticamente.
- **Decisión humana:** waiver o aceptación registrada con identidad, alcance, motivo y vigencia. No la escribe el agente.
- **Descriptivo:** sirve para auditoría y para el revisor, pero **nunca** desbloquea.

Reglas:
1. Ningún campo de texto libre del agente puede cambiar un veredicto de fallo a pase.
2. Si no hay evidencia ni decisión humana, el estado es "no verificado" y se reporta como riesgo, no como aprobado.
3. El waiver humano no es editable por agentes y expira.
4. El revisor puede leer la justificación, pero su veredicto se apoya en evidencia o en el waiver, no en la prosa.

**Criterio:**
- Un duplicado no se vuelve válido escribiendo "es intencional".
- Un requisito estático no se vuelve aceptable escribiendo un `static_reason` sin evidencia o waiver.
- Una reutilización no se vuelve válida escribiendo `why_not_reuse`; se apoya en búsquedas y rutas verificables.
- Una OQ bloqueante no se cierra con una respuesta del agente; requiere humano.

---

## 4. Cambios funcionales por contrato de rol

| Rol | Conflicto actual | Regla funcional nueva |
|---|---|---|
| **Líder** | `state.json` es fuente de verdad, pero no lo actualiza; re-emite handoffs; 13 preguntas | Una transición por gate; handoff idempotente; preguntas con recomendación, impacto y consumo previo; checkpoint de máximo 10 líneas |
| **Discovery** | No consulta tracker y se le pide resolver dependencias; dos contratos de versión | Declara dependencias y versión con un solo modelo; mide hechos con fuente y fecha; una OQ bloqueante no se resuelve con supuesto |
| **Arquitecto** | "Propone", "escribe un diff" y "edita directamente" en el mismo flujo | Un solo verbo y un solo dueño: el arquitecto edita, el CLI commitea, el humano aprueba; `arch_diff` es racional, no parche |
| **Spec_author** | Verifica contra ticket/discovery, no contra arquitectura; gramática de tasks fuera de su prompt | Consume la decisión arquitectónica aprobada; conoce la gramática exacta; normaliza antes de Gate 1; recibe errores al escribir |
| **QA** | "No sondees el entorno" y "el gate es el único ejecutor", pero es dueño del instrumento | Puede probar su instrumento en modo read-only; el probe no es aceptación; declara capa, alcance y universo de contrato; detecta duplicados |
| **Programador** | Declara tests y gates mezclados; el handoff le pide ejecutar checks | Separa evidencia de aceptación de evidencia de gates; declara archivos; no se auto-certifica; los checks los ejecuta el gate |
| **Reviewer** | No puede verificar y aun así aprueba; limitaciones no bloquean | Verificación de solo lectura; aprobación condicional si no puede verificar; review delta; limitaciones con impacto explícito |
| **Implementer** | Coordina ciclos sin lease visible | Un dueño por ciclo; sin solapamiento; evidencia por ciclo; el siguiente ciclo no arranca sin cierre del anterior |

---

## 5. Suite de aceptación funcional (multi-proyecto)

Estos escenarios se ejecutan sobre repositorios de fixtures de distinto tipo (servicio, librería, CLI, backend con datos). No mencionan ningún dominio.

1. **Permisos:** para cada rol, un comando permitido funciona; uno denegado se rechaza; ningún allow queda eclipsado.
2. **Instrumento:** un check con patrón equivocado falla antes de implementar y muestra el valor observado; un check con plan de probe llega a Gate 2 con evidencia.
3. **Alcance:** añadir un campo externo no rompe un check de contención; un check de igualdad solo pasa si el contrato prohíbe extras; un check que omite una relación declarada se rechaza.
4. **Procedencia:** un check roto y un producto roto se clasifican distinto con la misma salida; `desconocido` no dispara fix de producto.
5. **Duplicados:** la misma aserción en dos capas se rechaza; no se desbloquea con una razón ni con `duplicate_intentional`; solo con diferencia estructural o waiver humano; quitarla no baja la cobertura.
6. **Review:** cambiar un comando de check no invalida la review de producto; cambiar la cobertura sí; una review sin verificación no se aprueba.
7. **Una sola ejecución:** el install reutiliza atestación; una atestación vencida exige decisión; no hay `not_run` silencioso.
8. **Versión:** un objetivo desconocido falla al escribir discovery; una decisión válida no requiere corrección en merge.
9. **Estado:** tras cada gate, estado y espejo coinciden; el resume no repite trabajo; el handoff no se re-emite.
10. **Legibilidad:** un artefacto con un comando de 4 KB se lee por partes; no hay truncamiento silencioso.
11. **Codificación:** specs, prompts y salida conservan acentos; la prueba de higiene falla con mojibake.
12. **Shell:** el mismo check corre en Windows y POSIX; un error de quoting se clasifica como instrumento/entorno.
13. **Dependencias:** un ticket con dependencia no resuelta no pasa Gate 1 sin waiver; el checkpoint la muestra.
14. **Contratos:** cambiar un enum en el esquema cambia prompt y validador, o falla la generación.
15. **Anti-prosa:** ningún gate de texto libre convierte un fallo en pase; solo evidencia verificable o waiver humano.
16. **Specs tras arquitectura:** un cambio de arquitectura marca specs obsoletos; un work item pendiente no genera specs; la regeneración no borra trabajo humano.

---

## 6. Prioridad y olas

### Ola 1 — Detener la hemorragia
- I4/M1: permisos canónicos, diagnóstico, humo y lint de contrato.
- I10/M4: separar producto de instrumento; review delta; aprobación condicional.
- I12a/b: estado único y handoff idempotente.
- I8/M5: checks de una sola ejecución con atestación.
- S7: quitar los desbloqueos por prosa; solo evidencia o waiver humano.

**Salida:** ningún rol queda sin la capacidad que su prompt promete; corregir un check no cuesta una review completa; el estado no miente; un install no genera un `not_run` eterno; un agente no puede aprobar escribiendo una justificación.

### Ola 2 — Prevenir el defecto tardío
- I2/M6: probe y plan de probe; provenance en Gate 2.
- I3: modo de comparación (contención vs igualdad) y conjunto esperado completo.
- I5: specs después de arquitectura, con regeneración selectiva.
- I9/M2/M3: versión única y validación temprana.
- I6: gramática única y validación al escribir.

**Salida:** el instrumento se prueba antes de implementar; un fallo de check no se atribuye al producto; los specs no se conservan obsoletos tras un cambio de arquitectura; una versión inválida no llega al merge; la gramática no se adivina.

### Ola 3 — Calidad y sostenibilidad
- I1: propiedad por capa y detección estructural de duplicados.
- I11: dependencias declaradas.
- I12c/d/e: bookkeeping visible, guardrails por intención, shell portable.
- I13/M7/M8: codificación, legibilidad e idempotencia general.

**Salida:** la matriz mide señal, no volumen; las dependencias no sorprenden; el ruido operativo no consume ciclos; los textos generados son legibles y correctos.

---

## 7. Qué es evidencia de instancia (no entra al core)

| Evidencia del reporte | Cómo se conserva | Por qué no es requisito |
|---|---|---|
| `Twenty`, `Lead`, `Campana`, `agentChatThreadTargets`, `attachments`, `noteTargets`, `taskTargets`, `timelineActivities`, `opportunityOrigen`, `defineView`, Kanban | Ejemplo de "objeto de dominio" y "campo de plataforma" | El core no conoce el dominio ni la plataforma |
| `PostgreSQL`, `psql`, `docker-compose.yml TAG`, `package.json (app) 0.0.73/0.0.74` | Ejemplo de "verificación viva" y "artefacto versionable" | El core no conoce el motor ni el manifiesto |
| `tsc`, `dev:build`, `Playwright` | Ejemplo de "typecheck/build/suite UI" | El core detecta el ecosistema; no lo asume |
| `PRYE9Q2-46`, `PRYE9Q2-731`, Jira | Ejemplo de "dependencia externa" | El core no consulta el tracker; lo hace un plugin |
| 2 h 06, 126 min, 751 s, 13 preguntas, 253 735 caracteres | Evidencia de instancia | No son umbrales universales |
| Variante `high` en todos los agentes | Recomendación de plataforma/proyecto | El CLI no gestiona el modelo; puede diagnosticar y recomendar |

**Regla de redacción:** cada vez que aparezca un nombre propio, la frase debe seguir funcionando si se reemplaza por "el objeto", "la plataforma", "el motor de datos", "el tracker" o "el artefacto versionable".

---

## 8. Anexo: mapa de verificación en código

| Issue | Archivo:línea | Qué prueba |
|---|---|---|
| I1 | `qa/artifactValidator.js:458-465`; `qa/coverage.js:47-74`; `config/schema.js:407,688`; `scaffold/agentRoles.js:887` | Tope por artefacto; cobertura por requisito; `duplicate_intentional` como auto-declaración |
| I2 | `commands/approve.js:462-483`; `scaffold/agentRoles.js:1050`; `commands/qa-validate.js:103-116` | Preflight estático; prohibición de probe; ejecución opcional |
| I3 | `config/schema.js:681`; `qa/artifactValidator.js` (sin modo de comparación); `runtime/classify.js:3-11`; `qa/qaValidation.js:233-247` | `scope` aceptado y no usado; sin contención/igualdad; clasificación sin check_defect; instrument_suspect pre-impl |
| I4 | `agents/capabilities.js:101-112`; `scaffold/generator.js:175-182` | Catch-all al final; emisión V2 en ese orden |
| I5 | `specs/generator.js:207-215,305-315`; `commands/start.js:615,637-669,926-940`; `specs/writer.js:37-42`; `scaffold/agentRoles.js:441` | No lee `arch_diff`; orden correcto pero preserva specs; work item pendiente no detiene; emite `seg?n`; spec_author verifica contra discovery |
| I6 | `qa/artifactValidator.js:235-236`; `scaffold/templates.js:131`; `scaffold/agentRoles.js:485-489` | Hint de `Crear`; regla en templates; prompt sin gramática |
| I7 | `commands/approve.js:193,330,894` | Variable declarada en las tres funciones (checkout; no certifica el paquete publicado) |
| I8 | `qa/matrixChecks.js:617-621`; `commands/approve.js:1723-1735` | `not_run` reutilizado; waiver |
| I9 | `config/schema.js:467`; `scaffold/agentRoles.js:265-267`; `project/versioning.js:82-85`; `commands/approve.js:2751` | Target libre; prompt sin enum; validación en merge |
| I10 | `qa/reviewScope.js:7-13`; `gates/checkpoint.js:516-519`; `scaffold/sessionCommands.js:309-311` | Matriz en hash; limitaciones aceptadas; receta contradice |
| I11 | `scaffold/agentRoles.js:172,242`; `state/ticketContext.js` | Sin tracker; `blocked_by` solo en reuse |
| I12a | `commands/start.js:345,626`; `commands/approve.js:659-664`; `state/ticketState.js:295` | Solo start escribe estado; gate no |
| I12b | `commands/approve.js:684-706` | Handoff siempre reescrito |
| I12c | `commands/mergeScope.js:105-142`; `commands/approve.js:3122-3140` | Bookkeeping fuera del squash, commiteado al cierre |
| I12d | `scaffold/guardrails.js:13-26` | `git tag*` denegado completo |
| I12e | `qa/shell.js:9-17` | `shell: true` dependiente de plataforma |
| I13 | `specs/generator.js:314-315`; `scaffold/agentRoles.js:263,266`; `commands/approve.js:2213`; `qa/acceptanceContract.js:49`; `qa/matrixMarkdown.js:95`; `scaffold/sessionCommands.js:312`; `config/schema.js:138` | Mojibake en textos generados y mensajes; el byte es 0x3F; sin prueba de higiene |

---

## 9. Veredicto final

El ticket no tardó 2 h 06 por el CRM, ni por el lenguaje, ni por el humano. Tardó porque el instrumento:

1. **no puede ejecutar lo que promete** (permisos que se anulan a sí mismos),
2. **no puede probar su propio instrumento antes de que exista producto** (prohibición de probe + validación tardía),
3. **no puede leer sus propios artefactos en trozos** (comandos de 4 KB, truncamiento silencioso, mojibake),
4. **no distingue producto de instrumento** (review acoplada, fallo sin procedencia, checks no idempotentes),
5. **no tiene una sola fuente por contrato** (versión, gramática, estado, enums),
6. **se desbloquea con prosa** (duplicados, estáticos, reutilización y OQ que se "justifican" en vez de probarse).

La solución no es "más agentes" ni "más revisiones". Es **hacer que el instrumento sea verificable, legible y de una sola pieza**: que cada gate se abra con evidencia o con una decisión humana, nunca con una redacción convincente. Eso es agnóstico de plataforma, lenguaje y proyecto, y es lo que este reporte, corregido, debería pedir.
