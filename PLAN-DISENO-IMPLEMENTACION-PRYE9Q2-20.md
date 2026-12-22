# Plan de diseño e implementación — hallazgos PRYE9Q2-20

**Objeto:** reporte postmortem PRYE9Q2-20 (DisplayId) contrastado contra el CLI `harness-sdd-cli` 1.55.1 + sección `Unreleased` del `CHANGELOG`, el proyecto `mm-crm-v1` (`progress/PRYE9Q2-20/`), sus logs de gate y la colección Chroma real.

**Regla de admisibilidad:** un hallazgo es válido si produjo impacto real en el proyecto (reintento, pérdida de corrida, bloqueo, contexto ausente, retrabajo), independientemente de si la causa es una política del CLI, un prompt, un contrato o un dato del proyecto. La corrección se asigna a la capa que puede evitar que vuelva a ocurrir.

**Regla de agnosticismo:** el diseño no nombra plataforma, lenguaje, base de datos, tracker ni dominio. Los casos concretos (Twenty, TypeScript, PostgreSQL, Jira, `TWENTY_AUTH_TOKEN`, `psql`, Docker) quedan solo como evidencia de instancia.

**Alcance:** todo el reporte validado, más el defecto de nivel 3/legacy de Graphify detectado durante la validación. No incluye cambios de producto del ticket ni propuestas ya descartadas.

---

## 1. Resumen ejecutivo

El costo del ticket no estuvo en la escritura de código (1 min 56 s), sino en cuatro fallas de instrumento:

1. **Ejecución y reuso:** un check mal ubicado (cleanup entre action y verify) produjo falsos rojos; el gate re-ejecuta toda la matriz en la etapa QA en cada invocación; el cierre no es atómico y un crash después de los tests pierde la corrida; un `ReferenceError` de scope tumbó Gate 2.
2. **Entorno y QA:** discovery podía omitir `environment` sin que el validador lo exigiera; faltó validación de credenciales/infra antes de la matriz; QA no tuvo instrumento para probar columnas/DDL antes de Gate 1; la matriz admitió aserciones agregadas y checks destructivos sin verificación por registro; el reviewer no tiene verificación ejecutable.
3. **Estado, documentos y core:** los findings `object: docs` reabren `doc_impact` en cada pasada y obligan a editar `review.json`; `blocks_progress` no bloquea; `--manual-done` no persiste en reruns de merge; la promoción al core no se pregunta ni se registra como parte del cierre.
4. **Graphify:** el umbral `min_similarity=0.15` es incompatible con los scores reales (`~0.005`), descarta en silencio nivel 2 y los hits del core, y deja pasar solo vecinos de grafo sin score; `queryLevel3` antepone una consulta `status: active` que duplica embeddings, muere por timeout de 5 s sin intentar fallback y, cuando existe algún activo, oculta los 135 chunks legacy sin `status`; no hay reparación de metadata legacy.

La mayoría de los hallazgos se corrigen con cuatro invariantes:

- **Una sola ejecución por gate** (QA ejecuta, Gate 2 consume) y **reuso por hash de cualquier verde**, no por `gate_run_id`.
- **Cierre idempotente y recuperable**: evidencia y sellos ordenados, TCs después del sello o pendientes, errores de sello no se tragan, y cualquier verde previo se reutiliza tras un crash.
- **Contrato de entorno y QA ejecutable**: discovery declara `environment`, el CLI lo valida antes de implementar, y QA dispone de probes read-only para validar el instrumento.
- **Migración antes que fallback**: Graphify repara la metadata legacy en Chroma desde el disco; el fallback de consulta queda solo como defensa transitoria.

---

## 2. Estado de validación del reporte

| ID | Fallo / impacto real | Veredicto final | Bloque |
|---|---|---|---|
| **F-01** | Cleanup de test se ejecuta tras el action (borra el fixture) y otra vez al final; falsos rojos y ~30 min de reintentos | Confirmado y reproducido | B1 |
| **F-02** | Evidencia y TCs se escriben antes del sello; `.catch(() => {})` traga el error de `recordGateApproval`; crash deja gate verde sin aprobación | Confirmado | B2 |
| **F-03** | La etapa QA ejecuta toda la matriz en cada invocación; `--resume` solo alimenta Gate 2, que ya tenía 0 checks porque QA acababa de correrlos | Confirmado como defecto de diseño del CLI | B1 |
| **F-04** | Un 401 en run6 pierde la corrida | Fallo real; redacción corregida: el código clasifica `auth_failed`/`environmentBlocked`/`INFRA_BLOCKED`, pero no previene el 401 ni preserva la corrida | B1/B3 |
| **F-05** | Token resuelto dentro de cada check; falta preflight de credencial/infra; corrida perdida | Confirmado como fallo de contrato de entorno. El valor concreto (`TWENTY_AUTH_TOKEN`, `~/.twenty`) es del proyecto; el CLI debe exigir declararlo y validarlo | B3 |
| **F-06** | La arquitectura y los specs se generan con `open_questions` de impacto `blocks_progress` sin esperar respuesta | Confirmado | B5 |
| **F-07** | Findings `object: docs` reabren `doc_impact` en cada pasada; solo se cerró reclasificando `review.json`; estado `doc_review` incoherente | Confirmado | B4 |
| **F-08** | Check destructivo que solo aserta agregados (`count(*)`); falso positivo por escritura ajena; no detecta reescritura valor→valor | Confirmado como fallo de instrumento + gap de contrato | B3 |
| **F-12** | `--manual-done` se re-pide en reruns de merge; flag compartida con `approve tests`, aceptada y ignorada | Parcial. No es “Gate 2 + merge”: es rerun de merge sin persistencia + flag mal scopeada | B8 |
| **F-13** | `ReferenceError: loopResult is not defined` en `approve.js:1994` (run13); hotfix aplicado 07:10:38Z, después del crash (07:08:09Z), sin test ni changelog | Confirmado en la corrida; el árbol actual tiene hotfix no versionado. Distinto de F-02 | B2 |
| **F-14** | Graphify: `min_similarity=0.15` vs scores `~0.005`; nivel 2 recuperado y descartado en silencio; solo sobrevive un vecino de grafo con `score:null`; `levels[2]="ok"` sin diagnóstico; `graphify-query` manual no cachea | Confirmado como defecto del CLI | B6 |
| **F-14b** | Nivel 3: `queryLevel3` consulta primero `status=active` (duplica embeddings, timeout 5 s, error terminal sin fallback); con activos presentes oculta 135 chunks legacy sin `status`; `isActiveCoreItem` y `queryLevel3` tienen reglas opuestas sobre status ausente | Nuevo, confirmado | B6 |
| **A-01** | El programador ejecutó checks crudos (`node checks/...`) en lugar del broker; el wrapper lo permite (`bash "*": ask`, solo deniega Playwright/git) y el prompt se contradice (“running tests” vs broker) | Confirmado como fallo de flujo/guardrail | B7 |
| **A-02** | Matriz de 24 checks para 4 flags + 4 wrappers; 34 min de matriz | Parcial: existe regla por artefacto (máx. 3 tests); falta presupuesto por tamaño de cambio/checks | B3 |
| **A-03** | Prerrequisitos de infraestructura (URL interna, sesión de usuario) aparecieron en implementación | Confirmado como fallo de detección temprana; `environment` era obligatorio en el prompt y no se exigió | B3 |
| **A-04** | Checks con columnas inexistentes y semántica equivocada; 3 `check_defect` y 2 rondas de corrección | Confirmado como fallo de instrumento; QA no tuvo/probó probes de esquema | B3 |
| **A-05** | Reviewer sin comandos (`shell: permission.rejected`); veredicto basado en lectura y evidencia declarada | Parcial: tiene allowlist read-only (`git diff/status`, `qa-validate --status`, graphify), pero no `tsc`/matriz/consultas; falta broker de verificación | B7 |
| **A-06** | Discovery deja `blocks_progress` y el flujo sigue | Duplica F-06 | B5 |
| **Core** | `core_review` con 4 candidatos, `status: complete`, 2 `confirmed/action:new`, 2 `no_aplica`; la promoción no se preguntó ni se registró; los 2 `new` se promovieron después (08:37Z), fuera del flujo | Hecho válido para la sesión; el gap es que el cierre no exige ni registra la decisión de promoción | B4 |

**Correcciones al reporte original que el plan asume:**

- F-03 no es “política aceptable”: obliga a pagar N matrices y se corrige.
- F-04 no se cierra diciendo “está bien clasificado”: se corrige el preflight y la no pérdida de la corrida.
- F-05 no se atribuye solo al proyecto: el CLI debe exigir y validar la declaración de entorno/credenciales.
- F-12 no es “Gate 2 + merge”: es persistencia de la decisión en reruns de merge y alcance de la flag.
- F-13 no está “ya resuelto”: el hotfix es posterior al crash, sin test ni versión.
- F-14 incluye el error de timeout del nivel 3, la regresión de la consulta `active` y la reparación del legacy.
- Core: la promoción de las 08:37Z es posterior a la sesión y al reporte; la sesión nunca preguntó por la promoción. El plan no asume que la receta se haya ejecutado.

---

## 3. Decisiones de diseño transversales

