# Solución por hallazgo — PRYE9Q2-25

**Formato:** un bloque por hallazgo. Cada bloque responde: qué se rompió, cuál es la solución funcional, cómo cambia el comportamiento, cómo se acepta y en qué ola entra.
**Regla:** agnóstico de plataforma, lenguaje, motor de datos, tracker y dominio. La evidencia de instancia queda como ejemplo, no como requisito.
**Principio transversal:** ningún gate se desbloquea con prosa del agente. Se desbloquea con evidencia verificable o con una decisión humana registrada.

---

## I1 — Duplicación de aserciones entre capas

**Qué se rompió.** La matriz afirmó los mismos valores en capa estática y en capa viva. La consolidación era una recomendación del prompt, no una regla verificable. El campo `duplicate_intentional` permitía que el propio agente declarara el duplicado como intencional.

**Solución.**
1. Cada requisito declara su **capa mínima** de verificación: estructura, comportamiento, interfaz o manual.
2. Cada aserción declara **capa** y **observable** (esquema, comportamiento, estado, salida, efecto lateral).
3. El sistema calcula equivalencia por artefacto + capa + observable + comando normalizado + resultado esperado. Si coincide, es duplicado.
4. **No se pide una razón en prosa.** El agente no puede convertir un duplicado en válido escribiendo "es intencional" ni marcando una casilla.
5. Un duplicado solo se acepta con **waiver humano** registrado: quién, alcance, motivo y vigencia.
6. Si el agente quiere conservar ambas aserciones, debe hacerlas estructuralmente distintas: otra capa, otro observable u otro comando. Esa diferencia queda visible para el revisor.

**Antes → después.** Antes: "23 checks, algunos repiten el mismo valor; el humano detecta el solapamiento y pide deduplicar". Después: "el sistema detecta la equivalencia, la reporta como ruido y solo un humano puede aceptarla".

**Criterio.** Una aserción estática y una viva sobre el mismo contrato se rechazan salvo diferencia estructural o waiver. Quitar un duplicado no reduce la cobertura viva. Un artefacto con diez checks equivalentes se rechaza.

**Ola.** 3 (calidad), con la regla anti-prosa en la Ola 1.

---

## I2 — El instrumento no se valida antes de implementar

**Qué se rompió.** Gate 1 validaba la forma del check, no su lógica. `qa-validate` podía ejecutar checks, pero el prompt de QA decía explícitamente "no sondees el entorno". El primer contacto con la realidad era Gate 2, después de implementar.

**Solución.**
1. El check tiene ciclo de vida: **autorado → probado → certificado → ejecutado**; los no repetibles además pasan por **atestado**.
2. Un check read-only se ejecuta en modo **probe** contra la realidad. El probe valida el instrumento, no el producto. Se ejecuta a través del **broker de QA**, no con shell crudo: solo acepta checks read-only declarados.
3. Un check que no puede probarse antes de implementar declara un **plan de probe** para Gate 2 y un contrato de limpieza.
4. El probe guarda comando, entorno, resultado observado, huella y momento. Gate 2 reutiliza la evidencia si nada cambió.
5. Gate 1 exige probe o plan aprobado; sin eso, el check no llega a Gate 2.
6. El error de Gate 1 muestra comando, archivo, línea, esperado y observado, no "check inválido".

**Antes → después.** Antes: "el programador descubre que el regex no coincide y QA lo corrige después". Después: "QA prueba el check contra el patrón real, por broker, antes de que exista producto".

**Criterio.** Un check con patrón equivocado falla antes de implementar y muestra el valor observado. QA puede probar read-only; un check mutante no se probea. Un check sin probe ni plan no puede ser la única cobertura de un requisito sin waiver.

**Ola.** 1 (integridad del instrumento).

---

## I3 — Comparación de igualdad donde se pedía contención

