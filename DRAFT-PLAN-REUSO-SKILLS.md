# DRAFT — Plan de reuso, patrones y skills/agentes

**Estado:** DRAFT / no aprobado / no implementar todavía.
**Fecha:** 2026-11-30
**Contexto:** discusión de hardening 1.54.x; no implica bump de versión.

Este documento es un borrador de trabajo. Las secciones marcadas `[PENDIENTE]`
no están decididas. Las marcadas `[OPCIÓN]` son alternativas que requieren
evaluación. Las marcadas `[SUPUESTO]` deben validarse contra código o runtime.

---

## 1. Principios

1. **No agregar validaciones de apariencia a los gates.**
   Un gate solo bloquea si previene un fallo funcional, de seguridad o de merge.
   Si no se puede nombrar el fallo concreto, va a review o no va.

2. **Separar decisión de acción.**
   “Busqué y no encontré nada” es una decisión negativa, no una acción de reuso.

3. **Separar código de patrón.**
   Un símbolo se referencia/importa; un patrón se sigue/adapta. No comparten
   identidad ni verificación.

4. **Separar producto de desarrollo interno.**
   Lo que el CLI ofrece a los proyectos no es lo mismo que las herramientas que
   usamos para desarrollar el CLI.

5. **Verificar capa y tools antes de recomendar una skill.**
   Una skill que requiere Bash no sirve en un rol sin Bash o cuyo prompt lo
   prohíbe.

---

## 2. Modelo de reuso

### 2.1 Acción vs decisión

`reuse[]` debe contener solo reuso real:

- `reference`
- `extend-in-place`
- `extract-common`

`new` no es reuso. Es una decisión negativa. Opciones:

- **[OPCIÓN A]** `new_code[]` separado, con `searched`, `found`,
  `why_not_reuse`.
- **[OPCIÓN B]** renombrar `reuse[]` a `reuse_assessment[]` y usar
  `outcome: reuse | extend | extract | build`.
- **[PENDIENTE]** elegir A o B.

Valor real de la evidencia negativa: evitar búsquedas repetidas y permitir que
el reviewer challenge “¿por qué no reutilizaste X?”. Si nadie la lee, es
paperwork.

### 2.2 Código vs patrón

`reuse[]` (código):

- `subject`: `symbol | module | contract`
- identidad: `path` + `symbol`/entrypoint/contract
- modos: `reference | extend-in-place | extract-common`
- verificación: tests/checks ejecutables, imports/call sites, merge scope.
- **No** se agregan checks de existencia/duplicado a Gate 2; son apariencia o
  no prueban semántica.

`patterns[]` (patrón/decisión):

- `id`, `name`, `source` (DA/ADR/patrón), `mode: follow | adapt | replace | new`
- `applied_in[]`, `evidence[]`, `deviation`
- verificación: `source` citado en design; `applied_in` en `files_modified`;
  review de conformance. No se busca `symbol`.

**[PENDIENTE]** schema final y nombres.

---

## 3. Política de gates

- **Gate 2 no agrega validaciones de reuso.**
- El contrato de reuso vive en discovery/design/review.
- Gate 2 sigue validando:
  - matriz ejecutable y tests;
  - scope de merge y archivos declarados;
  - seguridad cuando corresponda;
  - review.
- **[PENDIENTE]** auditoría de Gate 2 para identificar checks existentes que
  sean solo de apariencia. No se toca nada hasta completar esa auditoría.

---

## 4. `spec-miner`

### 4.1 Qué es

Procedimiento/agente para extraer comportamiento de código existente:
muestreo de entry points, expansión por call chain, `deferred`, metadata
(`id`, `enforced`, `test`). No es un paso de setup.

### 4.2 Ubicaciones válidas

No es “solo discovery”. Puede usarse en:

1. **Discovery de un ticket brownfield** (default): minar solo la capability
   que toca el ticket, con tope de archivos y `deferred`.
2. **Baseline explícito por capability** (opt-in): cuando un proyecto quiere
   documentar comportamiento existente antes de tickets. Requiere decisión de
   producto y un artefacto con dueño.
3. **Onboarding brownfield**: solo si el humano lo pide explícitamente; no como
   parte automática de `init`.

### 4.3 Lo que no

- No correr automáticamente en `init --retrofit`: `init` es setup rápido y
  determinista (puertos, servicios, env, source boundary, tooling).
- No generar specs de todo el repo sin ticket, dueño ni control de staleness.
- No asumir que el output de ECC (`openspec/specs/...`) aplica a nuestro
  `progress/<ticket>/specs/`; hay que mapear el output.

### 4.4 `[PENDIENTE]`

- ¿Baseline explícito entra en 1.54.x o queda para después?
- ¿Se implementa como procedimiento de discovery, como subagente opcional, o
  como fase separada?
- ¿Cómo se controla staleness y quién aprueba el baseline?

---

## 5. Skills y agentes: producto vs interno

### 5.1 Producto (proyectos que usan el CLI)

