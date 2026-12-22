# Reporte al CLI — Promoción al core, contrato de TC y generación de specs

**Ticket:** PRYE9Q2-28 — Oportunidades: Objetos de negociación
**Ventana analizada:** 2026-12-13 03:45Z → 05:33Z (108 min)
**CLI:** harness-sdd-cli 1.55.1

**Fuentes usadas para este reporte:** `opencode.db` → tabla `session_part` (reasoning/text/tool de las 6 sesiones de agentes del ticket), `.harness/telemetry/tools.jsonl`, `progress/PRYE9Q2-28/{timeline,execution}.jsonl`, `defects.json`, `qa_validation.json`, `arch_diff.md`, `impl.json`, `review.json`, `qa_matrix.json`, `discovery.json`, y el store del core (`~/.harness_core`).

> **Nota de acceso:** el proyecto del CLI no tiene acceso a este repo ni a las sesiones de estos agentes. Todo dato necesario está embebido en este documento; las rutas locales se citan como evidencia, no como requisito.

---

## 0. Resumen

19 findings en 6 bloques. 31 invocaciones del CLI en la ventana:

| Comando | ok | exit_1 | exit_2 | exit_3 | Total |
|---|---:|---:|---:|---:|---:|
| `start` | 5 | 1 | 0 | 1 | 7 |
| `approve docs` | 4 | 4 | 0 | 0 | 8 |
| `qa-validate` | 2 | 3 | 0 | 0 | 5 |
| `approve tests` | 1 | 5 | 3 | 0 | 9 |
| `approve merge` | 1 | 1 | 0 | 0 | 2 |
| **Total** | **13** | **14** | **3** | **1** | **31** |

---

## 1. Promoción al core

| ID | Hecho observado | Evidencia | Impacto medido |
|---|---|---|---|
| F-CORE-01 | La promoción no entra en el razonamiento de ningún agente, en ningún rol ni en ningún ciclo | 802 partes de 6 sesiones (`session_part`), 0 coincidencias de `core.md`, `harness core` o `promov`. Arquitecto: 44 partes, 13 de reasoning, 0 menciones. Su reasoning literal: *"This is documentation-only; decisions were already made. Omit."* | `progress/<ticket>/core/` no se creó; el ticket enmendó DA-008 y no actualizó el nodo del core |
| F-CORE-02 | R18.13 solo detecta `.core.md` mal ubicados, no la ausencia | `src/gates/checkpoint.js:266-292` recorre `progress/<ticket>/` buscando `.core.md` fuera de `core/`; con cero archivos no emite nada | Gate 1, Gate 2 y merge no dicen nada |
| F-CORE-03 | La promoción no se ejecuta ni se verifica al cierre | `promoteToCore` se invoca únicamente desde `src/commands/promote.js:2,21`; el merge no lo llama | Nada compara el core con lo que el ticket cambió |
| F-CORE-04 | `core audit` no compara core contra repo | Salida de `harness core audit`: 8 nodos y "documentos candidatos"; no reporta divergencias | No detecta DA enmendada ↔ nodo sin cambio |
| F-CORE-05 | La regla del arquitecto no es determinista para el agente | `arquitecto.md:34-37`: *"Si este ticket enmienda una decisión, patrón o componente ya promovido al core, crea/actualiza su `progress/<ticketId>/core/<nombre>.core.md`"* | El mapeo DA→nodo existe (`ticket_origin: PRYE9Q2-18 (DA-008)`) pero el prompt no indica cómo consultarlo |
| F-CORE-06 | La condición del programador es subjetiva | `programador.md:167-168`: *"Si el componente que implementas podría ser útil en otros proyectos"* | 267 partes, 0 menciones; no se evaluó |
| F-CORE-07 | Metadata del core incompleta | 13/13 `meta.json` con `name` vacío; `applies_to` vacío en 4 nodos, incluidos `person-tipo-contacto.field` v1-v4 y `migrations-only-mm-shared-schema` v2 (**activo**) | Un nodo activo sin aplicabilidad declarada no se puede validar contra su propio criterio |
| F-CORE-08 | Cobertura de contenido del core para esta plataforma | 13 `.core.md`: `MANY_TO_ONE` 0 coincidencias, `joinColumnName` 0, `cross-import` 0; `defineObject` aparece solo como prohibición (*"prohibido `defineObject` en `src/fields/`"*); `navigationMenuItem` 1 vez, como clase de metadata en `upgrade-verification-four-blocks` | No existe base para "objeto custom", "par de relación bidireccional" ni "navigation menu item por código" |

---

## 2. Contrato de TC

