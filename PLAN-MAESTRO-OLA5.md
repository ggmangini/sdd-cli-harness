# PLAN MAESTRO — Ola 5 completa

**Estado:** diseño cerrado. No quedan decisiones abiertas de producto.
**Alcance:** ejecución, certificación, perfiles, Graphify, capabilities, impacto,
merge/cierre, migraciones y aceptación.
**Fuera de alcance:** Ola 6 (reuso/patrones/skills ECC).
**Versión:** sin bump hasta completar la implementación.

---

## 0. Propósitos de comandos

| Comando | Propósito | No hace |
|---|---|---|
| `init` | Bootstrap inicial de proyecto nuevo: config, scaffold, hooks, wrappers, detección segura. | No pregunta valores dinámicos ni ejecuta tests. |
| `init --retrofit` | Bootstrap inicial de proyecto existente: adapta, detecta, aplica lo seguro y deja `ambiguous` en el plan. | No reindexa ni aplica decisiones ambiguas. |
| `setup` | Reconfigura, completa y reconcilia drift después de init/retrofit. | No es el cuestionario inicial ni ejecuta tests. |
| `setup --check` | Muestra diff, fuentes, salud y pendientes. | No escribe. |
| `setup --apply` | Aplica solo decisiones aceptadas, con backup y rollback. | No inventa defaults. |
| `doctor` | Valida estado, drift, perfiles, Graphify, capabilities y cierre. | No configura. `--fix` solo repara lo seguro. |
| `regenerate-agents` | Materializa prompts/wrappers desde capabilities. | No decide configuración del proyecto. |

Regla:

```text
init/retrofit: detectan y aplican lo seguro
setup: completa, reconcilia y resuelve drift
doctor: valida
regenerate-agents: materializa prompts
agentes: proponen
CLI: mide y valida
humano: decide solo lo ambiguo, irreversible o sensible
```

---

## 1. Modelo de perfil y procedencia

### 1.1 Archivos

- `harness.config.json`: overrides explícitos y decisiones del proyecto.
- `harness.config.local.json`: overrides locales de máquina; solo claves de la
  allowlist; no puede cambiar contrato, gates ni seguridad; no contiene secretos.
- `.harness/project-profile.json`: detecciones y mediciones locales, con procedencia.
- `progress/<ticket>/profile_proposal.json`: propuesta de agentes para ese ticket.

`.harness/` es local; no se commitea. `harness.config.json` es la verdad
explícita y versionada. `config_sha256` se calcula sobre la config mergeada
sin secretos, guardando `shared_sha256` y `local_sha256` por separado.

### 1.2 Entrada de perfil

```json
{
  "field": "qa.runner.command",
  "value": "npm test",
  "mode": "detected|measured|auto|override|ambiguous",
  "source": "package.json#scripts.test",
  "confidence": "high|medium|low",
  "detected_at": "2026-12-01T00:00:00.000Z",
  "expires_at": null,
  "evidence": ["package.json", ".github/workflows/ci.yml"],
  "candidates": []
}
```

### 1.3 Precedencia

```text
1. override del test/ticket
2. override local permitido
3. override explícito en harness.config.json
4. valor medido
5. valor detectado
6. fallback del CLI
```

Un override local solo aplica a la allowlist de 18.1.1. Una clave prohibida
en local no se aplica: se reporta y gana shared.

Un valor `ambiguous` no se aplica. Se muestra y queda pendiente.

### 1.4 Propuestas de agentes

Los agentes no editan config. Escriben:

```json
{
  "ticket": "ABC-1",
  "base_profile_hash": "sha256:...",
  "fields": [
    {
      "field": "qa.runner.command",
      "value": "pnpm test",
      "reason": "la Epic migró de npm a pnpm",
      "evidence": ["package.json", "pnpm-lock.yaml"],
      "risk": "low|medium|high"
    }
  ]
}
```

El CLI valida:

- field conocido;
- schema;
- `base_profile_hash` contra el perfil actual;
- no degradar seguridad;
- no contradecir un override explícito sin marcar conflicto.

`setup --check` muestra el diff; `setup --apply` lo aplica.

---

## 2. Test runner

### 2.1 Contrato

```json
{
  "qa": {
    "runner": {
      "command": { "value": "npm test", "mode": "detected", "source": "package.json#scripts.test" },
      "timeout_ms": { "mode": "auto", "fallback_ms": null, "measured_p95_ms": null, "source": "runner-default" },
      "result_file": { "mode": "auto", "value": null, "source": "no-reporter-detected" },
      "result_format": { "mode": "auto", "value": "junit", "source": "default" },
      "select": {
        "by_name": { "value": null, "source": "runner-capability" },
        "by_file": { "value": null, "source": "runner-capability" }
      }
    }
  }
}
```

Compatibilidad: `qa.test_command` se normaliza a `qa.runner.command` al leer.
`qa.test_timeout_ms` se normaliza a `qa.runner.timeout_ms`.
`qa.test_result_file` se normaliza a `qa.runner.result_file`.
`qa.test_result_format` se normaliza a `qa.runner.result_format`.
Los aliases son de lectura; nunca se escriben los dos.

### 2.2 Detección

Prioridad:

1. override explícito;
2. CI required test;
3. `package.json#scripts.test`;
4. manifest del lenguaje;
5. `ambiguous`.

Fuentes: `package.json`, lockfiles, `pytest.ini`, `pyproject.toml`, `go.mod`,
`Cargo.toml`, `pom.xml`, `build.gradle`, `composer.json`, `.csproj`, CI.

### 2.3 Timeout

`auto`:

- p95 de las últimas 20 ejecuciones + 100 % de margen;
- la muestra es **global por comando** (`.harness/timeouts.json`), no por
  ticket: un ticket nuevo no tiene historial propio;
- clamp: mínimo 60 s, máximo 30 min;
- si no hay historial: default del runner;
- si no hay default: `null` con warning, no un número inventado.

Un `timeout_ms` por check/test gana sobre el global.

### 2.4 Resultados

- `result_file`/`result_format` se detectan de reporter configurado.
- Sin reporter: `null`; checks `test_result` no disponibles.
- Formatos: `junit`, `json`, `go-json`, `trx`. El detalle y los adapters
  están en la sección 19.
- El CLI importa JUnit/JSON una vez y los checks consumen el resultado.

### 2.5 Selección

- `by_name`/`by_file` se detectan del runner.
- Si no hay selección: suite completa una vez; se parsean resultados.
- `mode: suite|isolated` por test; tests con estado compartido no certifican aislados.

### 2.6 Comandos

- `init`: detecta; aplica solo inequívoco; no pregunta timeout.
- `retrofit`: escanea; aplica inequívoco; `ambiguous` al plan.
- `setup`: reconcilia; pregunta solo `ambiguous` o override.
- `doctor`: valida comando/script, result file parseable, timeout con fuente.

---

## 3. Quality checks

### 3.1 Contrato

```json
{
  "qa": {
    "quality": [{
      "name": "lint",
      "command": { "value": "npm run lint", "mode": "detected", "source": "package.json#scripts.lint" },
      "blocking": { "mode": "auto", "value": true, "source": "ci-required-check" },
      "scope": { "mode": "auto", "value": "changed", "source": "ci" },
      "phase": { "mode": "auto", "value": "fast", "source": "default" },
      "threshold": { "mode": "auto", "value": null, "source": "none" },
      "timeout_ms": { "mode": "auto", "value": null, "source": "runner-default" },
      "inputs": { "files": ["src/**"], "source": "detected" }
    }]
  }
}
```

### 3.2 Reglas

- `blocking=auto`: `true` si es required check de CI; `false` si solo local.
- `scope=auto`: `changed` para lint/format; `full` para typecheck/coverage.
- `threshold=auto`: del config existente; si no hay, `null`. No hay 80 universal.
- Quality no genera TCs.
- Quality se registra en `execution.jsonl` como `kind:quality` y se reutiliza por
  comando/inputs/impl.
- Si CI y local discrepan, gana CI para `blocking`; se muestra conflicto.

### 3.3 Comandos

- `init`: no pregunta; `[]` o detecta sin activar.
- `retrofit`: propone; no activa blocking.
- `setup`: pregunta solo para promover advisory→blocking o resolver conflicto.
- `doctor`: valida comando/script, threshold y drift de CI.

---

## 4. Graphify

### 4.1 Contrato

```json
{
  "graphify": {
    "enabled": { "value": true, "mode": "override", "source": "setup" },
    "ensure_on_start": { "mode": "auto", "value": null, "source": "index-state" },
    "context": {
      "context_window_tokens": { "mode": "auto", "value": 250000, "source": "model-profile" },
      "max_context_fraction": { "mode": "auto", "value": 0.15, "source": "policy" },
      "max_tokens": { "mode": "auto", "value": null, "source": "derived" },
      "max_chars": { "mode": "auto", "value": null, "source": "derived" },
      "max_items": { "mode": "auto", "value": 12, "source": "default" },
      "min_similarity": { "mode": "auto", "value": null, "source": "score-distribution" }
    }
  }
}
```

### 4.2 Index state

`.harness/graphify-index.json`:

```json
{
  "schema_version": 2,
  "chunker_version": 2,
  "embedding_model": "nomic-embed-text",
  "updated_at": "...",
  "files": {}
}
```

Si falta versión o es menor:

- `planIncrementalIndex` marca **todos** los archivos como changed;
- `graphify-index` reconstruye proyecto y core;
- se purgan chunks viejos por `base_id`;
- se invalida cache de contexto.

### 4.3 Migración de proyecto viejo

Detección:

- índice sin `chunker_version`/`schema_version`;
- `chunker_version` menor;
- `embedding_model` distinto;
- colección existe pero sin metadatos de versión.

Acciones:

1. `init --retrofit` detecta y marca `needs_reindex`; no reindexa.
2. `setup --check` muestra el estado.
3. `setup --apply` no reindexa; deja el comando.
4. `doctor` advierte.
5. `start` ignora `graphify_context.*` si la versión del cache no coincide.
6. `harness graphify-index --level 2` reindexa proyecto.
7. `harness graphify-index --level 3` reindexa core.
8. `harness_corporate` solo si existe.

Caches:

- `progress/<ticket>/graphify_context.md`;
- `progress/<ticket>/graphify_context.status.json`.

Ambos incluyen `chunker_version`; si no coincide, se regeneran.

### 4.4 Scores y sección

- `score = 1/(1+distancia)` si hay distancia; si no, `null`.
- `min_similarity=auto`: 0.15 inicial; se ajusta con distribución histórica:
  - baja a 0.10 si >70 % de ítems quedan debajo de 0.20;
  - sube a 0.20 si >50 % quedan arriba de 0.50;
  - clamp 0.10–0.30.
- Nivel 2 entrega sección; nivel 3/4 artefacto completo.
- Sin headings: `sectionForChunk` devuelve documento completo y marca
  `section_fallback=true`; no inventa cortes.
- Nivel 4 se omite si `harness_corporate` no existe.
- Documento completo se emite una vez (`full_artifact=true`), no N copias.

### 4.5 Comandos

- `init`: habilita/URLs/hooks; defaults; no indexa.
- `retrofit`: inspecciona colección/índice/chunker; aplica seguro; propone reindex.
- `setup`: budget/min_similarity/ensure; muestra reindex pendiente.
- `doctor`: health, colección, chunker, cache, reindex.

---

## 5. Entorno QA

### 5.1 Contrato

```json
{
  "qa": {
    "environment": {
      "container": { "value": null, "mode": "detected", "source": "docker-compose.yml" },
      "database": { "value": null, "mode": "detected", "source": "compose/env" },
      "schema": { "value": null, "mode": "auto", "source": "runner" },
      "api_url": { "value": null, "mode": "detected", "source": "compose" },
      "token_env": { "value": null, "mode": "detected", "source": ".env.example" },
      "service": { "value": null, "mode": "detected", "source": "compose" }
    },
    "environments": {
      "local": {},
      "ci": {}
    },
    "default_environment": "local"
  }
}
```