| # | Decisión | Consecuencia |
|---|---|---|
| D1 | **Un fallo es un fallo por su impacto.** La capa dueña se define por dónde se puede prevenir, no para eximir a otra. | Todo hallazgo tiene acción en el CLI, el prompt/contrato o la migración del proyecto. |
| D2 | **La evidencia se reutiliza por hashes, no por identidad de corrida.** `gate_run_id` es identidad de observabilidad/agrupación. | Un check verde con input/código/entorno/matriz sin cambios no se vuelve a ejecutar en la próxima invocación, aunque haya cambiado el `gate_run_id`. |
| D3 | **Una sola ejecución por gate.** La etapa QA ejecuta lo que falta; Gate 2 consume esas ejecuciones por identidad de test/check y no re-ejecuta nada dentro del mismo gate. | Si QA ejecutó un check, Gate 2 ejecuta 0 para ese check. Si QA lo reutilizó del ledger, Gate 2 también lo deriva; no se ejecuta dos veces. |
| D4 | **Cualquier verde se persiste y se reutiliza.** No se espera a tener los 16 verdes ni a que el proceso termine. | Un crash en cualquier punto deja reutilizables los verdes ya obtenidos; la corrida siguiente ejecuta solo lo faltante/fallido/cambiado. |
| D5 | **Cierre idempotente y recuperable.** Evidencia primero; TCs después del sello o en estado pendiente; el sello no traga errores; un rerun completa lo faltante. | Un crash después de N verdes no pierde N ejecuciones ni deja TCs Done sin aprobación. |
| D6 | **Migración antes que fallback.** Los datos legacy se reparan desde la fuente de verdad; el fallback es defensa transitoria. | Graphify repara `status`/metadata en Chroma y reindexa colecciones de proyecto legacy. |
| D7 | **Validar entorno sin exponer secretos.** Se reporta presencia/expiración/permiso/funcionalidad, nunca el valor. | Probes read-only, redacción de salida, sin `setx`/impresión de tokens. |
| D8 | **Instrumentos para agentes.** Si un agente debe validar algo, el CLI le da un broker/comando permitido y evidencia registrada; no depende de que ejecute shell libre. | QA y reviewer reciben brokers read-only; discovery recibe diagnóstico Graphify. |
| D9 | **Las decisiones humanas se exigen y se registran.** Un checkpoint no puede quedar solo en el texto de una receta. | Promoción al core, matriz, merge y confirmaciones manuales tienen estado y se omiten en reruns ya decididos. |
| D10 | **Agnosticismo.** Los contratos hablan de servicios, credenciales, probes, evidencia y gates; el proyecto declara los nombres y comandos. | No se hardcodean Twenty, TypeScript, PostgreSQL, Jira, Docker ni tokens concretos. |

---

## 4. Diseño funcional por bloque

### B1. Ejecución, limpieza y reuso (F-01, F-03, F-04, F-13)

#### B1.1 Contrato de efectos y cleanup (F-01)

**Problema:** `testCheckEntries` asigna `test.cleanup` al entry action; `runCommand` lo ejecuta después del action y `runOne` lo vuelve a ejecutar al final. El verify corre entre medio y encuentra el fixture borrado.

**Comportamiento objetivo:**
- El `cleanup` de nivel test pertenece al test, no al action; se ejecuta **una sola vez** al finalizar el test, haya pasado o no, y una vez por test.
- El `cleanup` de un entry pertenece solo a ese entry (`entry.cleanup`); se ejecuta después de ese entry y antes del siguiente.
- Un check `kind: verify` es read-only por contrato: no hereda `mutates`, `requires_clean` ni `cleanup` del test.
- Si el test declara `mutates: true` o `requires_clean: true`, el contrato se aplica al test; el cleanup de test sigue corriendo una vez al final.
- El cleanup fallido es `check_defect`, no fallo de producto.

**Reglas de datos:**
- `testCheckEntries`: no propagar `test.cleanup` a entries action; solo `entry.cleanup` propio. `isCheckReadOnly` debe seguir considerando el cleanup de test para decidir si el test es mutante, pero no para convertirlo en cleanup de entry.
- `runOne`: ejecutar `test.cleanup` una sola vez, después de todos los entries; eliminar el cleanup heredado del action.
- Actualizar el test existente `tests/qa/matrixChecks.test.js` que hoy espera `entries[0].cleanup === test.cleanup`.

**Aceptación:**
- Test acción + verify + cleanup de test: verify pasa, cleanup corre una vez, marker ausente al final.
- Test con un solo `check` string + cleanup de test: cleanup corre una vez.
- Cleanup de entry + cleanup de test: cada uno corre una vez en su momento.
- Cleanup fallido: estado `check_defect`.

#### B1.2 Una sola ejecución por gate y reuso por hash (F-03, F-04)

**Problema:** `resolveQaReusePolicy({surface:'gate'})` fuerza `reuse:false, force:true`; la etapa QA ejecuta toda la matriz en cada `approve tests`. `--resume` solo alimenta `ledgerSkips` de Gate 2, que ya tiene 0 checks porque QA los ejecutó en la misma corrida. Run14/15 muestran el patrón: QA 16 tests, Gate 2 `[plan] 0 check(s) a ejecutar · 16 derivado(s)`, `Reuso: 5` solo en Gate 2.

**Comportamiento objetivo:**
- Un `approve tests` construye **un solo plan de ejecución** para el gate (matriz + suite + impacto + evidencia reutilizable).
- La etapa QA ejecuta solo los checks que el plan marca como “ejecutar” (no cubiertos por suite ni por evidencia reutilizable válida).
- Gate 2 consume la evidencia de la etapa QA del mismo gate por identidad de test/check, sin ejecutar de nuevo. Si QA ejecutó todos los checks de un test, Gate 2 no ejecuta ninguno de ese test.
- Entre invocaciones, el plan reutiliza **cualquier** check/test en estado passed con hashes válidos, no solo cuando están todos verdes.
- `--resume` deja de ser requisito para reutilizar: el reuso por hash es el comportamiento por defecto. Si se conserva la flag, es alias de “reusar lo reutilizable” o de forzar recálculo explícito, no una condición para ahorrar.
- `gate_run_id` se sigue escribiendo para observabilidad, pero no invalida evidencia.
- Un check que falla por credencial/entorno (`auth_failed`, `environment_blocked`) no lanza agente de producto; se detiene como `INFRA_BLOCKED`, pero **los verdes previos quedan persistidos** para reutilizarse cuando se corrija el entorno.

**Clave de reuso (agnóstica):**
```
reuse_key = hash(
  test_id + check_id + normalized_command +
  matrix/check contract (expected, kind, cleanup, mutates, requires_clean) +
  input_hash + code_hash + environment_hash +
  tool/config version
)
```
- `input_hash` y `code_hash` existentes (`qa/checkInputHash.js`, `qa/codeHash.js`) se mantienen.
- `live-*` y `mutating` sin inputs/environment hashables no se reutilizan por defecto (regla existente), salvo que declaren `inputs`/`attestation_expires_at`/`run_once` con hash verificable.
- La evidencia reutilizada conserva su `phase`, `source`, `certifiable`, `status` y `at` originales; se registra en el plan como `derived/reused` con motivo.

**Estados del plan:** `execute`, `derived_from_qa`, `reused_from_ledger`, `skipped_by_impact`, `deferred`, `failed`, `not_run`, `budget_exceeded`.

**Aceptación:**
- QA ejecuta un check y Gate 2 ejecuta 0 para ese check (test con spy/contador de ejecuciones).
- Segunda invocación con hashes iguales ejecuta 0 checks en QA y 0 en Gate 2.
- Crash después de 3 verdes: siguiente invocación reutiliza esos 3 y ejecuta solo los faltantes.
- Cambia el código de un solo test: se re-ejecuta solo ese test/check.
- `run13` con 16 verdes reutilizables no re-ejecuta los 16 en `run14`; el plan muestra los reutilizados y sus hashes.

#### B1.3 Limpieza del hotfix F-13 y regresión

**Comportamiento objetivo:**
- Mantener `let loopResult = null` en scope de función en `approveTests` (ya aplicado en `approve.js:1035`), pero formalizarlo:
  - agregar test de regresión que ejercite `approveTests` con retryLoop pasando por el camino que antes lanzaba `ReferenceError`;
  - verificar que no queden otras variables declaradas en bloque usadas fuera de él en el mismo flujo;
  - incluir el cambio en `CHANGELOG.md` y en la próxima versión (dejar de depender de un hotfix de working tree no versionado);
  - no usar `node --check` como evidencia de un `ReferenceError` (solo valida sintaxis); la evidencia es el test ejecutado.

**Aceptación:** el test falla si se vuelve a declarar `loopResult` dentro del bloque y pasa con el `let` de función.

---

### B2. Cierre atómico y recuperable (F-02, F-13)

**Problema actual (orden):**
- `markGate2Automated` escribe TCs en Jira (`approve.js:1910`).
- La evidencia se escribe durante la ejecución (`recordCheckResult`, ledger).
- `displayGateSuccess` / `updateCheckpoints` (`:2000-2001`).
- `recordGateApproval` (`:2007`) con `.catch(() => {})` (`:2010`).

**Comportamiento objetivo:**
- **Evidencia primero:** cada check/test persiste su resultado en el ledger en el momento en que termina (passed/failed/not_run/check_defect), con hashes y `gate_run_id`.
- **Sello después:** `recordGateApproval` es la operación de cierre; si falla, el gate no se declara exitoso y el error se propaga/registra (no `.catch(() => {})`).
- **TCs después del sello o pendientes:** los TCs automáticos no se marcan Done antes de que el sello exista. Opciones:
  - marcar TCs después de `recordGateApproval` exitoso; o
  - registrar primero una intención/estado `pending` y aplicar la transición al sellar, con reconciliación idempotente.
- **Cierre idempotente:** un rerun con evidencia verde y sello ausente/incompleto completa el sello y los TCs sin re-ejecutar los verdes. Si el sello ya existe, no repite efectos.
- **Recuperación:** si el proceso muere entre la evidencia y el sello, el siguiente `approve tests` reutiliza cualquier verde (B1.2), ejecuta solo faltantes, sella y marca TCs.
- **Observabilidad:** `state.gates.tests` y `state.json` reflejan `approved` solo cuando el sello se escribió; `doctor`/`status` detectan evidencia verde sin sello y ofrecen/completan el cierre.

