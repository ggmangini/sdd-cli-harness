# PLAN — Ola 6A/6B: reuso, patrones y skills/agentes (spec para ejecución)

**Base:** `DRAFT-PLAN-REUSO-SKILLS.md` (cerrar decisiones → implementar por fases).
**Estado del borrador:** DRAFT / no aprobado. Este documento **cierra** las
decisiones y define las tareas exactas para que DeepSeek Flash 4.1 las ejecute
sin adivinar.

> ⚠️ **Superseded parcialmente.** El modelo canónico actual es
> `DEFINICION-REUSO.md` (dos ejes: ECC→CLI y CLI→proyecto, con hechos
> verificados). Las Fases 0–5 de este plan ya están implementadas y son
> correctas. El trabajo **nuevo** (motor de Eje B) está en
> `PLAN-OLA6B-REUSO-ENGINE.md`. Leer ambos antes de implementar.

> **Estado de ejecución:** ✅ Fases 0–5 implementadas (2026-12-02).
> Fase 0 (auditoría) → `AUDIT-GATE2.md`; **`validateImplReuse` removido de Gate 3**
> (no bloquea el merge; contrato en discovery + review). Fases 1–5: schema
> (`new_code`/`patterns`), validación de discovery (`validateReuseAssessment`),
> prompts (discovery/reviewer + spec-miner), migración `reuse-new-to-new-code`.
> `npm test` 134 suites / 869 tests; integración 143/143; E2E 2/2. Sin bump.

> Regla de oro (del borrador §1): **no agregar validaciones de apariencia a los
> gates.** Un gate bloquea solo por fallo funcional, de seguridad o de merge.
> Separar decisión de acción; código de patrón; producto de desarrollo interno;
> verificar capa/tools antes de recomendar una skill.

---

## 0. Decisiones cerradas (respuestas a las 8 preguntas)

| # | Pregunta | Decisión |
|---|---|---|
| 1 | ¿`new` → `new_code[]` o `reuse_assessment.outcome`? | **Opción A:** `new_code[]` separado. `reuse[]` queda solo para `reference/extend-in-place/extract-common`; se elimina `new` de `reuse[]`. Migración para legados. |
| 2 | ¿`patterns[]` separado o `kind` dentro de `reuse[]`? | **Lista separada `patterns[]`** en discovery (identidad y verificación distintas). |
| 3 | ¿Grep/Glob a discovery o `rg` read-only? | **Usar `search_source` (Grep/Glob) ya existente** en `capabilities.js` para discovery; habilitar lectura read-only en `project.source_paths` en el prompt. No `rg` vía Bash. |
| 4 | ¿`security-review` checklist estático o comandos read-only? | **Checklist estático en el prompt del reviewer**, condicional a paths sensibles; los comandos read-only los ejecuta el **CLI** (no el reviewer). |
| 5 | ¿`silent-failure-hunter` lente o subagente? | **Lente del reviewer** (sección de prompt), condicional a tickets de error handling/fallbacks/transacciones/logging. Sin subagente ni comando. |
| 6 | ¿`continuous-learning` ahora o después? | **Después** (Ola 6C). Fuera de este plan. |
| 7 | ¿Baseline de `spec-miner` ahora? | **No.** `spec-miner` solo como **procedimiento opt-in de discovery brownfield** (mina la capability del ticket, con tope y `deferred`). No en `init`/retrofit, no baseline. |
| 8 | ¿Qué checks de Gate 2 son de apariencia? | **Auditar primero, no remover nada** hasta completar la auditoría (Fase 0, read-only). |

`[OPCIÓN A/B]` → A. `[PENDIENTE]` de §3 → Fase 0. `[PENDIENTE]` de §4 → no baseline.

---

## Fase 0 — Auditoría de Gate 2 (read-only, sin cambios)

**Objetivo:** listar checks actuales de Gate 2/3 que sean solo de apariencia
(no prueban un fallo funcional/de seguridad/de merge).

**Archivo a leer:** `src/gates/checkpoint.js` (`checkTestsGate`, `checkMergeGate`),
`src/qa/reuseContract.js` (validación de reuso hoy vía Gate 1/3), y
`src/qa/reviewFindings.js`.

