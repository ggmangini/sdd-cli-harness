# Reporte de cambios — CLI `harness-sdd-cli` 1.54.1

**Proyecto:** CRM / PRYE9Q2  
**Alcance:** cambios implementados sobre los hallazgos reportados por el proyecto.  
**No incluye:** instrucciones de validación ni pasos de ejecución.

---

## 1. Hallazgos atendidos

| # | Hallazgo reportado | Cambio implementado |
|---|---|---|
| 1 | Graphify truncaba el contexto al recuperar | El contexto se construye con artefactos lógicos completos. Se recuperan todos los chunks del `base_id`, se prefiere la versión completa y ningún ítem se recorta a la mitad. |
| 2 | Falso positivo por `TODO/TBD` dentro de un check | Se enmascaran strings y regex antes de detectar placeholders. Un check que detecta `TODO/TBD` ya no se rechaza; un `TODO` desnudo o un no-op sigue bloqueando. |
| 3 | El generador emitía una open question que su gate prohibía | Las open questions generadas por el CLI llevan `[generated]`; el gate no las trata como deuda humana. Las tasks generadas tampoco exigen traza R. |
| 4 | Una DA descartada se convertía en requisito | Las decisiones se resuelven contra `docs/architecture.md`. Se omiten DA inexistentes, descartadas, superseded u obsoletas. |
| 5 | Branch local vieja reutilizada sin validar | `start` valida `merge-base` y commits detrás de la base; bloquea una branch divergida o atrasada. `project.required_paths` verifica el árbol mínimo. El mensaje distingue `created` de `checkout`. |
| 6 | `--resume` usaba un hash global | Fingerprint por TC/check: definición, inputs declarados, secciones de requisitos, tasks y DA. Un cambio en R2 no re-ejecuta el TC de R1; un documento no declarado no invalida nada. El ledger guarda el hash por check. |
| 7 | Falso “ya mergeado” por una mención en un commit ajeno | El merge solo se declara con evidencia estructural: tip de branch contenido en la base o PR mergeado. Una mención en un commit ajeno no alcanza. Si no está mergeado, sigue el flujo normal de branch/PR. Se eliminó `PR #?`. |
| 8 | R18.13 exigía una ruta que nadie producía | Ruta canónica `progress/<ticket>/core/**/*.core.md` para componentes, decisiones, patrones, lecciones y guías. Solo avisa si hay un `.core.md` fuera de `core/`, no en cada ticket. |
| 9 | `status` y `state.json` discrepaban | `state.json` es la fuente autoritativa. Si `feature_list` difiere, se muestra el warning de proyección desactualizada. |
| 10 | Review invalidado por mtime | Sin `scope_hash`/`impl_hash` el review no es vigente. Se invalida una vez y se estampa con hashes; no se usa mtime como sustituto. |

---

## 2. Presupuesto de contexto Graphify

Se agregó un presupuesto configurable para el contexto inyectado:

- **15 %–20 %** de la ventana del modelo.
- Default **15 %**.
- Si no se conoce la ventana, se asume **250 000 tokens**: 15 % = **37 500 tokens / 150 000 chars**.
- `max_items` cuenta artefactos lógicos completos, no chunks.
- `order` prioriza Nivel 2 → 3 → 4.
- Lo que no entra completo **no se recorta**: se escribe completo en
  `.harness/graphify/<ticket>/level-<n>/<id>.md`.
- `graphify_context.md` lista los ítems inline y el índice de diferidos.
- `graphify_context.status.json` registra `budget`, `included`, `deferred`, `totals` y `errors`.

No se agregaron modos `omit` ni `inline`.

### Configuración desde `setup`

`harness setup` incluye la sección **Graphify / presupuesto de contexto**:

- habilitar/deshabilitar Graphify;
- ventana de contexto del modelo;
- 15 % o 20 %;
- máximo de artefactos inline.

`harness setup --check` y `harness doctor` muestran el presupuesto efectivo.
Si Graphify está habilitado y falta `graphify.context`, el CLI no falla: usa
los defaults y lo avisa. `harness setup --apply` no inventa ni escribe defaults;
solo aplica decisiones que ya estén en el plan.

Ejemplo de configuración compartida:

```json
{
  "graphify": {
    "enabled": true,
    "context": {
      "context_window_tokens": 250000,
      "max_context_fraction": 0.15,
      "max_items": 12,
      "order": [2, 3, 4],
      "defer_dir": ".harness/graphify"
    }
  }
}
```

El override por máquina/modelo va en `harness.config.local.json`.

---

## 3. `--resume` selectivo

Cada test de `qa_matrix.json` puede declarar:

```json
{
  "covers": ["R1.2"],
  "inputs": {
    "files": ["db/migrations/**", "scripts/seed.sh"],
    "env": ["HARNESS_QA_DATABASE"],
    "tools": ["psql", "docker"],
    "services": ["postgres"]
  },
  "contract": {
    "requirements": ["R1.2"],
    "tasks": ["T3"],
    "decisions": ["DA-015"]
  }
}
```

- Cambiar R2 no re-ejecuta el TC de R1.
- Cambiar un TC solo invalida sus checks.
- Cambiar un input declarado solo invalida los checks que lo declaran.
- Cambiar un documento no declarado no invalida nada.
- Sin `inputs`/`contract`, el check no se reutiliza de forma selectiva.

El ledger de `state.json` guarda el fingerprint por check, no un hash global.

---

## 4. Reutilización y refactor

Se agregó un contrato explícito para no duplicar y para unificar lo que ya existe.

### Modos

| Modo | Qué significa |
|---|---|
| `reference` | Ya existe algo que hace exactamente lo necesario; se llama/importa/referencia sin tocarlo. |
| `extend-in-place` | Existe algo parcial; se modifica ese mismo símbolo, sin duplicarlo. |
| `extract-common` | Hay duplicación; se extrae un común y se actualizan los call sites. |
| `new` | No existe algo que sirva; se crea con evidencia y justificación. |
| `duplicate` | Copiar y adaptar en otro símbolo; bloqueado salvo `duplicate_intentional` con razón. |

### Discovery

Cada capacidad impactada declara `reuse[]` con:

- `existing[]` (`path`, `symbol`);
- `mode`, `fit`;
- `modifies_existing`;
- `duplicate` / `duplicate_intentional`;
- `reason` y `evidence` (architecture, graphify, search terms);
- `impacts.call_sites` y `impacts.tests`;
- `refactor` (`from`, `to`, `call_sites`, `tests`, `risk`) cuando aplica.

Si `fit=exact` y no hay `blocked_by`, se espera `reference`: crear un símbolo
nuevo es duplicación.

### Design, impl y review

- `design.md` incluye `## Reuse plan` cuando discovery declara reuse/refactor.
- `impl.json` incorpora `reused[]`, `new_symbols[]` y `refactors[]`.
- Gate 2 valida:
  - `reference` declarado → debe estar en `reused`;
  - `new_symbols` → requiere `why_not_reuse`, evidencia y estar en `files_modified`;
  - `refactors` → requieren call sites, tests y que los call sites estén en `files_modified`;
  - `extract-common` propuesto → debe tener refactor ejecutado.
- El reviewer verifica duplicación y consumidores viejos como blocking.

Graphify sigue siendo contexto semántico; la evidencia determinista es
architecture + paths/símbolos + call sites.

---

## 5. Contratos de agentes/prompts

- **QA:** los checks verifican estado observable o exit code, no texto localizado de una herramienta. Si parsean salida, declaran el contrato de formato.
- **QA:** prohibido usar paths absolutos del host, `os.tmpdir()` o heredar `process.env` sin declararlo; usar `qa.environment` o rutas del proyecto.
- **QA:** cada check declara el archivo/sección exacta; un escaneo de repo completo requiere `scope: repo`.
- **Arquitecto:** si el ticket enmienda una decisión, patrón o componente ya promovido, debe actualizar su `.core.md` y declararlo en `arch_diff.md`.
- **Discovery:** al cambiar una sección de un documento existente, inventaría las referencias vigentes en `references_checked` y declara las obsoletas.
- **Reviewer:** los límites propios van en `limitations[]`, no en `findings[]`; las dudas usan `open_questions[]` con `impact` y `owner`.

---

## 6. Compatibilidad

- Matrices sin `inputs`/`contract` siguen funcionando; el `--resume` selectivo solo reutiliza checks con fingerprint demostrable.
- El primer `--resume` después de la actualización puede re-ejecutar checks porque el ledger anterior guardaba un hash global.
- Reviews viejos sin `scope_hash`/`impl_hash` se invalidan una vez y se vuelven a estampar.
- El schema de QA acepta `inputs` y `contract` en tests automatizados y manuales.
- `graphify.context` es opcional: sin él se aplican los defaults de 250k/15 %.
- `project.required_paths` y `project.merge_policy` son opcionales; sin ellos se conserva el comportamiento anterior.

---

## 7. Fix de prompts de `setup` (1.54.1)

- `promptInput`, `promptPassword` y `promptList` ahora leen la respuesta por
  nombre de prompt, como devuelve Inquirer.
- Esto corrige GitHub, Jira, deploy, n8n y Graphify: antes recibían
  `undefined` y se serializaban como `null`.
- El wizard de Graphify valida números y no escribe `null`.

---

## 8. Estado

**Versión:** 1.54.0.  
**Validación interna:** 102 suites / 663 tests; integración 143/143.  
**Commit:** no realizado; el workspace del CLI no tiene `.git`.