**Qué se rompió.** El check validó lo que el ticket pedía, pero comparó el conjunto observado como si debiera ser **exactamente** el conjunto esperado. Cualquier elemento adicional del entorno —campos de plataforma y relaciones que el ticket ya declaraba— se reportó como "inesperado". Fue una doble falla: igualdad donde se pedía presencia, y conjunto esperado incompleto.

**Solución.**
1. Todo check declara su **modo de comparación**: `contiene` (por defecto), `igual` (solo si el contrato prohíbe extras) o `subconjunto` con allowlist.
2. El **conjunto esperado** incluye todo lo que el ticket posee: campos propios **y** relaciones declaradas.
3. Lo que el entorno añade se declara como externo permitido o se ignora explícitamente. Un externo no declarado es contexto, no fallo.
4. Un elemento del ticket que falta **sí** es fallo.
5. El conjunto esperado se completa desde la **fuente medida** (esquema, metadata, endpoint, archivo), no solo desde el manifest/design.
6. Gate 2 asigna **procedencia con evidencia**: si el check falla también en la línea base, es instrumento o entorno; si pasa en la base y falla con el cambio, es producto; si no hay evidencia, es desconocido y no se atribuye.

**Antes → después.** Antes: "el check falla porque el objeto tiene más campos de los que el ticket nombró". Después: "el check valida que los campos y relaciones del ticket existan; los extras del entorno no lo rompen".

**Criterio.** Añadir un campo de plataforma no rompe un check de contención. Un check de igualdad solo pasa si el contrato prohíbe extras y el conjunto esperado está completo. Un check que omite una relación declarada se rechaza por conjunto incompleto, no por "elemento inesperado".

**Ola.** 2 (prevención).

---

## I4 — Permisos que eclipsan sus propios allows

**Qué se rompió.** Para QA, discovery y spec_author la política generada emitía primero los allows y después el `*: deny`. El catch-all anulaba los comandos permitidos. Líder y programador funcionaban porque declaraban `*` al inicio.

**Solución.**
1. Orden canónico: **catch-all deny primero**, allows específicos después, denies duras al final. Aplica a todos los formatos que emita el CLI.
2. **Diagnóstico de permisos** por rol: detecta allows eclipsados y denies mal ordenadas.
3. **Prueba de humo** por rol: un comando permitido funciona y uno denegado se rechaza.
4. **Lint de contrato:** si el prompt menciona una capacidad que el rol no tiene, falla la generación.
5. **Degradación explícita:** si una plataforma no puede limitar comandos, se declara; no se simula cumplimiento.
6. **QA sin shell crudo:** recibe una capacidad `probe_checks` que ejecuta `qa-validate --probe` y `smoke` a través de un broker. El broker solo acepta checks read-only declarados en la matriz; no acepta escrituras, instalaciones, migraciones ni git.
7. El mensaje de rechazo explica la regla y la alternativa segura.

**Antes → después.** Antes: "el prompt promete shell, la política lo niega y nadie lo detecta". Después: "la política y el prompt se validan juntos; QA prueba su instrumento por broker; un allow eclipsado rompe la generación".

**Criterio.** Los siete roles pasan humo y lint. Cambiar una capacidad actualiza prompt y política en el mismo cambio. Ningún allow queda eclipsado. QA puede probar checks read-only y smoke declarados; no puede mutar estado; un check mutante no se probea.

**Ola.** 1. Es el defecto que multiplica a los demás.

---

## I5 — Specs generados sin la decisión arquitectónica y preservados obsoletos

**Qué se rompió.** El orden nominal es correcto: primero arquitectura, después specs. Pero el generador no consume `arch_diff.md` ni su decisión; solo lee el texto final de arquitectura. Además, `writeSpecsSafely` conserva los specs existentes, así que un rerun después de aprobar arquitectura no los actualiza. Y si el work item arquitectónico queda pendiente o inválido, `start` no se detiene y genera specs igual.

