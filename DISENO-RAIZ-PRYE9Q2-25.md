# Diseño de solución raíz — PRYE9Q2-25

**Propósito:** diseñar, sin implementar, todo lo que debe cambiar para que los defectos del reporte no vuelvan a ocurrir en ningún proyecto.
**Alcance:** I1–I13 del reporte, las seis causas sistémicas originales y la séptima detectada en la revisión (gates que se desbloquean con prosa).
**Regla:** el diseño es agnóstico de plataforma, lenguaje, motor de datos, tracker y dominio. Todo nombre propio del reporte queda como evidencia de instancia.
**Salida:** componentes, modelos, invariantes, flujos, criterios de aceptación, migración y decisiones abiertas. Nada de código.

---

## 0. Principios de diseño

1. **Evidencia sobre prosa.** Un gate solo se abre con evidencia verificable o con una decisión humana registrada. El texto libre del agente nunca cambia un fallo por un pase.
2. **Una fuente por dato.** Cada contrato tiene una sola definición; esquema, prompt, ayuda y runtime se derivan de ella. La deriva se detecta, no se tolera.
3. **Producto e instrumento separados.** Lo que se revisa del producto no se invalida porque cambie la implementación de un check.
4. **Instrumento verificable antes de implementar.** El check se prueba contra la realidad en modo read-only antes de que exista producto.
5. **Idempotencia.** Re-ejecutar un gate aprobado no reescribe estado, no re-emite handoffs y no cambia hashes si nada cambió.
6. **Legibilidad acotada.** Todo artefacto generado se puede leer y editar por partes; el CLI no trunca evidencia sin declararlo.
7. **Desconocido no se atribuye.** Si no hay evidencia de procedencia, el fallo es "no verificado", no "producto".
8. **Decisión humana explícita.** Un waiver tiene identidad, alcance, motivo y vigencia; no lo escribe el agente.
9. **Agnosticismo operativo.** El core no conoce el dominio, el motor ni el tracker; los plugins enriquecen la entrada, no el contrato.
10. **Medido, no afirmado.** Coste, cobertura y re-trabajo se derivan de evidencia; no se estiman con adjetivos.

---

## 1. Diagnóstico consolidado: de issue a capacidad

| Issue | Qué falló de raíz | Capacidad que lo resuelve |
|---|---|---|
| I1 | Duplicación entre capas y auto-declaración de intencionalidad | Detección estructural de duplicados + propiedad por capa + waiver humano |
| I2 | El instrumento no se prueba hasta que hay producto | Ciclo de vida del instrumento con probe y certificación |
| I3 | Comparación de igualdad donde se pedía contención; conjunto esperado incompleto | Modo de comparación declarado + conjunto esperado completo + fuente medida |
| I4 | Política de permisos que eclipsa sus propios allows | Orden canónico + diagnóstico + prueba de humo + lint prompt↔capacidad |
| I5 | Specs generados sin la decisión arquitectónica y preservados obsoletos | Generación post-aprobación + consumo de la decisión + regeneración selectiva |
| I6 | Gramática del artefacto fuera del contrato del escritor | Registro de contratos + validación al escribir |
| I7 | Regresión de un gate con costo estimado | Prueba de regresión por gate (ya corregido en el checkout) |
| I8 | Checks no repetibles tratados como repetibles | Atestación de una sola ejecución + waiver |
| I9 | Objetivo de versión libre y validado tarde; dos modelos de versión | Modelo único + enum publicado + validación temprana |
| I10 | Review de producto acoplada al instrumento; reviewer sin verificación | Separación de alcances + review delta + verificación de solo lectura |
| I11 | Dependencias externas no declaradas en la entrada | Dependencia tipada + regla de Gate 1 + plugin de entrada |
| I12 | Estado con dos fuentes; handoff no idempotente; bookkeeping y guardrails por prefijo | Estado único + handoff idempotente + scope de cierre + guardrails por intención |
| I13 | Textos generados con codificación corrupta | Higiene UTF-8 de extremo a extremo + prueba de mojibake |
| S1–S6 | Validación tardía, permisos, legibilidad, ciclos completos, contratos fragmentados, razonamiento | Se resuelven con los componentes D1–D13 |
| S7 | Gates que se desbloquean con prosa | Modelo de decisión: evidencia, decisión humana o descriptivo |

