# F7 — Conectar la detección de ecosistema (post-1.55.1)

**Objetivo:** que la detección ya escrita (`runnerDetect`, CI, entorno, coverage)
se **use de verdad** para poblar el perfil y el setup, en vez de quedar como código
muerto. Reemplaza la situación actual: perfil con 0 entradas si el runner ya está
declarado, y `setup` sin detección de entorno/DB/API/quality/impact.

**Base:** `1.55.1`. **Contexto:** ver `CORRECCIONES-OLA5-CRM.md` y
`PLAN-MAESTRO-OLA5.md` (secciones 1, 5, 7, 19, 20, 21). Hallazgo validado:
`src/qa/runnerDetect.js` solo lo importa su test; `profileDetect.js` solo emite
`qa.runner.command`.

> **Estado:** ✅ IMPLEMENTADO F7.1–F7.4 (2026-12-02). `profileDetect` puebla
> select/entorno/impact/coverage; `setup --check` los propone y `--apply` escribe
> lo inequívoco; Gate 2 usa `resolveRunner`+`detectRunner` (detection conectada).
> Tests: `tests/setup/detection.test.js` + `tests/config/profileDetect.test.js` +
> `tests/qa/runnerDetect.test.js`. `npm test` 134 suites / 867 tests (866 verdes;
> flake de carga `apply.test.js`), integración 143/143, E2E 2/2.

> Reglas duras: **no inventar datos**; un valor con varios candidatos queda
> `ambiguous` y no se aplica; los campos no detectados se omiten (nunca default);
> respetar la allowlist local (18.1.1): `qa.environment.*` va a local, `qa.quality`
> y `qa.impact.*` van a shared. **No bump** (iría a 1.55.2 al final, gated).

---

## F7.1 — Detección (nuevo módulo puro, testeable)

**Archivo nuevo:** `src/setup/detection.js`

Funciones puras (reciben texto/cwd, no escriben config):

```js
// compose text → base de datos detectada (o null)
detectDatabaseFromCompose(text) -> 'postgres'|'mysql'|'mariadb'|'redis'|'sqlite'|null
// regex conservador sobre líneas `image: postgres...` / `image: mysql...`, etc.

// .env.example → nombre de variable de token (o null)
detectTokenEnvFromEnvExample(text) -> string|null
// primera variable ^[A-Z0-9_]*(TOKEN|API_KEY|SECRET)[A-Z0-9_]*$ (sin el valor).

// .env.example → api_url http(s) (o null)
detectApiUrlFromEnvExample(text) -> string|null
// primera línea `*_URL=` o `API_URL=` con valor http(s)://.

// compose text → nombre del primer servicio (container/service) o null
detectServiceFromCompose(text) -> string|null
```

Función integradora (async, lee archivos):

```js
detectQaEnvironment(cwd) -> {
  status: 'single'|'multiple'|'none',
  values: { container, database, schema, api_url, token_env, service }, // solo lo detectado
  source,          // 'docker-compose.yml' | '.env.example' | 'ci' | null
  candidates,      // para `multiple`
}
```

Reglas de `detectQaEnvironment`:
- Leer `docker-compose.yml`, `docker-compose.yaml`, `compose.yml`, `compose.yaml`
  (el primero que exista) y `.env.example`.
- `database` = `detectDatabaseFromCompose`; `service`/`container` =
  `detectServiceFromCompose` (primer servicio); `api_url` =
  `detectApiUrlFromEnvExample`; `token_env` = `detectTokenEnvFromEnvExample`.
- `schema` **no se detecta** (no hay señal fiable) → se omite.
- Si un mismo campo tiene >1 candidato → `status:'multiple'` y NO se aplica.

```js
detectQuality(cwd, config) -> { checks: [{name,command,blocking,scope,phase,threshold,source}], source }
```
- Usar `readCiChecks({cwd})` + `mapQualityChecks({ciChecks,config})`
  (ya existen en `src/qa/ciAdapter.js` y `src/qa/qualityChecks.js`).
- Si no hay CI, detectar desde `package.json#scripts` con
  `classifyQualityCommand` (lint/typecheck/format/coverage/security) →
  `blocking:false` (advisory). Fuente = `package.json#scripts.<script>`.

```js
detectRunnerSelect(runnerChosen) -> { by_name, by_file } | null
```
- `runnerChosen` sale de `detectRunner({cwd, config}).chosen.select` (ya existe).

```js
detectCoverageFile(cwd) -> { file, format } | null
```
- Buscar en orden: `coverage/lcov.info`→`lcov`; `coverage/cobertura-coverage.xml`
  o `cobertura.xml`→`cobertura`; `target/site/jacoco/jacoco.xml`→`jacoco`;
  `coverage/coverage-summary.json`→`json-summary`. Si no existe → `null`.