| Elemento | Tipo | Capa | Fit | Decisión borrador |
|---|---|---|---|---|
| `code-explorer` | agente/procedimiento | discovery | Alto: discovery no inspecciona source | Adaptar como procedimiento read-only; evaluar Grep/Glob o `rg` permitido |
| `search-first` | skill | discovery | Medio: solo si el ticket agrega dependencia/integración | Adaptar búsqueda en repo; no prometer npm/GitHub sin tools |
| `spec-miner` | agente/procedimiento | discovery brownfield / baseline | Alto para legacy | No en init automático; ver sección 4 |
| `security-review` | skill | reviewer | Alto, condicional a paths sensibles | Integrar checklist; evaluar comandos read-only |
| `silent-failure-hunter` | agente/lente | reviewer | Medio: errores tragados/fallbacks | Integrar como lente opcional para tickets de error handling |
| `verification-loop` | skill | CLI/QA | Medio: QA no tiene Bash | Ejecutar desde el CLI con comandos configurados, no desde QA |
| `refactor-cleaner` | agente/procedimiento | programador | Medio: `extract-common` | Opt-in; herramientas por proyecto |
| `architecture-decision-records` | skill | arquitecto | Medio: ya hay DA/patrón | Plantilla ADR opcional; no duplicar DA |
| `contract-first` | skill | discovery/spec | Medio: boundaries | Después, para tickets API/eventos |
| `tdd-guide` | skill/agente | programador | Bajo/medio | Checklist, no gate |

#### Corrección importante

`security-review`, `silent-failure-hunter` y `continuous-learning` **sí pueden
servir al producto**. No son solo internos. Lo que no sirve es copiar el
mecanismo completo sin capa, tools y curación.

- **`security-review`**: producto, condicional a auth/payment/migrations/CI/
  secrets. Si el reviewer no puede ejecutar `npm audit`, usar checklist
  estático o ejecutar comandos desde el CLI. No convertirlo en gate de
  apariencia.
- **`silent-failure-hunter`**: producto, lente de review para tickets que
  tocan errores, fallbacks, transacciones o logging. No requiere comando nuevo.
- **`continuous-learning`**: producto, pero como **extracción curada de
  lecciones a `core`/`docs/lecciones`**, no como “instincts” automáticos.
  Requiere: aprobación humana, dedupe, provenance, expiración, escaneo de
  secretos y control de ruido. `[PENDIENTE]` si entra ahora o después.

### 5.2 Desarrollo interno (nosotros)

| Elemento | Uso | Dónde vive |
|---|---|---|
| `eval-harness` / `agent-eval` | medir prompts/agentes con pass@k, costo, tiempo | `tests/` o `scripts/`, no `src/` ni comandos |
| `security-review` / `silent-failure-hunter` | revisar el código del CLI | proceso interno, no feature |
| `continuous-learning` | retro interno | proceso interno, no feature |

No agregar `harness eval` ni comandos nuevos para esto.

### 5.3 No integrar como catálogo

- 72 agentes / 328 skills completos.
- Revisores por lenguaje como núcleo.
- Context profiles como mecanismo central.
- Memory vault completo.

---

## 6. Fit de tools/permisos

Antes de integrar una skill, validar:

| Rol | Tools actuales | Límite |
|---|---|---|
| discovery | Read, Write, Bash; prompt solo graphify/core | No puede leer source ni correr `rg` sin cambio de prompt/tools |
| qa | Read, Write; bash deny | No puede ejecutar checks |
| reviewer | Read, Write, Bash; prompt solo graphify/core | No puede correr `npm audit`/seguridad |
| arquitecto | Read, Write; bash deny | No puede inspeccionar código |
| programador | Read, Write, Edit, Bash | Puede ejecutar tests/refactor tools |

**[PENDIENTE]** decidir qué tools se agregan y con qué permisos. No agregar
Bash a QA si los checks los ejecuta el CLI.

---

## 7. Preguntas abiertas

1. ¿`new` va a `new_code[]` o a `reuse_assessment.outcome`?
2. ¿`patterns[]` es una lista separada o un `kind` dentro de `reuse[]`?
3. ¿Se agrega `Grep/Glob` a discovery o se permite `rg` read-only?
4. ¿`security-review` es checklist estático o incluye comandos read-only?
5. ¿`silent-failure-hunter` es lente del reviewer o un subagente opcional?
6. ¿`continuous-learning` entra como extracción a core en 1.54.x o queda para
   después?
7. ¿El baseline de `spec-miner` es una fase explícita o no se implementa ahora?
8. ¿Qué checks actuales de Gate 2 son de apariencia y deben removerse?

---

## 8. Próximos pasos (sin código)

1. Revisar este draft y cerrar las preguntas 1–8.
2. Auditar Gate 2 y separar checks reales de apariencia.
3. Definir el schema final de `reuse[]`/`patterns[]`/`new_code[]`.
4. Validar tools/permisos por rol.
5. Recién después, implementar por partes y con tests.

---

## 9. Evidencia revisada

- ECC `scripts/hooks/gateguard-fact-force.js`,
  `scripts/lib/gateguard-*.js`, `docs/gateguard/design-notes.md`.
- ECC `.opencode/plugins/lib/ecc-runtime.ts`.
- ECC skills: `search-first`, `verification-loop`, `security-review`,
  `contract-first`, `architecture-decision-records`, `context-and-decisions`.
- ECC agents: `spec-miner`, `code-explorer`, `refactor-cleaner`, `tdd-guide`,
  `security-reviewer`, `silent-failure-hunter`, `doc-updater`.
- ECC `scripts/lib/memory-vault-format.js`, `context-retrieval.js`,
  `install-lifecycle.js`.
- OpenCode V2 docs: plugins, permissions, migrate-v1.
- Claude Code docs: permissions.
- Nuestro código: `src/qa/reuseContract.js`, `src/gates/checkpoint.js`,
  `src/scaffold/agentRoles.js`, `src/scaffold/guardrails.js`,
  `src/graphify/*`, `src/graphify/promote.js`, `src/commands/mergeScope.js`.