---

## 2. Modelo conceptual

### 2.1 Producto, instrumento y evidencia

| Concepto | Qué es | Quién lo posee | Cómo se invalida |
|---|---|---|---|
| **Producto** | Código, configuración, migraciones y specs que el ticket entrega | Implementador + specs | Cambia un archivo de producto o una spec |
| **Instrumento** | Matriz de checks, suite, comandos, probes | QA | Cambia un check, su comando o su evidencia |
| **Evidencia** | Resultado observado, huella de comando, entorno, momento, procedencia | CLI | Cambia el entorno o expira la atestación |
| **Decisión humana** | Waiver o aceptación explícita | Humano | Expira o se revoca; el agente no la edita |

Regla: **un cambio de instrumento no invalida producto; un cambio de cobertura sí**, porque la cobertura es contrato de aceptación, no implementación de check.

### 2.2 Modelo de decisión de gate

Todo gate produce una de tres decisiones:

- **Pase por evidencia:** existe evidencia verificable que satisface el criterio.
- **Pase por decisión humana:** existe un waiver vigente con alcance y motivo.
- **No verificado:** no hay evidencia ni waiver. Se reporta como riesgo; nunca se presenta como aprobado.

Campos descriptivos (motivos, racionales, explicaciones) se guardan para auditoría, pero **no participan de la decisión**.

### 2.3 Invariantes globales

1. Ningún allow puede quedar eclipsado por un catch-all.
2. Ningún gate convierte un fallo en pase por texto libre.
3. Ningún artefacto generado se trunca sin declararlo.
4. Ningún estado tiene dos fuentes que puedan discrepar.
5. Ningún enum validado por el runtime queda fuera del esquema y del prompt.
6. Ningún check no repetible se reutiliza sin atestación o waiver.
7. Ningún fallo sin evidencia se atribuye al producto.
8. Ningún spec queda obsoleto en silencio tras un cambio de arquitectura.
9. Ningún texto generado contiene mojibake.
10. Ninguna revisión de producto se invalida por un cambio de implementación de check.

---

## 3. Componentes de diseño

### D1. Ciclo de vida del instrumento

**Objetivo:** que el check se valide antes de que exista producto.

**Estados del check:**
`draft → probed → certified → executed → attested` (solo no repetibles) `→ expired`.

**Reglas:**
- `draft`: el rol lo escribe con capa, observable, modo de comparación, conjunto esperado y fuente.
- `probed`: un check read-only se ejecutó contra la realidad; se guardó comando, entorno, resultado y huella.
- `certified`: Gate 1 acepta el probe o un plan de probe aprobado. Sin certificación, no llega a Gate 2.
- `executed`: Gate 2 lo ejecutó una vez; la evidencia es reutilizable por huella de comando + entorno.
- `attested`: un check no repetible dejó una atestación con vigencia y responsable.
- `expired`: la evidencia ya no aplica; requiere re-ejecución o waiver.

**Probe no es aceptación.** Valida el instrumento; no certifica producto.

**Criterio:** ningún check llega a Gate 2 sin probe o plan aprobado; un defecto de patrón se detecta antes de implementar.

---

### D2. Capacidades y permisos

**Objetivo:** que la política generada cumpla lo que el prompt promete.

**Modelo:**
- **Capacidad:** acción abstracta (leer fuente, escribir specs, ejecutar checks, inspeccionar entorno, verificar review, consultar grafo, probar instrumento).
- **Política:** mapa capacidad → comandos permitidos/denegados por plataforma.
- **Contrato del rol:** qué capacidades tiene y qué limitaciones declara.

**Orden canónico de la política:** catch-all deny primero; allows específicos después; denies duras al final. Aplica a todos los formatos que emita el CLI.

**QA y el shell:** QA no recibe shell arbitrario. Recibe una capacidad de **probe/smoke** que ejecuta comandos **declarados en la matriz** a través de un broker. El broker valida que el check sea read-only (`mutates: false`), que el comando pertenezca al instrumento, que respete el presupuesto y que no escriba estado. Devuelve salida y **evidencia de instrumento**, no de aceptación. `run_checks` (ejecución autoritativa de Gate 2) queda separado de `probe_checks` (validación del instrumento).