**Aceptación:**
- Simular crash después de 5 verdes y antes del sello: siguiente corrida reutiliza 5, ejecuta faltantes, sella, TCs Done; no re-ejecuta los 5.
- Simular fallo de `recordGateApproval`: el comando falla visiblemente; el estado no dice aprobado; no se marcan TCs Done; el rerun puede completar.
- Un gate ya sellado no vuelve a marcar TCs ni a lanzar checks.
- Test verifica el orden llamadas (evidencia → sello → TCs) con dobles de prueba.

---

### B3. Entorno, credenciales, infraestructura y QA ejecutable (F-04, F-05, F-08, A-02, A-03, A-04)

#### B3.1 Contrato de entorno en discovery y arquitectura

**Hecho:** el prompt de discovery exige `environment` cuando el ticket necesita servicios, credenciales, fixtures o permisos; el schema lo admite; pero `discovery.json` del proyecto no tiene la clave y `REQUIRED_DISCOVERY_MACHINE_KEYS` no la exige. La URL interna y la sesión de usuario aparecieron en implementación.

**Comportamiento objetivo:**
- `discovery.json.environment` es obligatorio cuando el ticket declara o implica:
  - servicios/APIs externos o internos;
  - credenciales/tokens;
  - permisos de usuario/sesión;
  - fixtures/seed;
  - recursos mutables/exclusivos (DB, puertos, colas).
- Validación en `discovery/validator.js`: si el ticket/`fields`/`functions`/`behavior` menciona integración, servicio, credencial, API, DB, hook, migración o el discovery declara `new_integrations_detected`, `environment` debe existir y tener al menos la sección correspondiente. Si no aplica, debe declararse explícitamente `environment: { services: [], credentials: [], permissions: [], fixtures: [], resources: [] }` o `environment: { not_applicable: true, reason }`.
- Cada `services[]`: `name`, `required`, `healthcheck` (comando read-only), `already_running`/detección de estado saludable, `start_command` opcional declarado por el proyecto.
- Cada `credentials[]`: `name`, `required`, `how_provided`, `token_env`/nombre de variable, `probe` read-only opcional, `permissions` requeridos.
- Cada `permissions[]`: descripción de permiso/sesión/rol.
- `resources[]`: nombre, mutable, exclusivo, operación segura.
- **Arquitectura** debe leer y ampliar `environment` si el diseño agrega dependencias; no puede asumir variables inyectadas sin declararlas.
- **Prohibido** escribir valores de secretos en cualquier artefacto; solo nombres y requisitos.

**Cross-check en Gate 1 / Gate 1.5:**
- Toda prueba/check `live-*`, `mutating` o dependiente de esquema/API debe referenciar una entrada de `environment` o declarar `not_run` con motivo.
- `qa.environment`/config del proyecto se contrasta con `discovery.environment`: si el proyecto declara `token_env` distinto del nombre que discovery/checks usan, warning/bloqueo con la lista de nombres esperados.
- **Preflight read-only** ejecutado por el CLI/broker antes de implementar (o antes de Gate 2 si depende del código implementado):
  - `healthcheck` de servicios;
  - estado de credenciales (presente/ausente/expirada/no autorizada/sin permiso) para **todos** los nombres declarados, no solo el default `HARNESS_API_TOKEN`;
  - permisos/sesión;
  - salida redactada (nunca el valor del secreto).
- Si falta un requisito: se abre `blocks_progress`/checkpoint humano con el comando/dato exacto; si no hay respuesta, el flujo se detiene antes de implementar; no se adivina.
- **Idempotencia de infraestructura:** si un servicio ya está activo/saludable, el preflight lo marca `reused/healthy` y no ejecuta `up`/restart/instalación. Si hay que levantarlo, registrar `started` y verificar; no reiniciar lo que ya funciona.
- Los agentes (discovery, arquitecto, QA, programador) reciben el `environment` como contrato de entrada; sus prompts lo referencian.
- A-02 (dimensionamiento de matriz): agregar presupuesto configurable `qa.matrix_budget`:
  - mantener máximo de tests automatizados por artefacto (`MAX_AUTOMATED_PER_ARTIFACT = 3`);
  - agregar aviso/uso por checks por test/artefacto y por tamaño del cambio (artefactos tocados/requisitos);
  - `approve docs` muestra “uso de presupuesto” y advierte al superar el umbral; el prompt de QA exige consolidar asserts en `checks[]` en vez de multiplicar tests/checks.
  - No bloquear por defecto sin configuración; permitir waiver/justificación registrada.

**Aceptación:**
- Discovery sin `environment` en ticket que toca servicio/credencial falla validación con mensaje accionable.
- Discovery con `environment` completo pasa y el preflight reporta cada servicio/credencial con estado, sin imprimir valores.
- Servicio ya sano no se reinicia; queda `reused` en evidencia.
- Matriz con `live-*` sin dependencia declarada falla Gate 1/1.5.
- Test de `qa.matrix_budget`: matriz sobredimensionada dispara warning y muestra uso.

#### B3.2 Instrumentos QA: probes, esquema y aserciones (F-08, A-04)

**Hecho:** QA creó la matriz antes de implementar sin poder probar columnas/DDL; 3 checks defectuosos y 2 rondas de corrección; un check destructivo solo asertaba agregados y dio falso positivo por una escritura ajena.

**Comportamiento objetivo:**
- La matriz declara por check:
  - `kind` (`setup|action|verify`), `expected`, `cleanup` si muta, `mutates/requires_clean` si aplica;
  - `probe` (comando read-only) o `probe_plan` para checks `live-*`, mutating o dependientes de esquema/API/entorno;
  - `scope` de datos/registro cuando corresponda;
  - `fixture`/identificador único para checks destructivos.
- `qa-validate --check` sigue siendo preflight estático; `qa-validate --probe` ejecuta los probes read-only declarados y registra salida/resultado en el ledger/`qa_validation.json`, sin escribir estado de producto.
- Gate 1 (o Gate 1.5) exige y ejecuta probes de los checks que pueden probarse antes de implementar. Si un probe falla → `check_defect` de instrumento, no de producto.
- Para checks que no pueden probarse antes de implementar: se permite matriz **provisional** en Gate 1 (contrato/cobertura aprobados), y la certificación de aserciones/probes se completa **después de la implementación y antes de Gate 2**; Gate 2 bloquea si falta el probe.
- **Aserciones por registro (F-08):** un check destructivo no puede depender solo de agregados globales; el contrato exige `verify` sobre el registro/campo afectado (identificador único/fixture), y `cleanup` restaura el estado. El probe de Gate 1 valida el instrumento contra un fixture controlado. El CLI no parsea SQL/lenguaje: exige el contrato, ejecuta el probe y audita la evidencia; el prompt de QA describe la regla.
- QA mantiene el broker (`run_checks` → `harness qa-validate*`) y no ejecuta la suite directa.

**Aceptación:**
- Check con columna inexistente falla en Gate 1/1.5 como `check_defect` antes de implementación (con salida del probe).
- Check mutante sin `probe`/`probe_plan` no pasa Gate 1.
- Check destructivo que solo compara `count(*)` es rechazado por contrato/QA prompt; el check corregido con assert por registro pasa y no da falso positivo ante escritura ajena.
- Matriz provisional: Gate 1 aprueba contrato; Gate 2 bloquea hasta completar probes post-implementación.

---

### B4. Documentos, core y estado coherente (F-07, core)

#### B4.1 Resolución de findings documentales (F-07)

**Problema:** `collectDocImpact` convierte todo finding `object === 'docs'` en `doc_impact.status = 'open'` en cada pasada, sin importar si el doc ya se actualizó o el finding ya se resolvió. `consolidateDocReview` calcula `status` solo sobre `validated` de la pasada y preserva impacts viejos en `review.impacts` (el `state.json` actual dice `complete` y conserva un `reviewer/open`).

**Comportamiento objetivo:**
- Cada finding documental tiene identidad estable (fingerprint de path + descripción/evidence + `raised_at`) y puede estar `open|resolved`. La resolución la puede registrar:
  - el owner del doc con `doc_impact: updated`/`handoff` y evidencia/hash del doc actualizado; o
  - el reviewer al emitir un nuevo `review.json` que marque el finding como resuelto; o
  - una decisión humana registrada (`review resolve`) con evidencia.
- Un finding documental no se reabre en cada pasada si ya está resuelto y el hash del doc no volvió a cambiar. Si el doc cambia de nuevo o aparece un finding nuevo, se reabre solo el nuevo.
- `doc_review.status` se calcula de forma consistente con todos los impacts (resueltos y abiertos); no se conservan impacts `open` fosilizados cuando el estado es `complete`; alternativamente se listan como `resolved` con su evidencia.
- Queda prohibido como mecanismo de salida editar `review.json` a mano o reclasificar el finding a otro `object` para desbloquear. El CLI ofrece un comando/flag de resolución con evidencia (`harness review-resolve <ticket> <finding-id> --evidence ... --by ...` o flag equivalente de `approve`).
- El `blocking` del reviewer sigue siendo bloqueante hasta que el reviewer o el humano lo resuelvan; un finding documental ya resuelto por el owner no fuerza un re-review completo ni un ida y vuelta de fases.

**Aceptación:**
- Finding docs → owner actualiza doc con evidencia → siguiente pasada `doc_review` complete sin editar `review.json`.
- Finding docs sin resolver sigue pendiente y bloquea Gate 2.
- `review.impacts` no muestra `open` cuando `status: complete`.
- Test de resolución humana registra actor/fecha/evidencia y no permite resolver sin evidencia.

#### B4.2 Promoción al core como parte del cierre (core)