**Solución.**
1. La generación de specs ocurre **después** de la aprobación arquitectónica y **se detiene** si el work item está pendiente o el diff es inválido.
2. El generador recibe la **decisión arquitectónica aprobada** como entrada, no solo el texto final.
3. La regeneración es **selectiva por sección**: cada sección tiene la huella de sus entradas; si cambia la arquitectura, se marcan obsoletas solo las secciones afectadas y se pide revisar.
4. No se sobrescribe el trabajo humano; se reemplaza solo lo generado y afectado.
5. El spec_author recibe la decisión arquitectónica en su entrada, no solo ticket y discovery.
6. Antes de Gate 1 hay una normalización: preguntas resueltas cerradas, referencias obsoletas eliminadas, lo generado marcado.

**Antes → después.** Antes: "la arquitectura aprobó un mecanismo nuevo, pero el spec sigue diciendo el viejo". Después: "el cambio de arquitectura marca la sección obsoleta y obliga a revisarla".

**Criterio.** Un work item pendiente no genera specs. Un cambio de arquitectura posterior marca specs obsoletos; no se conservan en silencio. El spec_author ve la decisión aprobada.

**Ola.** 2.

---

## I6 — Gramática del artefacto fuera del contrato del escritor

**Qué se rompió.** El parser exigía `Crear <path>` para archivos nuevos, pero esa regla vivía en la documentación del proyecto y no en el prompt del spec_author. El primer aviso era el gate, no la escritura.

**Solución.**
1. La gramática de cada artefacto se publica como **contrato único**: verbos, rutas, trazabilidad y ejemplos.
2. El mismo contrato aparece en el prompt del rol, en la ayuda del CLI y en el validador.
3. El artefacto se valida **al escribirse**: el error vuelve al escritor con la línea y un ejemplo corregido.
4. El gate conserva la validación como red de seguridad, no como primer aviso.
5. Un comando de diagnóstico permite validar specs sin ejecutar el gate.

**Antes → después.** Antes: "el spec_author escribe 'declarar el par — ruta' y el gate lo rechaza". Después: "el error vuelve en la misma invocación, con el reemplazo exacto".

**Criterio.** La gramática del prompt, la ayuda y el validador es idéntica. Corregir el artefacto no requiere adivinar el formato.

**Ola.** 2.

---

## I7 — Regresión de un gate con costo estimado

**Qué se rompió.** `durationHistory` se usaba fuera de su alcance en dos gates. En el checkout actual ya está declarado en las tres funciones; el `ReferenceError` descrito no se reproduce por lectura.

**Solución.**
1. Todo gate que muestra costo estimado tiene **prueba de humo** con matriz y sin historial.
2. La prueba cubre `approve docs` y `approve tests`, no solo el camino principal.
3. Se documenta como corregido después del reporte, no como defecto abierto.

**Antes → después.** Antes: "el gate revienta al mostrar el costo". Después: "la prueba de regresión cubre el caso y la release lo declara".

**Criterio.** Los dos gates terminan en 0 con matriz y sin historial. La prueba corre en CI.

**Ola.** 1 (cierre de regresión; no requiere diseño nuevo).

---

## I8 — Checks no repetibles tratados como repetibles

**Qué se rompió.** Instalar, migrar o publicar no son operaciones repetibles. El contrato de checks asumía repetición. `--accept-not-run` era un waiver humano, no un mecanismo de evidencia. Un `not_run` previo se reutilizaba como `not_run`.

**Solución.**
1. Todo check declara si es **repetible** o **de una sola ejecución**.
2. Un check de una sola ejecución produce una **atestación**: qué se ejecutó, resultado, entorno, momento, quién la aceptó y vigencia.
3. Gate 2 consume la atestación vigente sin re-ejecutar. Si expiró, pide re-ejecución o waiver.
4. Un `not_run` de un check no repetible no se reutiliza en silencio: o hay atestación, o hay decisión humana registrada.
5. El checkpoint muestra el comportamiento esperado en la próxima corrida.