Compatibilidad: `qa.environment` plano sigue funcionando. `qa.environments` es
opcional y gana si `HARNESS_QA_ENV` coincide; si no, `default_environment`.

### 5.2 Reglas

- Detección: compose, `.env.example`, CI services, k8s, test config.
- Un único candidato: se aplica.
- Varios: `ambiguous`; no se adivina.
- `token_env` es nombre de variable; nunca valor.
- Secretos reales viven en env/MCP.
- `doctor` valida forma, nombres y ausencia de secretos.

---

## 6. Capabilities

### 6.1 Registro

`src/agents/capabilities.js` es la fuente. Config opcional:

```json
{
  "agents": {
    "capabilities": {
      "qa": { "grant": ["read_source", "write_matrix", "run_checks"], "deny": ["db_query"] },
      "programador": { "grant": ["read_source", "write_source", "run_checks", "run_build"] }
    }
  }
}
```

Reglas:

- `deny` explícito gana.
- No se puede quitar una capability de seguridad.
- Si la plataforma no puede enforcear, se registra `fallback`.

### 6.2 Plataformas

- OpenCode: permisos por comando; QA solo `harness qa-validate*`.
- Claude: tools por subagente; sin permisos por comando.
- Fallback Claude:
  - QA no ejecuta; Gate 2 ejecuta.
  - discovery lee `graphify_context.md`.
  - reviewer lee `execution.jsonl`.

### 6.3 Comandos

- `init`: genera wrappers; no pregunta.
- `retrofit`: muestra mapa/limitaciones; no aplica overrides.
- `setup`: muestra y confirma overrides.
- `doctor`: drift wrappers vs mapa; sugiere `regenerate-agents`.
- `regenerate-agents`: materializa.

---

## 7. Impact inputs

### 7.1 Contrato

Por test:

```json
{
  "inputs": {
    "files": ["src/orders/**"],
    "env": ["DB_URL"],
    "services": ["postgres"],
    "tools": ["node"]
  }
}
```

Global:

```json
{
  "qa": {
    "impact": {
      "mode": { "mode": "auto", "value": "declared", "source": "runner" },
      "select": { "by_name": null, "by_file": null, "source": "runner-capability" },
      "coverage_file": { "value": null, "source": "none" },
      "include_ticket_artifacts": { "mode": "auto", "value": false, "source": "default" }
    }
  }
}
```

### 7.2 Reglas

- Inputs los declara QA/implementer; el CLI no los inventa.
- `coverage_file` opcional: si existe, se usa para mapear source→test.
- Sin inputs: full, marcado.
- Sin select: suite completa una vez y parseo.
- `qa-validate --plan` muestra afectados/omitidos y motivo.
- `impact.mode` ∈ `declared | full`. `declared` usa inputs para seleccionar;
  `full` ignora la selección y ejecuta todo.

### 7.3 Comandos

- `init`: no aplica.
- `retrofit`: detecta select/coverage; propone adapter.
- `setup`: configura adapter; no crea inputs.
- `doctor`: advierte tests sin inputs.

---

## 8. Merge y cierre

### 8.1 Scope

```text
scope = declared files
      ∪ committed diff del ticket (base...HEAD)
      ∪ progress/<ticket>/
      − exclusiones
```

Working tree: solo declarado + `docs/architecture.md` si el arquitecto lo tocó.
Archivos ajenos: block/ask, nunca commit silencioso.

### 8.2 Cierre

```json
{
  "closure": {
    "require_remote": { "mode": "auto", "value": true, "source": "github" },
    "require_tag": { "mode": "auto", "value": true, "source": "release-policy" },
    "require_jira_done": { "mode": "auto", "value": true, "source": "jira" }
  }
}
```

Estado:

```text
pending → merged → tagged → jira_done → bookkeeping → done
```

Cada paso se verifica contra git/PR/tag/Jira. El estado solo cachea.
Si dice `done` y falta evidencia, se reabre.

### 8.3 Comandos

- `init`: detecta base/merge; aplica seguro.
- `retrofit`: detecta remote/CI; aplica seguro.
- `setup`: reconcilia.
- `doctor`: branch, dirty ticket, evidencia de cierre.
- `approve merge`: exige hechos.

---

## 9. Migraciones legacy

| Artefacto | Migración |
|---|---|
| `qa_matrix` sin `basis/source` | Se acepta; `legacy=true`; warning; nuevos tests exigen base |
| `qa_matrix` sin `inputs` | Full; `doctor` advierte |
| `review.json` sin snapshot | Un re-review; luego estable |
| `execution.jsonl` ausente | Primer run full; luego incremental |
| `qa.test_command` | Alias a `qa.runner.command` |
| `qa.test_timeout_ms` | Alias a `qa.runner.timeout_ms` |
| `qa.environment` plano | Default environment |
| `graphify-index` viejo | Reindex completo + cache invalidation |
| `graphify_context` viejo | Se ignora por versión; se regenera |
| `agents` sin capabilities | Se genera mapa default |

---

## 10. Setup UX

### 10.1 `init`

- Pregunta solo identidad, Jira/MCP, remote/base, merge policy, integraciones.
- Detecta stack/test/CI/env/Graphify.
- Aplica valores inequívocos con `source`.
- `ambiguous` queda en `.harness/setup/plan.json`.
- No ejecuta tests ni indexa.

### 10.2 `init --retrofit`

- Escanea conflictos (`ADAPTATION.md`).
- Detecta stack/test/CI/env/Graphify.
- Aplica lo seguro.
- `ambiguous`/reindex quedan pendientes.
- No aplica setup completo ni indexa.

### 10.3 `setup`

- `--check`: diff, fuentes, salud, pendientes.
- Interactivo: solo preguntas `ambiguous`, conflictos o overrides.
- `--apply`: aplica decisiones aceptadas, backup, rollback.
- No inventa defaults.
- No reindexa; deja comando.

### 10.4 `doctor`

- Valida comando/result file/timeout.
- Valida quality/CI drift.
- Valida Graphify/index/cache.
- Valida env/secretos.
- Valida capabilities/wrappers.
- Valida inputs/impact.
- Valida branch/cierre.
- `--fix`: solo reparaciones seguras y enumeradas — branch, instalación de
  hooks de Graphify, invalidación de cache stale. Nunca escribe config, no
  reindexa, no toca merge/cierre.

### 10.5 `regenerate-agents`

- Reconstruye prompts/wrappers desde capabilities.
- No configura el proyecto.
- El proyecto lo usa solo cuando cambian los prompts generados.

---

## 11. Observabilidad

`status` y `doctor` muestran:

- perfil: campo, valor, source, confidence;
- runner: comando, timeout, result file;
- quality: blocking/scope;
- Graphify: health, colección, chunker, cache, min_similarity;
- ejecución: tests ejecutados/reutilizados, motivos;
- capabilities: rol/plataforma/limitación;
- pendientes: `ambiguous`, reindex, inputs faltantes;
- cierre: evidencia faltante.

Métricas:

- suites por ticket;
- ejecuciones por test;
- reutilización;
- re-firms de review;
- aprobaciones de matriz/ejecución;
- commits manuales;
- tiempo de reindex.

---

## 12. E2E híbrido

### 12.1 Stub determinista (CI)

Repo temporal con:

- specs/design/tasks;
- `qa_matrix` con `inputs`;
- runner fake JUnit/JSON;
- DB SQLite;
- Graphify fake con scores;
- review snapshot;
- execution ledger;
- quality checks.

Valida:

- 1 ejecución por input;
- reutilización;
- review vigente;
- quality reuse;
- lock;
- merge scope;
- cierre idempotente;
- Graphify sin duplicados/scores.

### 12.2 Smoke real (manual/CI nocturno)

OpenCode/Claude + Postgres + Chroma/Ollama. No bloquea cada PR.
Mide lo mismo con agentes reales.

---

## 13. Orden de implementación

Siete olas con dependencias estrictas. Coincide con la sección 31.4 (fuente
canónica). No se abre una ola si la anterior no tiene sus tests verdes.

### Ola 5.0 — Config, perfil, precedencia y migraciones base

- Schema aditivo y nullable: `config_version`, `qa.runner`, `qa.environments`,
  `qa.quality_reuse`, `agents.capabilities`, `closure`, `result_format`
  (`go-json`/`trx`), `quality[].inputs`, `impact.{mode,select,coverage_file}`,
  `min_similarity` nullable.
- Loader por capas: allowlist local, `shared_sha256`/`local_sha256`, ignorar
  local en CI, `assertNoCredentials` en saves.
- `normalizeConfig` (aliases en un solo punto) y registro de campos
  (`profileFields.js`).
- Perfil con procedencia y precedencia; plan v2 (lectura v1 compatible).
- Registry de migraciones con `--check/--apply/--only/--json`, idempotente.
- Aceptación: `setup --check` muestra fuentes; no rompe configs viejas.

### Ola 5.1 — Test runner, resultados y timeout medido

- Detección por ecosistema, aliases, timeout medido (muestra global por
  comando), result adapters (`junit`/`json`/`go-json`/`trx`), selección.
- Ledger `kind: suite` para el medidor de timeout.
- Aceptación: runner inequívoco se aplica; `ambiguous` no; resultado viejo no
  certifica.

### Ola 5.2 — Quality y CI

- CI adapter (GitHub/GitLab/Azure), mapping blocking/scope/phase, coverage,
  reutilización por clave (`ticket`/`repo`).
- Aceptación: required CI → blocking; sin token → advisory; quality no crea TCs.

### Ola 5.3 — Graphify: versionado, generaciones y scores

- index versions, reindex full por generación, cache invalidation,
  `min_similarity` auto.
- Aceptación: proyecto viejo reindexa a staging y activa solo si verifica; no
  quedan 5 copias; scores presentes; rollback conserva generación anterior.

### Ola 5.4 — Capabilities, entorno QA e impacto

- Config `grant/deny`, auditoría, invariantes, Claude fallback.
- Multi-env, herencia, validación de secretos.
- Impact inputs/fingerprint/selección; `qa-validate --plan`.
- Aceptación: QA no corre suite directa; `qa-validate --plan` correcto; 0
  afectados omitidos con inputs completos.

### Ola 5.5 — Merge, cierre y E2E stub

- Scope diff/foreign.
- Closure facts + evidencia.
- E2E stub determinista.
- Aceptación: 0 commits manuales; cierre idempotente; E2E verde.

### Ola 5.6 — Observabilidad, seguridad y cierre

- status/doctor/`--json` completo.
- Exit codes y sobre JSON estables.
- Métricas derivadas.
- Smoke real.
- Bump de versión solo al final.
- Aceptación: Ola 5 cerrada con métricas y checklist 30.4.

---

## 14. Criterios de aceptación global

- 0 valores dinámicos pedidos al humano; solo se preguntan decisiones ambiguas, irreversibles o sensibles.
- 0 `ambiguous` aplicados.
- 0 suites duplicadas por input.
- 0 tests afectados omitidos cuando los inputs están completos. Un full run es válido y debe marcarse cuando el impacto es desconocido.
- 0 TCs de cobertura/estética.
- 0 review re-firmado por hash mal formado.
- 0 commits manuales por archivos del ticket.
- 0 “ya cerrado” sin evidencia.
- Graphify: 0 documento duplicado, scores presentes, sección nivel 2, nivel 4 omitido si no existe.
- Reindex completo detectable y verificable.
- Capabilities enforceadas donde la plataforma lo permite; limitación Claude explícita.

---

## 15. Decisiones cerradas