| ID | Hecho observado | Evidencia | Impacto medido |
|---|---|---|---|
| F-TC-01 | El contrato define un TC de producto como un comando y su exit code | `qa.md:86` ("`expected` (**exit_code**/stdout_contains/stdout_regex)"), `qa.md:140` (schema `{ name, command }`), `qa.md:181-183` ("comandos que el CLI ejecuta… Exit ≠ 0 = fail"), `qa.md:207-215` ("**CLI/Script: exit code**"), `qa.md:227` ("estado observable **o** exit code"), `qa.md:231` ("el CLI usa el exit code, no el output"), `qa.md:258` ("EVERY automated test MUST have non-empty `check`") | El TC `AT-INSTALL-METADATA` se declaró con `expected: exit_code 0` de `app install`; `install` no es idempotente, el TC no podía pasar dos veces y el verde medía "publiqué versión nueva", no "el metadata es instalable" |

**Cadena medida de F-TC-01:**

1. `app install` sobre una versión ya instalada devuelve: `✗ 059287cf-…@0.0.75 is already installed in this workspace`.
2. Para destrabarlo se cambió el comando a `app apply` **y** se subió `package.json` de `0.0.74` a `0.0.75`.
3. Tres corridas de `approve tests` terminaron `exit_1` con checks `not_run` derivados de ese contrato (05:06, 05:09, 05:10).
4. El merge cerró **sin tag**, porque la decisión de release del ticket era `none` y la versión ya estaba bumpeada a mano.
5. El resultado real lo midieron otros cinco TCs de estado (`AT-METADATA-OBJETOS-CAMPOS`, `AT-METADATA-RELACIONES-INVERSAS`, `AT-DB-COLUMNAS-DEFAULTS-ENUMS`, `AT-DB-RELACIONES-FK`, `AT-DB-CURRENCY-MICROS`).

---

## 3. Generación de specs

| ID | Hecho observado | Evidencia | Impacto medido |
|---|---|---|---|
| F-SPEC-01 | El generador de `tasks.md` copia `discovery.tasks[].title` y su propio validador exige verbo de creación | `spec_author.md:89`: *"Si una task crea un archivo nuevo, empieza con `Crear <path>`"*; Gate 1 rechazó T4/T6/T8 con ese error | El CLI rechaza su propia salida; 1 corrida perdida |
| F-SPEC-02 | El generador de `design.md` no emite `## Reuse plan`, que el gate exige | `src/gates/checkpoint.js:54` exige la sección cuando `discovery.reuse` no está vacío | Gate 1 falla si el discovery declara reutilización |
| F-SPEC-03 | Se valida el spec generado en memoria, no el archivo preservado | `src/commands/start.js:680` valida `specs` recién generado; `writeSpecsSafely` conserva el existente después | Advertencia *"design.md contiene Open questions sin resolver"* sobre un archivo en disco limpio; 1 ronda de spec_author perdida |

---

## 4. Gates, reuso y cierre

| ID | Hecho observado | Evidencia | Impacto medido |
|---|---|---|---|
| F-GATE-01 | La review se invalida por cambios de instrumento | 3 `approve tests` con `exit_2` por `review_pending` (04:52, 05:04, 05:15), cada uno tras corregir un check | 3 re-reviews completas y 3 re-aprobaciones sin cambio de producto |
| F-GATE-02 | El reuso no captura el estado externo del que depende un check | `executionLedger.js:127` reutiliza solo `status === 'passed'`; `approve.js:1428` desactiva el reuso con `--full`. El check no declara `inputs.env`, ni un `precondition` que verifique la versión instalada, ni `attestation_expires_at` | Un `passed` de 05:10 quedó reutilizable en 05:15 aunque el entorno ya había cambiado; una corrida posterior (05:11) probó `not_run` con el mismo input. Ver «F-GATE-02 — entrada exacta» |
| F-GATE-03 | Un `instrument_suspect` quedó abierto al cerrar | `defects.json` → `606c7433-2a51-4bd4-937e-e189cac0ea97` con `"status": "open"` y sin `resolved_at`, con Gate 2 pasado y ticket mergeado | Un defecto se cierra implícitamente sin resolución registrada |

---

### F-GATE-02 — entrada exacta (corrección tras revisión del CLI)

Retiro la formulación anterior (*"un `not_run` se reutilizó y una corrida completa no ejecutó nada"*): contradice `executionLedger.js:127` (`if (!entry || entry.status !== 'passed') return false`) y no ocurrió en esta ventana. Lo que el ledger registra para `AT-INSTALL-METADATA`:

| Timestamp | status | phase | source | gate_run_id |
|---|---|---|---|---|
| 04:25:58Z | `not_run` | pre-impl | qa | qa:mxlcbdu5:691e2d72-7536-4bd5-9f10-2026e377b723 |
| 05:07:06Z | `not_run` | post-impl | qa | tests:mxlds7gr:d5927373-b615-4db0-8c87-bc697b960f15 |
| **05:10:20Z** | **`passed`** | post-impl | qa | tests:mxldvzt4:44a75f1c-42e1-43be-bc0b-dbf57311e957 |
| 05:11:43Z | `not_run` | post-impl | qa | tests:mxldxy0b:dbe28d72-0129-4f71-9c02-fa8837c23efd |
| 05:20:10Z | `passed` | post-impl | qa | tests:mxle8808:e87524b4-2748-4498-848c-55f01c6944c0 |

Hechos:
1. El `passed` de 05:10:20 es real: `app install` instaló `0.0.75` y devolvió exit 0.
2. El `not_run` de 05:11:43 ejecutó la misma matriz y el mismo input, y devolvió `not_run` porque la app ya estaba instalada.
3. La corrida de 05:15 reutilizó el `passed` de 05:10 (`reutilizado (resume, input sin cambios)`), sin re-ejecutar.
4. La reutilización `reutilizado de la etapa QA` (corrida final) es dentro del mismo `gate_run_id`, por diseño.
5. `--full` desactiva el reuso (`approve.js:1428`).

Declaración exacta del check en la matriz (versión vigente, `apply`):

```json
{
  "type": "live-api",
  "mutates": true,
  "run_once": true,
  "exclusive": true,
  "cleanup": "<comando>",
  "timeout_ms": 1800000,
  "precondition": "docker info + psql SELECT 1 + GET /healthz",
  "inputs": null,
  "attestation_expires_at": null
}
```

El `precondition` verifica que docker, psql y el servidor respondan, **no** que la versión instalada cambie. Por eso la dependencia de estado externo (versión publicada/instalada) no entra en la clave de reuso ni vence por sí sola.

---

## 5. Prompts de roles

| ID | Hecho observado | Evidencia | Impacto medido |
|---|---|---|---|
| F-PROMPT-01 | 4 de 8 roles no tienen sección de mantenimiento de docs | `discovery.md`, `programador.md`, `reviewer.md`, `implementer.md` no tienen `## Project docs maintenance`; sí la tienen arquitecto, leader, qa y spec_author | Quien descubre un prerrequisito no tiene mandato de escribirlo en `docs/` |
| F-PROMPT-02 | La validación del instrumento es opcional y el cierre es inmediato | `qa.md:187`: *"**Puedes** validar el instrumento"*; `qa.md:267`: *"Stop immediately after confirming the files"*; sin regla de escape ni tamaño para `node -e` | 3 checks con JS inválido (`defects.json:faa68bc2`: `Unexpected token (1:5344)`) llegaron a Gate 1 |

---

## 6. Flujo de sesión

| ID | Hecho observado | Evidencia | Impacto medido |
|---|---|---|---|
| F-FLOW-01 | `/harness-tests` promete una señal que el CLI no emite | El texto del flujo dice *"si el programador dejó un `.core.md` nuevo o el CLI advirtió su ausencia (R18.13)"*; por F-CORE-02 esa advertencia no existe para el caso ausencia | El único punto donde se pregunta por promoción nunca se activó |
| F-FLOW-02 | El checkpoint de arquitectura no verifica la obligación de promoción | `arquitecto.md:36`: *"decláralo en `arch_diff.md` para que se re-promueva"* | Se aprobó un `arch_diff.md` que no declaraba la deuda de core |

---



## Anexo A — Sesiones de agentes (prueba de F-CORE-01)

| Agente | Sesión | Partes | reasoning | tool | text | Herramientas (top) |
|---|---|---:|---:|---:|---:|---|
| discovery | `ses_d9278624bffeuV7qz4o5nhBaZ4` | 88 | 31 | 54 | 3 | read 78, glob 8, grep 8, write 8, edit 4, shell 2 |
| arquitecto | `ses_d926c11feffed7AtcS9NWeI5Q0` | 44 | 13 | 25 | 6 | edit 18, read 14, grep 12, glob 4, write 2 |
| spec_author | `ses_d9267d15effeW5wokNQzTsVlBx` | 61 | 23 | 33 | 5 | read 34, edit 14, grep 12, glob 4, shell 2 |
| qa | `ses_d92638855ffe3vdxvT3aEtauyM` | 176 | 59 | 107 | 10 | edit 84, read 76, grep 32, shell 12, glob 8 |
| programador | `ses_d9251d62bffeH1rELqE71vtfpI` | 267 | 85 | 174 | 8 | shell 148, write 108, read 64, edit 24 |
| reviewer | `ses_d9240b8a5ffengmrmCRk9WP9HX` | 166 | 47 | 113 | 6 | read 182, grep 26, glob 10, write 6 |
| **Total** | | **802** | **258** | **506** | **38** | |