**Hecho:** al cierre de la sesión había 4 candidatos, `core_review.status: complete`; 2 `confirmed/action:new` y 2 `confirmed/action:no_aplica`. Nadie preguntó por la promoción; los 2 `new` se promovieron a las 08:37Z fuera del flujo. El cierre puede terminar con `action:new` confirmados sin decisión humana registrada.

**Comportamiento objetivo:**
- El lenado del core es explícito: nunca automático sin humano. Si `core_review` tiene candidatos `status: confirmed`, `action: new` y `artifact` `.core.md`:
  - el cierre (Gate 2/merge o el pase de cierre del pipeline) emite un **checkpoint humano obligatorio**: “¿promover estos candidatos al core?” con lista resumida;
  - la respuesta se registra en `state.json` (`core_review.promotion_decision` o `state.questions`) con actor, timestamp y candidatos;
  - si el humano acepta: se ejecuta la promoción (o se deja el comando exacto y se verifica que `core list` muestre los nodos `active`); si rechaza: se registra `no_aplica`/`rejected` con razón;
  - si no hay respuesta, el cierre no puede decir “completo” sin mostrar `pending_promotions` en `state.json`/`status`/`doctor`. Definir si bloquea “Done” o queda como deuda visible obligatoria; el plan recomienda bloquear el cierre “Done” cuando hay `action:new` confirmados sin decisión, o como mínimo un checkpoint de salida que no se pueda omitir.
- `core_review.status` es `pending|complete`; `status: confirmed` es del candidato. El CLI distingue ambos en mensajes y validaciones.
- La receta `/harness-tests` y `agentRoles.js` dejan de ser el único respaldo: la exigencia vive en el código del gate/cierre.

**Aceptación:**
- Ticket con 2 candidatos `confirmed/new` y sin decisión: el cierre pide el checkpoint (exit checkpoint) y no marca Done silenciosamente; `status` muestra `pending_promotions`.
- Aceptación humana: se ejecuta promoción y `core list --json` muestra ambos `active`; rechazo: candidatos quedan `no_aplica`/`rejected` con razón y fecha; no se vuelve a preguntar en reruns.
- Ticket sin candidatos `new`: no aparece checkpoint nuevo.

---

### B5. Preguntas bloqueantes (F-06, A-06)

**Problema:** `open_questions` con `impact: blocks_progress` no son leídas por ningún gate; `start.js` genera specs después del arquitecto aunque existan. `environment` faltante no se detectó.

**Comportamiento objetivo:**
- `impact: blocks_progress` es bloqueante de verdad:
  - `harness start` no avanza a arquitectura/specs si hay `open_questions` `blocks_progress` sin responder/consumir en discovery;
  - el arquitecto no se lanza / el diff no se aplica si hay `blocks_progress` abiertas en discovery/arch_diff;
  - Gate 1 tampoco aprueba si quedan `blocks_progress` sin resolver.
- El CLI presenta un checkpoint con la pregunta, registra la respuesta (`state.questions`/artefacto) y solo entonces continúa. Si no hay respuesta humana, se detiene; no sigue “con supuestos” ni “variantes condicionales”.
- `conditions_result` puede documentarse y resolverse en diseño/specs; `informational` no bloquea.
- A-06 se considera el mismo hallazgo (sin doble conteo).

**Aceptación:**
- Discovery con OQ `blocks_progress` → `start` se detiene con checkpoint, no genera specs.
- Respuesta consumida → `start` continúa y specs nacen sin preguntas bloqueantes.
- Pregunta `conditions_result` no bloquea.
- Test de regresión cubre OQ-3 y OQ-6 del caso real como fixture genérico.

---

### B6. Graphify: selección, nivel 2/3, diagnóstico y reparación legacy (F-14, F-14b)

#### B6.1 Selección y score

**Problema:** `filterByRelevance` descarta scores finitos < `min_similarity` (default 0.15) y deja pasar scores no finitos. Los hits reales tienen score `1/(1+distance)` ~0.004–0.007 con distancias L2 ~150–230; se descartan todos los hits de nivel 2 y los seeds del core. Los vecinos de grafo (`expandGraphItems`) no tienen score y son los únicos que sobreviven. `scores.js` tiene calibración sin llamadas y con clamp 0.10–0.30, incompatible con la escala real.

**Comportamiento objetivo:**
- No se descarta en silencio: todo ítem descartado por relevancia se registra como `filtered_out` con `level`, `id`, `score`, `reason` (o se difiere si corresponde).
- Un ítem sin score no evade el filtro:
  - los vecinos de grafo heredan un score de la semilla (o una fracción configurable) y llevan `provenance: "graph"`, `seed_id`, `seed_score`;
  - si la semilla quedó fuera del umbral, su vecino no entra como único contexto;
  - un ítem sin distancia se trata como `score: null` y se incluye solo por la regla explícita de provenance, no por accidente.
- Umbral calibrado a la métrica:
  - usar similitud coseno normalizada o calibrar `min_similarity` por colección/métrica/distribución real;
  - conectar `scores.js` al flujo (`appendScore`/`calibrateFromFile`) o reemplazarlo por una normalización por rango; el clamp actual 0.10–0.30 no sirve para scores ~0.005;
  - configurable en `graphify.context.min_similarity`; el default debe ser seguro para la métrica real.
- `getQueryDepth` incluye **siempre** nivel 2 (proyecto); 3/4 son opcionales según disponibilidad (no excluir proyecto por tipo Feature/Epic/Spike).
- `graphify_context.status.json` y `graphify-query --json` exponen:
  - por nivel: `retrieved`, `filtered_out` (con motivo/score), `included`, `deferred`;
  - provenance/seed de cada incluido;
  - `attempts`/errores de cada intento (no solo el último);
  - `levels` coherente con lo que realmente se incluyó (no `ok` si aportó 0 ítems al consumo).
- `levels[2]="ok"` no puede convivir con 0 ítems de nivel 2 incluidos sin explicar el descarte.

**Aceptación:**
- Query real del proyecto: los 10 ítems de nivel 2 aparecen como `filtered_out` o `included` según umbral calibrado, con sus scores; nunca desaparecen en silencio.
- Con `min_similarity` calibrado, el contexto incluye ítems de nivel 2 y de nivel 3; el único ítem no puede ser un vecino de grafo sin score.
- `getQueryDepth('Feature')` incluye 2.
- `status.json` muestra `included` con `level`, `score`, `provenance`; un nivel con 0 incluidos no figura como `ok` sin `filtered_out`.

#### B6.2 Query de nivel 3, timeout y metadata activa

**Problema:**
- `embedText` usa `AbortController` con 5 s fijo (`client.js:12-13`).
- `queryCollection` embebe el query en cada llamada; nivel 2 repite 5 veces el mismo embedding y nivel 3 lo repite 2 veces (consulta `active` + fallback).
- `queryLevel3` si la consulta `active` da error hace `return formatResults(active, 3)` (lanza) y no intenta el fallback.
- `harness_core` tiene 135 chunks legacy sin `status`; los 2 nuevos promovidos tienen `status: active`. Con `hasActive=true`, `queryLevel3` devuelve solo los activos y nunca consulta los legacy. Antes de la promoción, la consulta `active` daba vacío, pagaba embedding y luego hacía fallback.
- `isActiveCoreItem` trata status ausente como activo; `queryLevel3` lo trata como no activo. Reglas opuestas.

**Comportamiento objetivo:**
- **Un solo embedding por construcción de contexto:** calcular el embedding del query una vez y reutilizarlo en todas las consultas de niveles/categorías.
- **Timeout configurable y reintento del embedding:** `graphify.embedding_timeout_ms` (default razonable, p. ej. 30 s) y reintento con backoff solo para timeout/abort/conexión; distinguir `timeout` de `empty` en el resultado.
- **`queryLevel3`:**
  - si la consulta `active` falla, **no** matar el nivel: hacer fallback a la consulta sin filtro;
  - mejor aún, evitar la consulta `active` con embedding separado: consultar una vez sin filtro y filtrar por metadata del lado del cliente, o verificar existencia de activos con `col.get({ where: { status: 'active' }, limit: 1, include: ['metadatas'] })` sin embedding;
  - no asumir que todo chunk tiene `status`: los legacy sin status se consideran legacy activos hasta la reparación (consistente con `isActiveCoreItem`);
  - si hay activos y legacy sin status, devolver ambos (activos + legacy hasta migrar) o exigir migración antes de consultar; nunca ocultar los legacy silenciosamente.
- **Diagnóstico:** error/timeout de nivel 3 no puede quedar solo en un status sobrescrito; registrar intento/error en `status.json` (o `attempts` con errores) y exponerlo en `graphify-query --json` y `doctor`.

**Aceptación:**
- Test simulado: `active` query aborta → `queryLevel3` usa consulta sin filtro y devuelve resultados; no marca nivel 3 en error.
- Test: core con 135 chunks sin status + 2 chunks active → la consulta devuelve legacy activos y activos (o exige migración), no solo los 2 nuevos.
- Test: embedding se llama una vez por contexto (spy).
- Test: timeout configurable mayor permite completar el embedding lento; el error distingue timeout de vacío.
- `isActiveCoreItem` y `queryLevel3` comparten la misma regla sobre status ausente.

#### B6.3 Reparación de legacy (migración, no fallback)

**Hecho medido:** `harness_core` 149 chunks: 135 sin `status`, 14 con `status: active` (2 artefactos promovidos 08:37Z). IDs legacy: `person-tipo-contacto.field_v1` (sin `base_id`/`chunk`) y `*-core#N`/`*-artifact#N` (con `base_id`, sin status). Disco `~/.harness_core/**/meta.json` es la fuente de verdad (`status`, `name`, `category`, `version`, `applies_to`, `source`, `source_version`, `ticket_origin`). Proyectos pueden tener colecciones `project_<id>` legacy sin `__genN` o chunks sin `category`.