1. Perfil detectado/medido en `.harness/project-profile.json`; overrides en `harness.config.json`.
2. Precedencia: ticket/test > local permitido > shared > medido > detectado > fallback.
3. Agentes proponen; CLI valida; humano decide solo ambiguo/irreversible/sensible.
4. Timeout se mide; no se pregunta ni se inventa.
5. Quality blocking se deriva de CI; local advisory por defecto.
6. Graphify nivel 4 es opcional; no se crea `harness_corporate`.
7. Reindex es migración obligatoria, no paso opcional.
8. Claude no tiene permisos por comando; fallback explícito.
9. `supersedes` cross-ticket queda fuera; solo ticket-local.
10. Locks por ticket; lock por recurso es deuda futura.
11. E2E stub es el gate; smoke real es nocturno/manual.
12. `regenerate-agents` no configura el proyecto.

---

## 16. Matriz de comandos

| Acción | `init` | `init --retrofit` | `setup` | `doctor` | `regenerate-agents` |
|---|---|---|---|---|---|
| Identidad/proyecto | Crea/pregunta lo esencial | Detecta y adapta | Corrige drift | Valida | No aplica |
| Test runner | Detecta; aplica inequívoco | Detecta; aplica inequívoco | Reconcilia; pregunta solo `ambiguous` | Valida comando/script/result file/timeout | No aplica |
| Quality | No pregunta; deja `[]` o detecta sin activar | Detecta y propone; no activa blocking | Confirma blocking/scope/phase | Valida comandos y drift CI | No aplica |
| Graphify config | Habilita/URLs/hooks/defaults | Inspecciona y aplica seguro | Reconcilia budget/min_similarity/ensure | Health/colección/chunker/cache | No aplica |
| Graphify index | Instala hooks; no indexa | Detecta legado; marca `needs_reindex`; no reindexa | Muestra reindex; no lo ejecuta | Advierte reindex; `--fix` invalida cache | No aplica |
| QA environment | No interroga | Detecta compose/env/CI; aplica seguro | Resuelve conflictos | Valida forma/secretos | No aplica |
| Capabilities | Genera wrappers | Muestra mapa/limitaciones | Muestra/confirma overrides | Drift wrappers vs mapa | Materializa prompts/wrappers |
| Impact inputs | No aplica | Detecta select/coverage adapter | Configura adapter | Advierte tests sin inputs | No aplica |
| Merge/base | Pregunta base/merge | Detecta remote/CI | Reconcilia | Valida branch/dirty | No aplica |
| Cierre | No aplica | No aplica | No aplica | Verifica evidencia | No aplica |
| Legacy | No aplica | Detecta y clasifica | Migra lo seguro | Reporta pendientes | No aplica |
| Perfil/proposals | Crea perfil inicial | Crea perfil desde detección | Aplica propuestas aprobadas | Verifica fuentes/precedencia | No aplica |

Reglas:

- `init` y `retrofit` **no** abren un cuestionario de timeout/quality/threshold.
- `setup` no reindexa, no ejecuta tests, no inventa valores.
- `doctor` no escribe config.
- `regenerate-agents` no toca config; solo materializa prompts/wrappers.

---

## 17. Reindexación de Graphify por versión

### 17.1 Versiones

Valores objetivo:

```json
{
  "schema_version": 2,
  "chunker_version": 2,
  "context_cache_version": 2,
  "embedding_model": "nomic-embed-text",
  "active_generation": 2
}
```

Versiones anteriores:

- índice sin `schema_version`/`chunker_version`;
- `chunker_version: 1` (ventanas fijas de ~3 500 chars);
- cache de contexto sin `context_cache_version`;
- `embedding_model` distinto;
- colecciones con chunks viejos pero sin metadatos de generación.

### 17.2 Detección

`detectGraphifyMigration()` devuelve:

```json
{
  "needs_reindex": true,
  "reasons": ["chunker_version_missing", "context_cache_version_missing"],
  "current": { "schema_version": null, "chunker_version": null },
  "target": { "schema_version": 2, "chunker_version": 2, "context_cache_version": 2 },
  "collections": ["project_x", "harness_core"]
}
```

Fuentes:

- `.harness/graphify-index.json`;
- `progress/*/graphify_context.status.json`;
- colecciones Chroma (`project_*`, `harness_core`, `harness_corporate`);
- `embedding_model` global/proyecto.

### 17.3 Comportamiento por comando

| Comando | Comportamiento |
|---|---|
| `init` | Instala hooks; no indexa; no reindexa. |
| `init --retrofit` | Detecta; escribe `graphify-index.json#needs_reindex=true`; no reindexa. |
| `setup --check` | Muestra versión actual/target, razones y comando sugerido. |
| `setup` | Ofrece reindexar; no lo ejecuta. |
| `setup --apply` | No reindexa; solo escribe configuración. |
| `doctor` | Advierte; `--fix` invalida cache viejo, no reindexa. |
| `start` | Ignora `graphify_context.md`/status si `context_cache_version` no coincide. |
| `graphify-index --level 2` | Construye nueva generación del proyecto. |
| `graphify-index --level 3` | Construye nueva generación del core. |
| `status` | Muestra versión activa, target, reindex pendiente y cache inválido. |

### 17.4 Reindex seguro por generación

Para no dejar una colección a medias:

1. Construir en una colección staging:
   - `project_<id>__gen2`
   - `harness_core__gen2`
2. Indexar todos los archivos con el chunker nuevo.
3. Verificar:
   - chunks por documento;
   - ausencia de `base_id` duplicados;
   - scores disponibles;
   - sin documentos repetidos N veces.
4. Actualizar `.harness/graphify-index.json`:
   - `active_generation: 2`;
   - `collections: { project: ..., core: ... }`;
   - versiones.
5. La capa de query resuelve la colección activa desde el índice.
6. La generación anterior queda para rollback.
7. `doctor` puede purgar la generación vieja después de verificación.

Si falla la indexación:

- no se cambia `active_generation`;
- la generación anterior sigue siendo la activa;
- el staging se puede descartar;
- `doctor` muestra el error.

### 17.5 Invalidación de cache

Al activar una generación nueva:

- `progress/*/graphify_context.md` se marca inválido;
- `progress/*/graphify_context.status.json` se marca inválido;
- `start` regenera contexto;
- `doctor` reporta cache viejo.

El cache incluye:

```json
{
  "context_cache_version": 2,
  "chunker_version": 2,
  "generation": 2,
  "scores": true
}
```

### 17.6 Qué no se hace

- No se crea `harness_corporate`.
- No se reindexa en `init`/`retrofit`/`setup` automáticamente.
- No se borra la generación anterior antes de verificar.
- No se reutiliza cache de una generación anterior.
- No se acepta `partial` por índice legado como contexto suficiente.

### 17.7 Verificación

Después de reindexar:

- `conventions.md` ya no tiene 6 cortes fijos de 3 500 chars;
- `graphify-query` no repite el documento 5 veces;
- `graphify_context.md` no tiene 5 marcadores del mismo doc;
- el status tiene `score` y `chunker_version`;
- `doctor` reporta `ready` y sin `needs_reindex`.

### 17.8 Aceptación

- Proyecto sin versión de índice → detectado como legado.
- `retrofit` no reindexa; deja pendiente.
- `setup --apply` no reindexa.
- `graphify-index` construye staging y activa solo si verifica.
- `start` no usa cache viejo.
- Rollback conserva generación anterior.

---

## 18. Contrato de configuración, perfil y precedencia

Esta sección elimina la contradicción de las secciones 1–8: los ejemplos con
`value/mode/source` **no se escriben dentro de `harness.config.json`**. La
configuración explícita sigue siendo plana; la procedencia vive aparte.

### 18.1 Capas y archivos

| Archivo | Contenido | Versionado | Autoridad |
|---|---|---|---|
| `harness.config.json` | Overrides explícitos, valores planos | Sí | Máxima después de ticket/test |
| `.harness/project-profile.json` | Detecciones/mediciones con procedencia | No (local) | Inferior a config |
| `.harness/setup/plan.json` | Propuesta, diff y decisiones pendientes | No (local) | No es config hasta `--apply` |
| `progress/<ticket>/profile_proposal.json` | Propuesta de agentes para un ticket | Sí (evidencia) | No se aplica sin CLI |

`harness.config.json` no contiene objetos `{value, mode, source}`. Contiene:

```json
{
  "config_version": 2,
  "qa": {
    "runner": {
      "command": "npm test",
      "timeout_ms": null,
      "result_file": "test-results/junit.xml",
      "result_format": "junit",
      "select": {
        "by_file": "npx jest --runTestsByPath {files}",
        "by_name": "npx jest -t {name}"
      }
    },
    "quality": [],
    "environment": {},
    "environments": {},
    "default_environment": "local",
    "impact": {
      "coverage_file": null,
      "include_ticket_artifacts": false
    },
    "quality_reuse": "ticket"
  },
  "graphify": {
    "context": { "min_similarity": null }
  }
}
```

`null` significa “usar la capa inferior”, no “valor nulo”. Un valor ausente y
un `null` se comportan igual al resolver.

Los contratos con `{value, mode, source}` de las secciones 2–8 describen la
**entrada de perfil**. En `harness.config.json` se escribe solo la forma plana:

```json
{
  "qa": {
    "quality": [{
      "name": "lint",
      "command": "npm run lint",
      "blocking": true,
      "scope": "changed",
      "phase": "fast",
      "timeout_ms": null,
      "threshold": null,
      "inputs": { "files": ["src/**"] }
    }],
    "environment": {
      "container": "app",
      "database": "postgres",
      "schema": "public",
      "api_url": "http://localhost:3000",
      "token_env": "HARNESS_API_TOKEN",
      "service": "api"
    },
    "environments": {
      "ci": { "api_url": "http://api:3000" }
    }
  },
  "agents": {
    "capabilities": {
      "qa": { "grant": ["run_checks"], "deny": ["db_query"] }
    }
  },
  "closure": {
    "require_remote": true,
    "require_tag": true,
    "require_jira_done": true
  }
}
```

La procedencia de esos valores vive en `.harness/project-profile.json`, no en
la config. El schema zod acepta `null` en los campos derivados
(`timeout_ms`, `result_file`, `min_similarity`, `threshold`, `coverage_file`)
para expresar “usar la capa inferior”.

### 18.1.1 Matriz de capas

| Grupo | `harness.config.json` (shared) | `harness.config.local.json` (local) | `.harness/project-profile.json` | `mcp.config.json` |
|---|---|---|---|---|
| Identidad | `project.name`, `jira_project`, `github_repo` | No | No | No |
| Frontera source | `source_paths`, `source_exceptions`, `non_source_paths` | Prohibido | Detectado solo como propuesta | No |
| Branch/merge | `base_branch`, `branch_source`, `require_clean_base`, `merge_policy` | Prohibido | Detectado solo como propuesta | No |
| Jira/versionado | `jira.*`, `project.tracker`, `project.versioning` | Prohibido | No | Credenciales Jira |
| Runner | `qa.runner.command`, `result_file`, `result_format`, `select` | Solo `timeout_ms` | Detectado/medido | No |
| Quality | `qa.quality.*` (comando, blocking, scope, phase, threshold) | Prohibido | Detectado | No |
| Impacto | `qa.impact.*`, `qa.quality_reuse` | Prohibido | No | No |
| Entorno | `qa.environments.ci`, `qa.default_environment` | `qa.environment.*`, `qa.environments.local.*` | Detectado | Tokens |
| Graphify política | `enabled`, `ensure_on_start`, `context` (budget, `min_similarity`, levels) | Prohibido | Medido (scores) | No |
| Graphify endpoints | No | `chromadb_url`, `ollama_url`, `defer_dir` | Health | No |
| Capabilities | `agents.capabilities` | Prohibido | No | No |
| Agente runner | `agents.runner` | Permitido (path/plataforma local) | No | No |
| Watchdog/recursos | `runtime.watchdog.*`, `resources.*` | Permitido | Medido | No |
| Deploy | `deploy.enabled`, `integrations.n8n.*` | `deploy.targets` (host/user/path) | No | SSH/passphrase/password |
| Cierre | `closure.*` | Prohibido | No | No |

Allowlist de escritura local:

```text
agents.runner
deploy.targets
graphify.chromadb_url
graphify.ollama_url
graphify.context.defer_dir
qa.default_environment
qa.environment.*
qa.environments.local.*
qa.runner.timeout_ms
resources.*
runtime.watchdog.*
```

Reglas:

- `harness.config.local.json` **no puede** cambiar contrato, gates, seguridad,
  frontera, branch, merge, capabilities ni cierre. Si lo intenta:
  - al leer: warning y `doctor` lo marca como `local_forbidden`;
  - al escribir: error, no se aplica.
- Un valor que cambia semántica de tests/quality/gates debe ser shared. Si
  falta en shared y solo está en local, CI no lo verá y el resultado no es
  reproducible; `doctor` lo reporta.
- `deploy.targets` puede ser shared por decisión explícita (`--shared`); por
  defecto es local porque contiene host/usuario/path de máquina.
- `password`, `passphrase`, `token` y `api_key` van solo a `mcp.config.json`.
  `ssh_key` es un path: local, no secreto.
- En CI (`CI=true`), el CLI ignora `harness.config.local.json` salvo
  `HARNESS_ALLOW_LOCAL_CONFIG=1`; así un valor local no cambia el resultado
  de CI por accidente.
- `setup --check` muestra tres columnas: shared, local y perfil. Un cambio
  local no se presenta como cambio shared.
- `saveHarnessConfig`/`saveLocalConfig` deben llamar a
  `assertNoCredentials`; hoy la función existe pero no se usa.
- `planStaleness` compara `shared_sha256` para contrato y `local_sha256` para
  las secciones de entorno; un cambio local no invalida un plan de frontera.

### 18.2 Perfil

```json
{
  "schema_version": 1,
  "generated_at": "2026-12-01T00:00:00.000Z",
  "config_sha256": "sha256:...",
  "shared_sha256": "sha256:...",
  "local_sha256": null,
  "entries": {
    "qa.runner.command": {
      "value": "npm test",
      "mode": "detected",
      "source": "package.json#scripts.test",
      "confidence": "high",
      "detected_at": "2026-12-01T00:00:00.000Z",
      "expires_at": null,
      "evidence": ["package.json"],
      "evidence_hashes": { "package.json": "sha256:..." },
      "candidates": [],
      "notes": null
    }
  }
}
```

Reglas:

- `mode`: `detected | measured | auto | override | ambiguous | fallback`.
- `source` es obligatorio salvo `fallback`.
- `candidates` solo existe en `ambiguous`; un `ambiguous` **no resuelve**.
- `evidence_hashes` permite invalidar sin leer todo el proyecto en cada run.
- El perfil no guarda secretos ni valores de credenciales.
- Tamaño máximo 1 MB; JSON válido; escritura atómica.

### 18.3 Resolución

```text
1. override del test/ticket          (solo campos allowlisted)
2. override local permitido          (solo allowlist de 18.1.1)
3. valor explícito en config shared  (no null)
4. valor medido vigente              (mode=measured, no expirado)
5. valor detectado vigente           (mode=detected/auto, no expirado)
6. fallback del CLI                  (solo si está documentado)
```

Un valor `local` solo existe para claves de la allowlist. Si aparece una clave
prohibida en local, no entra a la resolución: se reporta y gana shared.

Contrato de la función:

```js
resolveProfileField(field, {
  test, ticket, config, profile, fallback
}) => {
  value,
  resolved: true|false,
  mode,
  source,
  confidence,
  stale: false,
  conflict: null | { config, profile },
  reason: null
}
```

Reglas duras:

- `ambiguous` y `conflict` devuelven `resolved: false`.
- Un campo no resuelto **no se inventa**. El consumidor decide:
  - runner: no ejecuta suite; falla con acción concreta;
  - impact: ejecuta full y marca `impact_unknown=true`;
  - timeout: `null` con warning, nunca un número arbitrario;
  - min_similarity: fallback conservador 0.15 solo si no hay distribución.
- Ticket/test solo puede sobreescribir: `qa.runner.timeout_ms`,
  `qa.runner.select`, `qa.impact`, `qa.quality[].phase` y `inputs`.
  No puede sobreescribir seguridad, merge, closure ni source boundary.
- Si config y perfil discrepan, gana config y se registra `conflict`;
  `setup --check` lo muestra. No se borra el perfil automáticamente.

### 18.4 Expiración e invalidación

| Tipo | Expira cuando |
|---|---|
| `detected` | cambia el hash de una evidencia, o pasan 30 días |
| `measured` | pasan 20 ejecuciones nuevas, o 7 días |
| `auto` | cambia su fuente de cálculo (índice, CI, historial) |
| `override` | nunca; solo lo cambia una decisión humana |
| `fallback` | nunca; es el último recurso |

`expires_at: null` significa “revalidar en el próximo `setup`/`doctor`”, no
“válido para siempre”. En runtime solo se comprueba `expires_at` y
`evidence_hashes` de forma barata; no se re-escanea el proyecto en cada test.

### 18.5 Escritura, bloqueo y backup

- Escritura atómica: archivo temporal + `rename`.
- Lock `.harness/profile.lock`, stale a los 10 minutos.
- Antes de reemplazar: backup en `.harness/backups/profile-<stamp>.json`.
- Si falla la escritura o la validación, se restaura el backup.
- `harness.config.json` se escribe solo por `init`, `retrofit` y
  `setup --apply`; nunca por `doctor`, agentes o runtime.

### 18.6 Propuesta de agentes

```json
{
  "ticket": "ABC-1",
  "base_profile_hash": "sha256:...",
  "fields": [
    {
      "field": "qa.runner.command",
      "value": "pnpm test",
      "reason": "la Epic migró de npm a pnpm",
      "evidence": ["package.json", "pnpm-lock.yaml"],
      "risk": "low"
    }
  ]
}
```

Validación del CLI:

- `field` debe existir en el registro de campos.
- `value` debe pasar el tipo/validación del campo.
- `base_profile_hash` debe coincidir con el perfil actual; si no, la propuesta
  es `stale` y no se aplica.
- No puede cambiar `deny` de capabilities, merge policy, closure ni source
  boundary.
- Si contradice un override explícito, se marca `conflict` y requiere decisión.
- `risk=high` requiere decisión humana explícita en el plan.
- La propuesta no escribe config: solo alimenta `setup --check`/`--apply`.

Quién la produce:

- `discovery`: stack, runner, CI, entorno, Graphify.
- `arquitecto`: cambio de arquitectura que afecta stack/runner/índice.
- `qa`: result file, selección, inputs, quality que afecta aceptación.

`setup --check` la ingesta en `sections.profile.fields`; un campo `high` o en
conflicto se convierte en `pending_decision`. `setup --apply` solo escribe los
campos aceptados. `regenerate-agents` incluye en los prompts la ruta
`progress/<ticket>/profile_proposal.json` y el schema, sin dar permiso de
editar `harness.config.json`.

### 18.7 Plan de setup v2

`.harness/setup/plan.json`:

```json
{
  "version": 2,
  "generated_at": "...",
  "observations": {},
  "sections": {
    "boundary": {},
    "profile": { "fields": {} },
    "quality": {},
    "graphify": {},
    "environment": {},
    "capabilities": {},
    "impact": {},
    "closure": {}
  },
  "decisions": {},
  "applied_config_sha256": null,
  "applied_at": null
}
```

Compatibilidad:

- v1 se lee: `proposal` + `decisions` se mapean a `sections.boundary`.
- Al escribir, siempre v2.
- Un plan v1 con decisiones aceptadas se puede aplicar sin perderlas.
- `--check` solo escribe `.harness/setup/*`.
- `--apply` aplica solo decisiones aceptadas y valores inequívocos; si falta
  una decisión requerida, no escribe config y sale con checkpoint humano.

### 18.8 Decisiones humanas permitidas

Solo estas se preguntan:

- frontera source/no-source;
- `base_branch` en conflicto;
- `branch_source` cuando hay remoto y no está declarado;
- `merge_policy` en conflicto;
- credenciales/secretos;
- integraciones opcionales;
- promover quality de advisory a blocking;
- override de capability que afecte seguridad;
- cambiar requisitos de cierre;
- aceptar un runner `ambiguous` cuando no hay CI ni script raíz.

No se preguntan: timeout, result file, threshold de cobertura, phase,
`min_similarity`, inputs de impacto ni valores derivados.

---

## 19. Runner: detección, resultados y selección

### 19.1 Matriz de detección

| Ecosistema | Evidencia | Comando por defecto | Resultado | Selección | Timeout fallback |
|---|---|---|---|---|---|
| Node script | `package.json#scripts.test` o `harness:test` | `npm run test` | reporter configurado; si no, ninguno | según runner | 10 min |
| Jest | dep/config `jest` | `npx jest` | `jest-junit` si está configurado | `--runTestsByPath {files}`, `-t {name}` | 10 min |
| Vitest | dep/config `vitest` | `npx vitest run` | reporter `junit`/`json` | archivo, `-t {name}` | 10 min |
| Playwright | `playwright.config.*` | `npx playwright test` | JSON/JUnit si reporter | archivo, `--grep {name}` | 30 min |
| pytest | `pyproject.toml`, `pytest.ini`, `tox.ini` | `pytest` | `--junitxml` | archivo, `-k {name}` | 10 min |
| Go | `go.mod` | `go test ./...` | `-json` nativo | `-run {name}`, paquete | 10 min |
| Cargo | `Cargo.toml` | `cargo test` | libtest JSON (inestable) o nextest JUnit | nombre de test | 15 min |
| Maven | `pom.xml` | `mvn -q test` | Surefire XML | `-Dtest={name}` | 20 min |
| Gradle | `build.gradle`, `build.gradle.kts` | `./gradlew test` | JUnit XML | `--tests {name}` | 20 min |
| .NET | `.sln`, `.csproj` | `dotnet test` | TRX (no JUnit nativo) | `--filter {name}` | 20 min |
| PHPUnit | `composer.json`, `phpunit.xml` | `vendor/bin/phpunit` | `--log-junit` | `--filter {name}` | 10 min |
| RSpec | `Gemfile`, `.rspec` | `bundle exec rspec` | formatter JUnit | archivo, `-e {name}` | 10 min |

Prioridad:

```text
override explícito
  → CI required test
  → script raíz/agregador
  → manifest del ecosistema
  → ambiguous
```

El comando de CI se usa verbatim solo si es un comando shell ejecutable en el
repo (p. ej. `npm test`). Si es una acción compuesta o un YAML opaco, se usa el
script raíz y se registra `source=ci` con `command_from=script`.

Reglas:

- Monorepo: si hay script raíz que agrega todo, gana. Si no, se listan los
  paquetes y el campo queda `ambiguous`; no se elige un paquete al azar.
- Varios ecosistemas sin agregador: `ambiguous`.
- `.NET` TRX no se finge como JUnit. Sin converter, `result_file` queda `null`
  y los checks `test_result` no están disponibles.
- `result_format` admitidos: `junit | json | go-json | trx`.
  `go-json` es JSON Lines; `trx` requiere adapter explícito.

### 19.2 Timeout medido

- Muestra: últimas 20 ejecuciones `passed|failed` completas.
- Se excluyen `timeout`, abortos y `environment_blocked`.
- Con ≥5 muestras: `p95 * 2`.
- Con <5 muestras: `max(duration) * 2`.
- Clamp: 60 s mínimo, 30 min máximo.
- Si no hay historial: default del runner de la tabla.
- Si el runner no tiene default: `null` + warning; no se inventa.
- Un timeout de test/check gana sobre el global.
- Un timeout explícito de CI se registra como `detected` de alta confianza;
  el valor medido sigue ganando si hay muestra suficiente.

La muestra no sale de tests individuales: `execution.jsonl` registra una
entrada por corrida de suite:

```json
{
  "kind": "suite",
  "suite_run_id": "sha256:...",
  "phase": "gate",
  "source": "gate2",
  "status": "passed|failed|timeout",
  "duration_ms": 42000,
  "test_count": 54,
  "command": "npm test",
  "certifiable": true
}
```

`latestExecutions` ignora `kind: suite` para reutilización de tests, pero el
medidor de timeout la consume. `normalizeExecution` debe aceptar `kind: suite`.

### 19.3 Resultado normalizado

```json
{
  "suite_run_id": "sha256:...",
  "started_at": "...",
  "finished_at": "...",
  "format": "junit|json|go-json|trx",
  "source": "test-results/junit.xml",
  "fresh": true,
  "counts": { "passed": 0, "failed": 0, "not_run": 0 },
  "tests": [
    {
      "id": "archivo::nombre",
      "name": "nombre",
      "file": "tests/foo.test.js",
      "status": "passed|failed|not_run",
      "duration_ms": 123,
      "failure": "mensaje corto"
    }
  ]
}
```

Reglas:

- `suite_run_id = sha256(ticket, command, started_at, impl_hash)`: identifica
  una corrida de suite de forma estable y agrupa sus resultados.
- `fresh` es `mtime >= started_at - 2s`; un archivo viejo no certifica.
- `result_file` acepta glob; se toman hasta 50 archivos y solo los de la
  corrida actual.
- Varios archivos: se fusionan por `name`; duplicado gana el último y se avisa.
- Test ausente en el resultado: `not_run`, nunca `passed`.
- `test_result` busca por nombre exacto, nombre normalizado y luego
  `file + name`; si no encuentra, `not_run` con warning.
- Un reintento automático solo se permite para error de entorno, se registra
  `attempt` y el resultado no es certificable hasta un pass limpio.
- Un test marcado `flaky` no certifica.
- El CLI importa el resultado una vez por suite; los checks lo consumen.

### 19.4 Selección

```json
{
  "select": {
    "by_file": { "value": "npx jest --runTestsByPath {files}", "source": "runner-capability" },
    "by_name": { "value": "npx jest -t {name}", "source": "runner-capability" }
  }
}
```

- Placeholders: `{files}` (lista citada) y `{name}` (un test citado).
- Sin plantilla: suite completa una vez y parseo.
- Lote máximo: 40 archivos o 6 000 caracteres de comando; se parte en varios
  comandos y se fusionan resultados.
- Si un test no se puede mapear al runner: se ejecuta la suite completa y se
  marca `selection_fallback=true`.
- `mode: suite|isolated`: `isolated` solo si hay plantilla y el test no es
  `exclusive`, `mutates` ni `requires_clean`.
- Un test con estado compartido no certifica en `isolated`.

### 19.5 Aceptación

- Runner inequívoco se aplica con `source`; ambiguo no se aplica.
- Timeout medido con muestra; sin muestra, default o `null`.
- Resultado viejo no certifica.
- Sin reporter, `test_result` no está disponible y se informa.
- Selección cae a suite cuando no puede mapear.

---

## 20. Quality y CI

### 20.1 Adapter de CI

```js
detectCi(cwd) => {
  provider: 'github'|'gitlab'|'azure'|'none',
  files: [],
  remote: 'origin'|null
}

readCiChecks({ cwd, provider, tokenEnv }) => {
  status: 'ok'|'no_token'|'no_ci'|'unavailable'|'parse_error',
  checks: [{
    name, command, required, scopeHint, source
  }]
}
```

Reglas:

- GitHub: workflows con `pull_request`; `required` solo desde branch
  protection (API con token). Sin token, `blocking=false` y `status=no_token`.
- GitLab: `.gitlab-ci.yml`; sin API de required checks, advisory salvo
  configuración explícita.
- Azure: pipeline YAML; required solo con branch policies y token; si no,
  advisory.
- `unavailable`/`parse_error`: no bloquea; se muestra y se usa config/local.
- El parser YAML no ejecuta nada y tiene límite de tamaño (1 MB por archivo).

### 20.2 Mapeo

| Señal | `name` | `scope` | `phase` |
|---|---|---|---|
| lint, eslint, ruff, golangci | `lint` | `changed` | `fast` |
| typecheck, tsc, mypy, pyright | `typecheck` | `full` | `fast` |
| format, prettier, biome | `format` | `changed` | `fast` |
| coverage, nyc, c8 | `coverage` | `full` | `final` |
| audit, security, snyk | `security` | `full` | `final` |
| test/e2e | no es quality | — | — |

- `blocking=auto`: `true` solo si es required check de CI; si no, `false`.
- `scope=auto`: tabla anterior.
- `phase=auto`: tabla anterior.
- `threshold=auto`: del config existente (`coverageThreshold`,
  `check-coverage --lines`, `fail_under`, jacoco) o de un flag de threshold en
  el comando de CI; si no hay, `null`. No hay 80.
- Si CI y config discrepan en `blocking`, gana CI y se registra conflicto.
- `doctor` muestra `no_token`/`unavailable`; no lo trata como fallo.

### 20.3 Coverage

Formatos admitidos: `lcov`, `cobertura`, `jacoco`, `json-summary`.

- Se usa para threshold y reporte.
- Solo se usa para mapear source→test si el reporte trae contexto por test.
- Es **aditivo**: puede agregar tests, nunca omitirlos.
- Sin reporte: no se infiere cobertura ni se inventa threshold.
- Reporte viejo: no se usa; warning.

### 20.4 Reutilización

Clave:

```text
sha256(command, timeout_ms, scope, inputs, changed_files, impl_hash, ci_config_hash)
```

- Default: reutilización dentro del ticket.
- `qa.quality_reuse=repo`: permite reutilizar entre tickets solo si la clave
  y el `impl_hash` actual coinciden y el resultado fue `certifiable`.
- Un resultado blocking reutilizado debe seguir siendo `certifiable`.
- Si cambia el config de CI, la clave cambia y se re-ejecuta.
- Quality no genera TCs ni se mezcla con aceptación.
- Fallo blocking: Gate 2 falla. Fallo advisory: warning.

### 20.5 Aceptación

- Required CI → blocking; local → advisory.
- Sin token → advisory, no fallo.
- Threshold solo si existe en config.
- Quality reutilizado no se re-ejecuta; cambio de impl lo invalida.
- Ningún quality se convierte en TC.
- Gate 2 no agrega validaciones de apariencia, reuso ni preferencias; solo
  fallos reales de funcionalidad, seguridad o merge.

---

## 21. Entorno QA

### 21.1 Alcance

Ola 5 usa entorno **declarativo**. El CLI no levanta ni baja contenedores,
bases ni servicios. Los checks declaran `precondition`/`cleanup`; el runner los
ejecuta. Orquestación de compose/DB queda como deuda explícita, no como
comportamiento implícito.

### 21.2 Resolución

```text
1. override del test/check (environment o inline)
2. qa.environments[HARNESS_QA_ENV]
3. qa.environments[qa.default_environment]
4. qa.environment plano
5. env vars HARNESS_QA_* / QA_*
6. vacío
```

- Un entorno hereda del plano y solo sobreescribe lo declarado.
- `${VAR}` se expande solo en campos no secretos; si falta, warning.
- `token_env` es nombre de variable; nunca se expande a valor.
- Un check puede declarar `environment: "ci"`.

### 21.3 Validación

- Nombres de variable: `^[A-Z_][A-Z0-9_]*$`.
- URLs: `http(s)` válidas.
- `container`/`service` deben existir en compose si hay compose.
- `schema` no puede ser un valor de conexión completo.
- Detección de secretos: claves que parezcan token/password/key se rechazan
  salvo `*_env`.
- `doctor`: valida forma y, solo si el proyecto lo pide, reachability de
  `api_url` con timeout corto y sin mutar. No hace `compose up`.

### 21.4 Aceptación

- El entorno resuelto es el mismo para todos los checks del batch.
- `HARNESS_QA_ENV` selecciona el entorno correcto.
- Un secreto nunca se imprime.
- Un entorno ambiguo no se aplica.
- Sin compose, el proyecto sigue funcionando con env vars.

---

## 22. Capabilities

### 22.1 Catálogo

El catálogo canónico es el que ya existe en `src/agents/capabilities.js`.
Ola 5 **no renombra** capabilities: agrega configuración, auditoría y fallback.
Si se agrega una capability nueva, se hace de forma aditiva y con migración.

| Capability | Significado |
|---|---|
| `orchestrate` | Orquestar el flujo; el líder invoca el CLI |
| `read_source` | Leer código fuente |
| `search_source` | Buscar en código (`Grep`/`Glob`) |
| `inspect_env` | Inspeccionar entorno/estado |
| `write_specs` | Escribir specs del ticket |
| `write_architecture` | Escribir decisiones/arquitectura |
| `write_matrix` | Escribir/editar `qa_matrix` |
| `write_source` | Editar código fuente |
| `read_execution` | Leer ledger/evidencia |
| `graphify_context` | Consultar contexto Graphify |
| `run_checks` | Ejecutar checks vía CLI |
| `run_build` | Ejecutar build |
| `db_query` | Consultar DB |

Acciones que **no** son capabilities de agente y quedan en el CLI:
merge, tag, commit, push, transición Jira, deploy y lanzamiento de subagentes.
Un agente no puede recibirlas por `agents.capabilities`.

### 22.2 Defaults por rol

| Rol | Grant actual | Deny efectivo |
|---|---|---|
| `leader` | `orchestrate` | `write_source` directo; solo CLI para artefactos |
| `discovery` | `read_source`, `search_source`, `inspect_env`, `graphify_context` | `write_source`, `write_specs`, `write_matrix`, `write_architecture`, `run_checks` |
| `spec_author` | `read_source`, `write_specs`, `graphify_context` | `write_source`, `write_matrix`, `write_architecture`, `run_checks` |
| `arquitecto` | `read_source`, `write_architecture` | `write_source`, `write_specs`, `write_matrix`, `run_checks` |
| `implementer` | `read_source`, `write_source`, `run_checks`, `run_build`, `graphify_context` | `write_specs`, `write_matrix`, `write_architecture`, `db_query`, deploy/merge/tag |
| `programador` | `read_source`, `write_source`, `run_checks`, `run_build`, `db_query`, `graphify_context` | `write_specs`, `write_matrix`, `write_architecture`, deploy/merge/tag |
| `qa` | `read_source`, `write_matrix`, `run_checks` | `write_source`, `run_build`, `db_query` |
| `reviewer` | `read_source`, `read_execution` | `write_source`, `run_checks`, `db_query` |

`run_checks` para QA significa **solo** `harness qa-validate*`; no ejecutar
`npm test`, `pytest` ni el runner directo.

Nota de compatibilidad: `discovery` y `programador` conservan lo que ya
permiten hoy. Si un proyecto quiere negarlo, lo hace por config; Ola 5 no
revoca capabilities existentes en silencio.

### 22.3 Invariantes de seguridad

- QA nunca escribe source ni ejecuta el runner directo.
- Reviewer nunca escribe source.
- Implementer/programador no hacen merge, tag, deploy ni transición Jira.
- `leader` no edita source directo; opera por CLI.
- Ningún rol lee secretos.
- `deny` explícito gana sobre `grant`.
- No se puede quitar una capability marcada como seguridad.
- Un capability desconocido se rechaza.

### 22.4 Plataformas

| Plataforma | Enforcement | Fallback |
|---|---|---|
| OpenCode | Permisos por agente/comando | — |
| Claude | Tools por subagente; sin permiso por comando | QA no ejecuta; Gate 2 ejecuta; discovery usa contexto cacheado; reviewer lee ledger |

- OpenCode: `bash` de QA allowlist `harness qa-validate*`; deny de runner
  directo. Implementer allowlist de comandos del perfil; deny deploy/push.
- Claude: se declara la limitación en el wrapper y en `doctor`; no se finge
  enforcement.
- Si la plataforma no puede enforcear y no hay fallback, `doctor` falla.

### 22.5 Configuración y wrappers