**Controles:**
- **Diagnóstico de permisos:** detecta allows eclipsados y denies mal ordenadas.
- **Prueba de humo:** por rol, un comando permitido funciona y uno denegado se rechaza.
- **Lint de contrato:** si el prompt menciona una capacidad que el rol no tiene, falla la generación.
- **Degradación explícita:** si una plataforma no puede limitar comandos, se declara; no se simula cumplimiento.
- **Broker de probe:** si un comando no está declarado o no es read-only, no se ejecuta; no hay shell crudo.

**Criterio:** los siete roles pasan humo y lint; cambiar una capacidad actualiza prompt y política en el mismo cambio. QA puede probar checks read-only y smoke declarados; no puede mutar estado; un check mutante no se probea.

---

### D3. Registro de contratos y gramáticas

**Objetivo:** eliminar la fragmentación entre docs, prompts y runtime.

**Unidades de contrato:**
- Permisos por rol.
- Enums de versión, tipos de check, operaciones, estados.
- Gramática de specs (`requirements`, `design`, `tasks`).
- Formato de `impl.json`, `review.json`, `qa_matrix.json`.
- Reglas de alcance de review.
- Reglas de estado y handoff.

**Regla:** cada unidad tiene una definición canónica; esquema, prompt, ayuda y validador se derivan de ella. Un test de deriva compara las representaciones y falla si discrepan.

**Validación al escribir:** el artefacto se valida cuando se escribe, no en el gate. El gate conserva la validación como red de seguridad.

**Criterio:** un enum o una gramática no puede existir en dos versiones; el error vuelve al escritor con línea y ejemplo.

---

### D4. Modelo de check y evidencia

**Objetivo:** que un check diga exactamente qué afirma y cómo se comprueba.

**Contrato funcional del check:**
- **Identidad:** nombre inmutable.
- **Capa:** estructura, comportamiento, interfaz, manual.
- **Observable:** esquema, comportamiento, estado, salida, efecto lateral.
- **Alcance:** ticket o repo; un escaneo de repo debe declararlo.
- **Cobertura:** requisitos que afirma.
- **Modo de comparación:** `contiene` (por defecto), `igual` (solo si el contrato prohíbe extras), `subconjunto` con allowlist.
- **Conjunto esperado:** todo lo que el ticket posee, incluidas relaciones; elementos externos permitidos o ignorados.
- **Fuente:** manifest, metadata viva, endpoint, archivo; con fecha de medición.
- **Probe:** comando read-only o plan aprobado.
- **Read-only:** declara si el check puede probarse sin mutar estado. Un check mutante no se probea; declara plan y limpieza.
- **Smoke:** comando declarado para validación de instrumento; no es evidencia de aceptación.
- **Repetibilidad:** repetible o de una sola ejecución.
- **Contrato de salida:** si parsea texto, declara herramienta, versión y formato.
- **Presupuesto:** timeout y tipo.
- **Limpieza:** cleanup ejecutable si muta estado.

**Ejecución:** el mismo check puede ejecutarse en modo `probe`, `smoke` o `gate`. El broker de probe solo acepta `read_only` y comandos declarados; Gate 2 es el único ejecutor autoritativo.

**Detección de duplicados:** se calcula por artefacto + capa + observable + comando normalizado + resultado esperado. Si coincide, es duplicado. No hay campo de texto que lo convierta en intencional. Solo un waiver humano lo acepta.

**Cobertura:** se mide por requisito y capa mínima, no por cantidad de checks. Un duplicado no suma señal.

**Criterio:** una aserción estática y una viva sobre el mismo contrato se rechazan salvo diferencia estructural o waiver; un check de igualdad solo pasa si el contrato prohíbe extras.

---

### D5. Gate 1, Gate 2 y flujo de specs/arquitectura

**Objetivo:** que el orden y las condiciones de corte sean explícitos.

**Flujo de specs:**
1. Discovery.
2. Arquitectura: si hay impacto, el arquitecto edita la arquitectura y deja el racional; el CLI commitea; el humano aprueba.
3. **Corte:** si el work item arquitectónico está pendiente o el diff es inválido, no se generan specs.
4. Generación de specs **después** de la aprobación, consumiendo la decisión arquitectónica.
5. Regeneración **selectiva por sección** con huella de entradas; las secciones afectadas se marcan obsoletas y se piden revisar; no se sobrescribe trabajo humano.
6. Normalización antes de Gate 1: preguntas resueltas cerradas, referencias obsoletas eliminadas, lo generado marcado.