**Mecanismo:**

1. **Migración registrada** `graphify-legacy-metadata` en `src/migrations/registry.js` (contrato `detect/plan/apply/verify/reversible`).
   - `detect(cwd)`: consulta Chroma `harness_core` y colecciones de proyecto del proyecto (si Graphify está configurado). Devuelve `true` si:
     - `harness_core` tiene chunks sin `status` o con `status` inválido; o
     - hay chunks cuyo `(name, version, category)` no coincide con el disco o hay huérfanos; o
     - hay chunks legacy sin `base_id`/`chunk`; o
     - hay colección de proyecto legacy (`project_<id>`) o chunks sin `category`/`base_id`/generación.
     - Si no hay Graphify/Chroma o el proyecto no lo usa: `false` (no-op).
   - `plan(cwd)`: conteos por categoría/estado, acciones (`backfill_metadata`, `mark_orphan`, `reindex_core`, `reindex_project`), warnings, y lista de huérfanos. `--dry-run`/`--check` no toca nada.
   - `apply(cwd)`:
     - **Core fast-path (sin re-embeder):** construir índice desde `listCoreArtifacts()` + `meta.json` por `(category, name, version)`; para cada chunk, actualizar metadata con `col.update({ ids, metadatas })` en lotes, agregando `status` y campos faltantes (`name`, `category`, `version`, `applies_to`, `source`, `source_version`, `ticket_origin`). Inferir `base_id` para ids legacy `name_version` y `chunk`/`kind` cuando aplique. Preservar metadata existente que no se pise.
     - **Huérfanos:** marcar `status: 'orphan'` (o `retired` con `retired_reason: 'not_found_on_disk'`), listarlos; `--prune` opcional los borra. Nunca dejar sin status.
     - **Core reindex completo:** si la normalización de ids no es posible o hay demasiados huérfanos, ejecutar `indexCore`/`graphify-index --level 3 --reindex` desde disco (staging → verificación → activación) que reescribe metadata completa y usa ids `base_id#chunk`; preservar el índice anterior hasta verificar.
     - **Proyecto:** si los chunks tienen `file`, completar `category` con `categoryForFile` y `base_id`/`name`; si falta o el nombre de colección es legacy, crear nueva generación con `indexProject(2, { reindex: true })` (staging → verifyGeneration → activateGeneration) y dejar la legacy inactiva; no reutilizar la colección legacy.
     - Registrar resultado en `.harness/migrations.json` y `.harness/graphify-index.json` (`metadata_schema_version` / `legacy_repaired_at`).
   - `verify(cwd)`:
     - `harness_core`: 0 chunks sin `status`/status inválido; distribución de status coincide con disco; 0 huérfanos sin marcar;
     - `queryLevel3` sobre una consulta de prueba devuelve activos legacy;
     - proyecto: colección activa con `category`/`base_id` o generación nueva activa; `queryLevel2` no depende del fallback sin categoría;
     - si verifica, `markAppliedMigration`.
   - `reversible`: guardar snapshot de metadata original por si se necesita rollback (o `reindex` desde disco es siempre reconstruible; documentar).

2. **Integración operativa:**
   - `harness migrate --check` lista `graphify-legacy-metadata` pendiente; `harness migrate --apply --only graphify-legacy-metadata` la aplica.
   - `harness doctor` reporta `legacy_graphify_metadata` con conteos y `harness doctor --fix` ejecuta la migración (y reindexa proyectos legacy).
   - `harness graphify-index --check` agrega `legacy_metadata_chunks`, `legacy_orphans`, `legacy_project_collections` y falla (exit 1) si hay pendientes; `graphify-index --level 3 --repair-metadata` ejecuta el fast-path; `--reindex` el camino completo.
   - **Guard en `promote` / `indexCore`:** antes de agregar un artefacto con `status: active`, verificar que no haya chunks legacy sin `status`; si hay, reparar desde disco o abortar con el comando exacto. Sin este guard, promover un activo nuevo vuelve a tapar los legacy.
   - **Inicio de `start`/`graphify_context`:** si detecta legacy sin reparar, auto-reparar best-effort con aviso o detener con instrucción; no continuar con el contexto tapado. El fallback de `queryLevel3` sigue como defensa, pero no se considera solución.
   - `harness setup --apply`/`doctor` en proyectos existentes deben ofrecer la migración al actualizar el CLI; `version` de metadata en `generations.js` dispara `needs_reindex`/reparación si falta.
   - Tests de migración:
     - fixture con colección core legacy (sin status, ids `name_version`) + promoción de un activo → migración → `verify` ok; `queryLevel3` devuelve legacy activos + nuevos;
     - huérfano en Chroma sin disco → queda `orphan` listado, no activo;
     - proyecto legacy sin `category`/sin `__genN` → reindex a generación nueva y `queryLevel2` con categoría;
     - idempotencia: aplicar dos veces no cambia nada la segunda;
     - `promote` con legacy pendiente se bloquea o repara antes de agregar `active`;
     - fallo de `active` query no rompe nivel 3 (aunque ya esté reparado, defensa).

#### B6.4 `graphify-query` manual y diagnóstico automático

**Problema:** `graphify-query` es read-only y no escribe `graphify_context.md`/`status.json`; discovery depende de que el humano/agente lo ejecute; `start` continúa en DEGRADED sin herramientas de diagnóstico.

**Comportamiento objetivo:**
- El contexto del ticket se genera/refresca automáticamente en `start`/`resume`/`approve` cuando el ticket está activo; el humano no tiene que ejecutar `graphify-query`.
- `graphify-query` ejecutado en un ticket activo **persiste/mergea** su resultado en el cache/status del ticket (o refresca el contexto completo), salvo `--no-save` explícito; nunca queda como resultado huérfano.
- Si el contexto automático queda `degraded/empty/unavailable`:
  - reintentar según política (timeouts/abortos);
  - si sigue degradado, detener/checkpoint con diagnóstico (o `HARNESS_GRAPHIFY_BEST_EFFORT=1` explícito);
  - no iniciar discovery en silencio con contexto degradado.
- Diagnóstico disponible para discovery y operador (`graphify-query --json`, `doctor`, `status.json`): salud de Chroma/Ollama/modelo/colección, niveles consultados, retrieved/filtered/included/deferred, scores, errores por intento, threshold efectivo, metadata version/legacy counts.
- `graphify-query --json` sale consistente con el estado (no `status: ready` si el único ítem es una expansión sin score).

**Aceptación:**
- `graphify-query` manual dentro de ticket actualiza `graphify_context.status.json`/`.md` y el siguiente `Read` del agente ve el resultado.
- `start` con Graphify fallando por timeout reintenta y, si sigue fallando, muestra diagnóstico y no trabaja discovery con DEGRADED silencioso (salvo best-effort explícito).
- `status.json` explica por qué un nivel no aportó ítems y cuántos se filtraron.

---

### B7. Agentes, guardrails y reviewer (A-01, A-02, A-03, A-05)

#### B7.1 A-01: programador no ejecuta checks crudos

**Problema:** el wrapper del programador permite `bash: "*": ask`, solo deniega Playwright/git; el prompt dice “running tests” y también “usá el broker”. El agente ejecutó `node progress/.../checks/...` directamente.

**Comportamiento objetivo:**
- Prompt del programador: eliminar la frase que permite “running tests” genérico; permitir solo el broker `harness qa-validate --affected|--test` (y comandos de fix/DB necesarios declarados por el proyecto).
- Guardrail de wrapper: derivar de la matriz/proyecto los comandos de checks (patrón `rawCheckDenyPatterns` análogo a `rawTestDenyPatterns`) y denegarlos en programador/implementer; mantener `harness qa-validate*` allow.
- Leader: regla explícita “nunca pidas al programador ejecutar checks crudos; Gate 2/broker es el único ejecutor”. El texto de delegación del CLI (`approve.js:836-837`) se mantiene.
- Si un agente ejecuta un check crudo igual (p. ej. por override), `timeline`/telemetría o `doctor` lo reportan; el contrato de rol queda en el wrapper, no solo en prosa.
- Aplicar también a `implementer` si comparte flujo.

**Aceptación:**
- Wrapper generado del programador deniega `node progress/*/checks/*`/comandos de matriz y permite `harness qa-validate --affected`.
- Test de prompts: no aparece “running tests” como permiso genérico; aparece broker.
- Test de guardrails: `rawCheckDenyPatterns` genera deny y no rompe comandos permitidos.

#### B7.2 A-05: broker de verificación read-only para reviewer

**Problema:** el reviewer tiene allowlist (`git diff/status`, `qa-validate --status`, graphify), pero no puede ejecutar typecheck/quality ni la matriz/consultas; en el proyecto reportó `shell: permission.rejected`; su revisión se apoya en lectura y evidencia declarada.

**Comportamiento objetivo:**
- Mantener el reviewer read-only y sin escritura de código.
- Agregar un **broker de verificación** (`harness qa-validate --verify <id>` o comando equivalente) que ejecute solo comandos read-only declarados por el proyecto en `qa.verification_commands` (allowlist: `git diff/status`, typecheck/lint sin escritura, consultas read-only declaradas), con timeout, salida redactada y registro de evidencia en `review_input.json`/ledger.
- Extender capability `verify_review` con ese broker; el wrapper lo permite (`harness qa-validate --verify*`).
- El prompt del reviewer explica qué puede acreditar: verificación read-only disponible, limitaciones explícitas (por ejemplo, sin acceso a código de plataforma), y que Gate 2 sigue siendo el ejecutor autoritativo de la matriz.
- Si un comando no está en la allowlist o falla por permiso de plataforma, se registra como limitación, no como finding de producto; `review.json` sigue aceptando `limitations`.
- No se permite shell libre ni escritura.