**Tests:** `tests/setup/detection.test.js` — fixtures temporales con
`docker-compose.yml`/`.env.example`/`package.json`; verificar cada detector puro
y los estados `single`/`multiple`/`none`.

---

## F7.2 — Perfil: poblar más campos

**Archivo:** `src/config/profileDetect.js`

Extender `buildDetectedProfile` para añadir (siempre **solo si no explícito** en
config, vía `hasExplicit`):

1. `qa.runner.command` (ya existe) — mantiene.
2. `qa.runner.select.by_name` / `qa.runner.select.by_file` — de `detectRunner`
   (`chosen.select`), `mode:'detected'`, `source:'runner-capability'`.
3. `qa.environment.*` — de `detectQaEnvironment` solo si `status==='single'`;
   `mode:'detected'`, `source` = el archivo. Si `multiple` → una entrada
   `qa.environment` con `mode:'ambiguous'` + `candidates`.
4. `qa.impact.select.by_name`/`by_file` — espejo de runner select.
5. `qa.impact.coverage_file` — de `detectCoverageFile` (si existe).

No añadir `qa.quality` al perfil (es array; vive en `sections.quality`, no en
entradas de perfil).

**Tests:** `tests/config/profileDetect.test.js` — con fixtures (package.json +
compose + .env.example) verificar entradas detectadas; con runner ya explícito,
verificar que ahora **sí** aparecen environment/select/coverage.

---

## F7.3 — `setup`: proponer y aplicar detecciones

**Archivos:** `src/commands/setup.js`, `src/setup/observations.js` (si hace falta
añadir hechos), y reusar `src/config/profileDetect.js`/`detection.js`.

### `setup --check`
En `writeArtifacts` (`src/commands/setup.js`), poblar las secciones del plan v2
que hoy están vacías:

```js
sections.environment = await detectQaEnvironment(cwd)
sections.quality     = await detectQuality(cwd, config)
sections.impact      = { select: detectRunnerSelect(...), coverage_file: detectCoverageFile(cwd) }
sections.profile     = (ya existe: ingesta de propuestas) + entradas detectadas
```

Mostrar en `runCheck` un resumen:
- `Entorno detectado: database=postgres, api_url=… (source)` o
  `Entorno: ambiguous (varios candidatos) — decisión humana`.
- `Quality propuesto: lint (advisory), …`.
- `Impact: select.by_file=…, coverage_file=…`.

### `setup --apply`
Escribir **solo lo inequívoco**, respetando la allowlist (18.1.1):

- `qa.environment.*` (si `status==='single'`) → **local**
  (`saveLocalConfig`, claves permitidas).
- `qa.quality[]` → **shared** (`saveHarnessConfig`), con `blocking` solo desde CI
  required; el resto `blocking:false` (advisory).
- `qa.impact.select` / `qa.impact.coverage_file` → **shared**.
- `ambiguous` (entorno con varios candidatos) → `pending_decision`; no se escribe.

No se reescriben valores ya explícitos (no pisar config humana).

**Tests:** `tests/commands/setup.test.js` (extender) — fixture con compose +
package.json; `--check` muestra propuestas; `--apply` escribe entorno a local y
quality/impact a shared; `ambiguous` queda pendiente.

---

## F7.4 — Conectar `detectRunner`/`resolveRunner` al runtime (Gate 2)

**Archivos:** `src/commands/approve.js`, `src/commands/qa-validate.js`.

Hoy el runner se resuelve con `qaRunner(config)` (solo config/legacy). Conectar:
- Antes de ejecutar la suite, si `qaRunner(config).command` está vacío, usar
  `detectRunner({cwd, config}).chosen.command` como fallback (con `source`).
- Usar `resolveRunner({ config, profile, ticket, test })` para command/timeout/
  result_file/select; un campo no resuelto → `null` (no ejecuta / warning), según
  `M18.3`.

**Nota:** es la parte más invasiva; hacerla **después** de F7.1–F7.3 y solo si los
tests de Gate 2 siguen verdes. Prioridad media.

---

## 1. Orden y verificación

1. F7.1 (detección) + tests.
2. F7.2 (perfil) + tests.
3. F7.3 (setup) + tests.
4. F7.4 (runtime) + tests, solo si no rompe Gate 2.
5. Baseline antes: `npm test` (1.55.1, 858 verdes + flake de carga).

```text
npm test
npm run test:integration
npm run test:e2e
```

Criterios:
- `profileDetect` con runner explícito ahora produce entradas de
  environment/select/coverage (no 0 entradas).
- `setup --check` muestra propuestas con fuente; `--apply` escribe solo lo
  inequívoco y deja `ambiguous` pendiente.
- Entorno con varios candidatos no se aplica.
- No se pisan valores explícitos de `harness.config.json`.

## 2. Versión

- NO bump automático. Va a **1.55.2** al final, gated.