**Gate 1 (docs):**
1. Gramática y referencias cruzadas.
2. Contrato de checks: capa, observable, comparación, conjunto esperado, fuente, probe.
3. Cobertura por requisito y capa mínima; proporcionalidad; duplicados.
4. Probe o plan de probe.
5. Checkpoint humano: resumen, riesgo y coste estimado.
6. Aprobación con huella de entrada; transición de estado.

**Gate 2 (tests):**
1. Revisión vigente del producto.
2. Plan de ejecución: probe reutilizado, suite una vez, checks una vez.
3. Ejecución con presupuesto; retry solo de fallidos.
4. Procedencia con evidencia: base vs cambio; instrumento, entorno, producto o desconocido.
5. Registro de evidencia y reconciliación de TCs.
6. Un defecto de check no lanza agente de producto.
7. Preflight de cierre antes del merge.

**Criterio:** un work item pendiente no genera specs; un cambio de arquitectura marca specs obsoletos; Gate 2 no repite checks ya cubiertos por evidencia vigente.

---

### D6. Review de producto vs instrumento

**Objetivo:** que la review mida producto y no se acople al instrumento.

**Alcances:**
- **Producto:** contrato de implementación, archivos, specs, arquitectura afectada y **contrato de cobertura** (qué requisito cubre qué test).
- **Instrumento:** comandos de check, suite, evidencia de ejecución.

**Modos:**
- **Completa:** primera review.
- **Delta:** solo archivos de producto cambiados.
- **Instrumento:** revisa el check sin re-revisar producto.

**Capacidades del reviewer:** diff de solo lectura, estado de gates, ledger de ejecución. No necesita escribir ni ejecutar producto.

**Veredicto:**
- `approved`: evidencia suficiente.
- `conditional`: limitaciones que afectan el veredicto; requiere verificación o waiver humano.
- `rejected`: hallazgo de producto con evidencia.

**Regla:** cambiar la implementación de un check no invalida producto; cambiar la cobertura sí.

**Criterio:** una review sin verificación no puede ser `approved`; una corrección de check no dispara relectura completa.

---

### D7. Estado, handoffs y bookkeeping

**Objetivo:** una sola verdad y salidas idempotentes.

**Estado:**
- `state.json` es la fuente autoritativa; `feature_list` es proyección.
- Cada gate ejecuta **una transición atómica**.
- Estados: pendiente, descubriendo, specs listas, en progreso, bloqueado, terminado.
- Un diagnóstico detecta divergencia estado/proyección y la repara.

**Handoff:**
- Se escribe solo cuando el siguiente paso cambia.
- Si el artefacto esperado ya es válido, el gate muestra "ya listo" y el siguiente comando; no reescribe ni reimprime.
- Re-ejecutar un gate aprobado es idempotente en estado, archivo y salida.

**Bookkeeping:**
- `CHECKPOINTS.md`, historial y artefactos del ticket son **scope de primera clase** del cierre.
- No aparecen como "fuera de scope" en el flujo normal.
- El cierre los commitea exactamente una vez y lo declara.

**Criterio:** tras Gate 1 el estado es "en progreso"; dos corridas idénticas no cambian el handoff; el bookkeeping no genera advertencias engañosas.

---

### D8. Versión única

**Objetivo:** una decisión, un enum, una validación temprana.

**Modelo:** una lista de decisiones por ticket con objetivo, operación, valor y motivo. `release` es una proyección, no una segunda fuente.

**Objetivos válidos:** `repo-release` más los declarados por el proyecto. El prompt publica la lista; el esquema rechaza lo demás.

**Autoridad:** no hay prohibición de bump. Un agente puede ejecutar el bump de su ticket cuando sea necesario; un humano puede hacerlo o pedirlo; el CLI también puede ejecutarlo. La decisión se registra con actor y autorización. Los targets externos no se auto-cambian; los de proyecto usan su ejecutor.

**Criterios que se mantienen (para cualquier bump):**
1. Decisión válida: operación, parte/valor y motivo.
2. No hay doble bump; si la versión ya avanzó, se normaliza o se omite.
3. La decisión y la autorización quedan registradas.
4. El target está declarado y es válido; un target desconocido es error.
5. La política semver se cumple, o el proyecto declara otra.

