# Migración a Ola 5

Guía para proyectos existentes (config/perfil/índice legacy). No cambia la
versión del CLI; son migraciones de **configuración y estado del proyecto**.

## 1. Diagnóstico (no escribe)

```text
harness migrate --check --json
harness graphify-index --check --json
harness setup --check --json
harness doctor --json
```

`migrate --check` devuelve exit 1 si hay migraciones pendientes. No modifica nada.

## 2. Migraciones de configuración/estado

```text
harness migrate --apply
```

Idempotente y con backup en `.harness/backups/`. Aplica:

- `config-v1-to-v2`: eleva aliases (`qa.test_command`→`qa.runner.*`,
  `default_branch`→`base_branch`) y escribe `config_version: 2`. Conserva el
  alias legacy hasta que el proyecto lo regenere (una sola forma al escribir).
- `setup-plan-v1-to-v2`: `proposal` → `sections.boundary`.
- `local-config-forbidden`: remueve de `harness.config.local.json` claves fuera
  de la allowlist (con backup); indica moverlas a shared o a `mcp.config.json`.
- `env-flat-to-multi`: copia `qa.environment` a `qa.environments[default]`
  (mantiene el plano como fallback).

Requisitos: árbol limpio (o `--allow-dirty` explícito). Una migración por vez:
`harness migrate --only config-v1-to-v2`.

## 3. Graphify: reindex obligatorio por versión

Un índice legado (sin `schema/chunker/context_cache` o con `embedding_model`
distinto) **no se usa**. Caches viejos se invalidan solos.

```text
harness graphify-index --reindex --level 2
harness graphify-index --reindex --level 3
harness graphify-index --verify --json
```

- `--reindex` construye una generación nueva en staging (`__genN`) y **solo la
  activa si verifica** (base_id único, sin chunk duplicado, con score).
- Si falla, la generación queda `failed` y la anterior sigue activa.
- `--rollback` vuelve a la generación anterior verificada.
- `--purge <n>` borra una generación no activa.

## 4. Verificación final

```text
harness doctor --json
harness setup --check --json
harness qa-validate --plan --json
npm test
npm run test:e2e
```

Criterios: `doctor` sin errores críticos, `setup --check` sin `ambiguous`
requeridos, índice sin `needs_reindex`, sin documento duplicado y con scores.

## 5. Aliases legacy

`qa.test_command`, `qa.test_timeout_ms`, `qa.test_result_file`,
`qa.test_result_format`, `project.default_branch` se aceptan al **leer**.
Al guardar se escribe solo la forma v2 (`qa.runner.*`, `project.base_branch`).

**Salida:** estos aliases se eliminan en la próxima **major (2.0)**. Hasta
entonces son de lectura y no se escriben.

## 6. Selección por impacto y re-validación

- La selección por impacto usa `qa.impact.mode` (`declared|full`) +
  `qa.impact.select.by_name`/`by_file` + `coverage_file` (aditivo). **No** usa
  `qa.impact.include[]`/`exclude[]` (no existen en 1.55).
- **Re-ejecución:** incremental por impacto + reutilización (`execution.jsonl`,
  `--resume`). Un cambio de `impl_hash`/matriz obliga a re-ejecutar lo afectado,
  no todo el suite. Un test sin `inputs` corre siempre (`impact_unknown`).
- **Re-aprobación:** a nivel de matriz (`criteria_hash`). Una aprobación legacy
  sin `criteria_hash` se trata como antigua → pide re-aprobación al reabrir (no
  re-ejecuta todo el suite).

## 7. Perfil de proyecto

`.harness/project-profile.json` se crea con `init` y con `setup --apply` usando
**detecciones reales** (p. ej. runner desde `package.json`); lo no detectable
queda `ambiguous`/ausente, nunca un default inventado. `doctor` reporta si falta.