```json
{
  "agents": {
    "capabilities": {
      "qa": { "grant": ["run_checks"], "deny": ["db_query"] }
    }
  }
}
```

- `grant` del proyecto suma; `deny` quita.
- No puede quitar seguridad.
- `regenerate-agents` materializa desde el mapa efectivo; no decide.
- `doctor` compara hashes de wrappers vs mapa y sugiere regenerar.

### 22.6 Aceptación

- QA no puede correr el runner directo en OpenCode.
- QA puede correr `harness qa-validate`.
- Reviewer no escribe source.
- Implementer no despliega.
- Claude muestra la limitación y usa fallback.
- Un override no puede degradar seguridad.

---

## 23. Impacto e inputs

### 23.1 Inputs

```json
{
  "inputs": {
    "files": ["src/orders/**", "!src/orders/legacy/**"],
    "env": ["DB_URL"],
    "services": ["postgres"],
    "tools": ["node"]
  }
}
```

- Globs relativos a la raíz; sin `..` ni rutas absolutas.
- `!` niega.
- `env`/`services`/`tools` son nombres, no valores.
- Un input vacío no equivale a “sin dependencias”; equivale a “desconocido”
  salvo que el test declare explícitamente `inputs: {files: []}`.

### 23.2 Fingerprint e invalidación

```text
sha256(
  contrato del test,
  inputs declarados,
  hash de archivos que matchean inputs,
  impl_hash,
  matriz hash
)
```

- Cambia el contrato/matriz: se invalida todo.
- Cambia `impl_hash`: se invalida todo.
- Cambia un archivo del input: se invalida ese test.
- Cambia solo un archivo no declarado: no invalida.

### 23.3 Selección

1. `--test`/`onlyNames` gana.
2. Sin cambios: solo globales (sin inputs/artifact) y se marca.
3. Con cambios:
   - test con inputs que matchean → ejecutar;
   - test sin inputs → ejecutar y marcar `impact_unknown`;
   - test con inputs que no matchean → omitir **solo** si los inputs son
     completos y no hay cobertura desconocida.
4. `coverage_file` es aditivo: agrega tests, nunca omite.
5. Si el runner no soporta selección: suite completa y `selection_fallback`.
6. Si cambió el hash de la matriz o el `impl_hash`, se ejecuta full salvo que
   `--resume` pueda probar reutilización certifiable con el mismo fingerprint.
7. `--full` fuerza todo; `--affected` selecciona por impacto.

### 23.4 Salida de `qa-validate --plan`

```json
{
  "full": false,
  "selected": [{ "name": "...", "reason": "input match" }],
  "skipped": [{ "name": "...", "reason": "sin cambios en inputs" }],
  "unknown": [{ "name": "...", "reason": "sin inputs declarados" }],
  "commands": []
}
```

### 23.5 Aceptación

- 0 tests afectados omitidos cuando los inputs están completos.
- Un test sin inputs se ejecuta; nunca se omite por “no afectado”.
- Full run es válido y se marca cuando el impacto es desconocido.
- `--plan` explica cada selección/omisión.

---

## 24. Merge y cierre

### 24.1 Scope exacto

```text
scope = diff commiteado (merge-base(base, HEAD)..HEAD)
      ∪ archivos declarados en impl.json
      ∪ progress/<ticket>/
      ∪ docs/architecture.md si el arquitecto lo tocó
      − exclusiones del proyecto
```

Reglas:

- Se usa `merge-base`, no `base...HEAD` a ciegas, para no arrastrar avances
  de la base.
- Archivos sucios fuera del scope: **block** por defecto. Se permite
  `--proceed-anyway` con motivo registrado; nunca commit silencioso.
- Archivos borrados/renombrados cuentan.
- Submódulos: se avisan y no se commitean.
- Si el branch tiene commits de otro ticket (trailer `Harness-Ticket: ID` o
  archivos fuera del scope), se bloquea y se pide branch separado.

### 24.2 Verificación de merge

| Modo | Verificación |
|---|---|
| `pr` | PR `MERGED` + merge commit ancestro de base; API o git local |
| `local` | merge commit/ancestro en base; fast-forward válido |
| offline | solo prueba local de ancestro; se marca `degraded` |

- Nunca se confía solo en `merge.merged=true` del estado.
- Si el PR está cerrado sin merge, no se marca merged.
- Si el merge commit no es ancestro de la base, no se marca merged.
- Si la API de GitHub no está disponible, se permite prueba local de ancestro
  y se marca `degraded`; no se permite `done` sin `--confirm-degraded`.
- El tag debe apuntar al merge commit (o al commit de release declarado).
- Si Jira es requerido y no está disponible, el cierre sale con exit 4 y no
  marca `done`.

### 24.3 Estado de cierre

`progress/<ticket>/merge.json`:

```json
{
  "phase": "pending|merged|tagged|jira_done|bookkeeping|reopened|done",
  "merged": false,
  "tag": null,
  "jira_done": false,
  "bookkeeping": false,
  "done": false,
  "closure_pending": true,
  "facts": {
    "merge_commit": null,
    "base_sha": null,
    "pr": null,
    "tag_sha": null,
    "jira_status": null
  },
  "evidence": [],
  "updated_at": "..."
}
```

- `done` solo si todos los pasos requeridos tienen evidencia.
- `require_remote`, `require_tag`, `require_jira_done` son condicionales:
  - remoto solo si hay remote;
  - tag solo si hay versioning;
  - Jira solo si hay transición configurada.
- Si el estado dice `done` y falta evidencia, se reabre.
- Orden: merge → tag → Jira Done → bookkeeping → done.
- `--resume-closure` completa solo lo que falta; no repite merge.

### 24.4 Idempotencia y fallos

- Re-ejecutar verifica hechos y salta pasos completos.
- Si falla tag/Jira/bookkeeping después del merge, el estado queda `merged`
  (o el último paso verificado); no se re-mergea.
- Si falla el merge, no se escribe tag/Jira.
- Un cierre `degraded` por offline se muestra y requiere confirmación para
  marcar `done`.
- Rollback de release no borra el estado de cierre; lo marca `reopened`.

### 24.5 Aceptación

- 0 archivos ajenos commiteados en silencio.
- 0 “done” sin merge/tag/Jira/bookkeeping verificados.
- Re-ejecutar cierre es idempotente.
- Un PR cerrado sin merge no cierra.
- Un branch multi-ticket se bloquea.

---

## 25. Migraciones legacy

### 25.1 Registro

`src/migrations/registry.js`:

```js
{
  id: 'config-v1-to-v2',
  detect(cwd, config) => boolean,
  plan(cwd, config) => { actions, warnings },
  apply(cwd, plan) => { applied, backup },
  verify(cwd, config) => boolean,
  reversible: true|false
}
```

### 25.2 Comando

`harness migrate` conserva el layout y suma:

```text
harness migrate --check          # detecta, no escribe; exit 1 si hay pendientes
harness migrate --apply          # aplica migraciones seguras
harness migrate --dry-run        # muestra acciones
harness migrate --only <id>      # una migración
harness migrate --json           # salida máquina
```

Compatibilidad: sin flags, mantiene el comportamiento actual de layout.
`--check`/`--apply` son aditivos.

### 25.3 Catálogo

| ID | Detecta | Acción | Reversible |
|---|---|---|---|
| `layout-v1` | artefactos planos | mueve a `progress/<ticket>/` | sí (git) |
| `config-v1-to-v2` | sin `config_version` o aliases | normaliza aliases, escribe v2 | sí (backup) |
| `setup-plan-v1-to-v2` | plan `version:1` | mueve a `sections.boundary` | sí (backup) |
| `local-config-forbidden` | claves prohibidas en local | reporta y propone mover a shared o borrar; no pisa shared | sí (backup) |
| `profile-v0-to-v1` | sin perfil | crea perfil desde detección | sí (borrar) |
| `matrix-legacy` | sin `basis/source` | marca `legacy`, no inventa | no |
| `review-snapshot` | review sin snapshot | fuerza un re-review | no |
| `ledger-missing` | sin `execution.jsonl` | primer run full | sí |
| `env-flat-to-multi` | `qa.environment` plano | envuelve en `default` | sí |
| `graphify-index-v0-to-v2` | índice sin versión | marca `needs_reindex`; no indexa | no |
| `graphify-cache-v0` | cache sin versión | invalida cache | sí |
| `capabilities-v0` | sin manifest | genera mapa default | sí |

### 25.4 Seguridad

- `--check`/`--dry-run` no escriben.
- `--apply` exige árbol limpio salvo `--allow-dirty` explícito.
- Backup antes de tocar config/plan/perfil.
- Lock por migración.
- Idempotente: correr dos veces no duplica. Los IDs aplicados se persisten en
  `.harness/migrations.json` para no re-aplicar.
- Si falla una acción, se restaura el backup y se detiene esa migración.
- No borra datos; lo no migrable se marca y se reporta.
- `doctor` reporta migraciones pendientes; `setup --check` las muestra.

### 25.5 Aceptación

- Proyecto viejo se detecta completo.
- `--check` no modifica nada.
- `--apply` es idempotente.
- Un fallo no deja config a medias.
- Matrix/review legacy se aceptan sin inventar datos.
- Graphify legacy se marca, no se reindexa solo.

---

## 26. Graphify: activación, query y scores

### 26.1 Estado del índice

```json
{
  "schema_version": 2,
  "chunker_version": 2,
  "context_cache_version": 2,
  "embedding_model": "nomic-embed-text",
  "project": "ABC",
  "needs_reindex": false,
  "reindex_reasons": [],
  "active_generation": 2,
  "generations": {
    "1": {
      "project_collection": "project_abc",
      "core_collection": "harness_core",
      "status": "retired",
      "verified_at": "..."
    },
    "2": {
      "project_collection": "project_abc__gen2",
      "core_collection": "harness_core__gen2",
      "status": "active",
      "verified_at": "...",
      "files": {}
    }
  }
}
```

- La generación 1 usa los nombres legacy; la 2 en adelante usa `__genN`.
- La capa de query resuelve la colección activa desde el estado; no hardcodea.
- Sin estado, se usan los nombres legacy para no romper proyectos viejos.
- `needs_reindex` y `reindex_reasons` se escriben en
  `.harness/graphify-index.json`, no en `harness.config.json`.
- Graphify es contexto semántico: no prueba que un símbolo exista, no prueba
  duplicación y no reemplaza búsqueda en código. Eso se declara en los prompts
  y en el contrato de evidencia.

### 26.2 Flujo de reindex

`harness graphify-index`:

```text
--level 2|3
--all                # proyecto + core
--reindex            # fuerza generación nueva completa
--generation <n>     # target explícito
--verify             # solo verifica staging
--rollback           # activa la generación anterior verificada
--purge <n>          # borra una generación no activa
--background
--json
```

Flujo automático:

1. Adquiere lock.
2. Detecta versiones/modelo.
3. Si coincide y no hay `--reindex`: incremental actual.
4. Si hay migración: target = `active_generation + 1`; staging
   `project_<id>__genN`, `harness_core__genN`.
5. Indexa **todos** los archivos con el chunker nuevo; no usa el hash viejo
   para saltar.
6. Verifica:
   - un `base_id` por documento, sin duplicados;
   - chunks > 0;
   - metadata con `chunker_version`;
   - query de muestra devuelve score;
   - sin documentos repetidos N veces.
7. Escribe estado de forma atómica; marca la generación `active` y la anterior
   `retired`.
8. Invalida cache de contexto.
9. Sale 0 solo si verificó.

Si falla:

- la generación queda `failed`;
- `active_generation` no cambia;
- el staging se puede reintentar o purgar;
- `doctor` muestra el error;
- no se invalida cache de la generación activa.

Guardas:

- `--purge <n>` se rechaza si `<n>` es la generación activa.
- `--rollback` se rechaza si no hay una generación anterior `verified`.
- `--generation <n>` se rechaza si `<n>` ya está activa y no se pidió
  `--reindex`.