**Antes → después.** Antes: "la versión ya estaba instalada, el check queda `not_run` y se acepta con un motivo". Después: "hay una atestación con evidencia y vigencia; se consume sin repetir la instalación".

**Criterio.** La segunda corrida reutiliza la atestación. Una atestación vencida exige re-ejecución o waiver. Nunca hay un `not_run` repetido sin motivo visible.

**Ola.** 1.

---

## I9 — Versión con dos modelos y validación tardía

**Qué se rompió.** El objetivo de versión era un string libre, el prompt no enumeraba valores válidos y la validación corría en el merge. Además, `discovery.release` y `version_decisions` eran dos modelos para el mismo dato.

**Solución.**
1. No hay prohibición de bump: el agente puede ejecutar el bump de su ticket cuando sea necesario; el humano puede hacerlo o pedirlo; el CLI también puede ejecutarlo. La decisión se registra con actor y autorización.
2. Un solo modelo de decisión por ticket: objetivo, operación, valor y motivo. `release` es una proyección o desaparece.
3. Los objetivos válidos son un **enum derivado de la configuración del proyecto**. El prompt publica la lista; el esquema rechaza el resto.
4. **Criterios que se mantienen:** decisión válida (operación, parte/valor y motivo); no hay doble bump (si la versión ya avanzó, se normaliza o se omite); la decisión y la autorización quedan registradas. Además, el target debe estar declarado y ser válido, y la política semver debe cumplirse.
5. **Atomicidad:** solo cuando el CLI ejecuta el bump (archivo de versión, commit, tag y cierre). Un bump del agente o del humano es parte del cambio normal del ticket; el CLI valida, evita el doble bump y no lo re-ejecuta.
6. La decisión se valida **al escribir discovery**, en la revisión de specs y en el preflight de cierre. El merge no re-bumpea.
7. El humano ve en el checkpoint qué versión cambia, quién la ejecutó y por qué.

**Antes → después.** Antes: "el bump manual está prohibido y el agente no puede bumpear". Después: "el agente puede ejecutar el bump de su ticket si lo necesita, con decisión registrada; el CLI mantiene el bump por ticket y la atomicidad cuando lo ejecuta".

**Criterio.** Un agente puede ejecutar el bump de su ticket; la decisión queda registrada; no hay doble bump; el CLI mantiene su bump por ticket; un target desconocido falla temprano; los targets externos no se auto-cambian.

**Ola.** 2.

---

## I10 — Review de producto acoplada al instrumento

**Qué se rompió.** El hash de review incluía la matriz, así que corregir un check invalidaba la revisión del código. El reviewer no tenía shell ni diff y, aun así, podía declarar `approved` con limitaciones. La receta decía que un cambio de artefacto no requería re-revisar, pero el hash sí lo invalidaba.

**Solución.**
1. Separar **producto** (contrato, archivos, specs, arquitectura afectada) de **instrumento** (comandos de check, suite, evidencia).
2. La **cobertura** (qué requisito cubre qué test) es contrato de producto: si cambia, se re-revisa. La **implementación** de un check no lo es: si cambia, no se re-revisa producto.
3. Tres modos: **completa**, **delta** (solo producto cambiado) e **instrumento** (sin re-revisar producto).
4. El reviewer tiene verificación de solo lectura: diff, estado de gates y ledger de ejecución.
5. Una review con limitaciones que afectan el veredicto es **condicional**, no aprobada.
6. "No pude verificar" va en limitaciones, no en aprobación.

**Antes → después.** Antes: "corregir un check invalida la review y se relee todo". Después: "se corrige el check, se revisa el delta de instrumento y el producto sigue vigente".

**Criterio.** Cambiar un comando de check no invalida producto. Cambiar la cobertura sí. Una review sin verificación no se aprueba.

**Ola.** 1.

---

## I11 — Dependencia externa no declarada