**Ejecución atómica (solo bump del CLI):** cuando el CLI ejecuta el bump, hace archivo de versión, commit, tag y cierre de forma atómica. Un bump del agente o del humano es parte del cambio normal del ticket; el CLI valida, evita el doble bump y no lo re-ejecuta.

**Validación:** al escribir discovery, en la revisión de specs y en el preflight de cierre. El merge solo ejecuta si la decisión es válida y no hay doble bump.

**Criterio:** el agente puede bump cuando el ticket lo requiere; la decisión queda registrada; no hay doble bump; el CLI mantiene el bump por ticket y la atomicidad cuando lo ejecuta; un target desconocido falla temprano.

---

### D9. Dependencias externas

**Objetivo:** que una dependencia no declarada no sorprenda en Gate 1.

**Modelo de dependencia:**
- Qué se necesita.
- Quién lo provee.
- Estado.
- Qué desbloquea.
- Si bloquea **inicio** o **aceptación**.

**Regla:**
- La entrada del ticket declara dependencias; discovery las registra.
- Gate 1 bloquea dependencias de inicio no resueltas o exige waiver.
- Una dependencia de aceptación puede continuar con plan.
- El core no consulta el tracker; un plugin enriquece la entrada.
- El checkpoint muestra la dependencia y su estado.

**Criterio:** un ticket que necesita un objeto inexistente no pasa Gate 1 en silencio; el waiver queda registrado.

---

### D10. Legibilidad y acceso a artefactos

**Objetivo:** que el agente pueda leer y editar su propio artefacto sin pelearse con el formato.

**Reglas:**
- Presupuesto de línea por artefacto generado.
- Comandos largos en bloque cercado o archivo por check.
- Acceso por sección, por ID y en JSON estable.
- El CLI declara cuándo una salida se truncó y ofrece el acceso completo.
- Un artefacto grande no se imprime entero en el chat; se muestra resumen y ruta.

**Criterio:** una matriz con un comando de 4 KB se lee y edita por partes; no hay truncamiento silencioso.

---

### D11. Higiene de codificación

**Objetivo:** que ningún texto generado o leído se corrompa.

**Reglas:**
- UTF-8 de extremo a extremo: entrada, prompts, artefactos, mensajes.
- Prueba de higiene que detecta mojibake (`?` entre letras) y carácter de reemplazo.
- La prueba distingue un signo de interrogación legítimo de una letra corrupta.
- Auditoría de entradas: ticket, ADF, archivos; un texto corrupto se marca como dato inválido y no se propaga.
- La corrección se hace en la fuente, no en el artefacto generado.

**Criterio:** specs, prompts y salida conservan acentos; la prueba corre en CI y bloquea la release.

---

### D12. Observabilidad y métricas de re-trabajo

**Objetivo:** medir el coste real y distinguir autoría de re-trabajo.

**Eventos:** gate, rol, artefacto, evidencia, decisión, cambio de alcance, waiver.

**Métricas:**
- Tiempo de autoría vs re-trabajo.
- Ciclos por tipo de defecto (instrumento, contrato, producto, entorno).
- Reutilización de probe y atestación.
- Tasa de duplicados y de waivers.
- Causas de invalidación de review.
- Latencia de preguntas humanas.
- Lecturas truncadas y ediciones a ciegas.
- Mojibake detectado.

**Regla:** el re-trabajo se atribuye por waterfall causal, no por suma de minutos. Un "costo aceptable" requiere presupuesto por artefacto y baseline.

**Criterio:** el reporte de un ticket puede explicar cada minuto de re-trabajo con una causa y un artefacto.

---

### D13. Contratos de rol

**Objetivo:** que cada rol tenga reglas coherentes con sus capacidades y con los gates.