**Entregable:** un reporte (archivo nuevo `docs/audit-gate2.md` o sección en el
CHANGELOG) con una tabla `check | qué valida | ¿funcional/seguridad/merge o
apariencia? | recomendación (mantener/mover a review/remover)`. **No se toca
código** hasta que un humano apruebe las remociones.

**Criterio:** un check se marca "apariencia" si no puede nombrar un fallo
concreto. Ej. candidato a revisar: existencia de símbolo/duplicado como gate
(no prueba semántica); debe quedar en review, no en Gate 2.

---

## Fase 1 — Schema: `new_code[]` y `patterns[]`

**Archivo:** `src/config/schema.js`.

1. `ReuseSchema.mode` → `z.enum(['reference','extend-in-place','extract-common'])`
   (quitar `new`). Mantener el resto del objeto intacto.
2. En `DiscoveryOutputSchema` añadir (junto a `reuse`):
   ```js
   new_code: z.array(z.object({
     capability:    z.string().min(1),
     searched:      z.array(z.string()).default([]),  // términos/paths buscados
     found:         z.array(z.string()).default([]),  // qué se encontró (path#symbol)
     why_not_reuse: z.string().min(1),
     evidence:      z.array(z.string()).default([]),
   })).default([]),
   patterns: z.array(z.object({
     id:          z.string().optional(),
     name:        z.string().min(1),
     source:      z.string().min(1),   // DA/ADR/patrón citado
     mode:        z.enum(['follow','adapt','replace','new']),
     applied_in:  z.array(z.string()).default([]),
     evidence:    z.array(z.string()).default([]),
     deviation:   z.string().optional(),
   })).default([]),
   ```
3. No tocar `ImplOutputSchema` (ya tiene `reused`, `new_symbols`, `refactors`).

**Tests:** `tests/config/schema.test.js` — parse de `new_code[]` y `patterns[]`;
`reuse[].mode='new'` ahora falla.

---

## Fase 2 — Validación (no se agrega a Gate 2)

**Archivo:** `src/qa/reuseContract.js`.

1. `REUSE_MODES = ['reference','extend-in-place','extract-common']` (quitar `new`).
2. Quitar el bloque `if (entry.mode === 'new') {...}` de `validateDiscoveryReuse`.
3. Añadir (puro, testeable):
   ```js
   validateDiscoveryNewCode(discovery) -> errors
   // cada entry: capability, why_not_reuse, y (searched.length>0 o evidence.length>0).
   validateDiscoveryPatterns(discovery) -> errors
   // cada entry: name, source, mode válido; si mode!=='new' exige applied_in[] no vacío.
   validateReuseAssessment(discovery) -> errors  // concatena reuse + new_code + patterns
   ```
4. En `validateImplReuse` añadir cross-check de patrones: por cada
   `discovery.patterns` con `mode!=='new'`, verificar que al menos un
   `applied_in` esté en `impl.files_modified` (patrón aplicado ↔ archivo tocado);
   si no, error accionable (no apariencia: es trazabilidad de conformance).

**Dónde se llama:** `validateDiscoveryReuse` se invoca en
`src/discovery/validator.js:102` y `src/commands/start.js:496` (Gate 1). El nuevo
`validateReuseAssessment` debe reemplazarlo en **esos dos** call sites (mantener la
misma firma de entrada/salida: `errors[]`). `validateImplReuse` sigue en
`src/gates/checkpoint.js:470` (Gate 3). **No** crear checks nuevos en Gate 2.

**Tests:** `tests/qa/reuseContract.test.js` (si no existe, crearlo) — new_code,
patterns, cross-check de applied_in, y regresión de los modos existentes.

---

## Fase 3 — Prompts/roles (`agentRoles.js`)

**Archivo:** `src/scaffold/agentRoles.js`.

1. **Discovery:** en la sección de output, añadir `new_code[]` y `patterns[]` con
   el schema; explicar: `new_code` es la decisión negativa (busqué → `searched`,
   encontré → `found`, por qué no reuso → `why_not_reuse`); `patterns` es seguir/
   adaptar/reemplazar un patrón citado (`source`), no un símbolo.
2. **Discovery (source read-only):** confirmar/activar la instrucción de que puede
   usar `Grep/Glob` en `project.source_paths` (read-only, sin secretos); la línea
   ya existe en `agentRoles.js:156`; asegurar que no se contradiga con el bloque
   “solo graphify/core”.