- Un cambio de `embedding_model` siempre fuerza generación nueva; no se mezclan
  embeddings.

Project y core se activan por separado:

- `--level 2` activa solo la generación del proyecto;
- `--level 3` activa solo la del core;
- `--level 2 --level 3` (o `--all`) hace ambas;
- si una falla, la otra puede quedar activa; `doctor` reporta la pendiente;
- el contexto nivel 3 usa la generación de core activa aunque el proyecto ya
  esté en una generación nueva.

### 26.3 Cache de contexto

`progress/<ticket>/graphify_context.status.json`:

```json
{
  "context_cache_version": 2,
  "chunker_version": 2,
  "generation": 2,
  "scores": true,
  "status": "ready|partial|empty|degraded|unavailable|needs_reindex",
  "included": [{ "id": "...", "score": 0.42 }],
  "deferred": []
}
```

- `start` solo reutiliza cache si `generation`, `chunker_version` y
  `context_cache_version` coinciden con el índice activo.
- El `.md` incluye en su primera línea un comentario de versión:
  `<!-- graphify: context_cache_version=2 chunker_version=2 generation=2 -->`.
  Sin ese comentario, el cache es legado y no se usa.
- Si hay reindex pendiente, el cache se marca `needs_reindex` y no se usa.
- Al activar una generación, se escribe `needs_reindex` o se borra el cache
  de todos los tickets; no se deja cache viejo “válido”.
- `doctor` reporta cache viejo y `--fix` solo lo invalida, no reindexa.

### 26.4 Scores y calibración

- `score = 1/(1+distancia)`; sin distancia, `null`.
- Se registra cada consulta en `.harness/graphify/scores.jsonl`:
  `{ at, level, query_hash, score, distance }` (sin texto de query).
- Calibración con ≥50 muestras:
  - baja a 0.10 si >70 % < 0.20;
  - sube a 0.20 si >50 % > 0.50;
  - clamp 0.10–0.30.
- Sin muestras: fallback 0.15 con `source=fallback`.
- `setup --check` propone el valor; `--apply` lo escribe; el runtime no cambia
  el umbral solo.
- Si el embedding model cambia, se invalida la calibración y se reindexa.

### 26.5 Aceptación

- Proyecto legacy detectado y reindexado a generación nueva.
- Query usa la colección activa.
- No hay documento duplicado ni `base_id` repetido.
- Cache viejo nunca se reutiliza.
- Rollback vuelve a la generación anterior verificada.
- Scores presentes y `min_similarity` con fuente.

---

## 27. Observabilidad y salida de comandos

### 27.1 `status`

Muestra:

```text
Perfil
  qa.runner.command      npm test          detected  package.json#scripts.test
  qa.runner.timeout_ms   42000 ms          measured  last 20 runs
  qa.runner.result_file  test-results/...  detected  jest-junit
  qa.environment.api_url http://...        local     harness.config.local.json
  source boundary         src/              shared    harness.config.json

Ejecución
  tests ejecutados / reutilizados / omitidos / unknown
  último run, motivo de reutilización

Graphify
  health, generación activa, chunker, reindex pendiente, cache

Pendientes
  ambiguous, migraciones, inputs faltantes, cierre incompleto
```

### 27.2 `--json`

`status`, `doctor`, `setup --check`, `qa-validate --plan` y `migrate --check`
aceptan `--json`:

```json
{
  "ok": true,
  "command": "doctor",
  "exit": 0,
  "data": {},
  "warnings": [],
  "errors": []
}
```

Errores:

```json
{
  "ok": false,
  "exit": 1,
  "error": { "code": "pending_reindex", "message": "..." }
}
```

### 27.3 Métricas

Derivadas, no autoritativas:

| Métrica | Fuente |
|---|---|
| suites por ticket | `execution.jsonl` |
| ejecuciones por test | `execution.jsonl` |
| reutilización | `execution.jsonl` |
| re-firms de review | review snapshots |
| aprobaciones matriz/ejecución | `qa_approval`/plan |
| commits manuales | merge scope |
| tiempo de reindex | índice/estado |
| quality reutilizado | `execution.jsonl` |

- Se calculan bajo demanda; no se guardan como verdad paralela.
- Retención: ledger append-only; métricas no se podan sin decisión.
- Sin secretos, sin PII, sin texto de query.

---

## 28. Seguridad, atomicidad y errores

### 28.1 Amenazas y controles

| Amenaza | Control |
|---|---|
| Inyección por ticket/config | validación de IDs; sin interpolación shell arbitraria |
| Path traversal en globs/propuestas | normalizar; rechazar `..` y absolutos |
| Fuga de secretos | redacción; `token_env`; rechazo de valores sensibles; `assertNoCredentials` en cada save |
| Local pisa contrato/gates | allowlist de `harness.config.local.json`; prohibido al escribir; warning al leer |
| YAML/CI malicioso | parseo sin ejecución; límite de tamaño |
| Prompt injection en docs/Graphify | se trata como datos; el CLI no ejecuta instrucciones de documentos |
| Propuesta de agente manipulada | hash, schema, allowlist, decisión humana para riesgo alto |
| Reindex concurrente | lock y staging |
| Config a medias | escritura atómica + backup + rollback |
| Merge de archivos ajenos | scope + block/ask |

### 28.2 Exit codes

| Código | Significado |
|---|---|
| 0 | éxito |
| 1 | fallo de validación/ejecución |
| 2 | acción pendiente (checkpoint informativo) |
| 3 | decisión humana requerida (`HUMAN_CHECKPOINT_EXIT`) |
| 4 | dependencia externa no disponible y bloqueante |
| 5 | migración/reindex requerido para continuar seguro |

- `setup --check` mantiene exit 1 para drift/pendientes (compatibilidad).
- `qa-validate`/`approve` conservan sus códigos actuales.
- El sobre `{ok, exit, error}` es estable para agentes.

### 28.3 Atomicidad

- Perfil, plan, índice y merge state: temporal + rename.
- Backups antes de config/plan/perfil.
- Lock por ticket, por migración y por índice.
- Un lock stale se libera a los 10 minutos.
- Nunca se deja un staging como activo.

---

## 29. E2E y estrategia de pruebas

### 29.1 Capas

| Capa | Qué prueba | Dónde |
|---|---|---|
| Unitaria | funciones puras de detección, resolución, parsers, scope | `tests/<dominio>/*.test.js` (Jest) |
| Integración | flujos de módulos/estado con repo temporal | `tests/integration_v1.js` |
| E2E stub | ciclo completo sin red/agentes reales | `tests/e2e/*.test.js` |
| Smoke real | OpenCode/Claude + Postgres + Chroma/Ollama | manual/nocturno |

### 29.2 Fixture E2E

Repo temporal con:

- `package.json` con `test` y `lint`;
- runner fake que emite JUnit/JSON;
- `qa_matrix` con `inputs`;
- SQLite;
- Graphify fake con scores;
- review snapshot;
- `execution.jsonl`;
- quality checks;
- git real inicializado.

Fakes:

- GitHub/Jira: clientes inyectables, no red.
- Chroma/Ollama: adapter en memoria o HTTP stub local.
- Reloj: inyectable; no `Date.now()` en aserciones.
- Agentes: outputs JSON fijos por rol.

### 29.3 E2E debe verificar

- 1 ejecución por input; reutilización por impl/inputs.
- Review vigente; re-firm solo cuando cambia el hash.
- Quality reuse; blocking correcto.
- Lock de ticket.
- Scope de merge; archivos ajenos bloqueados.
- Cierre idempotente; `done` solo con evidencia.
- Graphify: sin duplicados, scores, sección, cache invalidado.
- Migración legacy: detecta, no aplica solo, aplica con backup.
- Runner ambiguo no se aplica; inequívoco sí.
- Capabilities: QA no corre runner; reviewer no escribe.
- Impact: sin inputs → full marcado; con inputs → solo afectados.

### 29.4 Comandos

```text
npm test                 # unitarias
npm run test:integration # integración
npm run test:e2e         # stub determinista
npm run test:smoke       # real, manual/nocturno
```

- Unit < 2 min; integración < 5 min; E2E < 10 min; smoke < 30 min.
- Sin red en unit/integración/E2E.
- Tests paralelos seguros: temp dirs, sin estado global.

### 29.5 Matriz por ola

| Ola | Tests obligatorios |
|---|---|
| 5.0 | perfil, precedencia, aliases, plan v1/v2, migraciones |
| 5.1 | detección runner, timeout, resultados, selección, quality, CI |
| 5.2 | índice v2, staging, activación, rollback, cache, scores |
| 5.3 | capabilities, env, impact, secretos |
| 5.4 | scope, merge facts, cierre idempotente, E2E |
| 5.5 | status/doctor/JSON, métricas, smoke |

---

## 30. Cierre de Ola 5 y alcance explícito

### 30.1 Incluido

- ejecución y certificación;
- perfil con procedencia y precedencia;
- runner, resultados, selección y timeout medido;
- quality y CI;
- Graphify: modelos, migración, generación, cache, scores;
- capabilities;
- entorno QA declarativo;
- impacto e inputs;
- merge y cierre;
- migraciones legacy;
- observabilidad;
- E2E stub y smoke real.

### 30.2 Excluido

- Ola 6A: reuso/patrones;
- Ola 6B: skills/agentes ECC, incluido `spec-miner` como procedimiento de
  discovery brownfield;
- Ola 6C: continuous learning;
- orquestación de contenedores/DB por el CLI;
- lock por recurso (solo lock por ticket en Ola 5);
- `supersedes` cross-ticket;
- `harness_corporate`.

`spec-miner` no corre en `init --retrofit`; si se implementa, es un
procedimiento de discovery de Ola 6B, no un paso de bootstrap.

### 30.3 Superficie de comandos

No se agregan comandos top-level. Solo flags sobre los existentes:

| Comando | Flags nuevos/aditivos |
|---|---|
| `setup` | `--check`, `--apply` (ya existentes, se amplían a secciones) |
| `doctor` | `--json` |
| `status` | `--json` |
| `qa-validate` | `--plan --json` |
| `migrate` | `--check`, `--apply`, `--only`, `--json` |
| `graphify-index` | `--all`, `--reindex`, `--generation`, `--verify`, `--rollback`, `--purge`, `--json` |
| `approve` | sin flags nuevos; `--approve-execution`, `--resume-closure` ya existen |

`init --retrofit` sigue siendo un flag de `init`, no un comando nuevo.
`regenerate-agents` no cambia de propósito.

### 30.4 Checklist de cierre

- [ ] Todas las olas 5.0–5.5 verdes.
- [ ] Suite existente sigue verde (sin regresiones sobre 110 suites / 686 tests).
- [ ] Unit, integración y E2E stub verdes.
- [ ] Smoke real documentado y ejecutado al menos una vez.
- [ ] Migración legacy probada con un proyecto sin versiones.
- [ ] Graphify reindexado y verificado (sin duplicados, con scores).
- [ ] `doctor` sin pendientes críticos.
- [ ] `setup --check` sin `ambiguous` obligatorios.
- [ ] Documentación actualizada (`DOCS.md`, guía de migración).
- [ ] `CHANGELOG.md` con cambios y deprecaciones.
- [ ] Aliases legacy documentados y con fecha de salida.
- [ ] Versión subida **solo al final**, con tag y release.
- [ ] Rollback de release probado.

### 30.5 Evidencia mínima

- salida de `npm test`, `test:integration`, `test:e2e`;
- `doctor --json` sin errores;
- `setup --check --json` sin pendientes requeridos;
- `graphify-query` sin documento duplicado;
- `progress/<ticket>/execution.jsonl` con reutilización;
- `merge.json` con hechos verificados;
- reporte de migración con backup.

---

## 31. Guía de handoff para otra sesión

Esta sección existe para que otra sesión pueda implementar sin reconstruir el
contexto de esta conversación. Si algo no está acá, no se inventa: se agrega al
plan antes de codificar.