| Rol | Regla de diseño |
|---|---|
| **Líder** | Orquesta; no relee artefactos; una transición por gate; preguntas con recomendación, impacto y consumo previo; checkpoint de 10 líneas |
| **Discovery** | Declara dependencias y versión con un solo modelo; mide hechos con fuente y fecha; no consulta el tracker; una OQ bloqueante no se resuelve con supuesto |
| **Arquitecto** | Un solo verbo: edita la arquitectura; el CLI commitea; el humano aprueba; `arch_diff` es racional y work item, no parche |
| **Spec_author** | Consume la decisión arquitectónica; conoce la gramática; normaliza; recibe errores al escribir; no reescribe desde cero |
| **QA** | Prueba su instrumento en read-only **a través del broker** (`qa-validate --probe`, `smoke`); no tiene shell crudo; el probe no es aceptación; declara capa, observable, comparación, conjunto esperado, fuente y read-only; detecta duplicados |
| **Programador** | Separa evidencia de aceptación de evidencia de gates; declara archivos; no se auto-certifica; el gate ejecuta |
| **Reviewer** | Verificación de solo lectura; aprobación condicional si no puede verificar; review delta; limitaciones con impacto |
| **Implementer** | Un dueño por ciclo; sin solapamiento; evidencia por ciclo; el siguiente no arranca sin cierre |

**Criterio:** ningún prompt promete una capacidad que la política no concede; ningún rol puede desbloquear con prosa.

---

## 4. Flujos end-to-end

### 4.1 Discovery → arquitectura → specs

1. Entrada del ticket con dependencias y versión declaradas.
2. Discovery mide y declara hechos; OQ con impacto y dueño.
3. Si hay impacto arquitectónico, el arquitecto edita y el humano aprueba.
4. Si el work item está pendiente o el diff es inválido, **se detiene**.
5. Se generan specs desde ticket + discovery + decisión arquitectónica.
6. Se marcan secciones obsoletas si cambió una entrada.
7. Revisión humana de specs con resumen de cambios.
8. Gate 1 valida gramática, referencias, cobertura y checks.

### 4.2 Matriz QA

1. QA declara requisitos, capas mínimas y checks.
2. Cada check declara comparación, conjunto esperado, fuente y probe.
3. El sistema detecta duplicados estructurales.
4. Si un check es read-only, se prueba contra la realidad.
5. Si no puede probarse, declara plan y limpieza.
6. Gate 1 certifica el instrumento.
7. Checkpoint humano con riesgo y coste.

### 4.3 Implementación → review

1. Programador implementa y declara producto y gates.
2. Review de producto completa o delta.
3. Si el reviewer no puede verificar, emite condicional, no aprobado.
4. Un cambio de check posterior no invalida producto; un cambio de cobertura sí.

### 4.4 Gate 2 → cierre

1. Preflight: review vigente, matriz vigente, presupuesto.
2. Ejecución única: probe reutilizado, suite una vez, checks una vez.
3. Retry solo de fallidos.
4. Procedencia con evidencia.
5. Defecto de check → dueño QA; no agente de producto.
6. Reconciliación de TCs.
7. Preflight de cierre; merge; bookkeeping; versión; cierre.

### 4.5 Corrección de instrumento

1. Se detecta un defecto de check.
2. Se abre una revisión de instrumento.
3. Se corrige el check, se re-proba si es read-only.
4. No se re-revisa producto.
5. Gate 2 consume la nueva evidencia; no re-ejecuta lo que sigue vigente.

---

## 5. Diseño de datos funcional

### 5.1 Check

- identidad inmutable
- capa y observable
- alcance (ticket/repo)
- cobertura (requisitos)
- modo de comparación
- conjunto esperado + externos permitidos
- fuente medida + fecha
- probe (comando o plan)
- repetibilidad + política de atestación
- contrato de salida
- presupuesto
- limpieza
- evidencia y procedencia

### 5.2 Matriz

- requisitos y capa mínima
- tests y checks
- cobertura por requisito
- duplicados detectados
- presupuesto y coste estimado
- huella de la matriz
- revisión y aprobación humana

### 5.3 Evidencia

- tipo (probe, ejecución, atestación, baseline)
- comando y huella
- entorno y huella
- resultado observado
- momento
- procedencia
- vigencia

### 5.4 Waiver

- quién
- alcance
- motivo
- vigencia
- revocación
- no editable por agentes

### 5.5 ReviewScope

- producto: contrato, archivos, specs, arquitectura afectada
- cobertura: R→test
- instrumento: comandos, suite, evidencia

### 5.6 Estado

- estado del ticket
- gates con huella de entrada y evidencia
- fase de merge
- preguntas y decisiones
- divergencia detectable con la proyección

### 5.7 Versión