**Qué se rompió.** El ticket asumía un objeto que aún no existía. Discovery no consulta el tracker por diseño, y la entrada del ticket no declaraba la dependencia. La OQ bloqueante llegó al humano.

**Solución.**
1. La entrada del ticket declara **dependencias**: qué necesita, quién lo provee, estado y qué desbloquea.
2. Discovery las registra como objeto tipado y distingue **bloquea inicio** de **bloquea aceptación**.
3. Gate 1 bloquea una dependencia de inicio no resuelta o exige waiver. Una dependencia de aceptación puede continuar con plan.
4. El core no consulta el tracker; un plugin enriquece la entrada.
5. El checkpoint muestra la dependencia y su estado en lenguaje simple.

**Antes → después.** Antes: "el humano descubre a mitad del flujo que el objeto no existe". Después: "la dependencia está declarada y Gate 1 la bloquea o la waivea".

**Criterio.** Un ticket que necesita un objeto inexistente no pasa Gate 1 en silencio. El waiver queda registrado.

**Ola.** 3 (diseño y entrada), con la regla de Gate 1 en la Ola 2.

---

## I12 — Ruido operativo con causas distintas

**Qué se rompió, separado en cinco.**
- **I12a. Estado estancado.** Solo `start` escribe `state.json.status`; `approve docs` mueve la proyección pero no el estado. El estado queda en `spec_ready`.
- **I12b. Handoff repetido.** El gate reescribe `current.md` y reimprime instrucciones aunque el artefacto ya sea válido.
- **I12c. Bookkeeping "fuera de scope".** El merge no incluye `CHECKPOINTS.md` ni el historial, pero el cierre los commitea después.
- **I12d. Guardrails por prefijo.** `git tag*` se deniega entero, incluidas lecturas.
- **I12e. Quoting de shell.** El mismo comando se interpreta distinto en Windows y POSIX.

**Solución.**
1. **Estado:** una transición atómica por gate; `state.json` autoritativo y `feature_list` proyección; diagnóstico de divergencia.
2. **Handoff:** se escribe solo cuando cambia el siguiente paso; si el artefacto ya es válido, muestra "ya listo" y el siguiente comando; re-ejecutar es idempotente.
3. **Bookkeeping:** es scope de primera clase del cierre; se declara y se commitea una vez; no aparece como advertencia engañosa.
4. **Guardrails:** clasificación por intención (lectura permitida, mutación denegada o con confirmación); el mensaje explica la regla y una alternativa.
5. **Shell:** el proyecto declara su familia; los checks admiten argumentos separados; un error de quoting se clasifica como instrumento/entorno.

**Antes → después.** Antes: "el estado miente, el handoff se repite, el bookkeeping confunde y una lectura de git se bloquea". Después: "cada cosa tiene una sola causa y una sola salida".

**Criterio.** Tras Gate 1 el estado es "en progreso". Dos corridas idénticas no cambian el handoff. El bookkeeping no genera advertencias. `git tag --sort` funciona; `git tag -d` se deniega. El mismo check corre en Windows y POSIX.

**Ola.** 1 para estado y handoff; 3 para bookkeeping, guardrails y shell.

---

## I13 — Corrupción de codificación

**Qué se rompió.** El CLI genera textos con `?` en lugar de acentos: `seg?n`, `arquitect?nicas`, `validaci?n`, `m?quina`, `v?lido`, `est?ticos`, `por qu?`. El byte es literal (código 63), no un problema de visualización. No hay prueba de higiene ni sanitizador. El reporte lo atribuyó al spec_author, pero la fuente es el propio CLI.

**Solución.**
1. UTF-8 de extremo a extremo: entrada, prompts, artefactos y mensajes.
2. **Prueba de higiene** que detecta mojibake (`?` entre letras) y carácter de reemplazo, distinguiendo un signo de interrogación legítimo.
3. **Auditoría de entradas**: ticket, ADF, archivos; un texto corrupto se marca como dato inválido y no se propaga.
4. La corrección se hace en la fuente, no en el artefacto generado.
5. La prueba corre en CI y bloquea la release.