**Aceptación:**
- Reviewer ejecuta `qa-validate --verify typecheck` (ejemplo de comando declarado read-only) y obtiene evidencia registrada sin editar archivos.
- Comando no declarado se rechaza con mensaje que indica la allowlist; no hay bypass por bash.
- `review.json` con limitación de plataforma no se convierte en finding blocking automático.

#### B7.3 A-03 / A-04 / A-02 / A-06 en prompts

- Discovery/arquitecto/QA/programador/reviewer/leader reciben en sus prompts las reglas de:
  - `environment` obligatorio y cómo declarar servicios/credenciales/permisos/fixtures/recursos;
  - probes read-only y matriz provisional vs certificada;
  - no ejecutar checks crudos (programador);
  - presupuesto de matriz (QA);
  - `blocks_progress` (todos: no avanzar);
  - core review/promoción (leader/humano).
- `project.prompt_overrides` se respeta; `regenerate-agents` regenera y `doctor --check` detecta drift. Las reglas base nuevas no pueden ser tapadas por overrides; los overrides son aditivos.

---

### B8. Merge y confirmaciones manuales (F-12)

**Problema:** `--manual-done` es opción compartida de `approve` (`bin/harness.js:188`), se acepta en `approve tests` y se ignora; solo se consume en merge (`approve.js:2434-2449`); no se persiste. Run1 de merge pidió `manualDone`; run2 requirió reenviar `--manual-done` para llegar a `confirmMerge`.

**Comportamiento objetivo:**
- `--manual-done` se limita a `approve merge` (en `approve tests`/docs: error o warning explícito, no aceptación silenciosa).
- Las decisiones `manualDone` y `confirmMerge` se persisten en `merge_state.json`/`state.json` con actor, timestamp y `gate_run_id`.
- Un rerun de `approve merge` omite los checkpoints ya confirmados y solo pide los faltantes; `--resume-closure` reutiliza todas las decisiones registradas.
- Si cambia el estado de los tests manuales/TCs entre corridas (nuevo manual pendiente), la confirmación anterior no aplica; se invalida por hash/estado de TCs.
- `run.js` sigue pasando las flags solo a merge; el prompt de sesión no las sugiere para tests.
- La respuesta humana se registra; no se infiere por `--yes` (el merge nunca se autoaprueba).

**Aceptación:**
- Merge run1 pide manualDone → se confirma; run2 (mismo estado) no vuelve a pedir manualDone, solo confirmMerge; run3 no pide nada si ya está confirmado.
- `approve tests --manual-done` no se acepta silenciosamente.
- Cambio en TCs manuales invalida la confirmación previa.

---

## 5. Contratos y datos a extender

| Archivo/estructura | Cambio |
|---|---|
| `qa/matrixChecks.js` | cleanup de test no se propaga al action; `testCheckEntries`, `isCheckReadOnly`, `runOne`; documentar contrato de efectos. |
| `qa/reusePolicy.js` | eliminar `gate-fresh-evidence` como forzado; reuso por hash para `gate` y `qa-validate`; `reuse` por defecto. |
| `qa/executionPlan.js`, `qa/executionLedger.js`, `qa/qaValidation.js` | una sola ejecución por gate; `reuse_key`/motivo; persistir cualquier verde; `derived_from_qa`/`reused_from_ledger`; `gate_run_id` solo agrupación. |
| `commands/approve.js` | orden evidencia→sello→TCs; sello idempotente; error de sello no tragado; `pending_tcs`/reconciliación; QA→Gate2 sin re-ejecución; `resume` por defecto; credenciales; `manualDone`/`confirmMerge` persistidos. |
| `state/ticketState.js`, `commands/run.js`, `commands/status.js`, `commands/doctor.js` | estados de cierre, `pending_promotions`, `doc_review` resoluciones, `gates` consistente, diagnóstico. |
| `config/schema.js`, `discovery/validator.js` | `environment` obligatorio condicional; `credentials[]` múltiples; `qa.verification_commands`; `qa.matrix_budget`; `metadata_version`. |
| `qa/checkPreflight.js`, `commands/qa-validate.js` | `--probe` read-only, `--verify` brokered; exigir probes para `live-*`/mutating/dependientes de esquema; `check_defect` de instrumento. |
| `gates/docReview.js`, `commands/review.js` | finding identity/resolution; impacts resueltos; no reabrir; comando de resolución con evidencia. |
| `gates/coreReview.js`, `commands/approve.js`, `commands/core.js`, `commands/promote.js` | checkpoint de promoción obligatorio/registrado; `pending_promotions`; verificación `core list` active; guard de metadata legacy en promote. |
| `agents/capabilities.js`, `scaffold/agentRoles.js`, `scaffold/guardrails.js`, `scaffold/generator.js`, `scaffold/sessionCommands.js` | broker/probes, deny de checks crudos, reviewer broker, environment/OQ/matriz prompts, regeneración. |
| `graphify/client.js`, `taxonomy.js`, `context.js`, `budget.js`, `items.js`, `graph.js`, `handoff.js`, `scores.js`, `generations.js`, `health.js`, `indexer.js`, `promote.js`, `core.js`, `retire.js`, `commands/graphify-index.js`, `commands/graphify-query.js` | embed único, timeout configurable, `queryLevel3` robusto, filtro con provenance, siempre nivel 2, diagnóstico, cache manual/automático, migración legacy, reindex de proyecto, guard de promote. |
| `migrations/registry.js`, nueva `migrations/graphify-legacy-metadata.js`, `commands/migrate.js`, `commands/doctor.js` | migración idempotente detect/plan/apply/verify; `doctor --fix`; `migrate --check/--apply`. |
| `CHANGELOG.md`, versión | registrar hotfix F-13 y cambios; no dejar fixes en `Unreleased` sin versión. |

---

## 6. Plan de implementación por fases

### Fase 0 — Línea base y contratos (sin cambio de comportamiento)

**Tareas**
- Fijar tests actuales como línea base (`npm test`, integración, e2e).
- Acordar y documentar los contratos nuevos en `DOCS.md`/`CHANGELOG`:
  - identidad de check/test y `reuse_key`;
  - orden de cierre y estados de TC;
  - `environment` obligatorio/condicional;
  - check con `probe`/`probe_plan` y resolución de findings docs;
  - legacy metadata version.
- Definir compatibilidad: matrices/estados/aprobaciones existentes siguen siendo válidos; migraciones idempotentes.

**Salida:** contratos aprobados; ningún cambio funcional aún.

### Fase 1 — Ejecución única, reuso y cleanup (F-01, F-03, F-04)

**Tareas**
1. Corregir `testCheckEntries`/`runOne`/`runCommand` (cleanup único de test; entry cleanup propio; verify read-only). Actualizar tests.
2. Unificar plan de ejecución del gate:
   - construir un plan único por `approve tests` con matriz + suite + impacto + evidencia reutilizable;
   - la etapa QA ejecuta solo lo que el plan no cubre; Gate 2 consume QA por identidad y no re-ejecuta;
   - el reuso por `reuse_key` aplica por defecto en QA y Gate 2, no solo con `--resume`;
   - cualquier verde se persiste al terminar y se reutiliza en la próxima invocación.
3. `--resume`: mantener compatibilidad como alias; no exigir la flag para reusar; documentar.
4. 401/credencial: no lanzar agente de producto; preservar verdes; permitir reanudar tras corregir entorno.
5. Tests: QA→Gate2 0 re-ejecuciones; segunda invocación 0 ejecuciones; crash parcial reutiliza N; cambio de un check re-ejecuta solo ese; cleanup action+verify; 401 preserva verdes.

**Archivos:** `src/qa/matrixChecks.js`, `src/qa/reusePolicy.js`, `src/qa/executionPlan.js`, `src/qa/executionLedger.js`, `src/qa/qaValidation.js`, `src/commands/approve.js`, tests `tests/qa/*`.

**Aceptación:** los escenarios de B1 pasan; run14/15 equivalentes no re-ejecutan la matriz.

### Fase 2 — Cierre atómico y F-13 (F-02, F-13)

**Tareas**
1. Reordenar cierre: evidencia por check → `recordGateApproval` (sin `.catch` silencioso) → `updateCheckpoints`/TCs (o TCs pending + reconciliación).
2. Hacer `recordGateApproval`/cierre idempotente; rerun completa sello/TCs faltantes sin re-ejecutar verdes.
3. Tests de crash después de N verdes, fallo de sello, gate ya sellado, orden de llamadas.
4. Formalizar F-13: test de regresión de `approveTests`/`loopResult`, changelog, versión; verificar que no haya otros `const` de bloque usados fuera.

**Archivos:** `src/commands/approve.js`, `src/gates/checkpoint.js`, `src/state/ticketState.js`, tests `tests/commands/*`, `tests/gates/*`.

**Aceptación:** B2 pasa; ningún estado `approved` sin sello; TCs Done solo con sello o reconciliación; test F-13 falla si vuelve el bug.

### Fase 3 — Entorno, credenciales, infra y QA ejecutable (F-04/F-05, F-08, A-02, A-03, A-04)

**Tareas**
1. Schema/validator `discovery.environment` obligatorio condicional; secciones servicios/credenciales/permisos/fixtures/recursos; `not_applicable` explícito.
2. Cross-check con `qa.environment`/`qa_matrix`/checks; múltiples nombres de credenciales; preflight read-only con redacción; `doctor`/Gate 2.
3. Detección idempotente de servicios ya sanos (`reused/healthy` vs `started`); si falta algo, checkpoint/stop y `blocks_progress`.
4. QA `probe`/`probe_plan`: `qa-validate --probe` read-only; exigir para `live-*`/mutating/dependientes de esquema; matriz provisional + certificación post-implementación; Gate 2 bloquea sin probes.
5. Contrato de asserts por registro para checks destructivos; fixture único; `cleanup`; QA prompt.
6. `qa.matrix_budget`: presupuesto por artefacto/checks/cambio; aviso y uso en `approve docs`; waiver.
7. Tests: discovery sin environment falla; preflight credencial/expiración/permiso sin exponer valor; servicio sano no se reinicia; check con columna inexistente falla en Gate 1; check agregado rechazado; matriz sobredimensionada avisa.