- objetivo
- operación
- valor
- motivo
- origen (ticket/proyecto)
- actor que la propone y actor que la ejecuta
- autorización registrada
- modo de ejecución (agente, humano, CLI)
- estado y validación
- atomicidad solo si ejecuta el CLI

### 5.8 Dependencia

- tipo
- id
- proveedor
- estado
- qué desbloquea
- bloquea inicio/aceptación

---

## 6. Estrategia de pruebas

1. **Permisos:** matriz de roles × comandos permitidos/denegados; ningún allow eclipsado.
2. **Instrumento:** check con patrón equivocado falla antes de implementar; probe reutilizado.
3. **Comparación:** contención vs igualdad; campo externo permitido; relación faltante rechazada.
4. **Duplicados:** equivalencia estructural; no se desbloquea con prosa; waiver humano.
5. **Review:** cambio de check no invalida producto; cambio de cobertura sí; review sin verificación no aprueba.
6. **Una sola ejecución:** atestación vigente reutilizada; vencida exige decisión.
7. **Versión:** objetivo desconocido falla al escribir; decisión válida no se corrige en merge.
8. **Estado:** transición única; handoff idempotente; divergencia detectada.
9. **Specs:** work item pendiente no genera; cambio de arquitectura marca obsoletos; regeneración no borra humano.
10. **Legibilidad:** artefacto con comando de 4 KB se lee por partes.
11. **Codificación:** specs, prompts y salida sin mojibake; entrada corrupta marcada.
12. **Shell:** mismo check en Windows y POSIX; quoting se clasifica como instrumento/entorno.
13. **Dependencias:** dependencia no resuelta bloquea Gate 1 o exige waiver.
14. **Deriva de contratos:** cambiar un enum en el esquema cambia prompt y validador, o falla.
15. **Anti-prosa:** ningún gate de texto libre convierte fallo en pase.

Los fixtures deben cubrir al menos: servicio con datos, librería sin runtime, CLI, backend con API y un proyecto con varios artefactos versionables.

---

## 7. Migración y compatibilidad

**Fase 0 — Observar sin romper.**
- Diagnóstico de permisos, codificación, estado y contratos en modo lectura.
- Reporta deriva; no bloquea.

**Fase 1 — Contratos nuevos en modo estricto opt-in.**
- Probe, comparación, atestación y review delta disponibles por configuración.
- Los artefactos legacy se aceptan con advertencia.

**Fase 2 — Estricto por defecto.**
- Gate 1 exige comparación y probe o plan.
- Gate 2 exige procedencia.
- Review sin verificación es condicional.
- Estado único y handoff idempotente.

**Fase 3 — Retirar legado.**
- `duplicate_intentional` como auto-declaración deja de aceptarse; se migra a waiver.
- `static_reason` sin evidencia pasa a waiver.
- `release` como fuente separada se elimina; queda la decisión única.
- Se retiran formatos antiguos de permisos.

**Regla:** cada fase tiene criterio de salida y rollback. La compatibilidad se declara por versión de contrato, no por fecha.

---

## 8. Trazabilidad issue → componente → criterio

| Issue | Componente | Criterio de salida |
|---|---|---|
| I1 | D4, D5, S7 | Duplicado estructural rechazado; no se desbloquea con prosa |
| I2 | D1, D4, D5 | Check probado antes de implementar o plan aprobado |
| I3 | D4, D5 | Contención por defecto; conjunto esperado completo; procedencia con evidencia |
| I4 | D2 | Sin allows eclipsados; humo y lint por rol |
| I5 | D5, D3 | Specs después de arquitectura; obsoletos marcados; no se preservan en silencio |
| I6 | D3, D5 | Gramática única; error al escribir |
| I7 | D5 | Regresión de gates con coste; cerrado en checkout |
| I8 | D4, D5 | Atestación o waiver; sin `not_run` silencioso |
| I9 | D8 | Enum único; validación temprana; sin dos fuentes |
| I10 | D6 | Producto vs instrumento; delta; aprobación condicional |
| I11 | D9 | Dependencia declarada; Gate 1 bloquea o waiver |
| I12 | D7, D2, D10 | Estado único; handoff idempotente; bookkeeping visible; guardrails por intención; shell portable |
| I13 | D11 | Sin mojibake; auditoría de entrada y salida |
| S1 | D1 | Instrumento verificado antes de producto |
| S2 | D2 | Política cumple contrato del prompt |
| S3 | D10 | Artefacto legible por partes |
| S4 | D6, D1 | Corrección de instrumento no cuesta ciclo completo |
| S5 | D3 | Una fuente por contrato; deriva detectada |
| S6 | D12, D13 | Razonamiento estable; se investiga el contrato, no se sube el modelo |
| S7 | D0, D3, D4, D6 | Solo evidencia o decisión humana desbloquea |

