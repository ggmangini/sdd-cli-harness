# Reporte de validación — cambios del CLI

**Build:** `harness-sdd-cli` 1.50.0  
**Alcance:** solo los cambios del CLI sobre contratos de documentos, contexto por rol, routing y validaciones.  
**Validación del CLI:** 91 suites / 612 tests unitarios; 143/143 de integración. Sin commit ni bump.

---

## 1. Cambios que el CRM debe validar

| # | Cambio en el CLI | Comportamiento esperado | Cómo validarlo |
|---|---|---|---|
| 1 | `project.context_docs_by_role` | Un doc declarado para un rol se inyecta solo en ese rol; no aparece en los demás. Rol desconocido → error claro. | Configurar `{ leader: ["docs/cli-criteria.md"] }` y regenerar; inspeccionar prompts de leader y QA. |
| 2 | `project.doc_maintenance` | Permite override de `maintainer` y `updateWhen` de un context doc. | Configurar `{ "docs/specs.md": { "maintainer": "spec_author" } }` y verificar la línea de mantenimiento en el prompt de `spec_author`. |
| 3 | `## Document routing` en prompts | Todos los roles reciben la tabla de destinos: arquitectura, convenciones, specs, verificación, requisitos, diseño, tasks, matriz y review. | Regenerar y buscar `## Document routing` en cualquier prompt. |
| 4 | `## Project docs` y `## Project docs maintenance` | Los roles con `## Input` reciben `## Project docs`; el leader también, antes de `## Always do first`. El maintainer recibe el trigger de actualización. | Inspeccionar prompts de leader, spec_author, qa y arquitecto. |
| 5 | Contratos por documento | `docs/architecture.md`, `conventions.md`, `specs.md` y `verification.md` tienen propósito, `mustNotContain`, readers, maintainer, trigger y versión de template. | Revisar `src/scaffold/docContracts.js` y el comportamiento de `doctor`. |
| 6 | Templates con versión | `conventions.md` v1, `specs.md` v2 y `verification.md` v1 incluyen marker `<!-- harness-doc: ... -->`. `specs.md` v2 incluye `THE <subject> SHALL`. | Crear un proyecto nuevo o revisar las plantillas generadas. |
| 7 | `doctor` de context docs | Avisa por doc requerido faltante, seed sin personalizar, template viejo y contenido que no corresponde. No valida semántica ni links. | Borrar un doc requerido, poner un marker v1 en `specs.md`, o dejar el seed; correr `harness doctor`. |
| 8 | Routing estructural | `requirements.md` y `design.md` rechazan tasks; `architecture.md` rechaza tasks de ticket; `tasks.md` rechaza definiciones `R{n}`. | Correr `harness approve docs` con cada caso inválido y verificar el error. |
| 9 | Docs opcionales | `docs/lecciones.md` y `docs/lessons.md` ausentes no generan aviso ni se inyectan. | Correr `harness doctor` en un proyecto sin esos archivos. |
| 10 | `prompt_overrides` legacy en `regenerate`/`--check` | Un legacy generado viejo (hash del manifest) se actualiza; un legacy realmente personalizado se preserva y `--check` lo reporta como no verificable (error). No hay skip silencioso: un drift futuro se detecta. | Configurar `prompt_overrides: ["leader"]`, dejar un prompt generado viejo y correr `harness regenerate-agents`; luego probar con contenido custom. |
| 11 | `AGENTS.md` / `CLAUDE.md` | `regenerate-agents` los reescribe desde el template; `--check` detecta drift; `ensureToolingAfterCheckout` también actualiza los existentes. | Poner contenido viejo en `AGENTS.md`/`CLAUDE.md`, correr `harness regenerate-agents` y luego `--check`. |

---

## 2. Casos de aceptación

### Contexto por rol

```json
{
  "project": {
    "context_docs": [],
    "context_docs_by_role": {
      "leader": ["docs/cli-criteria.md"]
    }
  }
}
```

- El prompt del leader contiene `docs/cli-criteria.md`.
- El prompt de QA no lo contiene.
- Un rol inexistente en el mapa produce error.

### Mantenimiento

```json
{
  "project": {
    "doc_maintenance": {
      "docs/specs.md": { "maintainer": "spec_author" }
    }
  }
}
```

- El prompt de `spec_author` contiene `## Project docs maintenance` y el trigger de `docs/specs.md`.

### `doctor`

- Sin `docs/specs.md` → aviso de context doc requerido faltante.
- `docs/specs.md` con marker v1 → aviso de template viejo (CLI espera v2).
- `docs/conventions.md` con contenido del seed → aviso de seed.
- `docs/lecciones.md` ausente → sin aviso.
- `docs/architecture.md` con `- [ ] T1:` → aviso de contenido que no corresponde.

### Routing estructural

- `requirements.md` con `- [ ] T1:` → `harness approve docs` falla.
- `design.md` con `- [ ] T1:` → falla.
- `architecture.md` con `- [ ] T1:` → falla.
- `tasks.md` con `- R1.1: ...` → falla.

### Prompts

- `harness regenerate-agents` genera prompts con `## Document routing`.
- `harness regenerate-agents --check` queda limpio después de regenerar.
- El leader recibe `## Project docs` antes de `## Always do first`.
- `arquitecto` recibe `## Project docs maintenance` con `docs/architecture.md` (rol real `arquitecto`, no `architect`).
- `AGENTS.md` y `CLAUDE.md` se reescriben desde el template y `--check` detecta drift.
- Con `prompt_overrides` legacy, un prompt generado viejo se actualiza; uno realmente personalizado se preserva y `--check` falla como “no verificable”.

---

## 3. Evidencia del CLI

- `npm test -- --runInBand`: **91 suites, 612 tests, 0 fallos**.
- `npm run test:integration`: **143/143**.
- Versión: `1.50.0`.
- Cambios en árbol de trabajo; sin commit ni bump.

---

## 4. Fuera de alcance

- Contenido de los documentos del CRM.
- Política de release, QA o review del CRM.
- Reglas por tipo de ticket.
- Validación semántica de documentos, links o vigencia de contenido.