### 31.1 Orden de lectura

1. Secciones 0, 14, 15 y 16: propósitos, criterios y matriz de comandos.
2. Sección 18: capas, perfil y precedencia.
3. Sección 19: runner, resultados y timeout.
4. Secciones 20–24: quality, entorno, capabilities, impacto, merge/cierre.
5. Secciones 25–26: migraciones y Graphify.
6. Secciones 27–30: observabilidad, seguridad, pruebas y cierre.
7. Esta sección 31: mapa de código, orden y verificación.

### 31.2 Estado actual comprobado y cambios por módulo

> **Estado pre-implementación.** Esta tabla describe el código ANTES de Ola 5.
> WP0.1–0.4 (schema, loader, perfil, plan v2) ya están implementados. Para el
> estado real y el siguiente trabajo, leer `PLAN-EJECUCION-OLA5.md` →
> «Estado de progreso».

| Área | Archivos actuales | Estado | Cambio requerido |
|---|---|---|---|
| Schema config | `src/config/schema.js` | No tiene `config_version`, `qa.runner`, `qa.environments`, `qa.quality_reuse`, `agents.capabilities`, `closure`, `qa.impact.{mode,select,coverage_file}`; no acepta `null` en derivados (`min_similarity` incluido); `result_format` sin `go-json`/`trx`; `quality[]` sin `inputs` | Agregar schema aditivo y nullable; mantener aliases |
| Loader | `src/config/loader.js` | `mergeConfig` deja que local pise cualquier clave; `assertNoCredentials` no se usa | Allowlist local, hashes por capa, ignorar local en CI, validar credenciales al guardar |
| Setup facts | `src/setup/observations.js` | Solo git/manifests/frontera | Detectar stack, runner, CI, entorno, Graphify |
| Setup proposal | `src/setup/proposal.js` | Solo frontera/branch/merge | Agregar secciones de perfil/quality/env/graphify |
| Setup plan | `src/setup/plan.js` | `PLAN_VERSION=1`, solo boundary | v2 con `sections`; lectura v1 compatible |
| Setup apply | `src/setup/apply.js` | Solo boundary/config/gitignore | Aplicar secciones con backup/rollback |
| Setup command | `src/commands/setup.js` | Frontera/capacidades; ya tiene `--check/--apply` | Diff shared/local/perfil; propuestas; no reindexar |
| Doctor | `src/commands/doctor.js` | Estado/branch/prompts/capacidades; sin `--json` | Validar perfil/runner/quality/env/impact/cierre; `--json` |
| Init/retrofit | `src/commands/init.js` | Bootstrap; no perfil | Detectar y escribir perfil; `retrofit` marca reindex, no indexa |
| Runner | `src/qa/testCommand.js` | Solo package.json y Playwright | Detector por ecosistema, aliases, timeout |
| Resultados | `src/qa/testResults.js` | JUnit/JSON básico | `go-json`/`trx`, freshness, merge, `suite_run_id` |
| Ledger | `src/qa/executionLedger.js` | `kind: quality/acceptance` | `kind: suite` para medir timeout |
| Impacto | `src/qa/impact.js` | Artifact-based, sin inputs completos | Inputs, fingerprint, selección, `--plan` |
| Entorno | `src/qa/environment.js` | Plano, aliases env | Multi-entorno, herencia, validación |
| Quality | `src/qa/qualityChecks.js` | Ejecuta y reutiliza por hash | CI adapter, blocking, coverage, reuse ticket/repo |
| Matrix | `src/qa/matrixChecks.js` | Checks, `test_result`, locks | Integrar runner/resultados/timeout medido |
| QA validate | `src/qa/qaValidation.js` | Ejecuta matriz | `--plan`, affected, runner, suite ledger |
| Graphify index | `src/graphify/indexer.js` | Sin versiones/staging; estado plano | Generaciones, staging, verify, activate, rollback |
| Graphify query | `src/graphify/client.js`, `context.js`, `handoff.js` | Nombres de colección fijos; cache sin versión | `resolveCollections`, cache versionado, invalidación |
| Capabilities | `src/agents/capabilities.js` | Mapa estático | Config `grant/deny`, auditoría, fallback; no renombrar |
| Wrappers | `src/scaffold/generator.js` | Usa mapa estático | Usar mapa efectivo; `regenerate-agents` materializa |
| Closure | `src/state/closure.js`, `mergeState.js` | Fases y storage | Verificación de hechos, `done` con evidencia |
| Migrate | `src/commands/migrate.js` | Solo layout `progress/` | Registro de migraciones, `--check/--apply/--only/--json` |
| CLI | `bin/harness.js` | Registra comandos/flags | Agregar solo flags de 30.3 |
| Status | `src/commands/status.js` | Texto humano | `--json`, perfil/runner/Graphify/pendientes |
| Tests | `tests/<dominio>/*.test.js`, `tests/integration_v1.js`, `tests/e2e/ola5Hybrid.test.js` | Cobertura por dominio | Agregar tests por módulo; no moverlos a `tests/unit` |

### 31.3 Seams y firmas sugeridas

No es obligatorio usar estos nombres exactos, pero sí respetar la separación:

```js
// config/perfil
loadEffectiveConfig(cwd, { includeLocal, ci }) -> { shared, local, effective, hashes }
normalizeConfig(raw) -> raw                       // aliases legacy → v2, un solo punto
resolveProfileField(field, { test, ticket, config, profile, fallback })
readProfile(cwd) / writeProfile(cwd, profile)     // atómico + lock
validateLocalOverrides(local) -> { allowed, forbidden, warnings }
profileFields() -> registro de campos             // fuente única: tipo/allowlist/seguridad

// setup
collectSetupFacts(cwd) -> facts                  // extender el actual
buildSetupProposal(facts, { config, proposals }) -> planV2
applySetupPlanV2(cwd, plan, config, { backup }) -> result

// runner
detectRunner({ cwd, config, ci }) -> { status, candidates, chosen }
resolveRunner({ config, profile, ticket, test }) -> { command, timeout_ms, result_file, select }
measureTimeout({ entries, runnerDefault }) -> { timeout_ms, source, sample }
readSuiteResults({ file, format, startedAt }) -> normalized
parseJunit / parseJson / parseGoJson / parseTrx    // adapters de resultado aislados
selectTests({ tests, changedFiles, inputs, runner }) -> { selected, skipped, unknown }

// quality
detectCiChecks({ cwd, provider, tokenEnv }) -> { status, checks }
mapQualityChecks({ ciChecks, config }) -> checks
parseCoverage({ file, format }) -> coverage

// entorno
resolveQaEnvironment({ config, envName, env }) -> { values, source }

// capabilities
effectiveCapabilities({ config, role, platform }) -> { grant, deny, fallback }
auditCapabilities({ config, wrappers }) -> problems

// impacto
buildTestFingerprints(qaMatrix, featureId, cwd)   // extender el actual
selectMatrixTests(qaMatrix, { changedFiles, inputs, full, onlyNames })

// graphify
detectGraphifyMigration(cwd, config) -> migration
planGenerationIndex({ level, generation, files }) -> plan
verifyGeneration({ collection, expected }) -> report
activateGeneration({ state, generation }) -> state
rollbackGeneration({ state }) -> state
resolveCollections(state, projectId) -> { project, core, corporate }

// cierre
verifyMergeFacts({ cwd, ticket, mode }) -> facts
closurePlan(merge)                                // ya existe, extender
```

Reglas de diseño:

- Las funciones puras no leen `process.env` ni escriben disco.
- Los adapters externos (GitHub, Jira, Chroma, Ollama) se inyectan o se
  encapsulan; los tests no usan red.
- Los comandos orquestan; la lógica vive en módulos testeables.

### 31.4 Orden de implementación con dependencias

| Paso | Depende de | Entregable | Gate |
|---|---|---|---|
| 5.0 Perfil/config | — | schema, loader por capas, perfil, plan v2, aliases, migraciones base | `npm test` + tests config/setup |
| 5.1 Runner/resultados | 5.0 | detector, timeout, adapters, selección, ledger suite | tests qa + fixture runner |
| 5.2 Quality/CI | 5.1 | CI adapter, mapping, coverage, reuse | tests quality/CI |
| 5.3 Graphify | 5.0 | generaciones, staging, cache, scores, rollback | tests graphify + reindex fixture |
| 5.4 Capabilities/env/impact | 5.0–5.2 | config capabilities, multi-env, inputs/plan | tests capabilities/env/impact |
| 5.5 Merge/cierre/E2E | 5.1–5.4 | scope, facts, closure, E2E stub | `npm run test:e2e` |
| 5.6 Observabilidad/cierre | 5.5 | status/doctor JSON, métricas, docs, release | checklist 30.4 |

No se empieza un paso si el anterior no tiene sus tests verdes. No se reordena
Graphify antes de perfil: el índice necesita versión y resolución de capas.

### 31.5 Convenciones obligatorias

- No agregar comandos top-level; solo flags de 30.3.
- No subir versión hasta completar 30.4.
- No introducir reglas del CRM ni de un stack específico.
- Aliases legacy son de lectura; nunca se escriben dos formas.
- `harness.config.local.json` solo allowlist; prohibido al escribir.
- `mcp.config.json` es el único lugar de secretos.
- Escrituras atómicas + backup en config/plan/perfil/índice/merge.
- Errores con exit codes de 28.2 y sobre JSON de 27.2.
- Tests sin red; reloj inyectable; paths normalizados para Windows.
- Si un requisito no está en este plan, se agrega al plan antes de codificar.

### 31.6 Verificación

Baseline:

```text
npm test
npm run test:integration
npm run test:all
```

Nuevos:

```text
npm run test:e2e        # agregar script; usa tests/e2e
npm run test:smoke      # opcional/nocturno
```

Verificación manual mínima:

```text
harness doctor --json
harness setup --check --json
harness qa-validate --plan --json
harness migrate --check --json
harness graphify-index --level 2 --verify --json
```

Criterio:

- Unit e integración verdes.
- E2E stub verde y determinista.
- `setup --check` no tiene `ambiguous` requeridos.
- `doctor` no tiene errores críticos.
- Un proyecto legacy se detecta, migra y reindexa sin duplicados.
- No hay secretos en config/local.
- No hay archivos ajenos commiteados.

### 31.7 Decisiones que no se reabren

- D1–D12 de la sección 15.
- `config.local` solo allowlist de 18.1.1.
- `spec-miner` en Ola 6B; no en `init --retrofit`.
- Entorno QA declarativo; sin orquestación de contenedores en Ola 5.
- Graphify es contexto, no prueba de existencia ni duplicación.
- Gate 2 no valida apariencia ni reuso.
- `change_manifest.json` no se usa; merge por diff real.
- No se crea `harness_corporate`.
- Lock por ticket; lock por recurso queda como deuda.

Si aparece una decisión nueva de producto, se documenta y se detiene la
implementación de esa parte; no se resuelve por conveniencia.

### 31.8 Primeros 30 minutos de otra sesión

1. Leer `PLAN-EJECUCION-OLA5.md` → «Estado de progreso» (qué está hecho y pendiente).
2. Leer 0, 14–18 y 30–31 de este plan.
3. Correr `npm test -- tests/config tests/setup` para confirmar los 72 verdes de WP0.
4. Continuar 5.0 donde quedó: `src/migrations/registry.js` + flags de `migrate`
   (WP0.5), luego wire de comandos (WP0.6). No rehacer WP0.1–0.4.
5. Recién después abrir 5.1.

### 31.9 Handoff listo cuando

- [ ] Otra sesión puede nombrar el archivo exacto a tocar para cada sección.
- [ ] Puede correr los tests y saber qué debe pasar.
- [ ] No necesita preguntar por precedencia, capas, runner, Graphify ni cierre.
- [ ] Sabe qué está fuera de alcance y qué es deuda.
- [ ] Sabe que no debe subir versión hasta el final.