**Archivos:** `src/config/schema.js`, `src/discovery/validator.js`, `src/qa/{environment,checkPreflight,artifactValidator,qaValidation,matrixChecks,qa-validate}.js`, `src/commands/{doctor,approve,qa-validate}.js`, `src/scaffold/{agentRoles,sessionCommands}.js`, tests.

**Aceptación:** B3 pasa; el caso real (credencial ausente/401, columnas inexistentes, agregado) queda detectado antes de implementar o antes de Gate 2, no a mitad de corrida.

### Fase 4 — Documentos, preguntas bloqueantes y core (F-07, F-06, A-06, core)

**Tareas**
1. `docReview`: identidad/resolución de findings docs, hash de doc, `updated/handoff` del owner, resolución humana, no reabrir resueltos, estado consistente, comando `review-resolve` (o flag).
2. `start`/arquitectura/Gate 1: `blocks_progress` bloquea de verdad; checkpoint y respuesta registrada; `conditions_result` no bloquea.
3. Core: checkpoint de promoción obligatorio/registrado cuando hay `confirmed/action:new`; `pending_promotions` en state/status/doctor; aceptación ejecuta/verifica promoción; rechazo registra no_aplica/rejected; no cerrar Done silenciosamente.
4. Tests: finding docs resuelto no reabre; sin resolver bloquea; OQ blocks_progress detiene specs; core sin decisión no cierra; aceptación promueve y verifica; rechazo no vuelve a preguntar.

**Archivos:** `src/gates/{docReview,coreReview,contractsGate}.js`, `src/commands/{approve,start,review,core,status,doctor,run}.js`, `src/state/*`, tests.

**Aceptación:** B4/B5 pasan.

### Fase 5 — Graphify: selección, nivel 3 y migración legacy (F-14, F-14b)

**Tareas**
1. Selección: `filterByRelevance` no descarta en silencio; provenance/seed score; graph no evade; umbral métrica-normalizado/calibrado; `scores.js` conectado o reemplazado; `getQueryDepth` siempre incluye nivel 2; status con retrieved/filtered/included/deferred y provenance.
2. `queryLevel3`: no matar nivel si falla `active`; fallback; evitar consulta `active` con embedding extra (get sin embed o filtrar client-side); status ausente = legacy activo consistente con `isActiveCoreItem`; devolver legacy + activos o exigir migración.
3. Embeddings: un embedding por contexto; timeout configurable; reintento con backoff; distinguir timeout/abort de vacío; no perder errores de intentos.
4. `graphify-query`/handoff: persistir/mergear en cache del ticket; refresh automático en start/resume; no dejar discovery en DEGRADED silencioso (salvo best-effort explícito); diagnóstico en `--json`/status/doctor.
5. Migración `graphify-legacy-metadata`: detect/plan/apply/verify; backfill core desde `meta.json`; huérfanos; reindex core si hace falta; proyecto legacy → generación nueva; `migrate --apply`, `doctor --fix`, `graphify-index --check/--repair-metadata`; metadata version; guard en `promote`/`indexCore`; auto-reparación/aviso en start.
6. Tests: fixture legacy core + promote activo; `active` abort fallback; embedding único; nivel 2 incluido; graph neighbor no único; migración idempotente/verify; proyecto legacy reindex; promote bloqueado/repara legacy; manual query persiste; status diagnóstico.

**Archivos:** `src/graphify/*`, `src/commands/{graphify-index,graphify-query,doctor,migrate,promote,start}.js`, `src/migrations/{registry.js,graphify-legacy-metadata.js}`, tests `tests/graphify/*`, `tests/commands/*`.

**Aceptación:** B6 completo; `harness_core` legacy reparado; `queryLevel3` devuelve activos legacy y nuevos; ningún ítem desaparece sin registro; `levels[2]` con ítems reales o explicación.

### Fase 6 — Agentes, guardrails y reviewer (A-01, A-02, A-03, A-05, A-06)

**Tareas**
1. Programador: remover “running tests”; agregar deny de comandos de checks derivados de matriz/config; leader delegation rule; aplicar a implementer.
2. Reviewer: broker `qa-validate --verify` / allowlist `qa.verification_commands`; capability; prompt de limitaciones; wrapper.
3. Prompts discovery/arquitecto/QA/programador/reviewer/leader: environment, probes, matriz presupuesto, checks crudos, blocks_progress, core promotion.
4. Regenerar prompts en proyectos (`regenerate-agents`), `doctor --check` drift; no pisar overrides; tests de prompts/capabilities/guardrails.
5. Tests: wrapper deniega check crudo; prompt sin “running tests”; reviewer verify read-only registra evidencia; comando no declarado rechazado.

**Archivos:** `src/agents/capabilities.js`, `src/scaffold/{agentRoles,guardrails,generator,sessionCommands,promptOverrides}.js`, `src/commands/{approve,qa-validate}.js`, tests.

**Aceptación:** B7 pasa; el agente no puede ejecutar checks crudos ni el reviewer usar shell libre; los agentes tienen instrumentos para entorno/probes/diagnóstico.

### Fase 7 — Merge y confirmaciones (F-12)

**Tareas**
1. Persistir `manualDone`/`confirmMerge` en `merge_state.json`/state con actor/fecha; invalidar si cambia el estado manual/TC.
2. Scopear `--manual-done` a merge (rechazo/aviso en tests); actualizar `run.js`/prompts si hace falta.
3. Rerun de merge: omitir decisiones confirmadas, pedir solo faltantes; `--resume-closure` reutiliza todas.
4. Tests: run1 manualDone, run2 solo confirmMerge, run3 sin prompts; cambio de manuales invalida; `approve tests --manual-done` rechazado/avisado.

**Archivos:** `src/commands/approve.js`, `bin/harness.js`, `src/commands/run.js`, `src/scaffold/sessionCommands.js`, tests.

**Aceptación:** B8 pasa.

### Fase 8 — Observabilidad, migraciones, documentación y release

**Tareas**
1. `status`/`doctor --json`: gates/sellos, reuso, pendientes de promoción, resoluciones docs, environment preflight, graphify health/legacy/diagnóstico.
2. `migrations` registry + `doctor --fix`/`migrate --apply` documentados; `CHANGELOG`/`DOCS.md`; versión.
3. Correr suite completa + integración + e2e + migración Graphify en fixture + `doctor`/`regenerate-agents --check`.
4. Release con hotfix F-13 incluido y pruebas de regresión; no dejar fixes en `Unreleased`.

**Aceptación:** suite verde; `doctor` sin legacy; docs actualizadas; versión publicada.

---

## 7. Matriz de aceptación por hallazgo

| Hallazgo | Prueba mínima | Criterio |
|---|---|---|
| F-01 | `matrixChecks.test` action+verify+cleanup / single check | verify pasa; cleanup 1 vez; sin falsos rojos |
| F-02 | crash después de N verdes / fallo de sello | reutiliza N, sella, TCs coherentes; fallo visible |
| F-03 | doble invocación y spy QA/Gate2 | 0 re-ejecuciones; cualquier verde reutilizado |
| F-04/F-05 | 401 + entorno faltante | fallo antes de matriz o `INFRA_BLOCKED`; verdes preservados; sin agente producto; token no impreso |
| F-06 | discovery OQ blocks_progress | `start` se detiene; no genera specs |
| F-07 | finding docs resuelto por owner | `doc_review` complete sin editar review; sin open fosilizado |
| F-08 | check count(*) + escritura ajena | contrato/probe rechaza o requiere assert por registro; no falso positivo |
| F-12 | merge run1/run2/run3 | manualDone no se repite; solo faltantes |
| F-13 | test approveTests | sin ReferenceError; test en CI/versión |
| F-14 | query real/colección fixture | nivel 2 incluido/explicado; sin descarte silencioso; graph no único; score coherente |
| F-14b | legacy core + activo / abort active | migración repara; query devuelve legacy+activos; fallback no muere |
| A-01 | wrapper programador | check crudo denegado; broker permitido |
| A-02 | matriz sobredimensionada | uso de presupuesto/warning/waiver |
| A-03 | discovery sin environment | validación falla; preflight bloquea/checkpoint |
| A-04 | check esquema inexistente | probe Gate 1 `check_defect` antes de implementar |
| A-05 | reviewer verify read-only | evidencia registrada; comando no declarado rechazado |
| A-06 | duplicado F-06 | cubierto por F-06 |
| Core | candidatos new sin decisión | checkpoint obligatorio; aceptación promueve/verifica; rechazo registra |

---

## 8. Riesgos y decisiones abiertas