**Antes → después.** Antes: "los specs salen con `seg?n` y parecen sucios". Después: "la fuente se corrige y la higiene se verifica en cada release".

**Criterio.** Specs, prompts y salida conservan acentos. La prueba distingue un `?` legítimo de una letra corrupta. La auditoría cubre entrada y salida.

**Ola.** 3.

---

## Resumen por ola

### Ola 1 — Integridad del instrumento
- I4: permisos canónicos, diagnóstico, humo y lint.
- I2: probe y certificación del check.
- I1 (regla anti-prosa): ningún duplicado se desbloquea con texto.
- I7: regresión cerrada.
- I8: atestación de una sola ejecución.
- I10: producto vs instrumento, review delta, aprobación condicional.
- I12a/b: estado único y handoff idempotente.

**Salida:** el instrumento funciona, se prueba y no se desbloquea con prosa.

### Ola 2 — Prevención del defecto tardío
- I3: comparación contención/igualdad y conjunto esperado completo.
- I5: specs después de arquitectura, con regeneración selectiva.
- I6: gramática única y validación al escribir.
- I9: versión única, enum y validación temprana.
- I11 (regla de Gate 1): dependencia no resuelta bloquea o exige waiver.

**Salida:** el instrumento se prueba antes de implementar; los specs no quedan obsoletos; la versión no llega inválida al merge.

### Ola 3 — Calidad y sostenibilidad
- I1 (detección estructural): duplicados y propiedad por capa.
- I11 (modelo de entrada): dependencias declaradas.
- I12c/d/e: bookkeeping, guardrails por intención, shell portable.
- I13: higiene de codificación.

**Salida:** la matriz mide señal, las dependencias no sorprenden, el ruido operativo no consume ciclos y los textos son correctos.

---

## Trazabilidad rápida

| Hallazgo | Solución en una línea | Ola |
|---|---|---|
| I1 | Duplicado estructural + waiver humano; sin prosa | 1/3 |
| I2 | Probe y certificación antes de implementar | 1 |
| I3 | Contención por defecto; conjunto esperado completo; procedencia | 2 |
| I4 | Orden canónico de permisos + humo + lint | 1 |
| I5 | Specs después de arquitectura; regeneración selectiva | 2 |
| I6 | Gramática única y validación al escribir | 2 |
| I7 | Prueba de regresión por gate; ya corregido | 1 |
| I8 | Atestación de una sola ejecución | 1 |
| I9 | Modelo único de versión + enum + validación temprana | 2 |
| I10 | Review producto/instrumento + delta + condicional | 1 |
| I11 | Dependencia tipada + regla de Gate 1 | 2/3 |
| I12 | Estado único, handoff idempotente, bookkeeping, guardrails, shell | 1/3 |
| I13 | Higiene UTF-8 y prueba de mojibake | 3 |

---

## Las causas sistémicas, resueltas por los hallazgos

| Causa | Se resuelve con |
|---|---|
| S1. Validación tardía del instrumento | I2, I3 |
| S2. Permisos que no cumplen el contrato | I4 |
| S3. Artefacto ilegible para la herramienta | I1, I10, legibilidad de artefactos |
| S4. Cada corrección cuesta un ciclo completo | I8, I10, I12b |
| S5. Contratos fragmentados | I5, I6, I9, I12a |
| S6. Razonamiento que amplifica la fricción | I1 (menos duplicados), I10 (menos re-review), I12b (menos repetición), política de razonamiento por rol |
| S7. Gates que se desbloquean con prosa | I1, I2, I8, I10, I13 |

Esa es la solución por hallazgo. Si quieres, el siguiente paso es tomar la Ola 1 y bajar cada hallazgo a un plan de cambios por archivo y contrato, todavía sin escribir código.