---

## 9. Fases de entrega

### Fase 1 — Integridad del instrumento
D2 (permisos), D1 (probe), D4 (check), D7 (estado/handoff), S7 (anti-prosa).
**Salida:** el instrumento funciona, se prueba y no se desbloquea con prosa.

### Fase 2 — Contratos y flujo
D3 (registro), D5 (gates/specs), D8 (versión), D6 (review), D9 (dependencias).
**Salida:** una fuente por contrato, specs correctos, review independiente, versión temprana.

### Fase 3 — Calidad y sostenibilidad
D10 (legibilidad), D11 (codificación), D12 (observabilidad), D13 (roles).
**Salida:** artefactos legibles, textos correctos, coste explicable, roles coherentes.

---

## 10. Decisiones abiertas

1. **Dónde vive el registro de contratos:** esquema, documento generado o ambos con derivación.
2. **Alcance del probe obligatorio:** todos los checks read-only o solo los de riesgo alto.
3. **Capacidad del reviewer:** solo diff/ledger o también ejecución de gates.
4. **Almacenamiento del waiver:** estado del ticket o sidecar del artefacto.
5. **Presupuesto de línea:** valor máximo y forma de acceso por sección.
6. **Representación genérica del conjunto esperado:** cómo se declara en dominios sin esquema.
7. **Ventana de compatibilidad:** cuántas versiones se aceptan en modo legacy.
8. **Umbral de duplicado:** equivalencia exacta o tolerancia semántica.
9. **Métrica de re-trabajo:** definición de "aceptable" por tipo de artefacto.
10. **Modelo de razonamiento:** recomendación por rol sin imponer variante.
11. **Política de bump:** explícita por ticket, por ticket de release o automática al tocar el artefacto versionado.
12. **Broker de probe:** solo comandos declarados o sandbox read-only con allowlist de binarios.
13. **Autoridad del bump:** agente, humano o CLI; cómo se registra el actor y la autorización; atomicidad solo cuando ejecuta el CLI.

---

## 11. Riesgos y mitigaciones

| Riesgo | Mitigación |
|---|---|
| Sobrerrestringir checks y generar falsos positivos | Contención por defecto; igualdad opt-in; waiver humano |
| Fatiga de waivers | Medir tasa; si sube, revisar el contrato, no relajar el gate |
| Probe costoso o inestable | Solo read-only; presupuesto; reutilización por huella |
| Reviewer sin capacidad real | Empezar con diff y ledger; ejecución opt-in |
| Migración rompe proyectos | Fases con opt-in, advertencias y rollback |
| Duplicados semánticos no detectados | Empezar por equivalencia estructural; evolución medida |
| Exceso de artefactos nuevos | Reutilizar estado/artefactos existentes; sidecars solo si el contrato lo exige |
| Codificación corrupta en entradas | Auditoría y marcado; no propagar |

---

## 12. Definición de terminado

El diseño se considera implementado cuando, en un proyecto de fixtures de cualquier stack:

1. Un rol de verificación puede ejecutar lo que su prompt promete.
2. Un check defectuoso se detecta antes de implementar.
3. Un campo externo no rompe un check de contención.
4. Un duplicado no se acepta con prosa.
5. Una review de producto no se invalida por un cambio de check.
6. Un install no produce un `not_run` eterno.
7. Un objetivo de versión inválido falla antes del merge.
8. Un cambio de arquitectura no deja specs obsoletos en silencio.
9. Un gate re-ejecutado no reescribe estado ni handoff.
10. Un artefacto generado se lee por partes y no tiene mojibake.
11. Una dependencia no declarada no sorprende en Gate 1.
12. El coste de re-trabajo se explica por causa y artefacto.

Ese es el diseño raíz. La implementación queda fuera de este documento.