1. **Reuso y hashes:** el riesgo es reutilizar un verde obsoleto por hash incompleto. Mitigación: `live-*`/mutating sin inputs/env hashables no se reutilizan; `environment_hash` y versión de herramienta en la clave; `attestation_expires_at`/`run_once`; tests de invalidación por cada dimensión.
2. **QA→Gate2:** asegurar que la derivación por identidad no dependa de nombres renombrados ni de comandos duplicados; usar la misma `check_id`/`test_id` del plan; test de que Gate 2 ejecuta 0 si QA cubrió, y que no ejecuta nada dos veces si QA reutilizó ledger.
3. **Entorno/probes:** los probes no deben ser destructivos ni exponer secretos; proyectos con tokens opacos pueden no tener probe de validez → exigir `how_provided`/`probe` o declarar `unknown` con bloqueo/checkpoint; no falsos bloqueos por servicios opcionales.
4. **Graphify umbral:** cambiar el umbral puede aumentar el contexto; el presupuesto (`max_items`/tokens) debe seguir difiriendo sin recortar; validar con colecciones reales de proyectos; no romper `status`/cache versionado.
5. **Migración Chroma:** `col.update` por lotes; backup/snapshot de metadata o posibilidad de reindexar desde disco; manejo de colecciones concurrentes/bloqueo; proyectos sin Chroma → no-op; no borrar datos sin `--prune`.
6. **Doc resolution:** no cerrar findings reales automáticamente; la evidencia del owner o decisión humana debe ser explícita; hash del doc evita reabrir por cambios no relacionados; `blocking` sigue siendo autoridad del reviewer/humano.
7. **Core:** no auto-promover sin humano; el checkpoint debe registrar aceptación/rechazo; no romper proyectos que ya tienen `core_review` complete sin `promotion_decision` (migración/backcompat: tratar como pendiente solo si hay `action:new`? Decidir en implementación; por defecto, si el ticket ya cerró, no reabrir; nuevos cierres exigen).
8. **Prompts/overrides:** los cambios de prompt base pueden quedar tapados por overrides legacy; `regenerate-agents` + `doctor --check`; no eliminar personalizaciones del proyecto.
9. **Plataformas:** donde no se pueda limitar bash por subagente (p. ej. Claude), la degradación debe ser explícita y el gate sigue siendo el ejecutor; los tests de capabilities deben cubrir ambos formatos.
10. **Compatibilidad:** flags existentes (`--resume`, `--manual-done`, `--full`, `--force`, `--accept-not-run`) y estados legacy deben seguir funcionando; documentar deprecaciones.

## 9. Orden recomendado y dependencias

- **Fase 1 → Fase 2** primero: eliminan el mayor costo directo (matriz N veces + corrida perdida + F-01/F-13) y son prerequisito de la reanudación de F-04/F-05.
- **Fase 3** antes de Fase 6: primero el contrato/validador/probes, después los prompts que los usan.
- **Fase 4** independiente de Graphify; puede ir en paralelo a Fase 5 si hay dos frentes.
- **Fase 5** (Graphify) es autocontenida; la migración legacy debe entrar junto con el fix de `queryLevel3`/filtro para no dejar el core tapado.
- **Fase 6 → Fase 7 → Fase 8** al final; Fase 8 cierra con suite, migraciones y release.

## 10. Definición de terminado

- Todos los escenarios de la matriz de aceptación pasan en unitarias + integración/e2e.
- `harness migrate --check` no reporta pendientes; `harness doctor` sano en proyecto nuevo y en proyecto legacy migrado.
- `harness_core` sin chunks legacy sin `status`; `queryLevel3` devuelve activos legacy + nuevos; `graphify_context.status.json` explica cada nivel y descarte.
- `approve tests` con hashes sin cambios ejecuta 0 checks; Gate 2 consume QA y no re-ejecuta; un crash parcial reanuda reutilizando cualquier verde.
- `CHANGELOG.md`/`DOCS.md` actualizados y versión publicada; el hotfix F-13 y los cambios de prompt/guardrails están versionados.
- El reporte PRYE9Q2-20 queda trazado a este plan: F-01..F-14, A-01..A-06, core y legacy Graphify con estado y prueba asociada.

---

## 11. Estado de implementación (parcial, esta iteración)

Implementado y cubierto por tests:

- **F-01:** `testCheckEntries` ya no hereda `test.cleanup` al action; el cleanup de test corre una vez al final. Tests de regresión en `tests/qa/matrixChecks.test.js`.
- **F-03:** `resolveQaReusePolicy` reutiliza por hash también en la superficie `gate`; `--full`/`--force` fuerza ejecución. La etapa QA reutiliza verdes del ledger y Gate 2 consume la misma evidencia. Tests en `tests/qa/reusePolicy.test.js` y `tests/qa/qaValidation.test.js`.
- **F-02:** el cierre de Gate 2 sella (`recordGateApproval`) antes de `displayGateSuccess`/`updateCheckpoints`; el error del sello ya no se traga y los TCs se marcan después del sello. Suite completa verde.
- **F-06:** `start` se detiene antes de arquitectura/specs si hay `open_questions` con `impact: blocks_progress` sin resolver/consumir.
- **F-12:** `manual_done`/`confirm_merge` se persisten en `merge_state.json`/`state.gates.merge` y se omiten en reruns; `approve tests --manual-done` avisa que se ignora.
- **Ambiente (inicio):** `validateDiscovery` exige `environment` cuando el ticket/discovery indica servicios, credenciales, APIs, DB, sesiones o integraciones; valida forma y no permite nombres que parezcan secretos. Test en `tests/discovery/validator.test.js`.
- **A-01:** el prompt del programador ya no permite “running tests” genérico y prohíbe ejecutar checks crudos; el generador agrega denies derivados de los comandos de `qa_matrix.json` de los tickets.
- **F-14 / F-14b:** `min_similarity` por defecto 0 (configurable), `filterByRelevance` descarta ítems sin score y el caller registra `filtered_out`/`retrieved_by_level`/`levels_consumed`/provenance; `getQueryDepth` incluye siempre nivel 2; `queryLevel3` hace una sola consulta y conserva activos + legacy sin `status`; `expandGraphItems` hereda el score de la semilla y marca `related_by`/`seed`; `embedText` tiene timeout configurable (30 s por defecto, `HARNESS_EMBEDDING_TIMEOUT_MS`/`graphify.embedding_timeout_ms`) y reintentos.
- **Legacy Graphify:** nueva migración registrada `graphify-legacy-metadata` (`migrations/graphify-legacy-metadata.js`) con `detect/plan/apply/verify`; repara metadata del core desde `~/.harness_core/**/meta.json`, marca huérfanos, registra `metadata_version`; `promote` repara metadata legacy antes de agregar chunks `active`. Tests puros en `tests/graphify/selection.test.js`.
- **F-07:** `docReview` acepta resoluciones registradas en `state.doc_review.resolutions` (`resolveDocFinding`), ignora findings `resolved`/`resolution.status=resolved`, no deja impacts `open` fosilizados cuando el estado es `complete`, y se agregó el comando `harness review-resolve <ticket> <finding-id> --evidence ... [--by]`. Test en `tests/gates/docReview.test.js`.
- **Core:** `approve merge` detecta candidatos `confirmed/action=new` con artefacto y pregunta `--promote-core <y|n>` (checkpoint registrado en `state.core_review.promotion_decision`); si se acepta, promueve los `.core.md` al core al completar el merge y verifica el resultado. No se auto-promueve sin la respuesta humana.
- **Graphify operativo:** `graphify-index --repair-metadata` ejecuta la reparación; `graphify-query` (sin `--no-save`) actualiza el cache/status del ticket activo con el resultado; `doctor --fix` detecta y repara metadata legacy del core.
- **A-05 — broker del reviewer:** `harness qa-validate --verify <quality-name>` ejecuta un quality check read-only declarado en `qa.quality[]` y registra evidencia; capability `verify_review` lo permite; prompt del reviewer actualizado. (Gate 1 ya tenía `probe_required` con `--probe`/`probe_plan` para checks dinámicos; el contrato estricto ya exigía `verify` read-only para mutantes.)
- **F-08 — contrato de asserts:** prompt de QA exige que un check mutante/destructivo verifique el registro/campo concreto con fixture único y `verify` read-only, no solo agregados globales.
- **Preflight de entorno:** `src/qa/environmentPreflight.js` valida credenciales (presencia/expiración/opaque, probe opcional), servicios (`healthcheck` read-only) y permisos sin exponer valores; `start` lo ejecuta tras discovery, bloquea con exit 2 si falta algo requerido y persiste `environment_preflight` en `state.json`. Test en `tests/qa/environmentPreflight.test.js`.
- **A-02 — presupuesto de matriz:** `qa.matrix_budget` (max checks por test/artefacto + `enforce`) y `matrixBudgetIssues`; Gate 1 avisa o bloquea según configuración. Test en `tests/qa/matrixBudget.test.js`.
- **Graphify legacy proyecto + start:** `graphify-legacy-metadata` detecta colecciones de proyecto activas legacy o sin `category`/`base_id` y las reindexa a una generación nueva; `start` deja de continuar en `degraded`/`unavailable` salvo `HARNESS_GRAPHIFY_BEST_EFFORT=1` y muestra diagnóstico. Verificación sobre `mm-crm-v1`: `harness_core` con 0 chunks sin status (8 huérfanos marcados como `orphan`), colección activa `project_prye9q2__gen4` sin metadata faltante.
- **Matriz provisional:** `qa.provisional_matrix` permite que Gate 1 registre `gates.docs.provisional_probe_checks` en lugar de bloquear; Gate 2 exige que esos checks tengan probe aprobado (`phase: pre-impl`, `status: passed`) o `probe_plan` antes de ejecutar y certifica/limpia la lista.
- **Regresiones y release:** tests de flujo en `tests/commands/flowRegression.test.js` (F-02/F-06/F-12/F-13/F-07/core/matriz provisional), `CHANGELOG.md` actualizado y versión `1.55.2` en `package.json`/`package-lock.json`. El tag/release no se pudo crear porque este directorio no es un repositorio git.

Verificación ejecutada: `node --check` de los archivos tocados; suite focalizada final: **5 suites, 30 tests** + previas **30 suites / 120 tests** y suite completa de **169 suites / 1121 tests**.

Verificación ejecutada: `node --check` de los archivos tocados + suite Jest completa: **169 suites, 1121 tests** (el único fallo inicial, `commandContext` por el comando nuevo `review-resolve`, quedó corregido y su test pasa).