3. **Reviewer — security-review:** añadir lente condicional: “si el ticket toca
   auth/payment/migraciones/CI/secrets, revisá este checklist estático (…) y marcá
   findings con `object: security`”. Sin comandos.
4. **Reviewer — silent-failure-hunter:** lente condicional: “si el ticket toca
   errores/fallbacks/transacciones/logging, buscá `catch {}` silenciosos, `fallback`
   que traga errores, retry sin log”. Sin comando.
5. **Programador — refactor-cleaner:** nota opt-in para `extract-common` (ya existe
   `refactors[]`); no gate.

**No** agregar tools ni capabilities nuevas (reusar `search_source`/`read_source`).

**Tests:** `tests/scaffold/*.test.js` (generator/agentRoles) — snapshot del prompt
de discovery/reviewer con las nuevas secciones (si hay tests de snapshot).

---

## Fase 4 — `spec-miner` opt-in (procedimiento de discovery)

**Objetivo:** procedimiento de discovery brownfield para extraer comportamiento de
código existente, acotado a la capability del ticket.

**Archivos:**
- `src/scaffold/agentRoles.js`: sección de discovery “spec-miner” describiendo el
  procedimiento: muestrear entry points (tope `SPEC_MINER_MAX_FILES`, default 25),
  expandir por call chain (tope de profundidad 2), marcar lo no cubierto como
  `deferred`, y emitir metadata `{ id, enforced, test }` en `progress/<ticket>/miner/…`
  o en `discovery.json.contracts` (no en specs canónicos).
- **Sin comando nuevo.** Solo prompt + instrucción. No se ejecuta en `init`/retrofit.

**Aceptación:** el prompt describe el procedimiento con tope y `deferred`; no hay
ejecución automática en setup.

**Tests:** `tests/scaffold/agentRoles.test.js` (si existe) — el prompt contiene
“spec-miner” y el tope.

---

## Fase 5 — Migración `reuse-new-to-new-code`

**Archivo:** `src/migrations/reuse-new-to-new-code.js` (nuevo) + registrar en
`src/migrations/registry.js`.

- `detect(cwd)`: algún `progress/*/discovery.json` con `reuse[].mode === 'new'`.
- `apply(cwd)`: mover cada `reuse[].mode==='new'` a `discovery.json.new_code[]`
  (`capability`, `searched: evidence.search_terms ?? []`, `found: []`,
  `why_not_reuse: reason`, `evidence: evidence.*`), con backup.
- `reversible: true`; idempotente.

**Tests:** `tests/migrations/reuse.test.js` — detect/apply/verify.

---

## Orden y verificación

1. Fase 0 (auditoría, read-only) → reporte para decisión humana.
2. Fase 1 (schema) + tests → Fase 2 (validación) + tests.
3. Fase 3 (prompts) + Fase 4 (spec-miner) + Fase 5 (migración).
4. Antes de codificar Fase 1: `npm test` baseline (1.55.1).

```text
npm test
npm run test:integration
npm run test:e2e
```

Criterios:
- `reuse[].mode='new'` ya no valida; `new_code[]`/`patterns[]` sí.
- `validateReuseAssessment` y el cross-check de patrones cubren lo nuevo.
- No se agregó ningún check nuevo a Gate 2.
- Migración `reuse-new-to-new-code` idempotente con backup.
- Prompts de discovery/reviewer reflejan new_code/patterns/lentes.

## Fuera de alcance (explícito)

- `continuous-learning` (Ola 6C).
- Baseline de `spec-miner` (fase explícita con dueño).
- Catálogo completo ECC (72 agentes / 328 skills), revisores por lenguaje,
  context profiles, memory vault.
- `harness eval`/comandos nuevos.
- Bump de versión (esto es hardening; sin bump).

---

## Notas para el ejecutor (Flash 4.1)

- Código actual relevante: `src/qa/reuseContract.js` (validación de reuso),
  `src/config/schema.js` (`ReuseSchema` ~línea 299, `DiscoveryOutputSchema`),
  `src/scaffold/agentRoles.js` (~líneas 156, 215, 706-763 reuso),
  `src/migrations/registry.js` (patrón de migración).
- Call sites exactos: `validateDiscoveryReuse` en `src/discovery/validator.js:102`
  y `src/commands/start.js:496`; `validateImplReuse` en `src/gates/checkpoint.js:470`.
- Si un requisito no está acá, se anota; no se inventa.
