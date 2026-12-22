# PLAN — Ola 6B: motor de reuso (Eje B) — spec de implementación

**Base:** `DEFINICION-REUSO.md` (doc canónico; este plan deriva de él).
**Ejecutor:** DeepSeek Flash 4.1.
**Estado:** pendiente de implementar. **Sin bump de versión** (queda `1.55.1`
hasta orden directa del humano).

---

## Contexto (qué ya está hecho, qué es nuevo)

Las Fases 0–5 de `PLAN-OLA6-REUSO-SKILLS.md` ya están implementadas y verificadas
(schema `new_code[]`/`patterns[]`, `validateReuseAssessment`, prompts
discovery/reviewer + spec-miner + lentes, migración `reuse-new-to-new-code`,
`validateImplReuse` removido de Gate 3). **No rehacerlas.**

Este plan agrega **solo el motor de Eje B** (dos tareas de código, G1 y G2 de
`DEFINICION-REUSO.md` §6). Nada más.

---

## T1 — Alinear `categoryForFile` con `project.source_paths`

**Motivo:** hoy `categoryForFile` clasifica `src|app|lib|packages|services` →
`component` de forma **hardcodeada**. La frontera real de "source" del CLI es
`project.source_paths` (configurable; el default ya incluye `migrations/`,
`scripts/`, `db/`, `docs/`, `tests/`…). Por lo tanto `migrations/`, `scripts/`,
`config/` que son source quedan mal etiquetados como `general`.

**Archivo:** `src/graphify/indexer.js`

### Cambio 1 — firma y lógica de `categoryForFile` (líneas 86–93)

Reemplazar:

```js
export function categoryForFile(file) {
  const p = String(file ?? '').replace(/\\/g, '/').toLowerCase()
  if (/docs\/(architecture|adr|decision)/.test(p)) return 'decision'
  if (/docs\/(lecciones|lessons)/.test(p)) return 'lesson'
  if (/docs\/(conventions|guidelines)/.test(p)) return 'guideline'
  if (/^(src|app|lib|packages|services)\//.test(p)) return 'component'
  return 'general'
}
```

por:

```js
import { isSourcePath } from '../project/scope.js'

// Fallback sin boundary (tests/legado): code-dirs del default del CLI,
// SIN `docs/` (docs lo manejan las categorías decision/lesson/guideline).
const LEGACY_COMPONENT_PREFIXES = [
  'src/', 'app/', 'lib/', 'packages/', 'services/',
  'db/', 'migrations/', 'scripts/', 'test/', 'tests/', 'specs/',
]

export function categoryForFile(file, { boundary = null } = {}) {
  const raw = String(file ?? '')
  const p = raw.replace(/\\/g, '/').toLowerCase()
  // Docs especiales primero: siempre ganan sobre "component".
  if (/docs\/(architecture|adr|decision)/.test(p)) return 'decision'
  if (/docs\/(lecciones|lessons)/.test(p)) return 'lesson'
  if (/docs\/(conventions|guidelines)/.test(p)) return 'guideline'
  // Con boundary: source = component (respeta source_paths/non_source).
  if (boundary) return isSourcePath(raw, boundary) ? 'component' : 'general'
  // Sin boundary: lista fija ampliada.
  const norm = p.replace(/^\.\//, '')
  return LEGACY_COMPONENT_PREFIXES.some(prefix => norm.startsWith(prefix))
    ? 'component' : 'general'
}
```

> **Nota de edge case (aceptada):** con frontera permisiva (`source_paths` vacío),
> un `README.md` de raíz pasa a ser `component` (porque todo lo no non-source es
> source). Es esperado y aceptable: `component` = "código/fuente reutilizable" del
> proyecto. No rompe nada: `context.js` consulta las 5 categorías incluyendo
> `general`.

### Cambio 2 — cargar el boundary una vez y pasarlo

En `indexProjectUnlocked` (misma función, línea ~254-259), junto a la carga de
config actual, cargar el boundary:

```js
import { loadProjectBoundary } from '../project/scope.js'   // al tope del archivo

// dentro de indexProjectUnlocked, cerca de loadHarnessConfig:
const boundary = await loadProjectBoundary(cwd).catch(() => null)
```

Y en el loop de indexado, la línea que hoy dice
`category: categoryForFile(file)` (línea ~330), cambiarla a:

```js
category: categoryForFile(file, { boundary }),
```

### Tests (T1)

**Archivo:** `tests/graphify/indexer.test.js` (ya importa `categoryForFile`, líneas 9–13).

Mantener los asserts actuales (sin boundary, comportamiento legacy ampliado) y
añadir:

```js
test('categoryForFile respeta el boundary (source_paths configurable)', () => {
  const boundary = {
    sourcePaths: ['migrations/', 'scripts/', 'config/'],
    sourceExceptions: [], nonSourcePaths: [], toolingPaths: [],
  }
  expect(categoryForFile('migrations/001_init.sql', { boundary })).toBe('component')
  expect(categoryForFile('scripts/deploy.ts', { boundary })).toBe('component')
  expect(categoryForFile('config/routes.ts', { boundary })).toBe('component')
  expect(categoryForFile('docs/architecture.md', { boundary })).toBe('decision')
  expect(categoryForFile('README.md', { boundary })).toBe('general')
})
```

Verificar además que sin boundary, `migrations/x.ts` y `scripts/x.ts` ahora dan
`component` (comportamiento legacy ampliado), y `docs/foo.md` sigue `general`.

---

## T2 — Exponer el artefacto (código base) en `readCoreArtifact`

**Motivo:** `promote.js` ya guarda el código base (artefacto) + `.core.md` +
`meta.json` en el core, y los indexa (`kind: 'artifact'` / `kind: 'core'`). Pero
`readCoreArtifact` devuelve **solo el `.core.md`**, así que un agente no puede
recuperar el código de un componente promovido.

**Archivo:** `src/graphify/core.js`

### Cambio

En `readCoreArtifact` (líneas 52–62), después de leer `content`, leer también el
archivo artefacto (el del `versionDir` que no es `.core.md` ni `meta.json`):

```js
// core.js ya importa `readdir` de fs-extra (línea 5).
export async function readCoreArtifact(name, { root = HARNESS_CORE_PATH, category = null, version = null } = {}) {
  const entries = await listCoreArtifacts({ root, category })
  const matches = entries.filter(e => e.name === name)
  if (matches.length === 0) throw new Error(`Artefacto no encontrado en el core: ${name}`)
  let chosen = version
    ? matches.find(e => e.version === version)
    : (matches.find(e => e.status === 'active') ?? matches[matches.length - 1])
  if (!chosen) throw new Error(`Versión no encontrada para ${name}: ${version}`)
  const content = await readFile(join(chosen.path, '.core.md'), 'utf8')
  // El artefacto es el archivo del versionDir que no es .core.md ni meta.json.
  const dirEntries = await readdir(chosen.path).catch(() => [])
  const artifactName = dirEntries.find(f => f !== '.core.md' && f !== 'meta.json') ?? null
  let artifact = null
  if (artifactName) {
    artifact = await readFile(join(chosen.path, artifactName), 'utf8').catch(() => null)
  }
  return { ...chosen, content, artifact, artifact_name: artifactName }
}
```

- `artifact` = string del código base, o `null` si es binario/ilegible/ausente.
- `artifact_name` = nombre del archivo original (p. ej. `currency.ts`), o `null`.

### Tests (T2)

**Archivo:** `tests/graphify/core.test.js` (helper `writeArtifact`, líneas 6–13).

El helper hoy solo escribe `.core.md` + `meta.json`. Añadirle un parámetro para
escribir también el artefacto, y un test:

```js
test('readCoreArtifact devuelve el código base (artifact)', async () => {
  await writeArtifact(root, 'components', 'currency', 'v1', { withArtifact: 'export function resolveCurrency() { return 1 }' })
  const a = await readCoreArtifact('currency', { root })
  expect(a.content).toContain('currency v1')
  expect(a.artifact).toContain('resolveCurrency')
  expect(a.artifact_name).toBe('currency.ts')
})
// y: sin artefacto, artifact y artifact_name son null
```

Ajustar `writeArtifact` para que, si recibe `withArtifact`, escriba
`join(dir, 'currency.ts')` con ese contenido (o un nombre derivado del `name`).

---

## Criterios de aceptación

- `categoryForFile` acepta `{ boundary }` y clasifica source configurable como
  `component`; sin boundary mantiene un legacy ampliado (migrations/scripts/etc.
  → `component`); docs especiales siguen ganando.
- `indexProjectUnlocked` pasa el boundary real a `categoryForFile`.
- `readCoreArtifact` devuelve `artifact` (código base) y `artifact_name`.
- Sin cambios en Gate 2/3, sin checks nuevos, sin comandos nuevos, sin AST.

## Verificación

```text
npm test -- tests/graphify/indexer.test.js tests/graphify/core.test.js
npm test
npm run test:integration
npm run test:e2e
```

Nota de flakes conocidos (Windows, bajo carga paralela): `tests/setup/apply.test.js`,
`tests/git/stashPrune.test.js`, `tests/scaffold/toolingLifecycle.test.js`,
`tests/qa/checkPreflight.test.js`. Si fallan, correrlos aislados antes de declarar
regresión.

## Fuera de alcance (explícito)

- Eje A `[PENDIENTE]` (prompts/rules de ECC a evaluar en Ola 6B/6C).
- AST / extracción de firmas.
- `continuous-learning` (Ola 6C).
- Bump de versión.