Búsqueda de `core.md` / `harness core` / `promov` sobre las 802 partes: **0 coincidencias** en las 6 sesiones.

Ventanas: discovery 03:52:15→04:05:18 · arquitecto 04:05:43→04:08:32 · spec_author 04:10:22→04:58:47 · qa 04:15:02→05:18:39 · programador 04:34:22→05:13:54 · reviewer 04:53:04→05:17:30.

---

## Anexo B — Reproducción

```sql
-- Sesiones de agentes y composición
SELECT type, count(*) FROM session_part
WHERE session_id = 'ses_d926c11feffed7AtcS9NWeI5Q0'
GROUP BY type;
-- text 6, tool 25, reasoning 13
```

```powershell
# Ausencia de artefactos de promoción
Test-Path progress/PRYE9Q2-28/core          # False
Select-String progress/PRYE9Q2-28/arch_diff.md -Pattern 'core|promov'   # 0

# Ledger del check de instalación (F-GATE-02)
node -e "const fs=require('fs');for(const l of fs.readFileSync('progress/PRYE9Q2-28/execution.jsonl','utf8').split(/\r?\n/).filter(Boolean)){let o;try{o=JSON.parse(l)}catch{continue}if(o.test!=='AT-INSTALL-METADATA')continue;console.log([o.at,o.status,o.phase,o.source,o.gate_run_id,o.certifiable].join(' | '))}"

# Nodo promovido que quedó desactualizado
harness core show opportunity-monetary-model-currency
# v1 (active) · object · ticket_origin: PRYE9Q2-18 (DA-008)

# Metadata del core incompleta
Get-ChildItem ~/.harness_core -Recurse -Filter meta.json
# name vacío en 13/13; applies_to vacío en 4
```

```text
# Mensaje literal del check de instalación
✗ 059287cf-1a29-4a35-94f6-a775d2615f76@0.0.75 is already installed in this workspace.
```

---

## Anexo C — Criterios de aceptación

**Regla de aplicabilidad previa:** el core es para lo que sirve a otro proyecto sobre la misma plataforma (Twenty server / SDK / CLI). Default: **no promovible**.

| # | Caso | Resultado exigido |
|---|---|---|
| AC1 | Cualquier ciclo **o subciclo** (fix, fail, re-review) toca un artefacto que ya está en el core | Acción (`update`/`delete`) o `no_aplica` con motivo |
| AC2 | El ticket produce conocimiento nuevo | Clasificar en: (a) mecanismo de plataforma, (b) base reutilizable instanciada aquí, (c) contenido del negocio. Con motivo |
| AC3 | Clasificado (a) o (b) | `.core.md` nuevo/actualizado, o `no_aplica` justificado |
| AC4 | Clasificado (c) | Registra `no_aplica` y no bloquea |
| AC5 | `update` y `delete` habilitados | Se puede retirar un nodo cuya justificación no se sostiene |
| AC6 | Cierre de cualquier ciclo | `core_review` en `state.json`: artefactos evaluados, clasificación, acción, motivo |
| AC7 | `harness core audit` | Reporta divergencia repo↔core y nodos con aplicabilidad dudosa (`applies_to` vacío) |
| AC8 | Un TC de producto | Afirma estado observable del resultado; `exit_code` solo para distinguir `environment_blocked` de ejecución real |

---

## Anexo D — Fuera de alcance de este reporte

- Caso "JOIN por objeto dueño en vez de destino": error de razonamiento del agente, no del CLI.
- Prerrequisito de `HARNESS_API_TOKEN` y de versión ya instalada: responsabilidad de documentación del proyecto.
- Ingesta del ticket desde Jira: verificado que la API devuelve la descripción sin la frase reportada; no es un defecto del CLI.

---

## Anexo E — Prioridad por impacto medido

1. **F-CORE-01/02/03/04** — el core quedó desactualizado y el silencio es total en los tres gates.
2. **F-GATE-01** — 3 re-reviews completas por cambios de instrumento.
3. **F-TC-01** — 3 corridas de Gate 2 bloqueadas y un bump de versión no previsto.
4. **F-SPEC-01/02/03** — 3 corridas perdidas por salida propia inválida.
5. **F-GATE-02** — un `passed` reutilizable sobrevive a un cambio de estado externo (entrada exacta en la sección homónima).
6. **F-PROMPT-01/02**, **F-FLOW-01/02**, **F-GATE-03**, **F-CORE-05/06/07/08**.
